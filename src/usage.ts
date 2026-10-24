/** Usage reporting over collected rows (see `collector.ts`). Views filter; collection never does. */
import type { AdminEmoji } from './types'

export interface UsageFilters {
  includeChannels?: string[]
  excludeChannels?: string[]
  includeUsers?: string[]
  excludeUsers?: string[]
  includeAuthors?: string[]
  excludeAuthors?: string[]
  /** Canonical emoji names (aliases fold into their target before matching). */
  includeEmoji?: string[]
  excludeEmoji?: string[]
  /** Drop bot actors: bot reactors (by `bots`), and inline use in bot-authored messages. */
  hideBots?: boolean
}

/** Context a report needs beyond rows: the emoji catalog, and which user IDs are bots. */
export interface UsageContext { catalog: Record<string, string>, bots?: Set<string> }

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

interface Counted { canonical: string, asset: string, channel: string, ts: string, reactions: number, inline: number, actors: string[], inlineActor?: string }

/** Resolve identities and apply filters. Actor filters mean reactors for reactions and authors for inline use. */
function counted(rows: UsageRows, { catalog, bots = new Set() }: UsageContext, f: UsageFilters) {
  const actorFiltered = !!f.includeUsers?.length || !!f.excludeUsers?.length
  const emojiAllowed = (name: string) => allowed(name, f.includeEmoji, f.excludeEmoji)
  const out: Counted[] = []
  let unattributedReactions = 0
  for (const r of rows.reactions) {
    const id = customIdentity(r.name, catalog)
    if (!id || !emojiAllowed(id.canonical) || !targetAllowed(r, f)) continue
    const humans = f.hideBots ? r.users.filter(u => !bots.has(u)) : r.users
    const actors = humans.filter(u => allowed(u, f.includeUsers, f.excludeUsers))
    unattributedReactions += r.count - r.users.length
    const n = actorFiltered ? actors.length : r.count - (r.users.length - humans.length)
    if (n) out.push({ ...id, channel: r.channel, ts: r.ts, reactions: n, inline: 0, actors })
  }
  for (const r of rows.inline) {
    const id = customIdentity(r.name, catalog)
    const actor = actorOf(r)
    if (!id || !emojiAllowed(id.canonical) || !targetAllowed(r, f)) continue
    if (f.hideBots && (r.botId || (actor && bots.has(actor)))) continue
    if (actorFiltered && !(actor && allowed(actor, f.includeUsers, f.excludeUsers))) continue
    out.push({ ...id, channel: r.channel, ts: r.ts, reactions: 0, inline: r.count, actors: actor ? [actor] : [], inlineActor: actor })
  }
  return { out, actorFiltered, unattributedReactions }
}

/** Per-key reaction/inline totals, largest first. */
function tally(entries: Iterable<[string, number, number]>, limit: number) {
  const m = new Map<string, { id: string, reactions: number, inline: number }>()
  for (const [id, reactions, inline] of entries) {
    const t = m.get(id) ?? { id, reactions: 0, inline: 0 }
    t.reactions += reactions
    t.inline += inline
    m.set(id, t)
  }
  return [...m.values()].sort((a, b) => b.reactions + b.inline - (a.reactions + a.inline) || a.id.localeCompare(b.id)).slice(0, limit)
}

/** `[clicks, messages]` pairs, ascending: how many messages carried the emoji with each reaction count. */
function clickHistogram(counts: Iterable<number>): [number, number][] {
  const m = new Map<number, number>()
  for (const n of counts) m.set(n, (m.get(n) ?? 0) + 1)
  return [...m].sort(([a], [b]) => a - b)
}

export function usageReport(rows: UsageRows, ctx: UsageContext, filters: UsageFilters = {}, limit = 100) {
  const { out, actorFiltered, unattributedReactions } = counted(rows, ctx, filters)
  const totals = new Map<string, { emoji: string, asset: string, reactions: number, inline: number, actors: Set<string>, messages: Set<string>, perMessage: Map<string, number> }>()
  const dates = new Map<string, { reactions: number, inline: number }>()
  for (const c of out) {
    const date = new Date(Number(c.ts) * 1000).toISOString().slice(0, 10)
    const d = dates.get(date) ?? { reactions: 0, inline: 0 }
    d.reactions += c.reactions
    d.inline += c.inline
    dates.set(date, d)
    const key = JSON.stringify([c.canonical, c.asset])
    const t = totals.get(key) ?? { emoji: c.canonical, asset: c.asset, reactions: 0, inline: 0, actors: new Set<string>(), messages: new Set<string>(), perMessage: new Map<string, number>() }
    t.reactions += c.reactions
    t.inline += c.inline
    for (const a of c.actors) t.actors.add(a)
    const msg = `${c.channel}:${c.ts}`
    t.messages.add(msg)
    if (c.reactions) t.perMessage.set(msg, (t.perMessage.get(msg) ?? 0) + c.reactions)
    totals.set(key, t)
  }
  return {
    metric: actorFiltered ? 'known-actor reactions present' : 'reactions present',
    timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: actorFiltered ? 'Unknown actors are excluded; filtered totals can be lower bounds.' : 'Reaction counts may exceed the known actor list.',
    unattributedReactions,
    byMessageDate: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
    leaderboard: [...totals.values()].map(t => ({ emoji: t.emoji, asset: t.asset, reactions: t.reactions, inline: t.inline,
      knownActors: t.actors.size, messages: t.messages.size, clicks: clickHistogram(t.perMessage.values()) }))
      .sort((a, b) => b.reactions + b.inline - (a.reactions + a.inline) || a.emoji.localeCompare(b.emoji) || a.asset.localeCompare(b.asset)),
    /** Known actors: each counts once per reaction they're listed on, plus their inline uses. */
    people: tally(out.flatMap(c => c.inlineActor ? [[c.inlineActor, 0, c.inline] as [string, number, number]]
      : c.actors.map(a => [a, 1, 0] as [string, number, number])), limit),
    channels: tally(out.map(c => [c.channel, c.reactions, c.inline]), limit),
  }
}

export type UsageReport = ReturnType<typeof usageReport>

/** Messages where `emoji` (canonical) was used, newest first. */
export function usageMessages(rows: UsageRows, ctx: UsageContext, filters: UsageFilters, emoji: string, limit = 200) {
  const byMessage = new Map<string, { channel: string, ts: string, reactions: number, inline: number }>()
  for (const c of counted(rows, ctx, filters).out) {
    if (c.canonical !== emoji) continue
    const key = `${c.channel}:${c.ts}`
    const m = byMessage.get(key) ?? { channel: c.channel, ts: c.ts, reactions: 0, inline: 0 }
    m.reactions += c.reactions
    m.inline += c.inline
    byMessage.set(key, m)
  }
  return [...byMessage.values()].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit)
}

/**
 * Filters from URL params. Each dimension is one param of space-separated (`+` in URLs) tokens: a bare token includes,
 * `-token` excludes (the `tagFilterParam` encoding used by the site's URL state). Bots are hidden unless `bots` is present.
 */
export const FILTER_KEYS = { ch: 'Channels', who: 'People', by: 'Message authors', em: 'Emoji' } as const

export function parseFilters(params: URLSearchParams): UsageFilters {
  const split = (key: keyof typeof FILTER_KEYS) => {
    const tokens = (params.get(key) ?? '').split(/[\s,]+/).filter(t => t && !t.startsWith('~'))
    return { include: tokens.filter(t => !t.startsWith('-')), exclude: tokens.filter(t => t.startsWith('-')).map(t => t.slice(1)) }
  }
  const [ch, who, by, em] = (['ch', 'who', 'by', 'em'] as const).map(split)
  return { includeChannels: ch.include, excludeChannels: ch.exclude, includeUsers: who.include, excludeUsers: who.exclude,
    includeAuthors: by.include, excludeAuthors: by.exclude, includeEmoji: em.include, excludeEmoji: em.exclude, hideBots: !params.has('bots') }
}
