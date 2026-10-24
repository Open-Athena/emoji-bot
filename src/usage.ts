/** Usage reporting over collected rows (see `collector.ts`). Views filter; collection never does. */
import type { AdminEmoji } from './types'

export interface UsageFilters {
  includeChannels?: string[]
  excludeChannels?: string[]
  includeUsers?: string[]
  excludeUsers?: string[]
  includeAuthors?: string[]
  excludeAuthors?: string[]
}

export function allowed(id: string, include: string[] = [], exclude: string[] = []): boolean {
  return (!include.length || include.includes(id)) && !exclude.includes(id)
}

/** name → image URL, or `alias:<target>`; replaced/deleted entries are not current identities. */
export function catalogIndex(emoji: AdminEmoji[]): Record<string, string> {
  return Object.fromEntries(emoji.filter(e => !e.unavailable).map(e => [e.name, e.is_alias ? `alias:${e.alias_for}` : e.url]))
}

/** A missing/cyclic alias or alias to Unicode is not a custom-image identity. */
export function customIdentity(name: string, catalog: Record<string, string>): { canonical: string, asset: string } | undefined {
  const seen = new Set<string>()
  while (Object.hasOwn(catalog, name)) {
    if (seen.has(name)) return undefined
    seen.add(name)
    const value = catalog[name]
    if (value.startsWith('alias:')) name = value.slice(6)
    else return /^https:\/\//.test(value) ? { canonical: name, asset: value } : undefined
  }
}

interface Target { channel: string, ts: string, name: string, count: number, author: string | null, botId: string | null }
/** A reaction present on a message (`users` may be shorter than `count`: Slack truncates actor lists). */
export interface ReactionRow extends Target { users: string[] }
/** Occurrences of an emoji typed in a message; the actor is the message author. */
export type InlineRow = Target

export interface UsageRows { reactions: ReactionRow[], inline: InlineRow[] }

const authorIds = (r: Target) => [...(r.author ? [r.author] : []), ...(r.botId ? [`bot:${r.botId}`] : [])]
const actorOf = (r: Target) => r.author ?? (r.botId ? `bot:${r.botId}` : undefined)

/** Channel and target-author filters; shared by reactions and inline rows. */
function targetAllowed(r: Target, f: UsageFilters): boolean {
  const authors = authorIds(r)
  return allowed(r.channel, f.includeChannels, f.excludeChannels) &&
    (!f.includeAuthors?.length || authors.some(id => f.includeAuthors!.includes(id))) &&
    !authors.some(id => f.excludeAuthors?.includes(id))
}

interface Counted { canonical: string, asset: string, channel: string, ts: string, reactions: number, inline: number, actors: string[] }

/** Resolve identities and apply filters. Actor filters mean reactors for reactions and authors for inline use. */
function counted(rows: UsageRows, catalog: Record<string, string>, f: UsageFilters) {
  const actorFiltered = !!f.includeUsers?.length || !!f.excludeUsers?.length
  const out: Counted[] = []
  let unattributedReactions = 0
  for (const r of rows.reactions) {
    const id = customIdentity(r.name, catalog)
    if (!id || !targetAllowed(r, f)) continue
    const actors = r.users.filter(u => allowed(u, f.includeUsers, f.excludeUsers))
    unattributedReactions += r.count - r.users.length
    const n = actorFiltered ? actors.length : r.count
    if (n) out.push({ ...id, channel: r.channel, ts: r.ts, reactions: n, inline: 0, actors })
  }
  for (const r of rows.inline) {
    const id = customIdentity(r.name, catalog)
    const actor = actorOf(r)
    if (!id || !targetAllowed(r, f) || (actorFiltered && !(actor && allowed(actor, f.includeUsers, f.excludeUsers)))) continue
    out.push({ ...id, channel: r.channel, ts: r.ts, reactions: 0, inline: r.count, actors: actor ? [actor] : [] })
  }
  return { out, actorFiltered, unattributedReactions }
}

export function usageReport(rows: UsageRows, catalog: Record<string, string>, filters: UsageFilters = {}) {
  const { out, actorFiltered, unattributedReactions } = counted(rows, catalog, filters)
  const totals = new Map<string, { emoji: string, asset: string, reactions: number, inline: number, actors: Set<string>, messages: Set<string> }>()
  const dates = new Map<string, { reactions: number, inline: number }>()
  for (const c of out) {
    const date = new Date(Number(c.ts) * 1000).toISOString().slice(0, 10)
    const d = dates.get(date) ?? { reactions: 0, inline: 0 }
    d.reactions += c.reactions
    d.inline += c.inline
    dates.set(date, d)
    const key = JSON.stringify([c.canonical, c.asset])
    const t = totals.get(key) ?? { emoji: c.canonical, asset: c.asset, reactions: 0, inline: 0, actors: new Set<string>(), messages: new Set<string>() }
    t.reactions += c.reactions
    t.inline += c.inline
    for (const a of c.actors) t.actors.add(a)
    t.messages.add(`${c.channel}:${c.ts}`)
    totals.set(key, t)
  }
  return {
    metric: actorFiltered ? 'known-actor reactions present' : 'reactions present',
    timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: actorFiltered ? 'Unknown actors are excluded; filtered totals can be lower bounds.' : 'Reaction counts may exceed the known actor list.',
    unattributedReactions,
    byMessageDate: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
    leaderboard: [...totals.values()].map(t => ({ emoji: t.emoji, asset: t.asset, reactions: t.reactions, inline: t.inline,
      knownActors: t.actors.size, messages: t.messages.size }))
      .sort((a, b) => b.reactions + b.inline - (a.reactions + a.inline) || a.emoji.localeCompare(b.emoji) || a.asset.localeCompare(b.asset)),
  }
}

export type UsageReport = ReturnType<typeof usageReport>

/** Messages where `emoji` (canonical) was used, newest first. */
export function usageMessages(rows: UsageRows, catalog: Record<string, string>, filters: UsageFilters, emoji: string, limit = 200) {
  const byMessage = new Map<string, { channel: string, ts: string, reactions: number, inline: number }>()
  for (const c of counted(rows, catalog, filters).out) {
    if (c.canonical !== emoji) continue
    const key = `${c.channel}:${c.ts}`
    const m = byMessage.get(key) ?? { channel: c.channel, ts: c.ts, reactions: 0, inline: 0 }
    m.reactions += c.reactions
    m.inline += c.inline
    byMessage.set(key, m)
  }
  return [...byMessage.values()].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit)
}

export function parseFilters(params: URLSearchParams): UsageFilters {
  const list = (key: string) => (params.get(key) ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return { includeChannels: list('channels'), excludeChannels: list('excludeChannels'), includeUsers: list('users'),
    excludeUsers: list('excludeUsers'), includeAuthors: list('authors'), excludeAuthors: list('excludeAuthors') }
}
