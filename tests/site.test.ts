import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createGate } from '@open-athena/auth'
import { memoryGrantStore } from '@open-athena/auth/testing'
import { handleRequest, type SiteEnv } from '../site/worker/index'

function harness() {
  let reads = 0
  const env = {
    TEAM_DOMAIN: 'example', TEAM_ID: 'TEXAMPLE', TRIGGER_KEY: 'private-trigger',
    ASSETS: { fetch: async () => new Response('application shell') },
    BOT: { fetch: async () => { reads++; return Response.json({ channel: 'CEXAMPLE', since: 123, seen: ['private-state'],
      pending: { text: 'private intent' }, weeks: {} }) } },
    DATA: { list: async () => ({ keys: [], list_complete: true }), get: async () => null },
  } as unknown as SiteEnv
  const gate = createGate({ store: memoryGrantStore(), secret: 'synthetic-test-secret' })
  return { env, gate, reads: () => reads }
}

test('private data and image routes fail closed before touching bot data', async () => {
  const h = harness()
  for (const path of ['/api/data', '/api/emoji?name=parrot']) {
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
  for (const path of ['/api/data', '/api/emoji?name=parrot']) {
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
  assert.deepEqual(await response.json(), { teamDomain: 'example', channel: 'CEXAMPLE', presentation: {}, weeks: [], catalog: [], usage: null, observedAt: null })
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
