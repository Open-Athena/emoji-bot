import { hasScope, type Gate } from '@open-athena/auth'
import type { DigestState } from '../../src/rollup'
import type { SiteData } from '../src/types'
import type { UsageArchive } from '../../src/usage'
import { gateFor, handleAuth } from './auth'

export interface SiteEnv {
  AUTH_DB: D1Database
  DATA: KVNamespace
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
  const state: DigestState | null = await response.json()
  if (!state) throw new Error('feed not initialized')
  const weeks = Object.entries(state.weeks).sort(([a], [b]) => b.localeCompare(a)).map(([date, week]) => ({
    date, ts: week.op?.ts, emoji: week.emoji,
    days: Object.entries(week.days).sort(([a], [b]) => b.localeCompare(a)).map(([date, day]) => ({
      date, ts: day.ts, emoji: week.emoji.filter(e => new Date(e.created * 1000).toISOString().slice(0, 10) === date),
    })),
  }))
  const { catalog, latest } = await latestCatalog(env)
  const usage = await env.DATA.get<UsageArchive>('usage/archive', 'json')
  if (usage && usage.teamId !== env.TEAM_ID) throw new Error('dataset workspace mismatch')
  return { teamDomain: env.TEAM_DOMAIN, channel: state.channel, presentation: JSON.parse(env.PRESENTATION ?? '{}'),
    weeks, catalog, usage, observedAt: latest?.slice('snapshots/'.length) ?? null }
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
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
  if (!gate) return privateResponse(Response.json({ error: 'authentication not configured' }, { status: 503 }))
  if (url.pathname.startsWith('/api/auth/')) return privateResponse(await handleAuth(request, env, gate))
  const auth = await gate.authenticate(request)
  if (!auth) return privateResponse(Response.json({ error: 'unauthenticated' }, { status: 401 }))
  if (!hasScope(auth, 'internal')) return privateResponse(Response.json({ error: 'forbidden' }, { status: 403 }))
  if (request.method !== 'GET') return privateResponse(new Response('method not allowed', { status: 405 }))
  if (url.pathname === '/api/data') return privateResponse(Response.json(await dataset(env)))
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

export default { async fetch(request: Request, env: SiteEnv) {
  try { return await handleRequest(request, env, gateFor(env)) }
  catch (error) { console.error(error); return privateResponse(Response.json({ error: 'workspace data unavailable' }, { status: 503 })) }
} } satisfies ExportedHandler<SiteEnv>
