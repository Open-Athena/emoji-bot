import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { allowed, catalogIndex, customIdentity, parseFilters, usageMessages, usageReport, type UsageRows } from '../src/usage'
import type { AdminEmoji } from '../src/types'

const PARROT = 'https://example.org/parrot.png'
const catalog = { parrot: PARROT, party: 'alias:parrot', loop: 'alias:loop', smile: 'alias:smile_unicode' }
const reaction = (channel: string, ts: string, name: string, count: number, users: string[], author: string | null, botId: string | null = null) =>
  ({ channel, ts, name, count, users, author, botId })
const inline = (channel: string, ts: string, name: string, count: number, author: string | null, botId: string | null = null) =>
  ({ channel, ts, name, count, author, botId })

test('include/exclude rules: deny wins; bot identities are not categorically rejected', () => {
  assert.deepEqual([
    allowed('BOT', [], []), allowed('BOT', ['BOT'], []), allowed('BOT', ['BOT'], ['BOT']),
    allowed('OTHER', ['BOT'], []), allowed('CONE', [], ['CTWO']),
  ], [true, true, false, false, true])
})

test('aliases resolve to custom image identity; cycles, Unicode and unknown names remain unresolved', () => {
  assert.deepEqual(['party', 'loop', 'smile', 'missing'].map(name => customIdentity(name, catalog) ?? null),
    [{ canonical: 'parrot', asset: PARROT }, null, null, null])
})

test('the catalog index maps images and aliases, omitting replaced/deleted entries', () => {
  const e = (name: string, extra: Partial<AdminEmoji>): AdminEmoji => ({ name, is_alias: 0, alias_for: '', url: `https://e/${name}.png`, created: 0,
    team_id: 'T', user_id: 'U', user_display_name: 'u', can_delete: false, synonyms: [], ...extra })
  assert.deepEqual(catalogIndex([e('parrot', {}), e('party', { is_alias: 1, alias_for: 'parrot' }), e('gone', { unavailable: 'deleted' })]),
    { parrot: 'https://e/parrot.png', party: 'alias:parrot' })
})

const rows = (): UsageRows => ({
  reactions: [
    reaction('CONE', '1760000000.000001', 'parrot', 1, ['UBOB'], 'UOTHERBOT', 'BOTHER'),
    reaction('CONE', '1760000000.000002', 'party', 1, ['UBOB'], 'UEMOJI', 'BEMOJI'),
    reaction('CTWO', '1760086400.000003', 'parrot', 1, ['UEMOJI'], 'UALICE'),
    reaction('CTWO', '1760086400.000003', 'thumbsup', 4, ['UBOB'], 'UALICE'),
  ],
  inline: [inline('CTWO', '1760086400.000004', 'party', 2, 'UCAROL'), inline('CTWO', '1760086400.000005', 'wave', 1, 'UCAROL')],
})

test('reports count custom reactions and inline use per canonical emoji, by message date', () => {
  assert.deepEqual(usageReport(rows(), catalog), {
    metric: 'reactions present', timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: 'Reaction counts may exceed the known actor list.', unattributedReactions: 0,
    byMessageDate: [{ date: '2025-10-09', reactions: 2, inline: 0 }, { date: '2025-10-10', reactions: 1, inline: 2 }],
    leaderboard: [{ emoji: 'parrot', asset: PARROT, reactions: 3, inline: 2, knownActors: 3, messages: 4 }],
  })
})

test('views filter target authors, channels and actors without mutating rows', () => {
  const input = rows()
  const saved = structuredClone(input)
  const messages = (filters = {}) => usageMessages(input, catalog, filters, 'parrot').map(m => m.ts)
  assert.deepEqual(messages(), ['1760086400.000004', '1760086400.000003', '1760000000.000002', '1760000000.000001'])
  assert.deepEqual(messages({ excludeAuthors: ['UEMOJI'] }), ['1760086400.000004', '1760086400.000003', '1760000000.000001'])
  assert.deepEqual(messages({ excludeAuthors: ['bot:BEMOJI'] }), ['1760086400.000004', '1760086400.000003', '1760000000.000001'])
  assert.deepEqual(messages({ includeAuthors: ['UEMOJI'] }), ['1760000000.000002'])
  assert.deepEqual(messages({ excludeUsers: ['UEMOJI'] }), ['1760086400.000004', '1760000000.000002', '1760000000.000001'])
  assert.deepEqual(messages({ includeUsers: ['UCAROL'] }), ['1760086400.000004'])
  assert.deepEqual(messages({ excludeChannels: ['CONE'] }), ['1760086400.000004', '1760086400.000003'])
  assert.deepEqual(messages({ includeAuthors: ['UEMOJI'], excludeAuthors: ['UEMOJI'] }), [])
  assert.deepEqual(input, saved)
})

test('actor filters use known reactors, report unknown attribution, and never credit the target author', () => {
  const input: UsageRows = { reactions: [reaction('CONE', '123.000001', 'party', 3, ['UBOB'], 'UAUTHOR')], inline: [] }
  const report = usageReport(input, catalog, { includeUsers: ['UBOB'] })
  assert.deepEqual([report.metric, report.actorCoverage, report.unattributedReactions, report.leaderboard], [
    'known-actor reactions present', 'Unknown actors are excluded; filtered totals can be lower bounds.', 2,
    [{ emoji: 'parrot', asset: PARROT, reactions: 1, inline: 0, knownActors: 1, messages: 1 }],
  ])
  assert.deepEqual(usageReport(input, catalog, { includeUsers: ['UAUTHOR'] }).leaderboard, [])
})

test('filters parse from comma-separated URL parameters', () => {
  assert.deepEqual(parseFilters(new URLSearchParams('channels=C1,%20C2&excludeUsers=U1&authors=')), {
    includeChannels: ['C1', 'C2'], excludeChannels: [], includeUsers: [], excludeUsers: ['U1'], includeAuthors: [], excludeAuthors: [],
  })
})
