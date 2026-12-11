/** Post rendering, shared by the worker and the `digest` CLI. */
import { AdminEmoji } from './types'
import { mapped, type Presentation } from './presentation'

/** Slack resolves shortcodes to today's image; keep history out of the visual roster. */
export function displayEmoji(es: AdminEmoji[]): AdminEmoji[] {
  const latest = new Map<string, AdminEmoji>()
  for (const e of es) {
    if (e.unavailable === 'deleted') continue
    const previous = latest.get(e.name)
    if (!previous || e.created >= previous.created) latest.set(e.name, e)
  }
  return [...latest.values()].sort((a, b) => a.created - b.created || a.name.localeCompare(b.name))
}

export const names = (es: AdminEmoji[], presentation: Presentation = {}) =>
  displayEmoji(es).map(e => `:${mapped(presentation.avatarAliases, e.name) ?? e.name}:`).join(' ')

/** Contributors, most emoji first. */
export function byUser(es: AdminEmoji[]): [string, AdminEmoji[]][] {
  const m = new Map<string, AdminEmoji[]>()
  for (const e of es) m.set(e.user_id, [...(m.get(e.user_id) ?? []), e])
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
}

/** Plain display names avoid explicit mentions; personal keyword alerts may still match. */
export const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const who = (id: string, displayName: string, mentions: boolean, presentation: Presentation = {}) =>
  mentions ? `<@${id}>` : escapeText(mapped(presentation.contributorNames, id) ?? displayName)

export const roster = (es: AdminEmoji[], mentions: boolean, presentation: Presentation = {}) =>
  byUser(es)
    .map(([id, list]) => `${mapped(presentation.avatarEmoji, id) ? `:${mapped(presentation.avatarEmoji, id)}:` : '•'} ${who(id, list[0].user_display_name, mentions, presentation)} — ${names(list, presentation)}`)
    .join('\n')

/**
 * How this trailing window ranks among all prior windows of the same length.
 * Buckets step backwards from `until`, so the current window is bucket 0 (exact).
 */
export function windowRank(
  all: AdminEmoji[],
  until: number,
  days: number,
): { rank: number, windows: number } {
  const oldest = Math.min(...all.map(e => e.created))
  const span = days * 86400
  const counts: number[] = []
  for (let end = until; end > oldest; end -= span) {
    counts.push(all.filter(e => e.created > end - span && e.created <= end).length)
  }
  const current = counts[0] ?? 0
  return { rank: counts.filter(c => c > current).length + 1, windows: counts.length }
}

/** Daily: what landed since the last run, grouped by who added it. */
export function dailyPost(added: AdminEmoji[], mentions = false, presentation: Presentation = {}): string {
  return `*${added.length} new emoji*\n${roster(added, mentions, presentation)}`
}

/** Weekly rollup: same grouping, plus where the week ranks and the running total. */
export function weeklyPost(all: AdminEmoji[], until: number, days = 7, mentions = false, presentation: Presentation = {}): string {
  all = all.filter(e => e.created <= until)
  const window = all.filter(e => e.created > until - days * 86400 && e.created <= until)
  if (!window.length) return `*No new emoji this week.* ${all.length} total.`
  const { rank, windows } = windowRank(all, until, days)
  const aliases = window.filter(e => e.is_alias).length
  const parts = [
    `${ordinal(rank)}-busiest of ${windows}`,
    aliases ? `${aliases} alias${aliases === 1 ? '' : 'es'}` : null,
    `${all.length} total`,
  ].filter(Boolean)
  return `*${window.length} new emoji* this week (${parts.join('; ')})\n${roster(window, mentions, presentation)}`
}

/** All-time leaderboard, for periodic rotation into the channel. */
export function leaderboardPost(all: AdminEmoji[], options: {
  top?: number, mentions?: boolean, avatars?: boolean, numbered?: boolean, presentation?: Presentation,
} = {}): string {
  const { top = 10, mentions = false, avatars = false, numbered = true, presentation = {} } = options
  const lines = byUser(all)
    .slice(0, top)
    .map(([id, es], i) => `${numbered ? `${i + 1}. ` : ''}${avatars && mapped(presentation.avatarEmoji, id) ? `:${mapped(presentation.avatarEmoji, id)}: ` : ''}${who(id, es[0].user_display_name, mentions, presentation)} — ${es.length}`)
  const contributors = byUser(all).length
  return (
    `*${all.length} custom emoji* all-time, from ${contributors === 1 ? '1 person' : `${contributors} people`}\n` +
    lines.join('\n')
  )
}

export const pinnedLeaderboardPost = (all: AdminEmoji[], presentation: Presentation = {}) =>
  `${leaderboardPost(all, { avatars: true, numbered: false, presentation }).trimEnd()}\n\nCounts include aliases and currently existing emoji.`

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  return `${n}${suffix}`
}
