import { DurableObject } from 'cloudflare:workers'
import { SlackApiError } from '@open-athena/thrds'
import { avatarUrl } from './avatar'
import { Env, channelFor } from './env'
import { getCreds, listEmoji } from './newEmoji'
import { botTeamId, slackFor } from './bot'
import { sessionTeamId } from './session'
import { parsePresentation, timeZone, weekDay } from './presentation'
import { DigestState, bootstrapConflict, refileWeeks, syncDigest } from './rollup'

export class DigestCoordinator extends DurableObject<Env> {
  private tail: Promise<void> = Promise.resolve()

  async fetch(req: Request): Promise<Response> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise(resolve => { release = resolve })
    await previous
    try {
      const path = new URL(req.url).pathname
      if (path === '/bootstrap' && req.method === 'POST') {
        const state = await req.json<DigestState>()
        const conflict = bootstrapConflict(await this.ctx.storage.get<DigestState>('digest'), state)
        if (conflict) return new Response(conflict, { status: 409 })
        if (state.channel !== channelFor(this.env) || !Array.isArray(state.seen) || !state.weeks || !Number.isFinite(state.since)) {
          return new Response('invalid bootstrap', { status: 400 })
        }
        await this.ctx.storage.put('digest', state)
        return new Response('bootstrapped\n')
      }
      if (path === '/status') return Response.json(await this.ctx.storage.get('digest') ?? null)
      const repost = path === '/repost' && req.method === 'POST'
      if (path !== '/run' && !repost) return new Response('not found', { status: 404 })
      const rules = { weekStartsOn: weekDay(Number(this.env.WEEK_STARTS_ON ?? 5)), timeZone: timeZone(this.env.TIME_ZONE) }
      let refiled: DigestState | undefined
      if (repost) {
        const { weeks } = await req.json<{ weeks: string[] }>()
        const state = await this.ctx.storage.get<DigestState>('digest')
        if (!state) return new Response('not bootstrapped', { status: 409 })
        try { refiled = refileWeeks(state, weeks, rules) } catch (e) { return new Response((e as Error).message, { status: 400 }) }
      }
      const channel = channelFor(this.env)
      const client = slackFor(this.env.SLACK_BOT_TOKEN, channel)
      if (!this.env.SLACK_TEAM_ID || await botTeamId(this.env.SLACK_BOT_TOKEN) !== this.env.SLACK_TEAM_ID ||
        await sessionTeamId(await getCreds(this.env)) !== this.env.SLACK_TEAM_ID) {
        throw new Error('workspace identity mismatch; refusing to post')
      }
      const presentation = parsePresentation(JSON.parse(this.env.PRESENTATION ?? '{}'))
      const all = await listEmoji(this.env)
      // Keep observation history so later deletions don't erase the source data.
      await this.env.STATE.put(`snapshots/${new Date().toISOString().slice(0, 10)}`, JSON.stringify(all))
      if (refiled) await this.ctx.storage.put('digest', refiled)
      const result = await syncDigest(all, {
        get: () => this.ctx.storage.get<DigestState>('digest'),
        put: state => this.ctx.storage.put('digest', state),
      }, {
        post: async (text, threadTs, username, icon) =>
          (await client.post({ text, username, ...(icon?.url ? { iconUrl: icon.url } : icon?.emoji ? { iconEmoji: icon.emoji } : {}) }, threadTs)).id,
        edit: async (ts, text) => { await client.edit(ts, text) },
        remove: async ts => {
          try {
            await client.delete(ts, { orphansOk: true })
          } catch (e) {
            if (!(e instanceof SlackApiError && e.code === 'message_not_found')) throw e
          }
        },
      }, { presentation, ...rules, avatarUrl: id => avatarUrl(this.env, id),
        leaderboardTs: this.env.LEADERBOARD_CHANNEL === channel ? this.env.LEADERBOARD_TS : undefined })
      return new Response(`${result}\n`)
    } catch (error) {
      const lastAlert = await this.ctx.storage.get<number>('lastAlert') ?? 0
      if (Date.now() - lastAlert > 86400000) {
        await slackFor(this.env.SLACK_BOT_TOKEN, this.env.ADMIN_USER_ID).post(
          'Emoji digest paused after an error. Check the Worker logs and authenticated /status before retrying; unresolved post intents must be inspected to avoid duplicate messages.')
        await this.ctx.storage.put('lastAlert', Date.now())
      }
      throw error
    } finally {
      release()
    }
  }
}
