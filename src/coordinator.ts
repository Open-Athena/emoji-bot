import { DurableObject } from 'cloudflare:workers'
import type { SlotState } from '@open-athena/thrds'
import { durableObjectStore } from '@open-athena/thrds/kv'
import { OutageStore, noteFailure, noteRecovery } from './alert'
import { avatarUrl } from './avatar'
import { Env, channelFor } from './env'
import { listEmoji, sessionTeam } from './inventory'
import { botTeamId, slackFor } from './bot'
import { parsePresentation, timeZone, weekDay } from './presentation'
import { DigestState, DigestStatus, LegacyDigestState, bootstrapped, migrateDigest, refileWeeks, syncDigest } from './rollup'

/** Slot state keys: `slots/<thread key>`, one per thread, beside the digest's `digest`. */
const SLOTS = 'slots/'

export class DigestCoordinator extends DurableObject<Env> {
  private tail: Promise<void> = Promise.resolve()

  private outages: OutageStore = {
    get: () => this.ctx.storage.get('outage'),
    put: outage => this.ctx.storage.put('outage', outage),
    clear: async () => { await this.ctx.storage.delete('outage') },
  }

  private async status(): Promise<DigestStatus | undefined> {
    const state = await this.ctx.storage.get<DigestState>('digest')
    if (!state) return undefined
    const slots = await this.ctx.storage.list<SlotState>({ prefix: SLOTS })
    return { ...state, slots: Object.fromEntries([...slots].map(([key, value]) => [key.slice(SLOTS.length), value])) }
  }

  /** Write a status in one transaction: its digest and threads, dropping `drop` threads and adding `extra` keys. */
  private async save({ slots, ...state }: DigestStatus, drop: string[] = [], extra: Record<string, unknown> = {}): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      for (const [key, value] of Object.entries(extra)) await txn.put(key, value)
      if (drop.length) await txn.delete(drop.map(key => SLOTS + key))
      for (const [key, value] of Object.entries(slots)) await txn.put(SLOTS + key, value)
      await txn.put('digest', state)
    })
  }

  /** Version 1 kept message ts/text in the digest. Move them to slot state once, keeping the original as `digest.v1`. */
  private async migrate(): Promise<void> {
    const stored = await this.ctx.storage.get<DigestState | LegacyDigestState>('digest')
    if (!stored || stored.version === 2) return
    await this.save(migrateDigest(stored), [], { 'digest.v1': stored })
  }

  async fetch(req: Request): Promise<Response> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise(resolve => { release = resolve })
    await previous
    try {
      await this.migrate()
      const path = new URL(req.url).pathname
      if (path === '/bootstrap' && req.method === 'POST') {
        const next = await req.json<DigestStatus>()
        if (next.version !== 2 || next.channel !== channelFor(this.env) || !Array.isArray(next.seen) || !next.weeks || !next.slots ||
          !Number.isFinite(next.since) || (next.periods !== undefined && (!next.periods || typeof next.periods !== 'object'))) {
          return new Response('invalid bootstrap', { status: 400 })
        }
        const state = bootstrapped(await this.status(), next)
        if (typeof state === 'string') return new Response(state, { status: 409 })
        await this.save(state)
        return new Response('bootstrapped\n')
      }
      if (path === '/status') return Response.json(await this.status() ?? null)
      const repost = path === '/repost' && req.method === 'POST'
      if (path !== '/run' && !repost) return new Response('not found', { status: 404 })
      const rules = { weekStartsOn: weekDay(Number(this.env.WEEK_STARTS_ON ?? 5)), timeZone: timeZone(this.env.TIME_ZONE) }
      let refile: { status: DigestStatus, drop: string[] } | undefined
      if (repost) {
        const { weeks } = await req.json<{ weeks: string[] }>()
        const before = await this.status()
        if (!before) return new Response('not bootstrapped', { status: 409 })
        try {
          const status = refileWeeks(before, weeks, rules)
          refile = { status, drop: Object.keys(before.slots).filter(key => !Object.hasOwn(status.slots, key)) }
        } catch (e) {
          return new Response((e as Error).message, { status: 400 })
        }
      }
      const channel = channelFor(this.env)
      if (!this.env.SLACK_TEAM_ID || await botTeamId(this.env.SLACK_BOT_TOKEN) !== this.env.SLACK_TEAM_ID ||
        (await sessionTeam(this.env)).teamId !== this.env.SLACK_TEAM_ID) {
        throw new Error('workspace identity mismatch; refusing to post')
      }
      const presentation = parsePresentation(JSON.parse(this.env.PRESENTATION ?? '{}'))
      const all = await listEmoji(this.env)
      // Keep observation history so later deletions don't erase the source data.
      await this.env.STATE.put(`snapshots/${new Date().toISOString().slice(0, 10)}`, JSON.stringify(all))
      if (refile) await this.save(refile.status, refile.drop)
      const result = await syncDigest(all, {
        get: () => this.ctx.storage.get<DigestState>('digest'),
        put: state => this.ctx.storage.put('digest', state),
      }, slackFor(this.env.SLACK_BOT_TOKEN, channel), durableObjectStore(this.ctx.storage, { prefix: SLOTS }), {
        presentation, ...rules, avatarUrl: id => avatarUrl(this.env, id),
        leaderboardTs: this.env.LEADERBOARD_CHANNEL === channel ? this.env.LEADERBOARD_TS : undefined,
      })
      // The run itself succeeded; a failure to mark the alert resolved is only logged.
      await noteRecovery(this.outages, slackFor(this.env.SLACK_BOT_TOKEN), result).catch(e => console.error('outage alert not resolved:', e))
      return new Response(`${result}\n`)
    } catch (error) {
      // The run's own error is what the caller needs; one from alerting about it is logged beside it.
      await noteFailure(this.outages, slackFor(this.env.SLACK_BOT_TOKEN), this.env.ADMIN_USER_ID, error as Error)
        .catch(e => console.error('outage alert failed:', e))
      throw error
    } finally {
      release()
    }
  }
}
