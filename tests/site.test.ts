import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createGate, verifySession } from '@open-athena/auth'
import { memoryGrantStore } from '@open-athena/auth/testing'
import { handleRequest, type SiteEnv } from '../site/worker/index'
import { collect, enqueue } from '../src/collector'
import { d1 } from './d1'

const PRISTINE = { version: 2, channel: 'CEXAMPLE', since: 123, seen: ['private-state'],
  weeks: {}, slots: { 'leaderboard:1.0': { slots: {}, pending: { slot: null, hash: 'private intent', at: 1 } } } }

function harness(state: object = PRISTINE) {
  let reads = 0
  const env = {
    TEAM_DOMAIN: 'example', TEAM_ID: 'TEXAMPLE', TRIGGER_KEY: 'private-trigger',
    ASSETS: { fetch: async () => new Response('application shell') },
    BOT: { fetch: async () => { reads++; return Response.json(state) } },
    DATA: { list: async () => ({ keys: [], list_complete: true }), get: async () => null },
  } as unknown as SiteEnv
  const gate = createGate({ store: memoryGrantStore(), secret: 'synthetic-test-secret' })
  return { env, gate, reads: () => reads }
}

test('private data and image routes fail closed before touching bot data', async () => {
  const h = harness()
  for (const path of ['/api/data', '/api/emoji?name=parrot', '/api/usage', '/api/usage/messages?emoji=parrot', '/api/users']) {
    const req = new Request(`https://example.org${path}`)
    const unconfigured = await handleRequest(req, h.env, null)
    assert.equal(unconfigured.status, 503)
    assert.deepEqual(await unconfigured.json(), { error: 'authentication not configured' })
    const anonymous = await handleRequest(req, h.env, h.gate)
    assert.equal(anonymous.status, 401)
    assert.equal(anonymous.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await anonymous.json(), { error: 'unauthenticated' })
  }
  assert.equal(h.reads(), 0)
})

test('an authenticated grant without internal scope cannot read feed or images', async () => {
  const h = harness()
  const { token } = await h.gate.mint({ scopes: ['other'], createdBy: 'test' })
  for (const path of ['/api/data', '/api/emoji?name=parrot', '/api/usage', '/api/usage/messages?emoji=parrot', '/api/users']) {
    const response = await handleRequest(new Request(`https://example.org${path}`, { headers: { Authorization: `Bearer ${token}` } }), h.env, h.gate)
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'forbidden' })
  }
  assert.equal(h.reads(), 0)
})

test('authorized feed projects out operational state and revocation ends access immediately', async () => {
  const h = harness()
  const { token, grant } = await h.gate.mint({ scopes: ['internal'], createdBy: 'test' })
  const request = () => new Request('https://example.org/api/data', { headers: { Authorization: `Bearer ${token}` } })
  const response = await handleRequest(request(), h.env, h.gate)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await response.json(), { teamDomain: 'example', channel: 'CEXAMPLE', presentation: {}, weeks: [], catalog: [], observedAt: null })
  assert.equal(h.reads(), 1)
  await h.gate.revoke(grant.id)
  const revoked = await handleRequest(request(), h.env, h.gate)
  assert.equal(revoked.status, 401)
  assert.equal(h.reads(), 1)
})

test('arbitrary image URLs cannot be supplied to the asset endpoint', async () => {
  const h = harness()
  const { token } = await h.gate.mint({ scopes: ['internal'], createdBy: 'test' })
  const response = await handleRequest(new Request('https://example.org/api/emoji?name=https://attacker.example/tracker', {
    headers: { Authorization: `Bearer ${token}` },
  }), h.env, h.gate)
  assert.equal(response.status, 404)
  assert.equal(await response.text(), 'not found')
})

test('authorized images stream from the catalog without reading bot state', async () => {
  const h = harness()
  const entry = { name: 'parrot', url: 'https://emoji.slack-edge.com/TEXAMPLE/parrot/abc.png', team_id: 'TEXAMPLE' }
  h.env.DATA = { list: async () => ({ keys: [{ name: 'snapshots/2026-10-23' }], list_complete: true }),
    get: async (key: string) => key === 'snapshots/2026-10-23' ? [entry] : null } as unknown as KVNamespace
  const realFetch = globalThis.fetch
  const fetched: string[] = []
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    // workerd rejects `redirect: 'error'`; mirror that so the route can't regress to it
    if (init?.redirect && !['follow', 'manual'].includes(init.redirect)) throw new TypeError(`Invalid redirect value: ${init.redirect}`)
    fetched.push(String(input))
    return new Response('png-bytes', { headers: { 'Content-Type': 'image/png' } })
  }) as typeof fetch
  try {
    const { token } = await h.gate.mint({ scopes: ['internal'], createdBy: 'test' })
    const response = await handleRequest(new Request('https://example.org/api/emoji?name=parrot', { headers: { Authorization: `Bearer ${token}` } }), h.env, h.gate)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'image/png')
    assert.equal(response.headers.get('Cache-Control'), 'private, max-age=86400')
    assert.equal(await response.text(), 'png-bytes')
    assert.deepEqual(fetched, [entry.url])
    assert.equal(h.reads(), 0)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('authorized usage reports come from collected rows, filtered per request', async () => {
  const h = harness()
  const { d1: db } = d1()
  const T0 = 1_760_000_000
  const ts = (o: number) => `${T0 + o}.000100`
  const slack = async (method: string) => {
    if (method === 'conversations.list') return { ok: true, channels: [{ id: 'CA', name: 'alpha', created: T0 }] }
    if (method === 'users.list') return { ok: true, members: [{ id: 'U1', name: 'one', real_name: 'One', profile: { display_name: '' } },
      { id: 'UB', name: 'robo', is_bot: true, profile: { display_name: 'Robo' } }, { id: 'UX', name: 'gone', deleted: true }] }
    return { ok: true, has_more: false, messages: [
      { ts: ts(10), user: 'U1', reactions: [{ name: 'party', count: 2, users: ['U2', 'U3'] }, { name: 'thumbsup', count: 1, users: ['U2'] }] },
      { ts: ts(90000), user: 'U2', text: 'nice :parrot:' },
    ] }
  }
  await enqueue(db, { oldest: T0, latest: T0 + 100000 }, T0 + 100000)
  await collect(db, slack, { now: T0 + 100000 })
  const catalog = [{ name: 'parrot', url: 'https://emoji.slack-edge.com/T/parrot.png', is_alias: 0, alias_for: '', team_id: 'TEXAMPLE' },
    { name: 'party', url: '', is_alias: 1, alias_for: 'parrot', team_id: 'TEXAMPLE' }]
  h.env.USAGE = db
  h.env.DATA = { list: async () => ({ keys: [{ name: 'snapshots/x' }], list_complete: true }), get: async () => catalog } as unknown as KVNamespace
  const { token } = await h.gate.mint({ scopes: ['internal'], createdBy: 'test' })
  const get = async (path: string) => {
    const r = await handleRequest(new Request(`https://example.org${path}`, { headers: { Authorization: `Bearer ${token}` } }), h.env, h.gate)
    assert.equal(r.headers.get('Cache-Control'), 'no-store')
    return [r.status, await r.json() as any] as const
  }
  const [status, body] = await get('/api/usage')
  assert.equal(status, 200)
  assert.deepEqual([body.report.leaderboard, body.report.byMessageDate, body.channels.map(({ coverage: _, ...c }: any) => c)], [
    [{ emoji: 'parrot', asset: 'https://emoji.slack-edge.com/T/parrot.png', reactions: 2, inline: 1, knownActors: 2, messages: 2, clicks: [[2, 1]] }],
    [{ date: '2025-10-09', reactions: 2, inline: 0 }, { date: '2025-10-10', reactions: 0, inline: 1 }],
    [{ id: 'CA', name: 'alpha', shared: false }],
  ])
  assert.deepEqual((await get('/api/usage?since=2025-10-10'))[1].report.leaderboard.map((r: any) => [r.reactions, r.inline]), [[0, 1]])
  assert.deepEqual((await get('/api/usage?who=U3'))[1].report.leaderboard.map((r: any) => [r.reactions, r.inline]), [[1, 0]])
  assert.deepEqual(await get('/api/usage/messages?emoji=parrot'), [200, [
    { channel: 'CA', ts: ts(90000), reactions: 0, inline: 1 }, { channel: 'CA', ts: ts(10), reactions: 2, inline: 0 }]])
  assert.deepEqual(await get('/api/usage?since=yesterday'), [400, { error: 'invalid since' }])
  assert.deepEqual(await get('/api/users'), [200, [{ id: 'U1', name: 'One', handle: 'one', bot: false }, { id: 'UB', name: 'Robo', handle: 'robo', bot: true }]])
})

test('Google sign-in never carries a `next` that a browser would read as another origin', async () => {
  const h = harness()
  const env = { ...h.env, GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', AUTH_ORIGINS: '["https://example.org"]' } as SiteEnv
  const nextFor = async (next: string) => {
    const response = await handleRequest(new Request(`https://example.org/api/auth/google?${new URLSearchParams({ next })}`), env, h.gate)
    assert.equal(response.status, 302)
    const state = new URL(response.headers.get('Location')!).searchParams.get('state')!
    const sub = await verifySession(state, 'synthetic-test-secret', Date.now())
    return sub!.split(':').slice(2).join(':')
  }
  const cases = ['/\\evil.test', '/\t/evil.test', '//evil.test', '/x/..//evil.test', 'https://evil.test/', '/usage?by=a#b']
  assert.deepEqual(await Promise.all(cases.map(nextFor)), ['/', '/', '/', '/', '/', '/usage?by=a#b'])
})

test('"Sign in with OA" goes to the configured broker and returns to this origin; failures land on the sign-in page', async () => {
  const h = harness()
  const oaEnv = { ...h.env, OA_LOGIN_ISSUER: 'https://login.example.net/', OA_LOGIN_CLIENT_ID: 'example-emoji', OA_LOGIN_CLIENT_SECRET: 'client-secret' } as SiteEnv
  const get = (path: string, env = oaEnv, gate: typeof h.gate | null = h.gate) => handleRequest(new Request(`https://example.org${path}`), env, gate)

  assert.deepEqual([(await get('/auth/oa', h.env)).status, (await get('/auth/oa/callback', h.env)).status, (await get('/auth/oa', oaEnv, null)).status], [404, 404, 404])

  const start = await get('/auth/oa?next=%2Fusage')
  const location = new URL(start.headers.get('Location')!)
  const params = Object.fromEntries(location.searchParams)
  const sub = await verifySession(params.state, 'synthetic-test-secret', Date.now())
  assert.deepEqual({ status: start.status, at: `${location.origin}${location.pathname}`, ...params, state: '<state>', nonce: '<nonce>', code_challenge: '<challenge>',
    next: sub!.split(':').slice(2).join(':'), cache: start.headers.get('Cache-Control'), cookie: start.headers.get('Set-Cookie')!.replace(/=[^;]+/, '=<nonce>') }, {
    status: 302, at: 'https://login.example.net/oidc/authorize', client_id: 'example-emoji', redirect_uri: 'https://example.org/auth/oa/callback',
    response_type: 'code', scope: 'openid email profile', state: '<state>', nonce: '<nonce>', code_challenge: '<challenge>', code_challenge_method: 'S256',
    next: '/usage', cache: 'no-store', cookie: 'oa_login_nonce=<nonce>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600',
  })

  const landings = await Promise.all(['/auth/oa/callback?error=access_denied', '/auth/oa/callback?code=c&state=forged'].map(async path => {
    const r = await get(path)
    return [r.status, r.headers.get('Location'), r.headers.get('Set-Cookie')]
  }))
  assert.deepEqual(landings, [[302, '/?error=oa%3Aaccess_denied', null], [302, '/?error=oa%3Abad%20state', null]])
})

test('feed lists backfilled years and months among weeks, newest first, under their Slack names', async () => {
  const e = (name: string, date: string) => ({ name, created: Date.parse(`${date}T12:00:00Z`) / 1000, user_display_name: 'Alice', user_id: 'UALICE',
    is_alias: 0, alias_for: '', url: '', team_id: 'TEXAMPLE', can_delete: false, synonyms: [] })
  const op = (ts: string) => ({ slots: {}, parent: { ts, hash: 'h' } })
  const h = harness({ ...PRISTINE, weeks: { '2026-10-09': { emoji: [e('w', '2026-10-12')] } },
    periods: { 2025: { emoji: [e('y', '2025-05-05')] }, '2026-10': { emoji: [e('m', '2026-10-01')] } },
    slots: { 'week:2026-10-09': op('3.0'), 'year:2025': op('1.0'), 'month:2026-10': op('2.0') } })
  const { token } = await h.gate.mint({ scopes: ['internal'], createdBy: 'test' })
  const response = await handleRequest(new Request('https://example.org/api/data', { headers: { Authorization: `Bearer ${token}` } }), h.env, h.gate)
  const { weeks } = await response.json() as { weeks: { date: string, label: string, ts: string, emoji: { name: string }[], days: unknown[] }[] }
  assert.deepEqual(weeks.map(({ date, label, ts, emoji, days }) => [date, label, ts, emoji.map(x => x.name), days.length]), [
    ['2026-10-09', 'Week of October 9, 2026', '3.0', ['w'], 0],
    ['2026-10', 'October 2026', '2.0', ['m'], 0],
    ['2025', '2025', '1.0', ['y'], 0],
  ])
})
