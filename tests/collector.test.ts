import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { collect, enqueue, inlineEmoji, RateLimited, status, type SlackMessage } from '../src/collector'
import { toTs } from '../src/intervals'

/** Minimal D1 over node:sqlite, with the real migration. */
function d1() {
  const db = new DatabaseSync(':memory:')
  for (const file of ['0001_init.sql', '0002_rescan.sql']) db.exec(readFileSync(new URL(`../migrations/usage/${file}`, import.meta.url), 'utf8'))
  class Stmt {
    constructor(readonly sql: string, readonly params: any[] = []) {}
    bind(...params: any[]) { return new Stmt(this.sql, params) }
    async all() { return { results: db.prepare(this.sql).all(...this.params) } }
    async first() { return db.prepare(this.sql).get(...this.params) ?? null }
    async run() { return this.runSync() }
    runSync() { return { meta: { changes: Number(db.prepare(this.sql).run(...this.params).changes) } } }
  }
  const api = {
    prepare: (sql: string) => new Stmt(sql),
    batch: async (stmts: Stmt[]) => {
      db.exec('BEGIN')
      try { const out = stmts.map(s => s.runSync()); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
  return { d1: api as unknown as D1Database, rows: (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as any[] }
}

const T0 = 1_760_000_000
const ts = (offset: number) => `${T0 + offset}.000100`

interface FakeChannel { id: string, name: string, created: number, messages: SlackMessage[], is_ext_shared?: boolean, conversation_host_id?: string }

function fakeSlack(channels: FakeChannel[], pageSize = 2) {
  const calls: { method: string, params: Record<string, string> }[] = []
  let rateLimit = false
  const slack = async (method: string, params: Record<string, string>) => {
    calls.push({ method, params })
    if (rateLimit) throw new RateLimited(90)
    if (method === 'conversations.list') return { ok: true, channels: channels.map(({ messages: _, ...c }) => c) }
    const ch = channels.find(c => c.id === params.channel)!
    if (method === 'conversations.history') {
      const top = ch.messages.filter(m => !m.thread_ts || m.thread_ts === m.ts)
        .filter(m => params.inclusive === 'true'
          ? Number(m.ts) >= Number(params.oldest) && Number(m.ts) <= Number(params.latest)
          : Number(m.ts) > Number(params.oldest) && Number(m.ts) < Number(params.latest))
        .sort((a, b) => Number(b.ts) - Number(a.ts))
      return { ok: true, messages: top.slice(0, pageSize), has_more: top.length > pageSize }
    }
    if (method === 'conversations.replies') {
      const thread = ch.messages.filter(m => m.ts === params.ts || m.thread_ts === params.ts).sort((a, b) => Number(a.ts) - Number(b.ts))
      if (!thread.length) throw new Error('conversations.replies: thread_not_found')
      return { ok: true, messages: thread }
    }
    throw new Error(`unexpected ${method}`)
  }
  return { slack, calls, history: () => calls.filter(c => c.method === 'conversations.history').map(c => [c.params.channel, c.params.oldest, c.params.latest]),
    limit: (on: boolean) => { rateLimit = on } }
}

const msg = (offset: number, extra: Partial<SlackMessage> = {}): SlackMessage => ({ ts: ts(offset), user: 'U1', ...extra })

function workspace(): FakeChannel[] {
  return [
    { id: 'CA', name: 'alpha', created: T0, messages: [
      msg(10, { reactions: [{ name: 'parrot', count: 2, users: ['U2', 'U3'] }] }),
      msg(20, { text: 'hi :parrot: :parrot: :wave::skin-tone-2:' }),
      msg(30, { reply_count: 2, latest_reply: ts(32) }),
      msg(31, { thread_ts: ts(30), user: 'U2', blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'emoji', name: 'tada' }] }] }] }),
      msg(32, { thread_ts: ts(30), user: 'X9', user_team: 'TOTHER', reactions: [{ name: 'tada', count: 3, users: ['U1'] }] }),
      msg(40),
      msg(50),
    ] },
    { id: 'CB', name: 'beta', created: T0 + 25, is_ext_shared: true, conversation_host_id: 'TOTHER', messages: [msg(26, { bot_id: 'B1', user: undefined }), msg(45)] },
  ]
}

const now = T0 + 100

test('inline emoji come from rich-text blocks when present, else `:name:` tokens', () => {
  assert.deepEqual([...inlineEmoji({ text: 'a :parrot: b :parrot::skin-tone-2: 10:30' })], [['parrot', 2], ['skin-tone-2', 1]])
  assert.deepEqual([...inlineEmoji({ text: ':ignored:', blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [
    { type: 'emoji', name: 'tada' }, { type: 'text', text: 'x' }, { type: 'emoji', name: 'tada' }] }] }] })], [['tada', 2]])
})

test('an all-channel job fills history once, threads included, clamped to channel creation', async () => {
  const { d1: db, rows } = d1()
  const fake = fakeSlack(workspace())
  await enqueue(db, { oldest: T0 - 1000, latest: now }, now)
  assert.deepEqual(await collect(db, fake.slack, { now, budget: 100 }), { stopped: 'idle', calls: 6, pages: 4, threads: 1 })
  assert.deepEqual(fake.history(), [
    ['CA', toTs(T0), toTs(now)], ['CB', toTs(T0 + 25), toTs(now)], ['CA', toTs(T0), ts(40)], ['CA', toTs(T0), ts(20)],
  ])
  assert.deepEqual(rows('SELECT channel, ts, thread_ts, author, author_team, bot_id FROM messages ORDER BY channel, ts').map(r => ({ ...r })), [
    { channel: 'CA', ts: ts(10), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
    { channel: 'CA', ts: ts(20), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
    { channel: 'CA', ts: ts(30), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
    { channel: 'CA', ts: ts(31), thread_ts: ts(30), author: 'U2', author_team: null, bot_id: null },
    { channel: 'CA', ts: ts(32), thread_ts: ts(30), author: 'X9', author_team: 'TOTHER', bot_id: null },
    { channel: 'CA', ts: ts(40), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
    { channel: 'CA', ts: ts(50), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
    { channel: 'CB', ts: ts(26), thread_ts: null, author: null, author_team: null, bot_id: 'B1' },
    { channel: 'CB', ts: ts(45), thread_ts: null, author: 'U1', author_team: null, bot_id: null },
  ])
  assert.deepEqual(rows('SELECT channel, ts, name, count, users FROM reactions ORDER BY ts').map(r => ({ ...r })), [
    { channel: 'CA', ts: ts(10), name: 'parrot', count: 2, users: '["U2","U3"]' },
    { channel: 'CA', ts: ts(32), name: 'tada', count: 3, users: '["U1"]' },
  ])
  assert.deepEqual(rows('SELECT ts, name, count FROM inline_emoji ORDER BY ts, name').map(r => ({ ...r })), [
    { ts: ts(20), name: 'parrot', count: 2 }, { ts: ts(20), name: 'skin-tone-2', count: 1 }, { ts: ts(20), name: 'wave', count: 1 },
    { ts: ts(31), name: 'tada', count: 1 },
  ])
  assert.deepEqual(rows('SELECT channel, oldest, latest FROM coverage ORDER BY channel').map(r => ({ ...r })), [
    { channel: 'CA', oldest: toTs(T0), latest: toTs(now) },
    { channel: 'CB', oldest: toTs(T0 + 25), latest: toTs(now) },
  ])
  const s = await status(db)
  assert.deepEqual(s.jobs.map(j => ({ id: j.id, channels: j.channels, remainingGaps: j.remainingGaps, done: !!j.completed_at })),
    [{ id: 1, channels: 'all', remainingGaps: 0, done: true }])
  assert.equal(s.pendingThreads, 0)
})

test('interrupted runs resume without refetching, and the result matches one uninterrupted run', async () => {
  const one = d1(), many = d1()
  const fakeOne = fakeSlack(workspace()), fakeMany = fakeSlack(workspace())
  await enqueue(one.d1, { oldest: T0 - 1000, latest: now }, now)
  await enqueue(many.d1, { oldest: T0 - 1000, latest: now }, now)
  await collect(one.d1, fakeOne.slack, { now, budget: 100 })
  const stops = []
  for (let i = 0; i < 20; i++) {
    const r = await collect(many.d1, fakeMany.slack, { now, budget: 2 })
    stops.push(r.stopped)
    if (r.stopped === 'idle') break
  }
  assert.deepEqual(stops, ['budget', 'budget', 'idle'])
  assert.deepEqual(fakeMany.history(), fakeOne.history())
  for (const table of ['messages', 'reactions', 'inline_emoji', 'coverage']) {
    const q = `SELECT * FROM ${table} ORDER BY 1, 2, 3`
    const strip = (r: any) => { const { observed_at: _, scanned_at: __, first_observed_at: ___, ...rest } = r; return rest }
    assert.deepEqual(many.rows(q).map(strip), one.rows(q).map(strip), table)
  }
})

test('extending lookback scans only the newly requested range, for only the requested channels', async () => {
  const { d1: db, rows } = d1()
  const fake = fakeSlack(workspace())
  await enqueue(db, { channels: ['CA'], oldest: T0 + 35, latest: now }, now)
  await collect(db, fake.slack, { now, budget: 100 })
  assert.deepEqual(fake.history(), [['CA', toTs(T0 + 35), toTs(now)]])
  await enqueue(db, { channels: ['CA'], oldest: T0 + 15, latest: now }, now)
  await collect(db, fake.slack, { now: now + 1, budget: 100 })
  assert.deepEqual(fake.history().slice(1), [['CA', toTs(T0 + 15), toTs(T0 + 35)]])
  assert.deepEqual(rows('SELECT channel, oldest, latest FROM coverage').map(r => ({ ...r })), [{ channel: 'CA', oldest: toTs(T0 + 15), latest: toTs(now) }])
  assert.deepEqual(rows("SELECT DISTINCT channel FROM messages").map(r => r.channel), ['CA'])
})

test('hourly refresh picks up new messages, reaction changes, deleted messages and deleted replies', async () => {
  const { d1: db, rows } = d1()
  const channels = workspace()
  const fake = fakeSlack(channels)
  await enqueue(db, { channels: ['CA'], oldest: T0, latest: now }, now)
  await collect(db, fake.slack, { now, budget: 100 })
  const ca = channels[0]
  ca.messages = ca.messages.filter(m => m.ts !== ts(40) && m.ts !== ts(31))
  ca.messages.find(m => m.ts === ts(10))!.reactions = [{ name: 'parrot', count: 3, users: ['U2', 'U3', 'U4'] }]
  ca.messages.find(m => m.ts === ts(30))!.reply_count = 1
  ca.messages.push(msg(150))
  const later = now + 3600
  assert.equal((await collect(db, fake.slack, { now: later, budget: 100 })).stopped, 'idle')
  // The thread's latest_reply did not advance, so its reply deletion is only seen once replies are re-read.
  assert.deepEqual(rows("SELECT ts FROM messages WHERE channel = 'CA' ORDER BY ts").map(r => r.ts), [ts(10), ts(20), ts(30), ts(31), ts(32), ts(50), ts(150)])
  assert.deepEqual(rows("SELECT count, users FROM reactions WHERE ts = ?", ts(10)).map(r => ({ ...r })), [{ count: 3, users: '["U2","U3","U4"]' }])
  ca.messages.find(m => m.ts === ts(30))!.latest_reply = ts(33)
  ca.messages.push(msg(33, { thread_ts: ts(30) }))
  await collect(db, fake.slack, { now: later + 3600, budget: 100 })
  assert.deepEqual(rows("SELECT ts FROM messages WHERE channel = 'CA' AND thread_ts = ? AND ts != thread_ts ORDER BY ts", ts(30)).map(r => r.ts), [ts(32), ts(33)])
  assert.deepEqual(rows('SELECT channel, oldest, latest FROM coverage').map(r => ({ ...r })), [{ channel: 'CA', oldest: toTs(T0), latest: toTs(later + 3600) }])
})

test('a rescan job re-reads covered history, resumably, and picks up changes there', async () => {
  const { d1: db, rows } = d1()
  const channels = workspace()
  const fake = fakeSlack(channels)
  await enqueue(db, { channels: ['CA'], oldest: T0, latest: now }, now)
  await collect(db, fake.slack, { now, budget: 100 })
  const before = fake.history().length
  channels[0].messages.find(m => m.ts === ts(10))!.reactions = []
  await enqueue(db, { channels: ['CA'], oldest: T0, latest: now, rescan: true }, now)
  const stops = []
  for (let i = 0; i < 10; i++) {
    const r = await collect(db, fake.slack, { now: now + 1, budget: 1 })
    stops.push(r.stopped)
    if (r.stopped === 'idle') break
  }
  assert.deepEqual(stops, ['budget', 'budget', 'idle'])
  assert.deepEqual(fake.history().slice(before), [['CA', toTs(T0), toTs(now)], ['CA', toTs(T0), ts(40)], ['CA', toTs(T0), ts(20)]])
  assert.deepEqual(rows("SELECT ts FROM reactions WHERE channel = 'CA' ORDER BY ts").map(r => r.ts), [ts(32)])
  assert.deepEqual((await status(db)).jobs.map(j => ({ id: j.id, rescan: j.rescan, remainingGaps: j.remainingGaps, done: !!j.completed_at })),
    [{ id: 1, rescan: 0, remainingGaps: 0, done: true }, { id: 2, rescan: 1, remainingGaps: 0, done: true }])
})

test('a channel that leaves the public listing is purged', async () => {
  const { d1: db, rows } = d1()
  const channels = workspace()
  const fake = fakeSlack(channels)
  await enqueue(db, { oldest: T0, latest: now }, now)
  await collect(db, fake.slack, { now, budget: 100 })
  channels.splice(1, 1)
  await collect(db, fake.slack, { now: now + 3600, budget: 100 })
  for (const table of ['channels', 'coverage', 'messages']) {
    assert.deepEqual(rows(`SELECT DISTINCT ${table === 'channels' ? 'id' : 'channel'} AS c FROM ${table}`).map(r => r.c), ['CA'], table)
  }
})

test('a rate limit pauses collection until Retry-After elapses', async () => {
  const { d1: db } = d1()
  const fake = fakeSlack(workspace())
  await enqueue(db, { oldest: T0, latest: now }, now)
  fake.limit(true)
  assert.equal((await collect(db, fake.slack, { now, budget: 100 })).stopped, 'ratelimited')
  fake.limit(false)
  assert.equal((await collect(db, fake.slack, { now: now + 60, budget: 100 })).stopped, 'paused')
  assert.equal((await collect(db, fake.slack, { now: now + 91, budget: 100 })).stopped, 'idle')
})
