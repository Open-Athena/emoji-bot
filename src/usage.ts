/** Normalized reaction snapshots. No message bodies or credentials belong here. */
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

export interface ReactionSnapshot {
  channel: string
  messageTs: string
  author: string
  authorBotId?: string
  name: string
  canonical: string
  asset: string
  count: number
  users: string[]
  firstObservedAt: string
  observedAt: string
  provenance: 'historical_snapshot'
}

export interface UsageArchive {
  version: 1
  teamId: string
  catalog: Record<string, string>
  reactions: ReactionSnapshot[]
  coverage: { channel: string, oldest: string, latest: string, observedAt: string,
    threads: 'not-imported', note: string }[]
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

export interface UsageMessage {
  ts: string
  user?: string
  bot_id?: string
  subtype?: string
  reactions?: { name: string, count: number, users?: string[] }[]
}

export function validateUsageChannel(info: {
  is_channel?: boolean, is_private?: boolean, is_member?: boolean, is_shared?: boolean, is_ext_shared?: boolean,
} | undefined): void {
  if (!info?.is_channel || info.is_private !== false || info.is_member !== true || info.is_shared !== false || info.is_ext_shared !== false) {
    throw new Error('channel must be a joined, non-shared public channel')
  }
}

/** Replace the current snapshot; a re-scan never increments the same reactions. */
export function observeMessage(
  archive: UsageArchive,
  channel: string,
  message: UsageMessage,
  observedAt: string,
) {
  if (!/^\d+\.\d+$/.test(message.ts)) throw new Error('invalid message timestamp')
  const previous = archive.reactions.filter(r => r.channel === channel && r.messageTs === message.ts)
  archive.reactions = archive.reactions.filter(r => r.channel !== channel || r.messageTs !== message.ts)
  // Identity-less messages cannot be attributed. View exclusions never affect ingestion.
  const author = message.user ?? (message.bot_id ? `bot:${message.bot_id}` : undefined)
  if (!author) return
  for (const reaction of message.reactions ?? []) {
    const identity = customIdentity(reaction.name, archive.catalog)
    if (!identity) continue
    const users = [...new Set(reaction.users ?? [])].sort()
    if (!Number.isSafeInteger(reaction.count) || reaction.count < users.length || reaction.count < 0) {
      throw new Error('invalid reaction count')
    }
    const old = previous.find(r => r.name === reaction.name && r.asset === identity.asset)
    archive.reactions.push({ channel, messageTs: message.ts, author, authorBotId: message.bot_id,
      name: reaction.name, ...identity, count: reaction.count, users,
      firstObservedAt: old?.firstObservedAt ?? observedAt, observedAt, provenance: 'historical_snapshot' })
  }
}

/** User filters refer to the reacting actor, not the target message author. */
export function usageReport(archive: UsageArchive, filters: UsageFilters = {}) {
  const rows = archive.reactions.filter(r => {
    const authors = [r.author, ...(r.authorBotId ? [`bot:${r.authorBotId}`] : [])]
    return allowed(r.channel, filters.includeChannels, filters.excludeChannels) &&
      (!filters.includeAuthors?.length || authors.some(id => filters.includeAuthors!.includes(id))) &&
      !authors.some(id => filters.excludeAuthors?.includes(id))
  })
  const excludedUsers = filters.excludeUsers ?? []
  const actorFiltered = !!filters.includeUsers?.length || !!excludedUsers.length
  const totals = new Map<string, { emoji: string, asset: string, reactions: number, knownActors: Set<string>, messages: Set<string> }>()
  const dates = new Map<string, number>()
  let unattributedReactions = 0
  const messages = []
  for (const row of rows) {
    const actors = row.users.filter(id => allowed(id, filters.includeUsers, excludedUsers))
    const unknown = row.count - row.users.length
    unattributedReactions += unknown
    const count = actorFiltered ? actors.length : row.count
    const date = new Date(Number(row.messageTs) * 1000).toISOString().slice(0, 10)
    if (count) dates.set(date, (dates.get(date) ?? 0) + count)
    const key = JSON.stringify([row.canonical, row.asset])
    const total = totals.get(key) ?? { emoji: row.canonical, asset: row.asset, reactions: 0, knownActors: new Set<string>(), messages: new Set<string>() }
    total.reactions += count
    for (const id of actors) total.knownActors.add(id)
    if (count) total.messages.add(`${row.channel}:${row.messageTs}`)
    totals.set(key, total)
    if (count) messages.push({ ...row, count, users: actors })
  }
  return {
    metric: actorFiltered ? 'known-actor reactions present' : 'reactions present',
    timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: actorFiltered ? 'Unknown actors are excluded; filtered totals can be lower bounds.' : 'Counts may exceed the returned actor list.',
    unattributedReactions,
    byMessageDate: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, reactions]) => ({ date, reactions })),
    leaderboard: [...totals.values()].filter(r => r.reactions).map(r => ({ emoji: r.emoji, asset: r.asset,
      reactions: r.reactions, knownActors: r.knownActors.size, messages: r.messages.size }))
      .sort((a, b) => b.reactions - a.reactions || a.emoji.localeCompare(b.emoji) || a.asset.localeCompare(b.asset)),
    messages: messages.sort((a, b) => a.channel.localeCompare(b.channel) || a.messageTs.localeCompare(b.messageTs) || a.name.localeCompare(b.name)),
    coverage: archive.coverage,
  }
}
