import { DurableObject } from 'cloudflare:workers'
import { Env, channelFor } from './env'
import { getCreds, listEmoji } from './newEmoji'
import { botTeamId, postMessage, updateMessage } from './bot'
import { sessionTeamId } from './session'
import { parsePresentation, weekDay } from './presentation'
import { DigestState, bootstrapConflict, syncDigest } from './rollup'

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
      if (path !== '/run') return new Response('not found', { status: 404 })
      const channel = channelFor(this.env)
      if (!this.env.SLACK_TEAM_ID || await botTeamId(this.env.SLACK_BOT_TOKEN) !== this.env.SLACK_TEAM_ID ||
        await sessionTeamId(await getCreds(this.env)) !== this.env.SLACK_TEAM_ID) {
        throw new Error('workspace identity mismatch; refusing to post')
      }
      const presentation = parsePresentation(JSON.parse(this.env.PRESENTATION ?? '{}'))
      const all = await listEmoji(this.env)
      // Keep observation history so later deletions don't erase the source data.
      await this.env.STATE.put(`snapshots/${new Date().toISOString().slice(0, 10)}`, JSON.stringify(all))
      const result = await syncDigest(all, {
        get: () => this.ctx.storage.get<DigestState>('digest'),
        put: state => this.ctx.storage.put('digest', state),
      }, {
        post: (text, threadTs, username, iconEmoji) => postMessage(this.env.SLACK_BOT_TOKEN, channel, text, threadTs, username, iconEmoji),
        edit: (ts, text) => updateMessage(this.env.SLACK_BOT_TOKEN, channel, ts, text),
      }, { presentation, weekStartsOn: weekDay(Number(this.env.WEEK_STARTS_ON ?? 5)),
        leaderboardTs: this.env.LEADERBOARD_CHANNEL === channel ? this.env.LEADERBOARD_TS : undefined })
      return new Response(`${result}\n`)
    } catch (error) {
      const lastAlert = await this.ctx.storage.get<number>('lastAlert') ?? 0
      if (Date.now() - lastAlert > 86400000) {
        await postMessage(this.env.SLACK_BOT_TOKEN, this.env.ADMIN_USER_ID,
          'Emoji digest paused after an error. Check the Worker logs and authenticated /status before retrying; unresolved post intents must be inspected to avoid duplicate messages.')
        await this.ctx.storage.put('lastAlert', Date.now())
      }
      throw error
    } finally {
      release()
    }
  }
}
