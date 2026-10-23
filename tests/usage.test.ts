import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { allowed, customIdentity, observeMessage, usageReport, validateUsageChannel, type UsageArchive } from '../src/usage'

const first = '2026-10-21T12:00:00.000Z'
const second = '2026-10-21T13:00:00.000Z'
const fresh = (): UsageArchive => ({ version: 1, teamId: 'TEXAMPLE',
  catalog: { parrot: 'https://example.org/parrot.png', party: 'alias:parrot', loop: 'alias:loop', smile: 'alias:smile_unicode' },
  reactions: [], coverage: [] })

test('include/exclude rules: deny wins; bot identities are not categorically rejected', () => {
  assert.deepEqual([
    allowed('BOT', [], []), allowed('BOT', ['BOT'], []), allowed('BOT', ['BOT'], ['BOT']),
    allowed('OTHER', ['BOT'], []), allowed('CONE', [], ['CTWO']),
  ], [true, true, false, false, true])
})

test('aliases resolve to custom image identity; cycles, Unicode and unknown names remain unresolved', () => {
  const catalog = fresh().catalog
  assert.deepEqual(['party', 'loop', 'smile', 'missing'].map(name => customIdentity(name, catalog) ?? null),
    [{ canonical: 'parrot', asset: 'https://example.org/parrot.png' }, null, null, null])
})

test('repeated snapshots replace counts and preserve first observation without retaining text', () => {
  const archive = fresh()
  observeMessage(archive, 'CONE', { ts: '123.000001', user: 'UALICE', reactions: [{ name: 'party', count: 2, users: ['UBOB', 'UCAROL'] }] }, first)
  observeMessage(archive, 'CONE', { ts: '123.000001', user: 'UALICE', reactions: [{ name: 'party', count: 1, users: ['UCAROL'] }] }, second)
  assert.deepEqual(archive.reactions, [{ channel: 'CONE', messageTs: '123.000001', author: 'UALICE', authorBotId: undefined,
    name: 'party', canonical: 'parrot', asset: 'https://example.org/parrot.png', count: 1, users: ['UCAROL'],
    firstObservedAt: first, observedAt: second, provenance: 'historical_snapshot' }])
  observeMessage(archive, 'CONE', { ts: '123.000001', user: 'UALICE' }, second)
  assert.deepEqual(archive.reactions, [])
})

test('ingestion retains every bot; independent views filter actors, authors and channels without mutating history', () => {
  const archive = fresh()
  const reaction = [{ name: 'parrot', count: 1, users: ['UBOB'] }]
  observeMessage(archive, 'CONE', { ts: '123.000001', user: 'UOTHERBOT', bot_id: 'BOTHER', reactions: reaction }, first)
  observeMessage(archive, 'CONE', { ts: '123.000002', user: 'UEMOJI', bot_id: 'BEMOJI', reactions: reaction }, first)
  observeMessage(archive, 'CTWO', { ts: '123.000003', user: 'UALICE', reactions: [{ name: 'parrot', count: 1, users: ['UEMOJI'] }] }, first)
  const saved = structuredClone(archive)
  const timestamps = (filters = {}) => usageReport(archive, filters).messages.map(r => r.messageTs)
  assert.deepEqual(timestamps(), ['123.000001', '123.000002', '123.000003'])
  assert.deepEqual(timestamps({ excludeAuthors: ['UEMOJI'] }), ['123.000001', '123.000003'])
  assert.deepEqual(timestamps({ excludeAuthors: ['bot:BEMOJI'] }), ['123.000001', '123.000003'])
  assert.deepEqual(timestamps({ includeAuthors: ['UEMOJI'] }), ['123.000002'])
  assert.deepEqual(timestamps({ excludeUsers: ['UEMOJI'] }), ['123.000001', '123.000002'])
  assert.deepEqual(timestamps({ excludeChannels: ['CONE'] }), ['123.000003'])
  assert.deepEqual(timestamps({ includeAuthors: ['UEMOJI'], excludeAuthors: ['UEMOJI'] }), [])
  assert.deepEqual(archive, saved)
})

test('actor filters use reactors, preserve unknown attribution explicitly, and do not invent reaction times', () => {
  const archive = fresh()
  observeMessage(archive, 'CONE', { ts: '123.000001', user: 'UAUTHOR', reactions: [{ name: 'party', count: 3, users: ['UBOB'] }] }, first)
  const report = usageReport(archive, { includeUsers: ['UBOB'] })
  assert.deepEqual(report, {
    metric: 'known-actor reactions present', timeBasis: 'target message creation time; NOT reaction addition time',
    actorCoverage: 'Unknown actors are excluded; filtered totals can be lower bounds.', unattributedReactions: 2,
    byMessageDate: [{ date: '1970-01-01', reactions: 1 }],
    leaderboard: [{ emoji: 'parrot', asset: 'https://example.org/parrot.png', reactions: 1, knownActors: 1, messages: 1 }],
    messages: [{ channel: 'CONE', messageTs: '123.000001', author: 'UAUTHOR', authorBotId: undefined,
      name: 'party', canonical: 'parrot', asset: 'https://example.org/parrot.png', count: 1, users: ['UBOB'],
      firstObservedAt: first, observedAt: first, provenance: 'historical_snapshot' }], coverage: [],
  })
  assert.deepEqual(usageReport(archive, { includeUsers: ['UAUTHOR'] }).leaderboard, [])
})

test('privacy classification fails closed for private, shared, missing, or unjoined channels', () => {
  const channel = { is_channel: true, is_private: false, is_member: true, is_shared: false, is_ext_shared: false }
  assert.equal(validateUsageChannel(channel), undefined)
  for (const info of [undefined, {}, { ...channel, is_private: true }, { ...channel, is_member: false },
    { ...channel, is_shared: true }, { ...channel, is_ext_shared: true }]) {
    assert.throws(() => validateUsageChannel(info), { message: 'channel must be a joined, non-shared public channel' })
  }
})
