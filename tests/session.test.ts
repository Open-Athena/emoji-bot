import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sessionTeam } from '../src/inventory'
import { fetchXoxc, SessionAuthError } from '../src/session'
import type { Env } from '../src/env'

async function withFetch<T>(fake: typeof fetch, body: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch
  globalThis.fetch = fake
  try { return await body() } finally { globalThis.fetch = real }
}

test('a cached session token Slack has revoked is re-minted from the cookie before the identity check, and cached', async () => {
  const kv = new Map([['xoxc', 'xoxc-old']])
  const env = {
    SLACK_TEAM_DOMAIN: 'test', SLACK_XOXD: 'cookie',
    STATE: { get: async (key: string) => kv.get(key) ?? null, put: async (key: string, value: string) => { kv.set(key, value) } },
  } as unknown as Env
  const calls: string[] = []
  const result = await withFetch(async (input, init) => {
    const url = String(input)
    if (url === 'https://test.slack.com/ssb/redirect') {
      calls.push('boot')
      return new Response('<script>boot_data = {"api_token":"xoxc-new"}</script>')
    }
    assert.equal(url, 'https://test.slack.com/api/auth.test')
    const token = (init!.body as FormData).get('token')
    calls.push(`auth.test ${token}`)
    return Response.json(token === 'xoxc-new' ? { ok: true, team_id: 'TTEST' } : { ok: false, error: 'invalid_auth' })
  }, () => sessionTeam(env))
  assert.deepEqual(result, { creds: { teamDomain: 'test', xoxc: 'xoxc-new', xoxd: 'cookie' }, teamId: 'TTEST' })
  assert.deepEqual(calls, ['auth.test xoxc-old', 'boot', 'auth.test xoxc-new'])
  assert.deepEqual([...kv], [['xoxc', 'xoxc-new']])
})

test('a boot page without a token means a stale cookie, even when Slack calls the browser unsupported', async () => {
  // Slack's unsupported-browser 403 still embeds the token for a signed-in cookie, so its absence is the cookie's fault.
  const unsupported = "We're very sorry, but your browser is not supported! Please upgrade"
  const page = (status: number, text: string) => withFetch(async () => new Response(`<html><body>${text}</body></html>`, { status }),
    () => fetchXoxc('test', 'cookie').then(token => token, (e: Error) => [e instanceof SessionAuthError, e.message]))
  assert.deepEqual(await page(403, `${unsupported}<script>{"api_token":"xoxc-ok"}</script>`), 'xoxc-ok')
  assert.deepEqual(await page(403, unsupported), [true, 'could not extract xoxc from boot page (status 403; d cookie stale?)'])
  assert.deepEqual(await page(200, 'Sign in to your workspace'), [true, 'could not extract xoxc from boot page (status 200; d cookie stale?)'])
})
