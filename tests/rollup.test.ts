import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { dailyPost, leaderboardPost, pinnedLeaderboardPost } from '../src/formats'
import { AdminEmoji } from '../src/types'
import { DigestState, DigestSlack, bootstrapConflict, emojiKey, isoDate, refileWeeks, rollupBody, syncDigest, weekKey, weekSender, weekStart } from '../src/rollup'

const time = (date: string) => Date.parse(date) / 1000
function emoji(name: string, date: string, user = 'Alice', alias = false): AdminEmoji {
  return { name, created: time(date), user_display_name: user, user_id: `U-${user}`, is_alias: alias ? 1 : 0,
    alias_for: alias ? 'one' : '', url: 'https://example.org/emoji.png', team_id: 'T', can_delete: false, synonyms: [] }
}
function harness(initial: DigestState | undefined) {
  let saved = structuredClone(initial)
  const calls: unknown[][] = []
  const slack: DigestSlack = {
    post: async (body, thread, sender) => { calls.push(['post', body, thread, sender]); return `ts-${calls.length}` },
    edit: async (ts, body) => { calls.push(['edit', ts, body]) },
    remove: async ts => { calls.push(['remove', ts]) },
  }
  return { calls, slack, store: {
    get: async () => structuredClone(saved),
    put: async (state: DigestState) => { saved = structuredClone(state) },
  }, state: () => structuredClone(saved)! }
}
const empty = (): DigestState => ({ channel: 'C', since: time('2026-10-09'), seen: [], weeks: {} })

test('cross-day replacements stay visual in the old reply and occur once in the weekly OP', async () => {
  const h = harness(empty())
  const old = emoji('portrait', '2026-10-09T10:00:00Z')
  const arrow = emoji('arrow', '2026-10-09T10:00:01Z')
  await syncDigest([old, arrow], h.store, h.slack)
  h.calls.length = 0
  const replacement = emoji('portrait', '2026-10-11T10:00:00Z')
  await syncDigest([arrow, replacement], h.store, h.slack)
  assert.deepEqual(h.calls, [
    ['edit', 'ts-1', '*2 emoji added*\n\n• Alice — :arrow: :portrait:'],
    ['post', '*1 emoji added*\n\n• Alice — :portrait:', 'ts-1', '2026-10-11'],
  ])
  assert.equal(h.state().weeks['2026-10-09'].days['2026-10-09'].text, '*2 emoji added*\n\n• Alice — :portrait: :arrow:')
  assert.equal(h.state().weeks['2026-10-09'].emoji.length, 3)
})

test('replacement and deletion reconcile old messages without losing upload history', async () => {
  const h = harness(empty())
  const old = emoji('one', '2026-10-09T10:00:00Z')
  const gone = emoji('gone', '2026-10-09T10:00:00Z')
  await syncDigest([old, gone], h.store, h.slack)
  h.calls.length = 0
  const replacement = emoji('one', '2026-10-09T11:00:00Z')
  await syncDigest([replacement], h.store, h.slack)
  const body = '*1 emoji added*\n\n• Alice — :one:'
  assert.deepEqual(h.calls, [['edit', 'ts-1', body], ['edit', 'ts-2', body]])
  assert.deepEqual(h.state().weeks['2026-10-09'].emoji.map(e => [e.name, e.unavailable ?? null]),
    [['one', 'replaced'], ['gone', 'deleted'], ['one', null]])
  h.calls.length = 0
  await syncDigest([replacement], h.store, h.slack)
  assert.deepEqual(h.calls, [])
})

test('Friday UTC boundaries, including exact midnight', () => {
  assert.deepEqual(['2026-10-08T23:59:59Z', '2026-10-09T00:00:00Z', '2026-10-15T23:59:59Z', '2026-10-16T00:00:00Z']
    .map(t => isoDate(weekStart(time(t)))), ['2026-10-02', '2026-10-09', '2026-10-09', '2026-10-16'])
  assert.equal(weekSender(time('2026-10-09')), 'Week of October 9')
})

test('Monday New York boundaries, across both DST changes', () => {
  const key = (t: string) => weekKey(time(t), 1, 'America/New_York')
  assert.deepEqual([
    '2026-12-14T04:59:59Z', '2026-12-14T05:00:00Z', // EST
    '2026-11-01T03:59:59Z', '2026-11-02T04:59:59Z', '2026-11-02T05:00:00Z', // EDT ends Sunday, Nov 1
    '2026-03-09T03:59:59Z', '2026-03-09T04:00:00Z', // EDT starts Sunday, Mar 8
  ].map(key), ['2026-12-07', '2026-12-14', '2026-10-26', '2026-10-26', '2026-11-02', '2026-03-02', '2026-03-09'])
})

test('new rules leave posted UTC weeks alone and split new weeks by local day', async () => {
  const h = harness(empty())
  const old = emoji('old', '2026-10-10T01:00:00Z') // Oct 9 in New York
  await syncDigest([old], h.store, h.slack)
  h.calls.length = 0
  const rules = { weekStartsOn: 1, timeZone: 'America/New_York' }
  await syncDigest([old], h.store, h.slack, rules)
  assert.deepEqual(h.calls, [])
  const late = emoji('late', '2026-10-13T01:00:00Z') // Monday evening, Oct 12 in New York
  await syncDigest([old, late], h.store, h.slack, rules)
  const body = '*1 emoji added*\n\n• Alice — :late:'
  assert.deepEqual(h.calls, [['post', body, undefined, 'Week of October 12'], ['post', body, 'ts-1', '2026-10-12']])
})

test('reposting weeks refiles them under new rules, and an interrupted swap resumes without duplicates', async () => {
  const h = harness(empty())
  const a = emoji('a', '2026-10-12T15:00:00Z')
  const b = emoji('b', '2026-10-16T01:00:00Z', 'Bob') // Friday in UTC, Thursday evening in New York
  const other = emoji('other', '2026-10-24T12:00:00Z')
  const all = [a, b, other]
  await syncDigest(all, h.store, h.slack)
  assert.deepEqual(h.calls.map(([, , thread, sender]) => [thread, sender]), [
    [undefined, 'Week of October 9'], ['ts-1', '2026-10-12'],
    [undefined, 'Week of October 16'], ['ts-3', '2026-10-16'],
    [undefined, 'Week of October 23'], ['ts-5', '2026-10-24'],
  ])
  const before = h.state()
  const rules = { weekStartsOn: 1, timeZone: 'America/New_York' }
  assert.throws(() => refileWeeks(before, ['2026-10-12'], rules), { message: 'no such week: 2026-10-12' })
  assert.throws(() => refileWeeks({ ...before, pending: { week: '2026-10-09', text: '' } }, ['2026-10-09'], rules),
    { message: 'unresolved Slack post; inspect before reposting' })

  await h.store.put(refileWeeks(before, ['2026-10-16', '2026-10-09'], rules))
  assert.deepEqual(h.state().deleting, ['ts-2', 'ts-1', 'ts-4', 'ts-3'])
  h.calls.length = 0
  let removals = 0
  const flaky = { ...h.slack, remove: async (ts: string) => { if (++removals === 3) throw new Error('network'); await h.slack.remove(ts) } }
  await assert.rejects(syncDigest(all, h.store, flaky, rules), { message: 'network' })
  assert.deepEqual(h.state().deleting, ['ts-4', 'ts-3'])
  await syncDigest(all, h.store, h.slack, rules)
  assert.deepEqual(h.calls, [
    ['remove', 'ts-2'], ['remove', 'ts-1'], ['remove', 'ts-4'], ['remove', 'ts-3'],
    ['post', '*2 emoji added*\n\n• Alice — :a:\n• Bob — :b:', undefined, 'Week of October 12'],
    ['post', '*1 emoji added*\n\n• Alice — :a:', 'ts-5', '2026-10-12'],
    ['post', '*1 emoji added*\n\n• Bob — :b:', 'ts-5', '2026-10-15'],
  ])
  assert.deepEqual(Object.keys(h.state().weeks).sort(), ['2026-10-12', '2026-10-23'])
  assert.deepEqual(h.state().weeks['2026-10-23'], before.weeks['2026-10-23'])
  assert.equal(h.state().deleting, undefined)
  h.calls.length = 0
  await syncDigest(all, h.store, h.slack, rules)
  assert.deepEqual(h.calls, [])
})

test('plain names, contributor counts, aliases, and stable chronological order', () => {
  const rows = [emoji('two', '2026-10-10', 'Bob', true), emoji('one', '2026-10-09', 'Alice')]
  assert.equal(rollupBody(rows), '*2 emoji added* (1 alias)\n\n• Alice — :one:\n• Bob — :two:')
  assert.equal(rollupBody([]), '*0 emoji added*')
  assert.equal(dailyPost([rows[1]]), '*1 new emoji*\n• Alice — :one:')
  assert.equal(leaderboardPost([rows[1]]), '*1 custom emoji* all-time, from 1 person\n1. Alice — 1')
})

test('display names cannot inject user or broadcast mentions', () => {
  assert.equal(rollupBody([emoji('one', '2026-10-09', '<@U1> & <!here>')]),
    '*1 emoji added*\n\n• &lt;@U1&gt; &amp; &lt;!here&gt; — :one:')
})

test('new OP and daily reply, then a byte-identical no-op rerun', async () => {
  const h = harness(empty())
  const one = emoji('one', '2026-10-09T10:00:00Z')
  assert.equal(await syncDigest([one], h.store, h.slack), 'posted 1 new emoji in weekly threads')
  assert.deepEqual(h.calls, [
    ['post', '*1 emoji added*\n\n• Alice — :one:', undefined, 'Week of October 9'],
    ['post', '*1 emoji added*\n\n• Alice — :one:', 'ts-1', '2026-10-09'],
  ])
  const state = h.state()
  h.calls.length = 0
  assert.equal(await syncDigest([one], h.store, h.slack), 'no new emoji')
  assert.deepEqual(h.calls, [])
  assert.deepEqual(h.state(), state)
})

test('same-second additions edit existing OP and day without duplicating posts', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09T10:00:00Z')
  const b = emoji('two', '2026-10-09T10:00:00Z')
  await syncDigest([a], h.store, h.slack)
  h.calls.length = 0
  await syncDigest([a, b], h.store, h.slack)
  const body = '*2 emoji added*\n\n• Alice — :one: :two:'
  assert.deepEqual(h.calls, [['edit', 'ts-1', body], ['edit', 'ts-2', body]])
})

test('next day adds a reply; next week adds a new root', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09')
  const b = emoji('two', '2026-10-10')
  const c = emoji('three', '2026-10-16')
  await syncDigest([a], h.store, h.slack)
  h.calls.length = 0
  await syncDigest([a, b, c], h.store, h.slack)
  assert.deepEqual(h.calls, [
    ['edit', 'ts-1', '*2 emoji added*\n\n• Alice — :one: :two:'],
    ['post', '*1 emoji added*\n\n• Alice — :two:', 'ts-1', '2026-10-10'],
    ['post', '*1 emoji added*\n\n• Alice — :three:', undefined, 'Week of October 16'],
    ['post', '*1 emoji added*\n\n• Alice — :three:', 'ts-3', '2026-10-16'],
  ])
})

test('backfill adoption has no old daily replies or duplicated roots', async () => {
  const one = emoji('one', '2026-10-09')
  const state = empty()
  state.since = time('2026-10-10')
  state.seen = [emojiKey(one)]
  state.weeks['2026-10-09'] = { emoji: [one], op: { ts: 'backfill-op', text: rollupBody([one]) }, days: {} }
  const h = harness(state)
  assert.equal(await syncDigest([one], h.store, h.slack), 'no new emoji')
  assert.deepEqual(h.calls, [])
  assert.deepEqual(h.state(), state)
})

test('deleted emoji remain in captured history', async () => {
  const h = harness(empty())
  await syncDigest([emoji('one', '2026-10-09')], h.store, h.slack)
  const before = h.state()
  h.calls.length = 0
  await syncDigest([], h.store, h.slack)
  const body = '*0 emoji added*'
  assert.deepEqual(h.calls, [['edit', 'ts-1', body], ['edit', 'ts-2', body]])
  before.weeks['2026-10-09'].emoji[0].unavailable = 'deleted'
  before.weeks['2026-10-09'].op!.text = body
  before.weeks['2026-10-09'].days['2026-10-09'].text = body
  assert.deepEqual(h.state(), before)
})

test('edit failure retries the edit without reposting the saved OP', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09')
  const b = emoji('two', '2026-10-10')
  await syncDigest([a], h.store, h.slack)
  await assert.rejects(syncDigest([a, b], h.store, { ...h.slack, edit: async () => { throw new Error('offline') } }), { message: 'offline' })
  h.calls.length = 0
  await syncDigest([a, b], h.store, h.slack)
  assert.deepEqual(h.calls, [
    ['edit', 'ts-1', '*2 emoji added*\n\n• Alice — :one: :two:'],
    ['post', '*1 emoji added*\n\n• Alice — :two:', 'ts-1', '2026-10-10'],
  ])
})

test('uncertain new post is recorded and blocks automatic duplication', async () => {
  const h = harness(empty())
  const rows = [emoji('one', '2026-10-09')]
  await assert.rejects(syncDigest(rows, h.store, { ...h.slack, post: async () => { throw new Error('connection lost') } }), { message: 'connection lost' })
  assert.deepEqual(h.state().pending, { week: '2026-10-09', text: '*1 emoji added*\n\n• Alice — :one:' })
  await assert.rejects(syncDigest(rows, h.store, h.slack), { message: 'Unresolved Slack post for 2026-10-09/OP; inspect before retrying' })
  assert.deepEqual(h.calls, [])
})

test('unbootstrapped channel fails closed', async () => {
  const h = harness(undefined)
  await assert.rejects(syncDigest([], h.store, h.slack), { message: 'Backfill must be bootstrapped before daily posting' })
  assert.deepEqual(h.calls, [])
})

test('pinned leaderboard uses count-sorted avatar rows without list numbers or mentions', () => {
  const rows = [
    { ...emoji('one', '2026-10-09', 'Alice Example'), user_id: 'UALICE' },
    { ...emoji('two', '2026-10-09', 'Alice Example', true), user_id: 'UALICE' },
    emoji('three', '2026-10-09', '<@U1>'),
  ]
  assert.equal(pinnedLeaderboardPost(rows, { avatarEmoji: { UALICE: 'alice' }, contributorNames: { UALICE: 'Alice' } }), '*3 custom emoji* all-time, from 2 people\n:alice: Alice — 2\n&lt;@U1&gt; — 1\n\nCounts include aliases and currently existing emoji.')
})

test('adopts an existing pinned message by editing it once, never posts a replacement', async () => {
  const state = empty()
  const h = harness(state)
  const body = '*0 custom emoji* all-time, from 0 people\n\nCounts include aliases and currently existing emoji.'
  assert.equal(await syncDigest([], h.store, h.slack, { leaderboardTs: 'pinned-ts' }), 'updated leaderboard; no new emoji')
  assert.deepEqual(h.calls, [['edit', 'pinned-ts', body]])
  assert.deepEqual(h.state().leaderboard, { ts: 'pinned-ts', text: body })
  h.calls.length = 0
  assert.equal(await syncDigest([], h.store, h.slack, { leaderboardTs: 'pinned-ts' }), 'no new emoji')
  assert.deepEqual(h.calls, [])
})

test('pinned counts track deletions and ranking changes even when no new emoji were added', async () => {
  const a = emoji('one', '2026-10-01', 'Alice')
  const b = emoji('two', '2026-10-01', 'Bob')
  const c = emoji('three', '2026-10-01', 'Bob')
  const h = harness(empty())
  await syncDigest([a, b, c], h.store, h.slack, { leaderboardTs: 'pin' })
  h.calls.length = 0
  assert.equal(await syncDigest([a], h.store, h.slack, { leaderboardTs: 'pin' }), 'updated leaderboard; no new emoji')
  assert.deepEqual(h.calls, [['edit', 'pin', '*1 custom emoji* all-time, from 1 person\nAlice — 1\n\nCounts include aliases and currently existing emoji.']])
  h.calls.length = 0
  await syncDigest([b], h.store, h.slack, { leaderboardTs: 'pin' })
  assert.deepEqual(h.calls, [['edit', 'pin', '*1 custom emoji* all-time, from 1 person\nBob — 1\n\nCounts include aliases and currently existing emoji.']])
})

test('failed pinned edits retry the same message without caching success or posting', async () => {
  const h = harness(empty())
  await assert.rejects(syncDigest([], h.store, { ...h.slack, edit: async () => { throw new Error('offline') } }, { leaderboardTs: 'pin' }), { message: 'offline' })
  assert.equal(h.state().leaderboard, undefined)
  assert.deepEqual(h.calls, [])
  await syncDigest([], h.store, h.slack, { leaderboardTs: 'pin' })
  assert.deepEqual(h.calls, [['edit', 'pin', '*0 custom emoji* all-time, from 0 people\n\nCounts include aliases and currently existing emoji.']])
})

test('an unconfigured run never edits a saved pinned target; a new target is explicitly adopted', async () => {
  const h = harness({ ...empty(), leaderboard: { ts: 'old-pin', text: 'old text' } })
  await syncDigest([], h.store, h.slack)
  assert.deepEqual(h.calls, [])
  await syncDigest([], h.store, h.slack, { leaderboardTs: 'new-pin' })
  assert.deepEqual(h.calls, [['edit', 'new-pin', '*0 custom emoji* all-time, from 0 people\n\nCounts include aliases and currently existing emoji.']])
})

test('bootstrap replaces only a pristine from-now state ending where the backfill does', () => {
  const init: DigestState = { channel: 'C', since: 100, seen: ['a'], weeks: {} }
  const backfill: DigestState = { channel: 'C', since: 100, seen: ['a', 'b'], weeks: { '2026-01-02': { emoji: [], days: {}, op: { ts: '1.0', text: 'x' } } } }
  const record = { emoji: [], days: {}, op: { ts: '2.0', text: 'y' } }
  assert.deepEqual([
    bootstrapConflict(undefined, backfill),
    bootstrapConflict(init, backfill),
    bootstrapConflict({ ...init, weeks: { '2026-10-23': record } }, backfill),
    bootstrapConflict({ ...init, pending: { week: '2026-10-23', text: 'z' } }, backfill),
    bootstrapConflict({ ...init, leaderboard: { ts: '3.0', text: 'l' } }, backfill),
    bootstrapConflict({ ...init, channel: 'D' }, backfill),
    bootstrapConflict({ ...init, since: 99 }, backfill),
  ], [
    undefined,
    undefined,
    'already bootstrapped: weeks already posted',
    'already bootstrapped: a post is pending',
    'already bootstrapped: leaderboard already posted',
    'already bootstrapped: different channel',
    'already bootstrapped: since 99 != 100',
  ])
})

test('person-day replies post per contributor under their name and avatar; days already posted stay single replies', async () => {
  const h = harness(empty())
  const posts: unknown[][] = []
  const slack: DigestSlack = { ...h.slack, post: async (body, thread, username, icon) => { posts.push([body, thread, username, icon]); return `ts-${posts.length + 1}` } }
  const presentation = { threadReplies: 'person-day' as const, avatarEmoji: { 'U-Alice': 'alice' }, contributorNames: { 'U-Alice': 'Al' } }
  const legacy = emoji('legacy', '2026-10-09T10:00:00Z')
  await syncDigest([legacy], h.store, h.slack)
  const opTs = h.state().weeks['2026-10-09'].op!.ts
  assert.deepEqual(Object.keys(h.state().weeks['2026-10-09'].days), ['2026-10-09'])

  const late = emoji('late', '2026-10-09T11:00:00Z', 'Bob')
  const a = emoji('a', '2026-10-10T10:00:00Z')
  const b = emoji('b', '2026-10-10T11:00:00Z', 'Bob')
  const c = emoji('c', '2026-10-10T12:00:00Z')
  await syncDigest([legacy, late, a, b, c], h.store, slack, { presentation })
  assert.deepEqual(posts, [
    [':a: :c:', opTs, 'Al · Oct 10', { emoji: ':alice:' }],
    [':b:', opTs, 'Bob · Oct 10', undefined],
  ])
  assert.deepEqual(Object.keys(h.state().weeks['2026-10-09'].days).sort(), ['2026-10-09', '2026-10-10/U-Alice', '2026-10-10/U-Bob'])
  assert.equal(h.state().weeks['2026-10-09'].days['2026-10-09'].text, rollupBody([legacy, late], presentation))

  const d = emoji('d', '2026-10-10T13:00:00Z', 'Bob')
  await syncDigest([legacy, late, a, b, c, d], h.store, slack, { presentation })
  assert.equal(posts.length, 2)
  assert.deepEqual(h.state().weeks['2026-10-09'].days['2026-10-10/U-Bob'], { ts: 'ts-3', text: ':b: :d:' })

  // A badged photo wins over the avatar emoji, and is only made for a new post.
  posts.length = 0
  const asked: string[] = []
  const avatarUrl = async (id: string) => { asked.push(id); return id === 'U-Alice' ? 'https://bot.example/avatars/a.png' : null }
  const all = [legacy, late, a, b, c, d, emoji('e', '2026-10-11T10:00:00Z'), emoji('f', '2026-10-11T11:00:00Z', 'Bob')]
  await syncDigest(all, h.store, slack, { presentation, avatarUrl })
  assert.deepEqual(posts, [
    [':e:', opTs, 'Al · Oct 11', { url: 'https://bot.example/avatars/a.png' }],
    [':f:', opTs, 'Bob · Oct 11', undefined],
  ])
  assert.deepEqual(asked, ['U-Alice', 'U-Bob'])
})
