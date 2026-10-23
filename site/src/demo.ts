import type { SiteData } from './types'
import type { AdminEmoji } from '../../src/types'

export const demoSymbols: Record<string, string> = { microscope: '🔬', satellite: '🛰️', party: '🎉', disk: '💾', sparkles: '✨', parrot: '🦜', alice: '👩🏽‍🔬', sam: '👨🏻‍💻' }
const entry = (name: string, user: string, day: string): AdminEmoji => ({ name, user_id: user, user_display_name: user === 'UALICE' ? 'Alice' : 'Sam',
  created: Date.parse(day) / 1000, url: '', is_alias: 0, alias_for: '', team_id: 'TDEMO', can_delete: false, synonyms: [] })
const rows = [entry('microscope', 'UALICE', '2026-10-17'), entry('satellite', 'UALICE', '2026-10-17'), entry('party', 'USAM', '2026-10-18'),
  entry('disk', 'USAM', '2026-10-19'), entry('sparkles', 'UALICE', '2026-10-20'), entry('parrot', 'USAM', '2026-10-21')]
export const demoData: SiteData = {
  teamDomain: 'example', channel: 'CDEMO', observedAt: '2026-10-22',
  presentation: { avatarEmoji: { UALICE: 'alice', USAM: 'sam' }, contributorNames: { UALICE: 'Alice', USAM: 'Sam' } },
  catalog: rows, weeks: [{ date: '2026-10-16', ts: 'demo', emoji: rows,
    days: [...new Set(rows.map(e => new Date(e.created * 1000).toISOString().slice(0, 10)))].map(date => ({ date, ts: date,
      emoji: rows.filter(e => new Date(e.created * 1000).toISOString().slice(0, 10) === date) })) }],
  usage: { version: 1, teamId: 'TDEMO', catalog: {}, coverage: [{ channel: 'CRESEARCH', oldest: '1792108800', latest: '1792627200', observedAt: '2026-10-22T12:00:00Z', threads: 'not-imported', note: 'Synthetic demonstration' }],
    reactions: rows.map((e, i) => ({ channel: i % 2 ? 'CRESEARCH' : 'CGENERAL', messageTs: `${e.created}.000001`, author: 'UALICE',
      name: e.name, canonical: e.name, asset: '', count: [8, 3, 12, 4, 7, 10][i], users: ['UALICE', 'USAM'],
      firstObservedAt: '2026-10-22T12:00:00Z', observedAt: '2026-10-22T12:00:00Z', provenance: 'historical_snapshot' })) },
}
