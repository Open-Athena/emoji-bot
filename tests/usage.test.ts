import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { allowed, catalogIndex, customIdentity, parseFilters, usageMessages, usageReport, type UsageRows } from '../src/usage'
import type { AdminEmoji } from '../src/types'

const PARROT = 'https://example.org/parrot.png'
const catalog = { parrot: PARROT, party: 'alias:parrot', loop: 'alias:loop', smile: 'alias:smile_unicode', tada: 'https://example.org/tada.png' }
const ctx = { catalog, bots: new Set(['UBOTUSER']) }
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
  assert.deepEqual(usageReport(rows(), ctx), {
    metric: 'reactions present', timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: 'Reaction counts may exceed the known actor list.', unattributedReactions: 0,
    byMessageDate: [{ date: '2025-10-09', reactions: 2, inline: 0 }, { date: '2025-10-10', reactions: 1, inline: 2 }],
    leaderboard: [{ emoji: 'parrot', asset: PARROT, reactions: 3, inline: 2, knownActors: 3, messages: 4, clicks: [[1, 3]] }],
    people: [{ id: 'UBOB', reactions: 2, inline: 0 }, { id: 'UCAROL', reactions: 0, inline: 2 }, { id: 'UEMOJI', reactions: 1, inline: 0 }],
    channels: [{ id: 'CTWO', reactions: 1, inline: 2 }, { id: 'CONE', reactions: 2, inline: 0 }],
  })
})

test('views filter target authors, channels and actors without mutating rows', () => {
  const input = rows()
  const saved = structuredClone(input)
  const messages = (filters = {}) => usageMessages(input, ctx, filters, 'parrot').map(m => m.ts)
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
  const report = usageReport(input, ctx, { includeUsers: ['UBOB'] })
  assert.deepEqual([report.metric, report.actorCoverage, report.unattributedReactions, report.leaderboard], [
    'known-actor reactions present', 'Unknown actors are excluded; filtered totals can be lower bounds.', 2,
    [{ emoji: 'parrot', asset: PARROT, reactions: 1, inline: 0, knownActors: 1, messages: 1, clicks: [[1, 1]] }],
  ])
  assert.deepEqual(usageReport(input, ctx, { includeUsers: ['UAUTHOR'] }).leaderboard, [])
})

test('click histograms count messages per reaction tally, folding aliases on one message and dropping hidden bots', () => {
  const input: UsageRows = {
    reactions: [reaction('CONE', '1.000001', 'parrot', 3, ['UA', 'UB', 'UC'], 'UX'), reaction('CONE', '1.000001', 'party', 2, ['UD', 'UE'], 'UX'),
      reaction('CONE', '1.000002', 'parrot', 1, ['UA'], 'UX'), reaction('CONE', '1.000003', 'parrot', 1, ['UB'], 'UX'),
      reaction('CONE', '1.000004', 'parrot', 2, ['UA', 'UBOTUSER'], 'UX')],
    inline: [inline('CONE', '1.000005', 'parrot', 4, 'UA')],
  }
  const clicks = (filters = {}) => usageReport(input, ctx, filters).leaderboard.map(r => r.clicks)
  assert.deepEqual(clicks(), [[[1, 2], [2, 1], [5, 1]]])
  assert.deepEqual(clicks({ hideBots: true }), [[[1, 3], [5, 1]]])
})

test('emoji filters match canonical identities, so aliases follow their target', () => {
  const totals = (filters = {}) => usageReport(rows(), ctx, filters).leaderboard.map(r => [r.emoji, r.reactions, r.inline])
  assert.deepEqual(totals({ excludeEmoji: ['parrot'] }), [])
  assert.deepEqual(totals({ excludeEmoji: ['party'] }), [['parrot', 3, 2]])
  assert.deepEqual(totals({ includeEmoji: ['parrot'] }), [['parrot', 3, 2]])
})

test('hiding bots drops bot reactors and inline use in bot-authored messages, keeping humans reacting to bots', () => {
  const input: UsageRows = {
    reactions: [reaction('CONE', '123.000001', 'parrot', 3, ['UBOB', 'UBOTUSER'], 'UGITHUB', 'BGITHUB')],
    inline: [inline('CONE', '123.000001', 'parrot', 5, 'UGITHUB', 'BGITHUB'), inline('CONE', '123.000002', 'parrot', 1, 'UBOTUSER'),
      inline('CONE', '123.000003', 'parrot', 1, 'UBOB')],
  }
  const totals = (filters = {}) => usageReport(input, ctx, filters).leaderboard.map(r => [r.reactions, r.inline, r.knownActors])
  assert.deepEqual(totals(), [[3, 7, 3]])
  assert.deepEqual(totals({ hideBots: true }), [[2, 1, 1]])
})

test('filters parse from tag-filter URL parameters; bots are hidden unless requested', () => {
  assert.deepEqual(parseFilters(new URLSearchParams('ch=C1+-C2&who=-U1&by=U2&em=parrot+~loop+-party')), {
    includeChannels: ['C1'], excludeChannels: ['C2'], includeUsers: [], excludeUsers: ['U1'], includeAuthors: ['U2'], excludeAuthors: [],
    includeEmoji: ['parrot'], excludeEmoji: ['party'], hideBots: true,
  })
  assert.equal(parseFilters(new URLSearchParams('bots')).hideBots, false)
})
