import { pinnedLeaderboardPost, roster } from './formats'
import { AdminEmoji } from './types'
import { weekDay, type Presentation } from './presentation'

export const DAY = 86400
export const WEEK = 7 * DAY
export const isoDate = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10)
export function weekStart(ts: number, startsOn = 5): number {
  const anchor = ((weekDay(startsOn) - 4 + 7) % 7) * DAY
  return anchor + Math.floor((ts - anchor) / WEEK) * WEEK
}
export const emojiKey = (e: AdminEmoji) => `${e.created}:${e.name}`
export const weekSender = (start: number) => `Week of ${new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', timeZone: 'UTC',
}).format(new Date(start * 1000))}`

export function rollupBody(emoji: AdminEmoji[], presentation: Presentation = {}): string {
  const sorted = [...emoji].sort((a, b) => a.created - b.created || a.name.localeCompare(b.name))
  const aliases = sorted.filter(e => e.is_alias).length
  const suffix = aliases ? ` (${aliases} ${aliases === 1 ? 'alias' : 'aliases'})` : ''
  return `*${sorted.length} emoji added*${suffix}` + (sorted.length ? `\n\n${roster(sorted, false, presentation)}` : '')
}

export interface MessageRecord { ts: string, text: string }
export interface WeekRecord {
  emoji: AdminEmoji[]
  op?: MessageRecord
  days: Record<string, MessageRecord>
}
export interface DigestState {
  channel: string
  since: number
  seen: string[]
  weeks: Record<string, WeekRecord>
  leaderboard?: MessageRecord
  /** Saved before a new post. Ambiguous failures require inspection, never a blind repost. */
  pending?: { week: string, day?: string, text: string }
}
export interface DigestStore {
  get(): Promise<DigestState | undefined>
  put(state: DigestState): Promise<void>
}
export interface DigestSlack {
  post(text: string, threadTs: string | undefined, username: string): Promise<string>
  edit(ts: string, text: string): Promise<void>
}

/**
 * Why `next` may not overwrite `existing`, or undefined if it may. A `worker init` ("from now") state can be replaced
 * by a backfill bootstrap only while nothing has been posted, and only if the backfill ends exactly where tracking began.
 */
export function bootstrapConflict(existing: DigestState | undefined, next: DigestState): string | undefined {
  if (!existing) return undefined
  if (Object.keys(existing.weeks).length) return 'already bootstrapped: weeks already posted'
  if (existing.pending) return 'already bootstrapped: a post is pending'
  if (existing.leaderboard) return 'already bootstrapped: leaderboard already posted'
  if (existing.channel !== next.channel) return 'already bootstrapped: different channel'
  if (existing.since !== next.since) return `already bootstrapped: since ${existing.since} != ${next.since}`
  return undefined
}

/** Caller serializes runs; persist every successful write before the next side effect. */
export async function syncDigest(
  all: AdminEmoji[], store: DigestStore, slack: DigestSlack,
  options: { leaderboardTs?: string, presentation?: Presentation, weekStartsOn?: number } = {},
): Promise<string> {
  const { leaderboardTs, presentation = {}, weekStartsOn = 5 } = options
  const state = await store.get()
  if (!state) throw new Error('Backfill must be bootstrapped before daily posting')
  if (state.pending) throw new Error(`Unresolved Slack post for ${state.pending.week}/${state.pending.day ?? 'OP'}; inspect before retrying`)
  let leaderboardUpdated = false
  if (leaderboardTs) {
    const text = pinnedLeaderboardPost(all, presentation)
    if (state.leaderboard?.ts !== leaderboardTs || state.leaderboard.text !== text) {
      await slack.edit(leaderboardTs, text)
      state.leaderboard = { ts: leaderboardTs, text }
      await store.put(state)
      leaderboardUpdated = true
    }
  }
  const seen = new Set(state.seen)
  const added = all.filter(e => !seen.has(emojiKey(e)) && e.created >= state.since)
  for (const e of added) {
    const key = isoDate(weekStart(e.created, weekStartsOn))
    const week = state.weeks[key] ??= { emoji: [], days: {} }
    if (!week.emoji.some(old => emojiKey(old) === emojiKey(e))) week.emoji.push(e)
  }
  await store.put(state)

  // Reconcile all stored weeks too: an earlier run may have failed during an edit.
  const current = new Map(all.map(e => [e.name, emojiKey(e)]))
  for (const [key, week] of Object.entries(state.weeks).sort()) {
    for (const e of week.emoji) {
      const live = current.get(e.name)
      if (live === emojiKey(e)) delete e.unavailable
      else e.unavailable = live ? 'replaced' : 'deleted'
    }
    const body = rollupBody(week.emoji, presentation)
    if (!week.op) {
      state.pending = { week: key, text: body }
      await store.put(state)
      const ts = await slack.post(body, undefined, weekSender(Date.parse(key) / 1000))
      week.op = { ts, text: body }
      delete state.pending
      await store.put(state)
    } else if (week.op.text !== body) {
      await slack.edit(week.op.ts, body)
      week.op.text = body
      await store.put(state)
    }
    const days = [...new Set(week.emoji.filter(e => e.created >= state.since).map(e => isoDate(e.created)))].sort()
    for (const day of days) {
      const text = rollupBody(week.emoji.filter(e => isoDate(e.created) === day && e.created >= state.since), presentation)
      const have = week.days[day]
      if (!have) {
        state.pending = { week: key, day, text }
        await store.put(state)
        const ts = await slack.post(text, week.op.ts, day)
        week.days[day] = { ts, text }
        delete state.pending
        await store.put(state)
      } else if (have.text !== text) {
        await slack.edit(have.ts, text)
        have.text = text
        await store.put(state)
      }
    }
  }
  state.seen = [...new Set([...state.seen, ...all.map(emojiKey)])]
  await store.put(state)
  const result = added.length ? `posted ${added.length} new emoji in weekly threads` : 'no new emoji'
  return leaderboardUpdated ? `updated leaderboard; ${result}` : result
}
