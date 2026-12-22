import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { memoryStore, msgHash, tagSlot } from '@open-athena/thrds'
import { fakeChannel, timeoutError, type Call, type FakeMessage, type Reply } from '@open-athena/thrds/testing'
import { CLIENT_OPTIONS } from '../src/bot'
import { dailyPost, leaderboardPost, pinnedLeaderboardPost } from '../src/formats'
import { AdminEmoji } from '../src/types'
import {
  DigestOptions, DigestState, DigestStatus, LegacyDigestState, bootstrapped, emojiKey, isoDate, migrateDigest, parseHistory, periodKey,
  periodThread, postedRecord, refileWeeks, rollupBody, syncDigest, threadSender, weekKey, weekSender, weekStart, weekThread,
} from '../src/rollup'

const time = (date: string) => Date.parse(date) / 1000
function emoji(name: string, date: string, user = 'Alice', alias = false): AdminEmoji {
  return { name, created: time(date), user_display_name: user, user_id: `U-${user}`, is_alias: alias ? 1 : 0,
    alias_for: alias ? 'one' : '', url: 'https://example.org/emoji.png', team_id: 'T', can_delete: false, synonyms: [] }
}
/** The n-th message the fake channel posts. */
const ts = (n: number) => `${100 + n}.000000`
/** A week thread's slot record for a message posted as `text`. */
const rec = (week: string, slot: string | null, ts: string, text: string) => postedRecord(weekThread(week), slot, ts, text)

/**
 * The digest over a fake Slack channel (`C`). `writes()` lists its Slack writes: `post` (text, thread, sender), `edit`
 * (ts, text) and `remove` (ts); `fail` intercepts calls.
 */
function harness(initial: DigestStatus | undefined, messages: FakeMessage[] = []) {
  let saved: DigestState | undefined
  let threads = memoryStore()
  const load = (status: DigestStatus) => {
    const { slots, ...state } = structuredClone(status)
    saved = state
    threads = memoryStore(slots)
  }
  if (initial) load(initial)
  let fail: ((call: Call) => Reply | undefined) | undefined
  const slack = fakeChannel({ messages, intercept: call => fail?.(call), clientOptions: { ...CLIENT_OPTIONS, channel: 'C' } })
  const store = { get: async () => structuredClone(saved), put: async (state: DigestState) => { saved = structuredClone(state) } }
  return {
    slack, load,
    fail: (f?: (call: Call) => Reply | undefined) => { fail = f },
    sync: (all: AdminEmoji[], options: DigestOptions = {}) => syncDigest(all, store, slack.client, threads, { now: () => 100_000, ...options }),
    writes: () => slack.calls.flatMap(({ method, body }) =>
      method === 'chat.postMessage' ? [['post', body.text, body.thread_ts, body.username]]
        : method === 'chat.update' ? [['edit', body.ts, body.text]]
          : method === 'chat.delete' ? [['remove', body.ts]] : []),
    /** New posts: text, thread, sender name and icon. */
    posts: () => slack.calls.filter(c => c.method === 'chat.postMessage').map(({ body: { text, thread_ts, username, icon_url, icon_emoji } }) =>
      [text, thread_ts, username, { ...(icon_url ? { icon_url } : {}), ...(icon_emoji ? { icon_emoji } : {}) }]),
    reset: () => { slack.calls.length = 0 },
    state: () => structuredClone(saved)!,
    status: (): DigestStatus => ({ ...structuredClone(saved)!, slots: threads.dump() }),
  }
}
const empty = (): DigestStatus => ({ version: 2, channel: 'C', since: time('2026-10-09'), seen: [], weeks: {}, slots: {} })
const LEADERBOARD = '\n\nCounts include aliases and currently existing emoji.'
/** Slack's own refusal, which a write never survives. */
const refuse = (method: string, error: string) => (call: Call): Reply | undefined => call.method === method ? { body: { ok: false, error } } : undefined

test('Friday UTC boundaries, including exact midnight', () => {
  assert.deepEqual(['2026-10-08T23:59:59Z', '2026-10-09T00:00:00Z', '2026-10-15T23:59:59Z', '2026-10-16T00:00:00Z']
    .map(t => isoDate(weekStart(time(t)))), ['2026-10-02', '2026-10-09', '2026-10-09', '2026-10-16'])
  assert.equal(weekSender(time('2026-10-09')), 'Week of October 9, 2026')
})

test('Monday New York boundaries, across both DST changes', () => {
  const key = (t: string) => weekKey(time(t), 1, 'America/New_York')
  assert.deepEqual([
    '2026-12-14T04:59:59Z', '2026-12-14T05:00:00Z', // EST
    '2026-11-01T03:59:59Z', '2026-11-02T04:59:59Z', '2026-11-02T05:00:00Z', // EDT ends Sunday, Nov 1
    '2026-03-09T03:59:59Z', '2026-03-09T04:00:00Z', // EDT starts Sunday, Mar 8
  ].map(key), ['2026-12-07', '2026-12-14', '2026-10-26', '2026-10-26', '2026-11-02', '2026-03-02', '2026-03-09'])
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

test('pinned leaderboard uses count-sorted avatar rows without list numbers or mentions', () => {
  const rows = [
    { ...emoji('one', '2026-10-09', 'Alice Example'), user_id: 'UALICE' },
    { ...emoji('two', '2026-10-09', 'Alice Example', true), user_id: 'UALICE' },
    emoji('three', '2026-10-09', '<@U1>'),
  ]
  assert.equal(pinnedLeaderboardPost(rows, { avatarEmoji: { UALICE: 'alice' }, contributorNames: { UALICE: 'Alice' } }), '*3 custom emoji* all-time, from 2 people\n:alice: Alice — 2\n&lt;@U1&gt; — 1\n\nCounts include aliases and currently existing emoji.')
})

test('cross-day replacements stay visual in the old reply and occur once in the weekly OP', async () => {
  const h = harness(empty())
  const old = emoji('portrait', '2026-10-09T10:00:00Z')
  const arrow = emoji('arrow', '2026-10-09T10:00:01Z')
  await h.sync([old, arrow])
  h.reset()
  const replacement = emoji('portrait', '2026-10-11T10:00:00Z')
  await h.sync([arrow, replacement])
  assert.deepEqual(h.writes(), [
    ['edit', ts(1), '*2 emoji added*\n\n• Alice — :arrow: :portrait:'],
    ['post', '*1 emoji added*\n\n• Alice — :portrait:', ts(1), '2026-10-11'],
  ])
  assert.deepEqual(h.status().slots[weekThread('2026-10-09')].slots['2026-10-09'], rec('2026-10-09', '2026-10-09', ts(2), '*2 emoji added*\n\n• Alice — :portrait: :arrow:'))
  assert.equal(h.state().weeks['2026-10-09'].emoji.length, 3)
})

test('replacement and deletion reconcile old messages without losing upload history', async () => {
  const h = harness(empty())
  const old = emoji('one', '2026-10-09T10:00:00Z')
  const gone = emoji('gone', '2026-10-09T10:00:00Z')
  await h.sync([old, gone])
  h.reset()
  const replacement = emoji('one', '2026-10-09T11:00:00Z')
  await h.sync([replacement])
  const body = '*1 emoji added*\n\n• Alice — :one:'
  assert.deepEqual(h.writes(), [['edit', ts(1), body], ['edit', ts(2), body]])
  assert.deepEqual(h.state().weeks['2026-10-09'].emoji.map(e => [e.name, e.unavailable ?? null]),
    [['one', 'replaced'], ['gone', 'deleted'], ['one', null]])
  h.reset()
  await h.sync([replacement])
  assert.deepEqual(h.slack.calls, [])
})

test('new rules leave posted UTC weeks alone and split new weeks by local day', async () => {
  const h = harness(empty())
  const old = emoji('old', '2026-10-10T01:00:00Z') // Oct 9 in New York
  await h.sync([old])
  h.reset()
  const rules = { weekStartsOn: 1, timeZone: 'America/New_York' }
  await h.sync([old], rules)
  assert.deepEqual(h.slack.calls, [])
  const late = emoji('late', '2026-10-13T01:00:00Z') // Monday evening, Oct 12 in New York
  await h.sync([old, late], rules)
  const body = '*1 emoji added*\n\n• Alice — :late:'
  assert.deepEqual(h.writes(), [['post', body, undefined, 'Week of October 12, 2026'], ['post', body, ts(3), '2026-10-12']])
})

test('reposting weeks refiles them under new rules, and an interrupted swap resumes without duplicates', async () => {
  const h = harness(empty())
  const a = emoji('a', '2026-10-12T15:00:00Z')
  const b = emoji('b', '2026-10-16T01:00:00Z', 'Bob') // Friday in UTC, Thursday evening in New York
  const other = emoji('other', '2026-10-24T12:00:00Z')
  const all = [a, b, other]
  await h.sync(all)
  assert.deepEqual(h.writes().map(([, , thread, sender]) => [thread, sender]), [
    [undefined, 'Week of October 9, 2026'], [ts(1), '2026-10-12'],
    [undefined, 'Week of October 16, 2026'], [ts(3), '2026-10-16'],
    [undefined, 'Week of October 23, 2026'], [ts(5), '2026-10-24'],
  ])
  const before = h.status()
  const rules = { weekStartsOn: 1, timeZone: 'America/New_York' }
  assert.throws(() => refileWeeks(before, ['2026-10-12'], rules), { message: 'no such week: 2026-10-12' })
  const interrupted = structuredClone(before)
  interrupted.slots[weekThread('2026-10-09')].pending = { slot: null, hash: '', at: 0 }
  assert.throws(() => refileWeeks(interrupted, ['2026-10-09'], rules),
    { message: 'unresolved Slack post in week 2026-10-09; let a run resolve it before reposting' })

  h.load(refileWeeks(before, ['2026-10-16', '2026-10-09'], rules))
  assert.deepEqual(h.state().deleting, [ts(2), ts(1), ts(4), ts(3)])
  assert.deepEqual(Object.keys(h.status().slots), [weekThread('2026-10-23')])
  h.reset()
  let removals = 0
  h.fail(call => call.method === 'chat.delete' && ++removals === 3 ? { body: { ok: false, error: 'internal_error' } } : undefined)
  await assert.rejects(h.sync(all, rules), { message: 'chat.delete: internal_error' })
  assert.deepEqual(h.state().deleting, [ts(4), ts(3)])
  h.fail()
  h.reset()
  await h.sync(all, rules)
  assert.deepEqual(h.writes(), [
    ['remove', ts(4)], ['remove', ts(3)],
    ['post', '*2 emoji added*\n\n• Alice — :a:\n• Bob — :b:', undefined, 'Week of October 12, 2026'],
    ['post', '*1 emoji added*\n\n• Alice — :a:', ts(7), '2026-10-12'],
    ['post', '*1 emoji added*\n\n• Bob — :b:', ts(7), '2026-10-15'],
  ])
  assert.deepEqual(Object.keys(h.state().weeks).sort(), ['2026-10-12', '2026-10-23'])
  assert.deepEqual(h.state().weeks['2026-10-23'], before.weeks['2026-10-23'])
  assert.deepEqual(h.status().slots[weekThread('2026-10-23')], before.slots[weekThread('2026-10-23')])
  assert.equal(h.state().deleting, undefined)
  h.reset()
  await h.sync(all, rules)
  assert.deepEqual(h.slack.calls, [])
})

test('new OP and daily reply, then a quiet rerun makes no Slack calls and changes nothing', async () => {
  const h = harness(empty())
  const one = emoji('one', '2026-10-09T10:00:00Z')
  assert.equal(await h.sync([one]), 'posted 1 new emoji in weekly threads')
  assert.deepEqual(h.writes(), [
    ['post', '*1 emoji added*\n\n• Alice — :one:', undefined, 'Week of October 9, 2026'],
    ['post', '*1 emoji added*\n\n• Alice — :one:', ts(1), '2026-10-09'],
  ])
  const status = h.status()
  h.reset()
  assert.equal(await h.sync([one]), 'no new emoji')
  assert.deepEqual(h.slack.calls, [])
  assert.deepEqual(h.status(), status)
})

test('posts carry their thread and slot in metadata, so an interrupted run can find them', async () => {
  const h = harness(empty())
  await h.sync([emoji('one', '2026-10-09T10:00:00Z')])
  const body = '*1 emoji added*\n\n• Alice — :one:'
  const thread = weekThread('2026-10-09')
  assert.deepEqual(h.slack.calls.filter(c => c.method === 'chat.postMessage').map(c => c.body.metadata), [
    { event_type: 'thrds_slot', event_payload: { thrds_key: thread, thrds_slot: '', thrds_hash: msgHash(tagSlot(body, thread, null)) } },
    { event_type: 'thrds_slot', event_payload: { thrds_key: thread, thrds_slot: '2026-10-09', thrds_hash: msgHash(tagSlot(body, thread, '2026-10-09')) } },
  ])
})

test('same-second additions edit existing OP and day without duplicating posts', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09T10:00:00Z')
  const b = emoji('two', '2026-10-09T10:00:00Z')
  await h.sync([a])
  h.reset()
  await h.sync([a, b])
  const body = '*2 emoji added*\n\n• Alice — :one: :two:'
  assert.deepEqual(h.writes(), [['edit', ts(1), body], ['edit', ts(2), body]])
})

test('next day adds a reply; next week adds a new root', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09')
  const b = emoji('two', '2026-10-10')
  const c = emoji('three', '2026-10-16')
  await h.sync([a])
  h.reset()
  await h.sync([a, b, c])
  assert.deepEqual(h.writes(), [
    ['edit', ts(1), '*2 emoji added*\n\n• Alice — :one: :two:'],
    ['post', '*1 emoji added*\n\n• Alice — :two:', ts(1), '2026-10-10'],
    ['post', '*1 emoji added*\n\n• Alice — :three:', undefined, 'Week of October 16, 2026'],
    ['post', '*1 emoji added*\n\n• Alice — :three:', ts(4), '2026-10-16'],
  ])
})

test('backfill adoption has no old daily replies or duplicated roots', async () => {
  const one = emoji('one', '2026-10-09')
  const status = empty()
  status.since = time('2026-10-10')
  status.seen = [emojiKey(one)]
  status.weeks['2026-10-09'] = { emoji: [one] }
  status.slots[weekThread('2026-10-09')] = { channel: 'C', parent: rec('2026-10-09', null, 'backfill-op', rollupBody([one])), slots: {} }
  const h = harness(status)
  assert.equal(await h.sync([one]), 'no new emoji')
  assert.deepEqual(h.slack.calls, [])
  assert.deepEqual(h.status(), status)
})

test('deleted emoji remain in captured history', async () => {
  const h = harness(empty())
  await h.sync([emoji('one', '2026-10-09')])
  const before = h.status()
  h.reset()
  await h.sync([])
  const body = '*0 emoji added*'
  assert.deepEqual(h.writes(), [['edit', ts(1), body], ['edit', ts(2), body]])
  before.weeks['2026-10-09'].emoji[0].unavailable = 'deleted'
  before.slots[weekThread('2026-10-09')] = { channel: 'C', parent: rec('2026-10-09', null, ts(1), body), slots: { '2026-10-09': rec('2026-10-09', '2026-10-09', ts(2), body) } }
  assert.deepEqual(h.status(), before)
})

test('edit failure retries the edit without reposting the saved OP', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09')
  const b = emoji('two', '2026-10-10')
  await h.sync([a])
  h.fail(refuse('chat.update', 'internal_error'))
  await assert.rejects(h.sync([a, b]), { message: 'chat.update: internal_error' })
  h.fail()
  h.reset()
  await h.sync([a, b])
  assert.deepEqual(h.writes(), [
    ['edit', ts(1), '*2 emoji added*\n\n• Alice — :one: :two:'],
    ['post', '*1 emoji added*\n\n• Alice — :two:', ts(1), '2026-10-10'],
  ])
})

test('a week OP deleted by hand fails the run rather than being reposted out of order', async () => {
  const h = harness(empty())
  const a = emoji('one', '2026-10-09')
  await h.sync([a])
  h.slack.messages.splice(h.slack.messages.findIndex(m => m.ts === ts(1)), 1)
  h.reset()
  await assert.rejects(h.sync([a, emoji('two', '2026-10-10')]), { message: 'chat.update: message_not_found' })
  assert.deepEqual(h.posts(), [])
})

test('a post that landed before its run failed is found and adopted, not sent twice', async () => {
  const h = harness(empty())
  const rows = [emoji('one', '2026-10-09')]
  const body = '*1 emoji added*\n\n• Alice — :one:'
  const thread = weekThread('2026-10-09')
  h.fail(call => {
    if (call.method !== 'chat.postMessage') return undefined
    h.fail()
    ;(h.slack.routes['chat.postMessage'] as (call: Call) => Reply)(call)
    throw timeoutError()
  })
  await assert.rejects(h.sync(rows), { message: 'chat.postMessage: timeout' })
  assert.deepEqual(h.status().slots[thread], { channel: 'C', slots: {}, pending: { slot: null, hash: msgHash(tagSlot(body, thread, null)), at: 100 } })
  h.reset()
  await h.sync(rows)
  assert.deepEqual(h.slack.calls.map(c => c.method), ['auth.test', 'conversations.history', 'chat.postMessage'])
  assert.deepEqual(h.writes(), [['post', body, ts(1), '2026-10-09']])
  assert.deepEqual(h.status().slots[thread], { channel: 'C', parent: rec('2026-10-09', null, ts(1), body), slots: { '2026-10-09': rec('2026-10-09', '2026-10-09', ts(2), body) } })
})

test('a post that never landed is sent once more', async () => {
  const h = harness(empty())
  const rows = [emoji('one', '2026-10-09')]
  const body = '*1 emoji added*\n\n• Alice — :one:'
  h.fail(call => {
    if (call.method !== 'chat.postMessage') return undefined
    h.fail()
    throw timeoutError()
  })
  await assert.rejects(h.sync(rows), { message: 'chat.postMessage: timeout' })
  h.reset()
  await h.sync(rows)
  assert.deepEqual(h.slack.calls.map(c => c.method), ['auth.test', 'conversations.history', 'chat.postMessage', 'chat.postMessage'])
  assert.deepEqual(h.writes(), [['post', body, undefined, 'Week of October 9, 2026'], ['post', body, ts(1), '2026-10-09']])
})

test('a day reply adopted after a crash stays one reply when `person-day` is on', async () => {
  const one = emoji('one', '2026-10-09T10:00:00Z')
  const body = rollupBody([one])
  const thread = weekThread('2026-10-09')
  const status = { ...empty(), seen: [emojiKey(one)], weeks: { '2026-10-09': { emoji: [one] } } }
  status.slots[thread] = { channel: 'C', parent: rec('2026-10-09', null, ts(1), body), slots: {},
    pending: { slot: '2026-10-09', hash: msgHash(tagSlot(body, thread, '2026-10-09')), at: 100 } }
  const h = harness(status, [
    { ts: ts(1), text: body, bot_id: 'B_BOT' },
    { ts: ts(2), text: body, bot_id: 'B_BOT', thread_ts: ts(1), metadata: { event_type: 'thrds_slot', event_payload: { thrds_key: thread, thrds_slot: '2026-10-09' } } },
  ])
  await h.sync([one], { presentation: { threadReplies: 'person-day' } })
  assert.deepEqual(h.writes(), [])
  assert.deepEqual(h.status().slots[thread], { channel: 'C', parent: rec('2026-10-09', null, ts(1), body), slots: { '2026-10-09': rec('2026-10-09', '2026-10-09', ts(2), body) } })
})

test('version 1 state migrates to slot records that the next run skips', async () => {
  const one = emoji('one', '2026-10-09T10:00:00Z')
  const two = emoji('two', '2026-10-10T10:00:00Z', 'Bob')
  const presentation = { threadReplies: 'person-day' as const }
  const body = rollupBody([one, two], presentation)
  const day = rollupBody([one], presentation)
  const pinned = pinnedLeaderboardPost([one, two], presentation)
  const legacy: LegacyDigestState = { channel: 'C', since: time('2026-10-09'), seen: [emojiKey(one), emojiKey(two)],
    weeks: { '2026-10-09': { emoji: [one, two], timeZone: 'America/New_York', op: { ts: '1.0', text: body },
      days: { '2026-10-09': { ts: '2.0', text: day }, '2026-10-10/U-Bob': { ts: '3.0', text: ':two:' } } } },
    leaderboard: { ts: 'pin', text: pinned } }
  const thread = weekThread('2026-10-09')
  const status = migrateDigest(legacy)
  assert.deepEqual(status, { version: 2, channel: 'C', since: legacy.since, seen: legacy.seen,
    weeks: { '2026-10-09': { emoji: [one, two], timeZone: 'America/New_York' } },
    slots: {
      [thread]: { channel: 'C', parent: { ts: '1.0', hash: msgHash(tagSlot(body, thread, null)) }, slots: {
        '2026-10-09': { ts: '2.0', hash: msgHash(tagSlot(day, thread, '2026-10-09')) },
        '2026-10-10/U-Bob': { ts: '3.0', hash: msgHash(tagSlot(':two:', thread, '2026-10-10/U-Bob')) },
      } },
      'leaderboard:pin': { channel: 'C', parent: { ts: 'pin', hash: msgHash(tagSlot(pinned, 'leaderboard:pin', null)) }, slots: {} },
    } })
  const h = harness(status)
  assert.equal(await h.sync([one, two], { presentation, leaderboardTs: 'pin' }), 'no new emoji')
  assert.deepEqual(h.slack.calls, [])
  assert.deepEqual(h.status(), status)
  assert.throws(() => migrateDigest({ ...legacy, pending: { week: '2026-10-09', text: body } }),
    { message: 'Unresolved Slack post for 2026-10-09/OP; inspect before retrying' })
})

test('unbootstrapped channel fails closed', async () => {
  const h = harness(undefined)
  await assert.rejects(h.sync([]), { message: 'Backfill must be bootstrapped before daily posting' })
  assert.deepEqual(h.slack.calls, [])
})

test('adopts an existing pinned message by editing it once, never posts a replacement', async () => {
  const h = harness(empty(), [{ ts: 'pinned-ts', text: 'made by hand', bot_id: 'B_BOT' }])
  const body = `*0 custom emoji* all-time, from 0 people${LEADERBOARD}`
  assert.equal(await h.sync([], { leaderboardTs: 'pinned-ts' }), 'updated leaderboard; no new emoji')
  assert.deepEqual(h.writes(), [['edit', 'pinned-ts', body]])
  assert.deepEqual(h.status().slots['leaderboard:pinned-ts'], { channel: 'C', parent: postedRecord('leaderboard:pinned-ts', null, 'pinned-ts', body), slots: {} })
  h.reset()
  assert.equal(await h.sync([], { leaderboardTs: 'pinned-ts' }), 'no new emoji')
  assert.deepEqual(h.slack.calls, [])
})

test('pinned counts track deletions and ranking changes even when no new emoji were added', async () => {
  const a = emoji('one', '2026-10-01', 'Alice')
  const b = emoji('two', '2026-10-01', 'Bob')
  const c = emoji('three', '2026-10-01', 'Bob')
  const h = harness(empty(), [{ ts: 'pin', text: '', bot_id: 'B_BOT' }])
  await h.sync([a, b, c], { leaderboardTs: 'pin' })
  h.reset()
  assert.equal(await h.sync([a], { leaderboardTs: 'pin' }), 'updated leaderboard; no new emoji')
  assert.deepEqual(h.writes(), [['edit', 'pin', `*1 custom emoji* all-time, from 1 person\nAlice — 1${LEADERBOARD}`]])
  h.reset()
  await h.sync([b], { leaderboardTs: 'pin' })
  assert.deepEqual(h.writes(), [['edit', 'pin', `*1 custom emoji* all-time, from 1 person\nBob — 1${LEADERBOARD}`]])
})

test('failed pinned edits retry the same message without caching success or posting', async () => {
  const h = harness(empty(), [{ ts: 'pin', text: '', bot_id: 'B_BOT' }])
  h.fail(refuse('chat.update', 'internal_error'))
  await assert.rejects(h.sync([], { leaderboardTs: 'pin' }), { message: 'chat.update: internal_error' })
  assert.deepEqual(h.status().slots, {})
  h.fail()
  h.reset()
  await h.sync([], { leaderboardTs: 'pin' })
  assert.deepEqual(h.writes(), [['edit', 'pin', `*0 custom emoji* all-time, from 0 people${LEADERBOARD}`]])
})

test('a pinned message deleted by hand fails the run instead of being reposted', async () => {
  const h = harness(empty())
  await assert.rejects(h.sync([], { leaderboardTs: 'pin' }), { message: 'chat.update: message_not_found' })
  assert.deepEqual(h.posts(), [])
})

test('an unconfigured run never edits a saved pinned target; a new target is explicitly adopted', async () => {
  const h = harness({ ...empty(), slots: { 'leaderboard:old-pin': { channel: 'C', parent: { ts: 'old-pin', hash: 'old' }, slots: {} } } },
    [{ ts: 'new-pin', text: '', bot_id: 'B_BOT' }])
  await h.sync([])
  assert.deepEqual(h.slack.calls, [])
  await h.sync([], { leaderboardTs: 'new-pin' })
  assert.deepEqual(h.writes(), [['edit', 'new-pin', `*0 custom emoji* all-time, from 0 people${LEADERBOARD}`]])
})

test('a backfill joins a from-now state once, beside weeks posted live since', () => {
  const init: DigestStatus = { version: 2, channel: 'C', since: 100, seen: ['a'], weeks: {}, slots: {} }
  const early = { ...emoji('early', '2026-01-02'), created: 50 }
  const backfill: DigestStatus = { ...init, seen: ['a', 'b'], weeks: { '2026-01-02': { emoji: [early] } },
    periods: { 2025: { emoji: [early] } }, slots: {
      [weekThread('2026-01-02')]: { slots: {}, parent: { ts: '1.0', hash: 'x' } },
      [periodThread('2025')]: { slots: {}, parent: { ts: '0.5', hash: 'y' } },
    } }
  const pin = { 'leaderboard:3.0': { slots: {}, parent: { ts: '3.0', hash: 'l' } } }
  const live = { ...init, seen: ['a', 'c'], weeks: { '2026-10-23': { emoji: [{ ...early, name: 'late', created: 150 }] } },
    slots: { ...pin, [weekThread('2026-10-23')]: { slots: {}, parent: { ts: '4.0', hash: 'z' } } } }
  assert.deepEqual(bootstrapped(live, backfill), {
    ...live, seen: ['a', 'c', 'b'], weeks: { ...live.weeks, ...backfill.weeks }, periods: backfill.periods,
    slots: { ...live.slots, ...backfill.slots },
  })
  const merged = bootstrapped(init, backfill) as DigestStatus
  assert.deepEqual([
    bootstrapped(undefined, backfill) === backfill,
    bootstrapped(undefined, init) === init,
    bootstrapped(init, init),
    bootstrapped(merged, { ...backfill, weeks: {}, slots: {} }),
    bootstrapped({ ...init, weeks: { '2026-01-02': { emoji: [] } } }, backfill),
    bootstrapped({ ...init, slots: { [periodThread('2025')]: { slots: {} } } }, backfill),
    bootstrapped({ ...init, channel: 'D' }, backfill),
    bootstrapped({ ...init, since: 99 }, backfill),
  ], [
    true,
    true,
    'already bootstrapped',
    'already bootstrapped: history already posted',
    'already bootstrapped: week:2026-01-02 already tracked',
    'already bootstrapped: year:2025 already tracked',
    'already bootstrapped: different channel',
    'already bootstrapped: since 99 != 100',
  ])
})

test('history schedules: periods by local date, starts on boundaries of both neighboring intervals', () => {
  const ny = { weekStartsOn: 1, timeZone: 'America/New_York' }
  assert.deepEqual(['2026-01-01T04:59:59Z', '2026-01-01T05:00:00Z', '2026-03-01T04:59:59Z', '2026-03-01T05:00:00Z'].map(t =>
    [periodKey(time(t), 'year', ny), periodKey(time(t), 'month', ny), periodKey(time(t), 'week', ny)]), [
    ['2025', '2025-12', '2025-12-29'],
    ['2026', '2026-01', '2025-12-29'],
    ['2026', '2026-02', '2026-02-23'],
    ['2026', '2026-03', '2026-02-23'],
  ])
  assert.deepEqual(['2025', '2026-03', '2026-10-09'].map(threadSender), ['2025', 'March 2026', 'Week of October 9, 2026'])
  assert.deepEqual(parseHistory([{ start: '2022-01-01', every: 'year' }, { start: '2026-01-01', every: 'month' }, { start: '2027-01-01', every: 'week' }]),
    [{ start: '2022-01-01', every: 'year' }, { start: '2026-01-01', every: 'month' }, { start: '2027-01-01', every: 'week' }])
  const refusal = (history: unknown, weekStartsOn?: number) => {
    try {
      parseHistory(history, weekStartsOn)
      return undefined
    } catch (e) {
      return (e as Error).message
    }
  }
  assert.deepEqual([
    refusal([]),
    refusal([{ start: '2026-02-30', every: 'month' }]),
    refusal([{ start: '2026-01-01', every: 'day' }]),
    refusal([{ start: '2026-02-01', every: 'year' }]),
    refusal([{ start: '2026-01-02', every: 'week' }], 1),
    refusal([{ start: '2026-01-01', every: 'month' }, { start: '2026-01-01', every: 'week' }]),
    refusal([{ start: '2025-01-01', every: 'year' }, { start: '2026-03-01', every: 'month' }]),
    refusal([{ start: '2026-01-01', every: 'month' }, { start: '2026-10-02', every: 'week' }]),
    refusal([{ start: '2026-01-01', every: 'month' }, { start: '2026-05-01', every: 'week' }]),
  ], [
    'history must be a non-empty list of { start, every }',
    'history[0]: invalid start 2026-02-30',
    'history[0]: every must be one of year, month, week',
    'history[0]: 2026-02-01 does not start a year',
    'history[0]: 2026-01-02 does not start a week',
    'history[1]: starts must increase',
    'history[1]: 2026-03-01 does not start a year',
    'history[1]: 2026-10-02 does not start a month',
    undefined, // a Friday, so both a month and a (Friday-start) week begin
  ])
})

test('backfilled years and months are adopted silently, then kept current as their emoji change', async () => {
  const a = emoji('a', '2025-03-04'), b = emoji('b', '2026-02-10', 'Bob'), b2 = emoji('b2', '2026-02-11', 'Bob')
  const status = empty()
  status.seen = [a, b, b2].map(emojiKey)
  status.periods = { 2025: { emoji: [a] }, '2026-02': { emoji: [b, b2] } }
  status.slots[periodThread('2025')] = { channel: 'C', parent: postedRecord(periodThread('2025'), null, 'year-op', rollupBody([a])), slots: {} }
  status.slots[periodThread('2026-02')] = { channel: 'C', parent: postedRecord(periodThread('2026-02'), null, 'month-op', rollupBody([b, b2])), slots: {} }
  const h = harness(status, [{ ts: 'year-op', text: rollupBody([a]), bot_id: 'B_BOT' }, { ts: 'month-op', text: rollupBody([b, b2]), bot_id: 'B_BOT' }])
  assert.equal(await h.sync([a, b, b2]), 'no new emoji')
  assert.deepEqual(h.slack.calls, [])
  assert.deepEqual(h.status(), status)
  await h.sync([a, b2])
  assert.deepEqual(h.writes(), [['edit', 'month-op', '*1 emoji added*\n\n• Bob — :b2:']])
  assert.deepEqual(h.state().periods!['2026-02'].emoji.map(e => [e.name, e.unavailable ?? null]), [['b', 'deleted'], ['b2', null]])
  h.reset()
  const c = emoji('c', '2026-10-12')
  await h.sync([a, b2, c])
  assert.deepEqual(Object.keys(h.state().weeks), ['2026-10-09'])
  assert.deepEqual(h.posts().map(([, thread, sender]) => [thread, sender]), [[undefined, 'Week of October 9, 2026'], [ts(1), '2026-10-12']])
})

test('person-day replies post per contributor under their name and avatar; days already posted stay single replies', async () => {
  const h = harness(empty())
  const presentation = { threadReplies: 'person-day' as const, avatarEmoji: { 'U-Alice': 'alice' }, contributorNames: { 'U-Alice': 'Al' } }
  const legacy = emoji('legacy', '2026-10-09T10:00:00Z')
  await h.sync([legacy])
  const thread = () => h.status().slots[weekThread('2026-10-09')]
  assert.deepEqual(Object.keys(thread().slots), ['2026-10-09'])

  const late = emoji('late', '2026-10-09T11:00:00Z', 'Bob')
  const a = emoji('a', '2026-10-10T10:00:00Z')
  const b = emoji('b', '2026-10-10T11:00:00Z', 'Bob')
  const c = emoji('c', '2026-10-10T12:00:00Z')
  h.reset()
  await h.sync([legacy, late, a, b, c], { presentation })
  assert.deepEqual(h.posts(), [
    [':a: :c:', ts(1), 'Al · Oct 10', { icon_emoji: ':alice:' }],
    [':b:', ts(1), 'Bob · Oct 10', {}],
  ])
  assert.deepEqual(Object.keys(thread().slots).sort(), ['2026-10-09', '2026-10-10/U-Alice', '2026-10-10/U-Bob'])
  assert.deepEqual(thread().slots['2026-10-09'], rec('2026-10-09', '2026-10-09', ts(2), rollupBody([legacy, late], presentation)))

  const d = emoji('d', '2026-10-10T13:00:00Z', 'Bob')
  h.reset()
  await h.sync([legacy, late, a, b, c, d], { presentation })
  assert.deepEqual(h.posts(), [])
  assert.deepEqual(thread().slots['2026-10-10/U-Bob'], rec('2026-10-09', '2026-10-10/U-Bob', ts(4), ':b: :d:'))

  // A badged photo wins over the avatar emoji, and is only made for a new post.
  h.reset()
  const asked: string[] = []
  const avatarUrl = async (id: string) => { asked.push(id); return id === 'U-Alice' ? 'https://bot.example/avatars/a.png' : null }
  const all = [legacy, late, a, b, c, d, emoji('e', '2026-10-11T10:00:00Z'), emoji('f', '2026-10-11T11:00:00Z', 'Bob')]
  await h.sync(all, { presentation, avatarUrl })
  assert.deepEqual(h.posts(), [
    [':e:', ts(1), 'Al · Oct 11', { icon_url: 'https://bot.example/avatars/a.png' }],
    [':f:', ts(1), 'Bob · Oct 11', {}],
  ])
  assert.deepEqual(asked, ['U-Alice', 'U-Bob'])
})
