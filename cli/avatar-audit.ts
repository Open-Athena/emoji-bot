import { createHash } from 'node:crypto'
import type { AdminEmoji, SlackUser } from '../src/types'

const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '')
export function candidateNames(user: SlackUser, override?: string | null): string[] {
  return [...new Set([
    override ?? '', user.profile.display_name, user.profile.real_name,
    user.profile.real_name.trim().split(/\s+/)[0],
  ].map(normalize).filter(Boolean))]
}

export function resolveEmoji(emoji: AdminEmoji, inventory: Map<string, AdminEmoji>): AdminEmoji | undefined {
  const seen = new Set<string>()
  while (emoji.is_alias) {
    if (seen.has(emoji.name)) return undefined
    seen.add(emoji.name)
    const target = inventory.get(emoji.alias_for.replace(/^alias:/, ''))
    if (!target) return undefined
    emoji = target
  }
  return emoji
}

export async function auditAvatars(
  users: SlackUser[],
  emoji: AdminEmoji[],
  overrides: Record<string, string | null>,
  filters: string[] = [],
  fetchAsset: typeof fetch = fetch,
) {
  const inventory = new Map(emoji.map(e => [e.name, e]))
  const cache = new Map<string, Promise<{ sha256?: string, error?: string }>>()
  function asset(url: string) {
    if (!cache.has(url)) cache.set(url, (async () => {
      try {
        const res = await fetchAsset(url)
        if (!res.ok) return { error: `HTTP ${res.status}` }
        const bytes = await res.arrayBuffer()
        return { sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex') }
      } catch {
        return { error: 'asset fetch failed' }
      }
    })())
    return cache.get(url)!
  }
  const rows: {
    id: string, name: string, displayName: string, avatarUrl: string | null,
    avatar: { sha256?: string, error?: string } | null,
    override: string | null | undefined,
    candidates: {
      name: string, url: string, aliasFor: string | null, resolvedName: string | null,
      resolvedUrl: string | null, comparison: string, evidence: string,
      asset: { sha256?: string, error?: string } | null,
    }[],
    status: string,
  }[] = []
  for (const user of users.filter(u => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT')) {
    if (filters.length && !filters.some(f => [user.id, user.profile.real_name, user.profile.display_name]
      .some(value => value.toLowerCase().includes(f.toLowerCase())))) continue
    const names = candidateNames(user, overrides[user.id])
    const avatarUrl = user.profile.image_192 ?? user.profile.image_512 ?? null
    const avatar = avatarUrl ? await asset(avatarUrl) : null
    const candidates = []
    for (const entry of emoji.filter(e => [e.name, ...(e.synonyms ?? [])].some(n => names.includes(normalize(n))))) {
      const resolved = resolveEmoji(entry, inventory)
      const image = resolved?.url ? await asset(resolved.url) : null
      candidates.push({
        name: entry.name, url: entry.url, aliasFor: entry.is_alias ? entry.alias_for : null,
        resolvedName: resolved?.name ?? null, resolvedUrl: resolved?.url ?? null,
        comparison: avatar?.sha256 && image?.sha256 && avatar.sha256 === image.sha256
          ? 'verified-current' : 'candidate-unverified',
        evidence: avatar?.sha256 && image?.sha256
          ? (avatar.sha256 === image.sha256 ? 'identical-bytes' : 'different-bytes-not-proof-of-staleness')
          : 'asset-unavailable',
        asset: image,
      })
    }
    const verified = candidates.filter(c => c.comparison === 'verified-current')
    rows.push({
      id: user.id, name: user.profile.real_name, displayName: user.profile.display_name,
      avatarUrl, avatar, override: overrides[user.id], candidates,
      status: verified.length ? 'verified-current' : candidates.length > 1 ? 'ambiguous'
        : candidates.length ? 'candidate-unverified' : 'missing',
    })
  }
  return {
    generatedAt: new Date().toISOString(),
    method: 'Name candidates and alias resolution; identical asset bytes verify current. Different bytes do not establish stale content. Missing means no name candidate, not an exhaustive visual search.',
    summary: Object.fromEntries(['verified-current', 'candidate-unverified', 'ambiguous', 'missing', 'stale']
      .map(status => [status, rows.filter(row => row.status === status).length])),
    users: rows,
  }
}

export function auditSummary(report: Awaited<ReturnType<typeof auditAvatars>>): string {
  return [JSON.stringify(report.summary), ...report.users.map(u =>
    `${u.status}: ${u.name} (${u.id})${u.candidates.length ? ` - ${u.candidates.map(c => `:${c.name}: [${c.comparison}]`).join(', ')}` : ''}`,
  )].join('\n')
}
