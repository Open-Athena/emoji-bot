import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { fakeSlack } from '@open-athena/thrds/testing'
import { Outage, OutageStore, noteFailure, noteRecovery } from '../src/alert'
import { slackFor } from '../src/bot'
import { SessionAuthError } from '../src/session'

const FIX = 'The session cookie is stale: copy a fresh `d` cookie from a signed-in browser and pipe it to `pnpm workspace set-cookie`, then run `pnpm workspace sync-secrets`.'
const date = (s: number, iso: string) => `<!date^${s}^{date_short_pretty} {time}|${iso}>`
const T1 = date(1797966420, '2026-12-22T19:07Z')
const T2 = date(1797968220, '2026-12-22T19:37Z')
const T3 = date(1797970020, '2026-12-22T20:07Z')
const T4 = date(1798054620, '2026-12-23T19:37Z')
const T5 = date(1798073400, '2026-12-24T00:50Z')

function memoryStore(): OutageStore & { value?: Outage } {
  const store: OutageStore & { value?: Outage } = {
    get: async () => store.value,
    put: async outage => { store.value = outage },
    clear: async () => { delete store.value },
  }
  return store
}

function fakeDm() {
  let ts = 0
  const { fetch, calls } = fakeSlack({
    'conversations.open': { body: { ok: true, channel: { id: 'D1' } } },
    'chat.postMessage': () => ({ body: { ok: true, ts: `1.${++ts}` } }),
    'chat.update': { body: { ok: true } },
  })
  /** Each call as [method, target, thread or edited ts, broadcast, text]. */
  const sent = () => calls.map(({ method, body }) => [
    method, body.channel ?? body.users, body.thread_ts ?? body.ts ?? null, body.reply_broadcast ?? false, body.text ?? null,
  ])
  return { client: slackFor('xoxb-t', undefined, { fetch }), sent }
}

test('an outage is one DM alert: edited per failure, new errors and daily reminders threaded, resolved on recovery', async () => {
  const store = memoryStore()
  const { client, sent } = fakeDm()
  const stale = 'could not extract xoxc from boot page (status 403; d cookie stale?)'
  await noteFailure(store, client, 'UADMIN', new SessionAuthError('auth.test: invalid_auth'), Date.UTC(2026, 11, 22, 19, 7))
  await noteFailure(store, client, 'UADMIN', new SessionAuthError('auth.test: invalid_auth'), Date.UTC(2026, 11, 22, 19, 37))
  await noteFailure(store, client, 'UADMIN', new SessionAuthError(stale), Date.UTC(2026, 11, 22, 20, 7))
  await noteFailure(store, client, 'UADMIN', new SessionAuthError(stale), Date.UTC(2026, 11, 23, 19, 37))
  await noteRecovery(store, client, 'no new emoji', Date.UTC(2026, 11, 24, 0, 50))
  await noteRecovery(store, client, 'no new emoji', Date.UTC(2026, 11, 24, 1, 7))
  assert.deepEqual(sent(), [
    ['conversations.open', 'UADMIN', null, false, null],
    ['chat.postMessage', 'D1', null, false, `:red_circle: Emoji digest paused since ${T1}: \`auth.test: invalid_auth\`. ${FIX}`],
    ['chat.update', 'D1', '1.1', false, `:red_circle: Emoji digest paused since ${T1}: \`auth.test: invalid_auth\`. ${FIX}\n2 failed runs, latest ${T2}.`],
    ['chat.postMessage', 'D1', '1.1', false, `New error: \`${stale}\`. ${FIX}`],
    ['chat.update', 'D1', '1.1', false, `:red_circle: Emoji digest paused since ${T1}: \`${stale}\`. ${FIX}\n3 failed runs, latest ${T3}.`],
    ['chat.postMessage', 'D1', '1.1', true, `Still paused, 4 failed runs since ${T1}: \`${stale}\`. ${FIX}`],
    ['chat.update', 'D1', '1.1', false, `:red_circle: Emoji digest paused since ${T1}: \`${stale}\`. ${FIX}\n4 failed runs, latest ${T4}.`],
    ['chat.update', 'D1', '1.1', false, `:white_check_mark: Emoji digest resumed ${T5}, after 4 failed runs since ${T1}. Last error: \`${stale}\`.`],
    ['chat.postMessage', 'D1', '1.1', false, 'Resumed: no new emoji.'],
  ])
  assert.equal(store.value, undefined)
})

test('an alert Slack refuses to edit still closes its outage, so the next failure opens a new one', async () => {
  const store = memoryStore()
  const { fetch, calls } = fakeSlack({
    'conversations.open': { body: { ok: true, channel: { id: 'D1' } } },
    'chat.postMessage': { body: { ok: true, ts: '2.1' } },
    'chat.update': { body: { ok: false, error: 'message_not_found' } },
  })
  const client = slackFor('xoxb-t', undefined, { fetch })
  await noteFailure(store, client, 'UADMIN', new Error('boom'), Date.UTC(2026, 11, 22, 19, 7))
  const refused = await noteRecovery(store, client, 'no new emoji', Date.UTC(2026, 11, 22, 19, 37)).then(() => null, (e: Error) => e.message)
  assert.deepEqual([refused, store.value], ['chat.update: message_not_found', undefined])
  await noteFailure(store, client, 'UADMIN', new Error('boom'), Date.UTC(2026, 11, 22, 20, 7))
  assert.deepEqual([calls.map(({ method }) => method), store.value?.since], [
    ['conversations.open', 'chat.postMessage', 'chat.update', 'conversations.open', 'chat.postMessage'], Date.UTC(2026, 11, 22, 20, 7),
  ])
})
