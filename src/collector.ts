/**
 * Public-channel emoji usage collector. Reads with a Slack *user* token (no bot joins), stores normalized rows in
 * D1 (no message text), and tracks per-channel scanned ranges so any requested history range is filled exactly once.
 */
import { DEFAULT_ROWS_BUDGET } from 'tk-cfw'
import { gaps, mergeIntervals, normalizeTs, toTs, type Interval } from './intervals'

export const USAGE_CRON = '* * * * *'
/**
 * D1 rows one collector run may read before `tk-cfw`'s meter logs it. Since the threads index
 * (`specs/done/threads-pending-index.md`), a run reads ~225 on average (the refresh `due` join ~120, the users upsert
 * most of the rest); the old thread scan read 17,713.
 */
export const USAGE_TICK_BUDGET = 2_000
/** Rows a cron run may read: the collector's own budget, else (the digest) `tk-cfw`'s default. */
export const cronRowsBudget = ({ cron }: { cron: string }): number => cron === USAGE_CRON ? USAGE_TICK_BUDGET : DEFAULT_ROWS_BUDGET
const CHANNEL_LIST_EVERY = 3600
const REFRESH_EVERY = 3600
const REFRESH_WINDOW = 7 * 86400
const LOCK_SECONDS = 120
/** Threads with unscanned replies. The `threads_pending` partial index has this exact WHERE; SQLite uses it only for a matching predicate. */
const PENDING_THREAD = 'scanned_reply IS NULL OR scanned_reply < latest_reply'
export const PENDING_THREADS = `SELECT channel, thread_ts FROM threads WHERE ${PENDING_THREAD} ORDER BY latest_reply DESC LIMIT 100`
export const PENDING_THREAD_COUNT = `SELECT COUNT(*) AS n FROM threads WHERE ${PENDING_THREAD}`

export class RateLimited extends Error {
  constructor(public retryAfter: number) { super(`rate limited for ${retryAfter}s`) }
}
class BudgetExhausted extends Error {}

export type SlackCall = (method: string, params: Record<string, string>) => Promise<any>

export function userSlack(token: string, fetcher: typeof fetch = fetch): SlackCall {
  return async (method, params) => {
    const res = await fetcher(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    })
    if (res.status === 429) throw new RateLimited(Number(res.headers.get('Retry-After') ?? 60))
    const json: any = await res.json()
    if (!json.ok) {
      if (json.error === 'ratelimited') throw new RateLimited(60)
      throw new Error(`${method}: ${json.error}`)
    }
    return json
  }
}

export interface SlackMessage {
  ts: string
  thread_ts?: string
  user?: string
  user_team?: string
  team?: string
  bot_id?: string
  subtype?: string
  reply_count?: number
  latest_reply?: string
  text?: string
  blocks?: unknown[]
  reactions?: { name: string, count: number, users?: string[] }[]
}

/** Emoji names typed in a message: rich-text `emoji` elements when present, else `:name:` tokens in the text. */
export function inlineEmoji(message: Pick<SlackMessage, 'text' | 'blocks'>): Map<string, number> {
  const counts = new Map<string, number>()
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1)
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const el = node as { type?: string, name?: unknown, elements?: unknown }
    if (el.type === 'emoji' && typeof el.name === 'string') add(el.name)
    if (el.elements) walk(el.elements)
  }
  const richText = (message.blocks ?? []).filter(b => (b as { type?: string })?.type === 'rich_text')
  if (richText.length) walk(richText)
  else for (const m of (message.text ?? '').matchAll(/:([a-z0-9][a-z0-9_+'-]*):/g)) add(m[1])
  return counts
}

interface Run {
  db: D1Database
  slack: SlackCall
  now: number
  observedAt: string
  budget: number
  calls: number
  pages: number
  threads: number
}

async function call(run: Run, method: string, params: Record<string, string>) {
  if (run.calls >= run.budget) throw new BudgetExhausted()
  run.calls++
  return run.slack(method, params)
}

async function getMeta(db: D1Database, key: string): Promise<string | undefined> {
  return (await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value
}

function setMeta(db: D1Database, key: string, value: string): D1PreparedStatement {
  return db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value)
}

/** Upsert a batch of messages (with their reactions, inline emoji and thread markers) in a fixed number of statements. */
function observe(db: D1Database, channel: string, messages: SlackMessage[], observedAt: string): D1PreparedStatement[] {
  if (!messages.length) return []
  const rows = messages.map(m => {
    const ts = normalizeTs(m.ts)
    for (const r of m.reactions ?? []) {
      if (!Number.isSafeInteger(r.count) || r.count < (r.users?.length ?? 0)) throw new Error(`invalid reaction count on ${channel}/${ts}`)
    }
    return {
      ts, thread_ts: m.thread_ts ? normalizeTs(m.thread_ts) : null, author: m.user ?? null, author_team: m.user_team ?? m.team ?? null,
      bot_id: m.bot_id ?? null, subtype: m.subtype ?? null, reply_count: m.reply_count ?? null,
      latest_reply: m.latest_reply ? normalizeTs(m.latest_reply) : null,
      reactions: (m.reactions ?? []).map(r => ({ name: r.name, count: r.count, users: JSON.stringify([...new Set(r.users ?? [])].sort()) })),
      inline: [...inlineEmoji(m)].map(([name, count]) => ({ name, count })),
    }
  })
  const json = JSON.stringify(rows)
  const tss = JSON.stringify(rows.map(r => r.ts))
  const reactionKeys = JSON.stringify(rows.flatMap(r => r.reactions.map(x => `${r.ts}/${x.name}`)))
  const each = `FROM json_each(?2) m`
  return [
    db.prepare(`INSERT INTO messages (channel, ts, thread_ts, author, author_team, bot_id, subtype, reply_count, latest_reply, observed_at)
      SELECT ?1, m.value ->> 'ts', m.value ->> 'thread_ts', m.value ->> 'author', m.value ->> 'author_team', m.value ->> 'bot_id',
      m.value ->> 'subtype', m.value ->> 'reply_count', m.value ->> 'latest_reply', ?3 ${each} WHERE true
      ON CONFLICT (channel, ts) DO UPDATE SET thread_ts = excluded.thread_ts, author = excluded.author, author_team = excluded.author_team,
      bot_id = excluded.bot_id, subtype = excluded.subtype, reply_count = excluded.reply_count, latest_reply = excluded.latest_reply,
      observed_at = excluded.observed_at`).bind(channel, json, observedAt),
    db.prepare(`DELETE FROM reactions WHERE channel = ?1 AND ts IN (SELECT value FROM json_each(?2))
      AND ts || '/' || name NOT IN (SELECT value FROM json_each(?3))`).bind(channel, tss, reactionKeys),
    db.prepare(`INSERT INTO reactions (channel, ts, name, count, users, first_observed_at, observed_at)
      SELECT ?1, m.value ->> 'ts', r.value ->> 'name', r.value ->> 'count', r.value ->> 'users', ?3, ?3 ${each}, json_each(m.value -> 'reactions') r WHERE true
      ON CONFLICT (channel, ts, name) DO UPDATE SET count = excluded.count, users = excluded.users, observed_at = excluded.observed_at`)
      .bind(channel, json, observedAt),
    db.prepare('DELETE FROM inline_emoji WHERE channel = ?1 AND ts IN (SELECT value FROM json_each(?2))').bind(channel, tss),
    db.prepare(`INSERT INTO inline_emoji (channel, ts, name, count)
      SELECT ?1, m.value ->> 'ts', i.value ->> 'name', i.value ->> 'count' ${each}, json_each(m.value -> 'inline') i`).bind(channel, json),
    db.prepare(`INSERT INTO threads (channel, thread_ts, latest_reply)
      SELECT ?1, m.value ->> 'ts', m.value ->> 'latest_reply' ${each}
      WHERE (m.value ->> 'thread_ts' IS NULL OR m.value ->> 'thread_ts' = m.value ->> 'ts') AND m.value ->> 'reply_count' > 0
        AND m.value ->> 'latest_reply' IS NOT NULL
      ON CONFLICT (channel, thread_ts) DO UPDATE SET latest_reply = excluded.latest_reply`).bind(channel, json),
  ]
}

/** Remove rows for messages matching `where` (bound as ?1..?n) along with their reactions and inline emoji. */
function prune(db: D1Database, where: string, params: unknown[]): D1PreparedStatement[] {
  return [
    ...['reactions', 'inline_emoji'].map(table => db.prepare(
      `DELETE FROM ${table} WHERE channel = ?1 AND ts IN (SELECT ts FROM messages WHERE ${where})`).bind(...params)),
    db.prepare(`DELETE FROM messages WHERE ${where}`).bind(...params),
  ]
}

async function coverageOf(db: D1Database, channel?: string): Promise<Map<string, Interval[]>> {
  const rows = (channel
    ? await db.prepare('SELECT channel, oldest, latest FROM coverage WHERE channel = ?').bind(channel).all<{ channel: string } & Interval>()
    : await db.prepare('SELECT channel, oldest, latest FROM coverage').all<{ channel: string } & Interval>()).results
  const out = new Map<string, Interval[]>()
  for (const { channel: c, oldest, latest } of rows) out.set(c, [...out.get(c) ?? [], { oldest, latest }])
  return out
}

async function coverageStatements(run: Run, channel: string, add: Interval): Promise<D1PreparedStatement[]> {
  const merged = mergeIntervals([...(await coverageOf(run.db, channel)).get(channel) ?? [], add])
  return [
    run.db.prepare('DELETE FROM coverage WHERE channel = ?').bind(channel),
    run.db.prepare(`INSERT INTO coverage (channel, oldest, latest, scanned_at)
      SELECT ?1, value ->> 'oldest', value ->> 'latest', ?3 FROM json_each(?2)`).bind(channel, JSON.stringify(merged), run.observedAt),
  ]
}

/**
 * Fetch the newest page of top-level history within `range`, record it, prune vanished messages in the span it
 * proves complete, and mark that span covered. Returns the oldest ts the page reached (`range.oldest` when done).
 */
async function scanPage(run: Run, channel: string, range: Interval): Promise<string> {
  // Exclusive bounds: `latest` is either a message the previous page already returned, or a requested endpoint.
  const res = await call(run, 'conversations.history', { channel, oldest: range.oldest, latest: range.latest, inclusive: 'false', limit: '200' })
  run.pages++
  const messages: SlackMessage[] = res.messages ?? []
  const seen = messages.map(m => normalizeTs(m.ts))
  const more = !!res.has_more && seen.length > 0
  const lower = more ? seen.reduce((a, b) => (a < b ? a : b)) : range.oldest
  if (more && lower >= range.latest) throw new Error(`history for ${channel} made no progress at ${range.latest}`)
  await run.db.batch([
    ...observe(run.db, channel, messages, run.observedAt),
    ...prune(run.db, 'channel = ?1 AND ts > ?2 AND ts < ?3 AND (thread_ts IS NULL OR thread_ts = ts) AND ts NOT IN (SELECT value FROM json_each(?4))',
      [channel, lower, range.latest, JSON.stringify(seen)]),
    ...await coverageStatements(run, channel, { oldest: lower, latest: range.latest }),
  ])
  return lower
}

async function scanRange(run: Run, channel: string, range: Interval) {
  let latest = range.latest
  while (latest > range.oldest) latest = await scanPage(run, channel, { oldest: range.oldest, latest })
}

async function scanThread(run: Run, channel: string, threadTs: string) {
  const seen: string[] = []
  let cursor: string | undefined
  let latestReply: string | null = null
  do {
    let res
    try {
      res = await call(run, 'conversations.replies', { channel, ts: threadTs, limit: '200', ...(cursor ? { cursor } : {}) })
    } catch (e) {
      if (e instanceof Error && e.message.endsWith('thread_not_found')) break
      throw e
    }
    const messages: SlackMessage[] = res.messages ?? []
    for (const m of messages) {
      seen.push(normalizeTs(m.ts))
      if (normalizeTs(m.ts) === threadTs && m.latest_reply) latestReply = normalizeTs(m.latest_reply)
    }
    await run.db.batch(observe(run.db, channel, messages, run.observedAt))
    cursor = res.response_metadata?.next_cursor || undefined
  } while (cursor)
  run.threads++
  await run.db.batch([
    ...prune(run.db, 'channel = ?1 AND thread_ts = ?2 AND ts != thread_ts AND ts NOT IN (SELECT value FROM json_each(?3))',
      [channel, threadTs, JSON.stringify(seen)]),
    latestReply
      ? run.db.prepare('UPDATE threads SET latest_reply = ?3, scanned_reply = ?3 WHERE channel = ?1 AND thread_ts = ?2').bind(channel, threadTs, latestReply)
      : run.db.prepare('DELETE FROM threads WHERE channel = ? AND thread_ts = ?').bind(channel, threadTs),
  ])
}

async function listChannels(run: Run) {
  const last = Number(await getMeta(run.db, 'channels_listed_at') ?? 0)
  if (run.now - last < CHANNEL_LIST_EVERY) return
  let cursor: string | undefined
  do {
    const res = await call(run, 'conversations.list', { types: 'public_channel', exclude_archived: 'false', limit: '1000', ...(cursor ? { cursor } : {}) })
    await run.db.batch((res.channels ?? []).map((c: any) => run.db.prepare(`INSERT INTO channels (id, name, created, is_archived, is_ext_shared, host_team, listed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, is_archived = excluded.is_archived,
      is_ext_shared = excluded.is_ext_shared, host_team = excluded.host_team, listed_at = excluded.listed_at`)
      .bind(c.id, c.name, c.created ?? 0, c.is_archived ? 1 : 0, c.is_ext_shared ? 1 : 0, c.conversation_host_id ?? null, run.observedAt)))
    cursor = res.response_metadata?.next_cursor || undefined
  } while (cursor)
  // A channel missing from a complete listing was deleted or made private: drop everything collected from it.
  const gone = `SELECT id FROM channels WHERE listed_at != ?1`
  await run.db.batch([
    ...['coverage', 'messages', 'reactions', 'inline_emoji', 'threads'].map(table =>
      run.db.prepare(`DELETE FROM ${table} WHERE channel IN (${gone})`).bind(run.observedAt)),
    run.db.prepare(`DELETE FROM channels WHERE listed_at != ?1`).bind(run.observedAt),
    setMeta(run.db, 'channels_listed_at', String(run.now)),
  ])
}

/** Hourly: workspace members, for display names and bot identification. Users missing from a full listing are kept (authors outlive accounts). */
async function listUsers(run: Run) {
  const last = Number(await getMeta(run.db, 'users_listed_at') ?? 0)
  if (run.now - last < CHANNEL_LIST_EVERY) return
  let cursor: string | undefined
  do {
    const res = await call(run, 'users.list', { limit: '200', ...(cursor ? { cursor } : {}) })
    const rows = (res.members ?? []).map((u: any) => ({ id: u.id, name: u.name, real_name: u.real_name ?? u.profile?.real_name ?? null,
      display_name: u.profile?.display_name || null, is_bot: u.is_bot || u.id === 'USLACKBOT' ? 1 : 0, deleted: u.deleted ? 1 : 0, team: u.team_id ?? null }))
    if (rows.length) await run.db.prepare(`INSERT INTO users (id, name, real_name, display_name, is_bot, deleted, team, listed_at)
      SELECT value ->> 'id', value ->> 'name', value ->> 'real_name', value ->> 'display_name', value ->> 'is_bot', value ->> 'deleted', value ->> 'team', ?2
      FROM json_each(?1) WHERE true ON CONFLICT (id) DO UPDATE SET name = excluded.name, real_name = excluded.real_name,
      display_name = excluded.display_name, is_bot = excluded.is_bot, deleted = excluded.deleted, team = excluded.team, listed_at = excluded.listed_at`)
      .bind(JSON.stringify(rows), run.observedAt).run()
    cursor = res.response_metadata?.next_cursor || undefined
  } while (cursor)
  await setMeta(run.db, 'users_listed_at', String(run.now)).run()
}

/**
 * Hourly: re-scan each tracked channel's trailing window (and any hole since its newest coverage) up to the round's
 * start. Channels already scanned since the round began are skipped; progress persists so small budgets still finish.
 */
async function refresh(run: Run) {
  let round = Number(await getMeta(run.db, 'refresh_round') ?? 0)
  if (run.now - round >= REFRESH_EVERY) {
    round = run.now
    await setMeta(run.db, 'refresh_round', String(round)).run()
  }
  const roundTs = toTs(round)
  const due = (await run.db.prepare(`SELECT c.id, c.refresh_of, c.refresh_low, MIN(v.oldest) AS first, MAX(v.latest) AS newest FROM channels c JOIN coverage v ON v.channel = c.id
    WHERE c.refreshed_at IS NULL OR c.refreshed_at < ?1 GROUP BY c.id
    HAVING c.refresh_of = ?1 OR MAX(v.scanned_at) < ?2 ORDER BY c.id`).bind(roundTs, new Date(round * 1000).toISOString())
    .all<{ id: string, refresh_of: string | null, refresh_low: string | null, first: string, newest: string }>()).results
  for (const c of due) {
    // Refresh re-checks covered history and fills forward; extending coverage backwards is the job queue's role.
    const windowStart = toTs(round - REFRESH_WINDOW)
    const recent = c.newest < windowStart ? c.newest : windowStart
    const oldest = recent > c.first ? recent : c.first
    let latest = c.refresh_of === roundTs && c.refresh_low ? c.refresh_low : roundTs
    while (latest > oldest) {
      latest = await scanPage(run, c.id, { oldest, latest })
      await run.db.prepare('UPDATE channels SET refresh_of = ?, refresh_low = ? WHERE id = ?').bind(roundTs, latest, c.id).run()
    }
    await run.db.prepare('UPDATE channels SET refreshed_at = ? WHERE id = ?').bind(roundTs, c.id).run()
  }
}

async function scanThreads(run: Run) {
  const pending = (await run.db.prepare(PENDING_THREADS).all<{ channel: string, thread_ts: string }>()).results
  for (const t of pending) await scanThread(run, t.channel, t.thread_ts)
}

interface JobRow { id: number, channels: string | null, oldest: string, latest: string, rescan: number }

/**
 * Remaining work for a job, per channel, clamped to each channel's creation time: the uncovered gaps, or for a rescan
 * job everything below the oldest point it has re-read so far.
 */
async function jobGaps(db: D1Database, job: JobRow): Promise<{ channel: string, gap: Interval }[]> {
  const channels = (await db.prepare('SELECT id, created FROM channels').all<{ id: string, created: number }>()).results
  const wanted = job.channels ? new Set<string>(JSON.parse(job.channels)) : undefined
  const coverage = await coverageOf(db)
  const progress = new Map((await db.prepare('SELECT channel, low FROM job_progress WHERE job_id = ?').bind(job.id)
    .all<{ channel: string, low: string }>()).results.map(p => [p.channel, p.low]))
  const out: { channel: string, gap: Interval }[] = []
  for (const c of channels) {
    if (wanted && !wanted.has(c.id)) continue
    const created = toTs(c.created)
    const range = { oldest: job.oldest > created ? job.oldest : created, latest: job.latest }
    if (range.oldest >= range.latest) continue
    if (job.rescan) {
      const low = progress.get(c.id) ?? range.latest
      if (low > range.oldest) out.push({ channel: c.id, gap: { oldest: range.oldest, latest: low } })
    } else for (const gap of gaps(range, coverage.get(c.id) ?? [])) out.push({ channel: c.id, gap })
  }
  return out
}

/** Fill each job's gaps one page at a time, always taking the globally newest uncovered span next. */
async function runJobs(run: Run) {
  const jobs = (await run.db.prepare('SELECT id, channels, oldest, latest, rescan FROM jobs WHERE completed_at IS NULL ORDER BY id').all<JobRow>()).results
  for (const job of jobs) {
    for (;;) {
      const todo = await jobGaps(run.db, job)
      if (!todo.length) break
      const next = todo.reduce((a, b) => (b.gap.latest > a.gap.latest ? b : a))
      const low = await scanPage(run, next.channel, next.gap)
      if (job.rescan) {
        await run.db.prepare(`INSERT INTO job_progress (job_id, channel, low) VALUES (?, ?, ?)
          ON CONFLICT (job_id, channel) DO UPDATE SET low = excluded.low`).bind(job.id, next.channel, low).run()
      }
    }
    await run.db.prepare('UPDATE jobs SET completed_at = ? WHERE id = ?').bind(run.observedAt, job.id).run()
  }
}

export interface CollectResult {
  stopped: 'idle' | 'budget' | 'ratelimited' | 'paused' | 'locked'
  calls: number
  pages: number
  threads: number
}

export async function collect(db: D1Database, slack: SlackCall, { now = Date.now() / 1000, budget = 40 } = {}): Promise<CollectResult> {
  const run: Run = { db, slack, now, observedAt: new Date(now * 1000).toISOString(), budget, calls: 0, pages: 0, threads: 0 }
  const result = (stopped: CollectResult['stopped']): CollectResult => ({ stopped, calls: run.calls, pages: run.pages, threads: run.threads })
  if (Number(await getMeta(db, 'paused_until') ?? 0) > now) return result('paused')
  const lock = await db.prepare(`INSERT INTO meta (key, value) VALUES ('lock_until', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1
    WHERE CAST(value AS REAL) <= ?2`).bind(String(now + LOCK_SECONDS), now).run()
  if (!lock.meta.changes) return result('locked')
  let out: CollectResult
  try {
    await listChannels(run)
    await listUsers(run)
    await refresh(run)
    await scanThreads(run)
    await runJobs(run)
    await scanThreads(run)
    out = result('idle')
  } catch (e) {
    if (e instanceof BudgetExhausted) out = result('budget')
    else if (e instanceof RateLimited) {
      await setMeta(db, 'paused_until', String(now + e.retryAfter)).run()
      out = result('ratelimited')
    } else throw e
  } finally {
    await setMeta(db, 'lock_until', '0').run()
  }
  await setMeta(db, 'last_run', JSON.stringify({ at: run.observedAt, ...out })).run()
  return out
}

export async function enqueue(db: D1Database, job: { channels?: string[], oldest: number, latest: number, rescan?: boolean }, now = Date.now() / 1000) {
  if (!(job.oldest < job.latest) || job.latest > now + 60) throw new Error('job needs oldest < latest <= now')
  for (const c of job.channels ?? []) if (!/^C[A-Z0-9]+$/.test(c)) throw new Error(`invalid public channel ID: ${c}`)
  const row = await db.prepare('INSERT INTO jobs (channels, oldest, latest, created_at, rescan) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(job.channels?.length ? JSON.stringify([...new Set(job.channels)].sort()) : null, toTs(job.oldest), toTs(Math.min(job.latest, now)),
      new Date(now * 1000).toISOString(), job.rescan ? 1 : 0).first<{ id: number }>()
  return row!.id
}

/**
 * The collector's state, for `/usage/status` and the site. `messageCounts` counts each channel's messages, which reads
 * every message row (134k on HCCS, 2026-12-31); the site doesn't show them, so it leaves them out.
 */
export async function status(db: D1Database, { messageCounts = true } = {}) {
  const coverage = await coverageOf(db)
  const channels = (await db.prepare(`SELECT c.id, c.name, c.is_ext_shared, c.host_team, c.refreshed_at${
    messageCounts ? ', (SELECT COUNT(*) FROM messages m WHERE m.channel = c.id) AS messages' : ''} FROM channels c ORDER BY c.name`).all<any>()).results
  const jobs = (await db.prepare('SELECT * FROM jobs ORDER BY id').all<JobRow & { created_at: string, completed_at: string | null }>()).results
  const pendingThreads = (await db.prepare(PENDING_THREAD_COUNT).first<{ n: number }>())!.n
  return {
    lastRun: JSON.parse(await getMeta(db, 'last_run') ?? 'null'),
    pausedUntil: Number(await getMeta(db, 'paused_until') ?? 0) || null,
    pendingThreads,
    jobs: await Promise.all(jobs.map(async j => ({ ...j, channels: j.channels ? JSON.parse(j.channels) : 'all',
      remainingGaps: j.completed_at ? 0 : (await jobGaps(db, j)).length }))),
    channels: channels.map(c => ({ ...c, coverage: coverage.get(c.id) ?? [] })),
  }
}
