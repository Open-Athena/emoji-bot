import { hasScope, type Gate } from '@open-athena/auth'
import { OA_CALLBACK_PATH, OA_START_PATH, oaCallback, oaLoginOptions, oaStart, type OaLoginEnv } from '@open-athena/auth/oa-login'
import { localDate, periodThread, threadSender, weekThread, type DigestStatus } from '../../src/rollup'
import type { SiteData } from '../src/types'
import { catalogIndex, parseFilters, usageMessages, usageReport, type UsageRows } from '../../src/usage'
import { status as collectorStatus } from '../../src/collector'
import { toTs } from '../../src/intervals'
import { gateFor, handleAuth } from './auth'
import { meterRowsRead } from 'tk-cfw'

/** `OA_LOGIN_*`: the org's sign-in broker (login.oa.dev, login.hccs.dev), optional beside Google. */
export interface SiteEnv extends OaLoginEnv {
  AUTH_DB: D1Database
  DATA: KVNamespace
  USAGE?: D1Database
  BOT: Fetcher
  ASSETS: Fetcher
  SESSION_SECRET?: string
  TRIGGER_KEY?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  AUTH_ORIGINS?: string
  AUTH_DOMAINS?: string
  ADMIN_EMAILS?: string
  TEAM_DOMAIN: string
  TEAM_ID: string
  PRESENTATION?: string
}

const memos = new WeakMap<KVNamespace, { at: number, value: { catalog: SiteData['catalog'], latest?: string } }>()

// Image requests arrive by the hundreds per page view; reuse one isolate-local catalog read briefly.
async function latestCatalog(env: SiteEnv): Promise<{ catalog: SiteData['catalog'], latest?: string }> {
  const memo = memos.get(env.DATA)
  if (memo && Date.now() - memo.at < 60_000) return memo.value
  let latest: string | undefined
  let cursor: string | undefined
  do {
    const entries = await env.DATA.list({ prefix: 'snapshots/', ...(cursor ? { cursor } : {}) })
    for (const entry of entries.keys) if (!latest || entry.name > latest) latest = entry.name
    cursor = entries.list_complete ? undefined : entries.cursor
  } while (cursor)
  const catalog = latest ? await env.DATA.get<SiteData['catalog']>(latest, 'json') ?? [] : []
  if (catalog.some(e => e.team_id !== env.TEAM_ID)) throw new Error('dataset workspace mismatch')
  memos.set(env.DATA, { at: Date.now(), value: { catalog, latest } })
  return { catalog, latest }
}

export async function dataset(env: SiteEnv): Promise<SiteData> {
  if (!env.BOT || !env.TRIGGER_KEY) throw new Error('feed service not configured')
  const response = await env.BOT.fetch('https://bot/status', { headers: { Authorization: `Bearer ${env.TRIGGER_KEY}` } })
  if (!response.ok) throw new Error('feed unavailable')
  const state: DigestStatus | null = await response.json()
  if (!state) throw new Error('feed not initialized')
  const weeks = Object.entries(state.weeks).map(([date, week]) => {
    const thread = state.slots[weekThread(date)]
    return {
      date, label: threadSender(date), ts: thread?.parent?.ts, emoji: week.emoji,
      days: Object.entries(thread?.slots ?? {}).sort(([a], [b]) => b.localeCompare(a)).map(([key, day]) => {
        const [date, user] = key.split('/')
        return { date, ts: day.ts, emoji: week.emoji.filter(e => localDate(e.created, week.timeZone) === date && (!user || e.user_id === user)) }
      }),
    }
  })
  // Backfilled years and months; their keys sort among week dates by start (`2026-10` < `2026-10-02`).
  const periods = Object.entries(state.periods ?? {}).map(([key, period]) =>
    ({ date: key, label: threadSender(key), ts: state.slots[periodThread(key)]?.parent?.ts, emoji: period.emoji, days: [] }))
  const threads = [...weeks, ...periods].sort((a, b) => b.date.localeCompare(a.date))
  const { catalog, latest } = await latestCatalog(env)
  return { teamDomain: env.TEAM_DOMAIN, channel: state.channel, presentation: JSON.parse(env.PRESENTATION ?? '{}'),
    weeks: threads, catalog, observedAt: latest?.slice('snapshots/'.length) ?? null }
}

/** Day bounds (`YYYY-MM-DD`, UTC, `until` inclusive) as message-ts strings. */
function tsRange(params: URLSearchParams): [string, string] {
  const day = (key: string) => {
    const v = params.get(key)
    if (!v) return undefined
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new RangeError(`invalid ${key}`)
    return Date.parse(`${v}T00:00:00Z`) / 1000
  }
  const since = day('since'), until = day('until')
  return [since === undefined ? toTs(0) : toTs(since), until === undefined ? '9999999999.999999' : toTs(until + 86400)]
}

async function usageRows(db: D1Database, [lo, hi]: [string, string]): Promise<UsageRows> {
  const join = 'JOIN messages m ON m.channel = x.channel AND m.ts = x.ts WHERE x.ts >= ? AND x.ts < ?'
  const reactions = (await db.prepare(`SELECT x.channel, x.ts, x.name, x.count, x.users, m.author, m.bot_id AS botId FROM reactions x ${join}`)
    .bind(lo, hi).all<any>()).results
  const inline = (await db.prepare(`SELECT x.channel, x.ts, x.name, x.count, m.author, m.bot_id AS botId FROM inline_emoji x ${join}`)
    .bind(lo, hi).all<any>()).results
  return { reactions: reactions.map(r => ({ ...r, users: JSON.parse(r.users) })), inline }
}

async function usageResponse(url: URL, env: SiteEnv): Promise<Response> {
  if (!env.USAGE) return Response.json({ error: 'usage not configured' }, { status: 404 })
  let range: [string, string]
  try { range = tsRange(url.searchParams) } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }) }
  const [rows, { catalog }, users] = await Promise.all([usageRows(env.USAGE, range), latestCatalog(env),
    env.USAGE.prepare('SELECT id, name, real_name, display_name, is_bot FROM users').all<{ id: string, name: string, real_name: string | null, display_name: string | null, is_bot: number }>()])
  const ctx = { catalog: catalogIndex(catalog), bots: new Set(users.results.filter(u => u.is_bot).map(u => u.id)) }
  const filters = parseFilters(url.searchParams)
  if (url.pathname === '/api/usage/messages') {
    const emoji = url.searchParams.get('emoji')
    if (!emoji) return Response.json({ error: 'emoji required' }, { status: 400 })
    return Response.json(usageMessages(rows, ctx, filters, emoji))
  }
  const s = await collectorStatus(env.USAGE, { messageCounts: false })
  const report = usageReport(rows, ctx, filters)
  const shown = new Set([...report.people.map(p => p.id), ...filters.includeUsers ?? [], ...filters.excludeUsers ?? [],
    ...filters.includeAuthors ?? [], ...filters.excludeAuthors ?? []])
  return Response.json({
    report,
    users: Object.fromEntries(users.results.filter(u => shown.has(u.id))
      .map(u => [u.id, { name: u.display_name || u.real_name || u.name, bot: !!u.is_bot }])),
    channels: s.channels.map(c => ({ id: c.id, name: c.name, shared: !!c.is_ext_shared, coverage: c.coverage })),
    collection: { lastRun: s.lastRun, pendingThreads: s.pendingThreads,
      jobs: s.jobs.map(j => ({ id: j.id, channels: j.channels, oldest: j.oldest, latest: j.latest, rescan: !!j.rescan, remainingGaps: j.remainingGaps, done: !!j.completed_at })) },
  })
}

function privateResponse(response: Response): Response {
  const copy = new Response(response.body, response)
  copy.headers.set('Cache-Control', 'no-store')
  copy.headers.set('X-Content-Type-Options', 'nosniff')
  copy.headers.set('Referrer-Policy', 'no-referrer')
  return copy
}

export async function handleRequest(request: Request, env: SiteEnv, gate: Gate | null): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname === OA_START_PATH || url.pathname === OA_CALLBACK_PATH) {
    // The sign-in page is the app's root, so a refused or failed sign-in lands there as `?error=oa:<reason>`.
    const oa = oaLoginOptions(gate, env, request, { signInPath: '/' })
    return privateResponse(url.pathname === OA_START_PATH ? await oaStart(oa, request) : await oaCallback(oa, request))
  }
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
  if (!gate) return privateResponse(Response.json({ error: 'authentication not configured' }, { status: 503 }))
  if (url.pathname.startsWith('/api/auth/')) return privateResponse(await handleAuth(request, env, gate))
  const auth = await gate.authenticate(request)
  if (!auth) return privateResponse(Response.json({ error: 'unauthenticated' }, { status: 401 }))
  if (!hasScope(auth, 'internal')) return privateResponse(Response.json({ error: 'forbidden' }, { status: 403 }))
  if (request.method !== 'GET') return privateResponse(new Response('method not allowed', { status: 405 }))
  if (url.pathname === '/api/data') return privateResponse(Response.json(await dataset(env)))
  if (url.pathname === '/api/usage' || url.pathname === '/api/usage/messages') return privateResponse(await usageResponse(url, env))
  if (url.pathname === '/api/users') {
    if (!env.USAGE) return privateResponse(Response.json([]))
    const users = await env.USAGE.prepare(`SELECT id, COALESCE(NULLIF(display_name, ''), real_name, name) AS name, name AS handle, is_bot
      FROM users WHERE deleted = 0 ORDER BY name`).all<{ id: string, name: string, handle: string, is_bot: number }>()
    return privateResponse(Response.json(users.results.map(u => ({ id: u.id, name: u.name, handle: u.handle, bot: !!u.is_bot }))))
  }
  if (url.pathname === '/api/emoji') {
    const name = url.searchParams.get('name')
    const entry = (await latestCatalog(env)).catalog.find(e => e.name === name)
    if (!entry) return privateResponse(new Response('not found', { status: 404 }))
    const asset = new URL(entry.url)
    if (asset.protocol !== 'https:' || asset.hostname !== 'emoji.slack-edge.com') return privateResponse(new Response('invalid asset', { status: 400 }))
    const image = await fetch(asset, { redirect: 'manual' })
    const type = image.headers.get('Content-Type')?.split(';')[0]
    if (!image.ok || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type ?? '')) {
      return privateResponse(new Response('asset unavailable', { status: 502 }))
    }
    const response = privateResponse(new Response(image.body, { headers: { 'Content-Type': type! } }))
    response.headers.set('Cache-Control', 'private, max-age=86400')
    return response
  }
  return privateResponse(new Response('not found', { status: 404 }))
}

async function handleFetch(request: Request, env: SiteEnv): Promise<Response> {
  try { return await handleRequest(request, env, gateFor(env)) }
  catch (error) { console.error(error); return privateResponse(Response.json({ error: 'workspace data unavailable' }, { status: 503 })) }
}

/**
 * D1 rows a request may read before `tk-cfw`'s meter logs it: about 3× what each read on HCCS on 2026-12-31.
 * `/api/usage*` reads every reaction and inline emoji in its range (~179k rows over all time); the rest read under 2k.
 */
const rowsBudget = ({ pathname }: URL): number => pathname.startsWith('/api/usage') ? 600_000 : 10_000

export default { fetch: meterRowsRead(handleFetch, { bindings: ['AUTH_DB', 'USAGE'], budget: rowsBudget }) } satisfies ExportedHandler<SiteEnv>
