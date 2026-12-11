import { byUser, displayEmoji, names, pinnedLeaderboardPost, roster } from './formats'
import { AdminEmoji } from './types'
import { mapped, weekDay, type Presentation } from './presentation'

export const DAY = 86400
export const WEEK = 7 * DAY
export const isoDate = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10)
export function weekStart(ts: number, startsOn = 5): number {
  const anchor = ((weekDay(startsOn) - 4 + 7) % 7) * DAY
  return anchor + Math.floor((ts - anchor) / WEEK) * WEEK
}

/** Calendar date (`YYYY-MM-DD`) of `ts` in an IANA time zone. */
export function localDate(ts: number, timeZone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ts * 1000))
  const part = (type: string) => parts.find(p => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
/** First date of the week containing `ts`. Arithmetic is on calendar dates, so DST weeks need no special case. */
export const weekKey = (ts: number, startsOn = 5, timeZone = 'UTC') =>
  isoDate(weekStart(Date.parse(localDate(ts, timeZone)) / 1000, startsOn))
export const emojiKey = (e: AdminEmoji) => `${e.created}:${e.name}`
export const weekSender = (start: number) => `Week of ${new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', timeZone: 'UTC',
}).format(new Date(start * 1000))}`

export function rollupBody(emoji: AdminEmoji[], presentation: Presentation = {}): string {
  const sorted = displayEmoji(emoji)
  const aliases = sorted.filter(e => e.is_alias).length
  const suffix = aliases ? ` (${aliases} ${aliases === 1 ? 'alias' : 'aliases'})` : ''
  return `*${sorted.length} emoji added*${suffix}` + (sorted.length ? `\n\n${roster(sorted, false, presentation)}` : '')
}

const dayLabel = (day: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))

interface Reply { key: string, text: string, username: string, userId?: string }

/**
 * A day's thread replies. Slack fixes a message's sender at post time, so a day already posted as one reply stays one
 * reply; `person-day` applies only to days not yet posted, keyed `<day>/<user id>`.
 */
function dayReplies(emoji: AdminEmoji[], day: string, posted: boolean, presentation: Presentation): Reply[] {
  if (posted || presentation.threadReplies !== 'person-day') return [{ key: day, text: rollupBody(emoji, presentation), username: day }]
  const sorted = displayEmoji(emoji)
  return byUser(sorted).map(([id, list]) => {
    return { key: `${day}/${id}`, userId: id, text: names(list, presentation), username: `${mapped(presentation.contributorNames, id) ?? list[0].user_display_name} · ${dayLabel(day)}` }
  })
}

/** A post's avatar; Slack takes one, so `url` wins. */
export interface Icon { url?: string, emoji?: string }

async function senderIcon(id: string, presentation: Presentation, avatarUrl?: (userId: string) => Promise<string | null>): Promise<Icon | undefined> {
  const url = await avatarUrl?.(id)
  if (url) return { url }
  const emoji = mapped(presentation.avatarEmoji, id)
  return emoji ? { emoji: `:${emoji}:` } : undefined
}

export interface MessageRecord { ts: string, text: string }
export interface WeekRecord {
  emoji: AdminEmoji[]
  op?: MessageRecord
  days: Record<string, MessageRecord>
  /** Zone its day replies are split by, fixed at creation so a config change never regroups posted days. Absent: UTC. */
  timeZone?: string
}
export interface WeekRules { weekStartsOn?: number, timeZone?: string }
export interface DigestState {
  channel: string
  since: number
  seen: string[]
  weeks: Record<string, WeekRecord>
  leaderboard?: MessageRecord
  /** Saved before a new post. Ambiguous failures require inspection, never a blind repost. */
  pending?: { week: string, day?: string, text: string }
  /** Messages of reposted weeks still to delete, replies before their parent. */
  deleting?: string[]
}
export interface DigestStore {
  get(): Promise<DigestState | undefined>
  put(state: DigestState): Promise<void>
}
export interface DigestSlack {
  post(text: string, threadTs: string | undefined, username: string, icon?: Icon): Promise<string>
  edit(ts: string, text: string): Promise<void>
  /** Must succeed if the message is already gone: an interrupted deletion is retried. */
  remove(ts: string): Promise<void>
}

function fileEmoji(state: DigestState, e: AdminEmoji, { weekStartsOn, timeZone = 'UTC' }: WeekRules): void {
  const week = state.weeks[weekKey(e.created, weekStartsOn, timeZone)] ??= { emoji: [], days: {}, ...(timeZone === 'UTC' ? {} : { timeZone }) }
  if (!week.emoji.some(old => emojiKey(old) === emojiKey(e))) week.emoji.push(e)
}

/**
 * Re-file posted weeks' emoji under the current week rules. Slack fixes a message's sender ("Week of …") at post time,
 * so relabeling takes new messages: the old ones are queued in `deleting`, and the next `syncDigest` swaps them.
 */
export function refileWeeks(previous: DigestState, keys: string[], rules: WeekRules): DigestState {
  if (previous.pending) throw new Error('unresolved Slack post; inspect before reposting')
  const state = structuredClone(previous)
  const weeks = [...new Set(keys)].sort().map(key => {
    if (!Object.hasOwn(state.weeks, key)) throw new Error(`no such week: ${key}`)
    const week = state.weeks[key]
    delete state.weeks[key]
    return week
  })
  if (!weeks.length) throw new Error('no weeks to repost')
  state.deleting = [...state.deleting ?? [], ...weeks.flatMap(w => [...Object.values(w.days), ...(w.op ? [w.op] : [])].map(m => m.ts))]
  for (const e of weeks.flatMap(w => w.emoji)) fileEmoji(state, e, rules)
  return state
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
  options: { leaderboardTs?: string, presentation?: Presentation, avatarUrl?: (userId: string) => Promise<string | null> } & WeekRules = {},
): Promise<string> {
  const { leaderboardTs, presentation = {} } = options
  const state = await store.get()
  if (!state) throw new Error('Backfill must be bootstrapped before daily posting')
  if (state.pending) throw new Error(`Unresolved Slack post for ${state.pending.week}/${state.pending.day ?? 'OP'}; inspect before retrying`)
  while (state.deleting?.length) {
    await slack.remove(state.deleting[0])
    state.deleting.shift()
    if (!state.deleting.length) delete state.deleting
    await store.put(state)
  }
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
  for (const e of added) fileEmoji(state, e, options)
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
    const dayOf = (e: AdminEmoji) => localDate(e.created, week.timeZone)
    const days = [...new Set(week.emoji.filter(e => e.created >= state.since).map(dayOf))].sort()
    for (const day of days) {
      const emoji = week.emoji.filter(e => dayOf(e) === day && e.created >= state.since)
      for (const reply of dayReplies(emoji, day, !!week.days[day], presentation)) {
        const have = week.days[reply.key]
        if (!have) {
          const icon = reply.userId ? await senderIcon(reply.userId, presentation, options.avatarUrl) : undefined
          state.pending = { week: key, day: reply.key, text: reply.text }
          await store.put(state)
          const ts = await slack.post(reply.text, week.op.ts, reply.username, icon)
          week.days[reply.key] = { ts, text: reply.text }
          delete state.pending
          await store.put(state)
        } else if (have.text !== reply.text) {
          await slack.edit(have.ts, reply.text)
          have.text = reply.text
          await store.put(state)
        }
      }
    }
  }
  state.seen = [...new Set([...state.seen, ...all.map(emojiKey)])]
  await store.put(state)
  const result = added.length ? `posted ${added.length} new emoji in weekly threads` : 'no new emoji'
  return leaderboardUpdated ? `updated leaderboard; ${result}` : result
}
