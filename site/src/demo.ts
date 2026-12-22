import type { SiteData } from './types'
import type { AdminEmoji } from '../../src/types'
import type { UsageRows } from '../../src/usage'

export const demoSymbols: Record<string, string> = { microscope: '🔬', satellite: '🛰️', party: '🎉', disk: '💾', sparkles: '✨', parrot: '🦜', telescope: '🔭', rocket: '🚀', alice: '👩🏽‍🔬', sam: '👨🏻‍💻' }
const entry = (name: string, user: string, day: string): AdminEmoji => ({ name, user_id: user, user_display_name: user === 'UALICE' ? 'Alice' : 'Sam',
  created: Date.parse(day) / 1000, url: '', is_alias: 0, alias_for: '', team_id: 'TDEMO', can_delete: false, synonyms: [] })
const rows = [entry('microscope', 'UALICE', '2026-10-17'), entry('satellite', 'UALICE', '2026-10-17'), entry('party', 'USAM', '2026-10-18'),
  entry('disk', 'USAM', '2026-10-19'), entry('sparkles', 'UALICE', '2026-10-20'), entry('parrot', 'USAM', '2026-10-21')]
/** Backfilled as one month-long thread, which has no daily replies. */
const september = [entry('telescope', 'UALICE', '2026-09-08'), entry('rocket', 'USAM', '2026-09-23')]
export const demoData: SiteData = {
  teamDomain: 'example', channel: 'CDEMO', observedAt: '2026-10-22',
  presentation: { avatarEmoji: { UALICE: 'alice', USAM: 'sam' }, contributorNames: { UALICE: 'Alice', USAM: 'Sam' } },
  catalog: [...rows, ...september], weeks: [{ date: '2026-10-16', label: 'Week of October 16, 2026', ts: 'demo', emoji: rows,
    days: [...new Set(rows.map(e => new Date(e.created * 1000).toISOString().slice(0, 10)))].map(date => ({ date, ts: date,
      emoji: rows.filter(e => new Date(e.created * 1000).toISOString().slice(0, 10) === date) })) },
  { date: '2026-09', label: 'September 2026', ts: 'demo-september', emoji: september, days: [] }]
}

/** Synthetic catalog: demo images are symbols, so every entry gets a placeholder https identity. */
export const demoCatalog: Record<string, string> = Object.fromEntries(rows.map(e => [e.name, `https://demo.invalid/${e.name}`]))
export const demoRows: UsageRows = {
  reactions: rows.map((e, i) => ({ channel: i % 2 ? 'CRESEARCH' : 'CGENERAL', ts: `${e.created}.000001`, name: e.name,
    count: [8, 3, 12, 4, 7, 10][i], users: i === 2 ? ['UALICE', 'USAM', 'UBOT'] : ['UALICE', 'USAM'], author: 'UALICE', botId: null })).concat(
    rows.flatMap((e, i) => [1, 1, 2, 1, 3, 2, 1, 5, 1, 2].slice(0, 4 + i).map((count, j) => ({ channel: j % 2 ? 'CGENERAL' : 'CRESEARCH',
      ts: `${e.created + 86400 * (j + 1)}.000003`, name: e.name, count: count + (i % 3) * (j % 2), users: ['UALICE', 'USAM'].slice(0, count),
      author: 'USAM', botId: null })))),
  inline: rows.slice(0, 4).map((e, i) => ({ channel: 'CGENERAL', ts: `${e.created + 3600}.000002`, name: e.name, count: [2, 1, 3, 1][i], author: 'USAM', botId: null })),
}
