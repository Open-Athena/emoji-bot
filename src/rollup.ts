import {
  SlackApiError, msgHash, syncSlots, tagSlot, upsert,
  type Sender, type SlotClient, type SlotRecord, type SlotSpec, type SlotState, type SlotStore,
} from '@open-athena/thrds'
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

interface Reply { slot: string, text: string, username: string, userId?: string }

/**
 * A day's thread replies. Slack fixes a message's sender at post time, so a day already posted as one reply stays one
 * reply; `person-day` applies only to days not yet posted, keyed `<day>/<user id>`.
 */
function dayReplies(emoji: AdminEmoji[], day: string, posted: boolean, presentation: Presentation): Reply[] {
  if (posted || presentation.threadReplies !== 'person-day') return [{ slot: day, text: rollupBody(emoji, presentation), username: day }]
  const sorted = displayEmoji(emoji)
  return byUser(sorted).map(([id, list]) => {
    return { slot: `${day}/${id}`, userId: id, text: names(list, presentation), username: `${mapped(presentation.contributorNames, id) ?? list[0].user_display_name} · ${dayLabel(day)}` }
  })
}

/** A new reply's avatar: the contributor's badged photo, else their avatar emoji (Slack shows one). */
async function senderIcon(id: string, presentation: Presentation, avatarUrl?: (userId: string) => Promise<string | null>): Promise<Sender> {
  const url = await avatarUrl?.(id)
  if (url) return { iconUrl: url }
  const emoji = mapped(presentation.avatarEmoji, id)
  return emoji ? { iconEmoji: `:${emoji}:` } : {}
}

export interface WeekRecord {
  emoji: AdminEmoji[]
  /** Zone its day replies are split by, fixed at creation so a config change never regroups posted days. Absent: UTC. */
  timeZone?: string
}
export interface WeekRules { weekStartsOn?: number, timeZone?: string }
/**
 * The digest's own state (Durable Object key `digest`): what was added when. Which Slack message shows what is thrds
 * slot state, one record per thread (`week:<start>`, `leaderboard:<ts>`), stored beside it.
 */
export interface DigestState {
  version: 2
  channel: string
  since: number
  seen: string[]
  weeks: Record<string, WeekRecord>
  /** Messages of reposted weeks still to delete, replies before their parent. */
  deleting?: string[]
}
/** What `/status` returns and `/bootstrap` takes: the digest, plus every thread's slot state by thread key. */
export interface DigestStatus extends DigestState {
  slots: Record<string, SlotState>
}
export interface DigestStore {
  get(): Promise<DigestState | undefined>
  put(state: DigestState): Promise<void>
}

export const weekThread = (week: string) => `week:${week}`
export const leaderboardThread = (ts: string) => `leaderboard:${ts}`

/** The slot record of a message already posted with `text`, so the next sync skips it rather than editing it once. */
export const postedRecord = (thread: string, slot: string | null, ts: string, text: string): SlotRecord =>
  ({ ts, hash: msgHash(tagSlot(text, thread, slot)) })

interface LegacyMessage { ts: string, text: string }
/** Version 1, which kept each message's ts and last-sent text in its week, and a post intent in `pending`. */
export interface LegacyDigestState {
  version?: undefined
  channel: string
  since: number
  seen: string[]
  weeks: Record<string, WeekRecord & { op?: LegacyMessage, days: Record<string, LegacyMessage> }>
  leaderboard?: LegacyMessage
  pending?: { week: string, day?: string, text: string }
  deleting?: string[]
}

/**
 * Version 1 state as version 2. Messages keep their ts, and are recorded with the hash of the text they were sent with.
 * A legacy `pending` post can't be recovered (it carries no slot tag), so it stops the migration, as it stopped runs.
 */
export function migrateDigest(legacy: LegacyDigestState): DigestStatus {
  if (legacy.pending) throw new Error(`Unresolved Slack post for ${legacy.pending.week}/${legacy.pending.day ?? 'OP'}; inspect before retrying`)
  const { channel, since, seen, deleting } = legacy
  const status: DigestStatus = { version: 2, channel, since, seen, weeks: {}, ...(deleting?.length ? { deleting } : {}), slots: {} }
  for (const [key, { emoji, timeZone, op, days }] of Object.entries(legacy.weeks)) {
    status.weeks[key] = { emoji, ...(timeZone ? { timeZone } : {}) }
    const thread = weekThread(key)
    const replies = Object.entries(days).map(([day, m]) => [day, postedRecord(thread, day, m.ts, m.text)])
    if (op || replies.length) {
      status.slots[thread] = { channel, ...(op ? { parent: postedRecord(thread, null, op.ts, op.text) } : {}), slots: Object.fromEntries(replies) }
    }
  }
  const { leaderboard } = legacy
  if (leaderboard) {
    const thread = leaderboardThread(leaderboard.ts)
    status.slots[thread] = { channel, parent: postedRecord(thread, null, leaderboard.ts, leaderboard.text), slots: {} }
  }
  return status
}

function fileEmoji(state: DigestState, e: AdminEmoji, { weekStartsOn, timeZone = 'UTC' }: WeekRules): void {
  const week = state.weeks[weekKey(e.created, weekStartsOn, timeZone)] ??= { emoji: [], ...(timeZone === 'UTC' ? {} : { timeZone }) }
  if (!week.emoji.some(old => emojiKey(old) === emojiKey(e))) week.emoji.push(e)
}

/**
 * Re-file posted weeks' emoji under the current week rules. Slack fixes a message's sender ("Week of …") at post time,
 * so relabeling takes new messages: the old ones are queued in `deleting` and their threads dropped, and the next
 * `syncDigest` swaps them.
 */
export function refileWeeks(previous: DigestStatus, keys: string[], rules: WeekRules): DigestStatus {
  const status = structuredClone(previous)
  const weeks = [...new Set(keys)].sort().map(key => {
    if (!Object.hasOwn(status.weeks, key)) throw new Error(`no such week: ${key}`)
    const thread = status.slots[weekThread(key)]
    if (thread?.pending) throw new Error(`unresolved Slack post in week ${key}; let a run resolve it before reposting`)
    const week = status.weeks[key]
    delete status.weeks[key]
    delete status.slots[weekThread(key)]
    return { week, thread }
  })
  if (!weeks.length) throw new Error('no weeks to repost')
  const messages = ({ parent, slots }: SlotState) => [...Object.values(slots), ...(parent ? [parent] : [])].map(m => m.ts)
  status.deleting = [...status.deleting ?? [], ...weeks.flatMap(({ thread }) => thread ? messages(thread) : [])]
  for (const e of weeks.flatMap(w => w.week.emoji)) fileEmoji(status, e, rules)
  return status
}

/**
 * Why `next` may not overwrite `existing`, or undefined if it may. A `worker init` ("from now") state can be replaced
 * by a backfill bootstrap only while no week has been posted, and only if the backfill ends exactly where tracking began.
 */
export function bootstrapConflict(existing: DigestStatus | undefined, next: DigestStatus): string | undefined {
  if (!existing) return undefined
  if (Object.keys(existing.weeks).length || Object.keys(existing.slots).some(key => key.startsWith('week:'))) return 'already bootstrapped: weeks already posted'
  if (existing.channel !== next.channel) return 'already bootstrapped: different channel'
  if (existing.since !== next.since) return `already bootstrapped: since ${existing.since} != ${next.since}`
  return undefined
}

export interface DigestOptions extends WeekRules {
  leaderboardTs?: string
  presentation?: Presentation
  /** A contributor's badged photo, for their new `person-day` replies. */
  avatarUrl?: (userId: string) => Promise<string | null>
  /** Clock (ms) for slot recovery's time window. */
  now?: () => number
}

/**
 * Bring the channel up to date with `all`. The caller serializes runs: `threads` has no leases. Each week is one thrds
 * slot thread (OP + day replies): new messages are posted, changed ones edited, and a post interrupted mid-flight is
 * found by its slot tag and adopted, never sent twice. A message deleted by hand fails the run instead of being replaced.
 */
export async function syncDigest(
  all: AdminEmoji[], store: DigestStore, client: SlotClient, threads: SlotStore, options: DigestOptions = {},
): Promise<string> {
  const { leaderboardTs, presentation = {}, now } = options
  const state = await store.get()
  if (!state) throw new Error('Backfill must be bootstrapped before daily posting')
  while (state.deleting?.length) {
    try {
      await client.delete(state.deleting[0], { orphansOk: true })
    } catch (e) {
      if (!(e instanceof SlackApiError && e.code === 'message_not_found')) throw e
    }
    state.deleting.shift()
    if (!state.deleting.length) delete state.deleting
    await store.put(state)
  }
  // Edit-only: the pinned message was made by hand, so a deleted one fails the run rather than being replaced.
  const leaderboard = leaderboardTs
    ? await upsert(client, threads, leaderboardThread(leaderboardTs), pinnedLeaderboardPost(all, presentation), { ts: leaderboardTs, ...(now ? { now } : {}) })
    : undefined
  const seen = new Set(state.seen)
  const added = all.filter(e => !seen.has(emojiKey(e)) && e.created >= state.since)
  for (const e of added) fileEmoji(state, e, options)
  await store.put(state)

  // Every stored week, not just new ones: a later replacement or deletion changes how its emoji render.
  const current = new Map(all.map(e => [e.name, emojiKey(e)]))
  for (const [key, week] of Object.entries(state.weeks).sort()) {
    for (const e of week.emoji) {
      const live = current.get(e.name)
      if (live === emojiKey(e)) delete e.unavailable
      else e.unavailable = live ? 'replaced' : 'deleted'
    }
    const dayOf = (e: AdminEmoji) => localDate(e.created, week.timeZone)
    const shown = week.emoji.filter(e => e.created >= state.since)
    const days = [...new Set(shown.map(dayOf))].sort()
    await syncSlots(client, threads, {
      key: weekThread(key),
      // Rendered after crash recovery, so a day whose interrupted post was adopted counts as posted.
      render: async thread => {
        const slots: SlotSpec[] = []
        for (const day of days) {
          for (const { slot, text, username, userId } of dayReplies(shown.filter(e => dayOf(e) === day), day, !!thread.slots[day], presentation)) {
            const icon = userId && !thread.slots[slot] ? await senderIcon(userId, presentation, options.avatarUrl) : {}
            slots.push({ slot, msg: { text, username, ...icon } })
          }
        }
        return { parent: { text: rollupBody(week.emoji, presentation), username: weekSender(Date.parse(key) / 1000) }, slots }
      },
    }, { onGone: 'throw', ...(now ? { now } : {}) })
  }
  state.seen = [...new Set([...state.seen, ...all.map(emojiKey)])]
  await store.put(state)
  const result = added.length ? `posted ${added.length} new emoji in weekly threads` : 'no new emoji'
  return leaderboard?.action === 'EDIT' ? `updated leaderboard; ${result}` : result
}
