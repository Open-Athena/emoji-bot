import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { fakeSleep, fakeSlack } from '@open-athena/thrds/testing'
import { slackFor } from '../src/bot'

test('threaded posts and edits disable automatic mentions and unfurls, and posts carry their sender', async () => {
  const { fetch, calls } = fakeSlack({ 'chat.postMessage': { body: { ok: true, ts: '123.456' } }, 'chat.update': { body: { ok: true } } })
  const client = slackFor('xoxb-t', 'C', { fetch })
  const posted = await client.post({ text: '*1 emoji added*\nAlice — :one:', username: '2026-10-16', iconUrl: 'https://bot.example/a.png' }, 'root')
  assert.equal(posted.id, '123.456')
  await client.edit('root', '*2 emoji added*\nAlice — :one: :two:')
  assert.deepEqual(calls.map(({ method, http, body }) => [method, http, body]), [
    ['chat.postMessage', 'POST', {
      channel: 'C', text: '*1 emoji added*\nAlice — :one:', unfurl_links: false, unfurl_media: false,
      parse: 'none', link_names: false, username: '2026-10-16', icon_url: 'https://bot.example/a.png', thread_ts: 'root',
    }],
    ['chat.update', 'POST', {
      channel: 'C', text: '*2 emoji added*\nAlice — :one: :two:', unfurl_links: false, unfurl_media: false,
      parse: 'none', link_names: false, ts: 'root',
    }],
  ])
})

test('a `ratelimited` reply waits 30 s and retries', async () => {
  const { fetch, calls } = fakeSlack({ 'chat.update': [{ body: { ok: false, error: 'ratelimited' } }, { body: { ok: true } }] })
  const { sleep, waits } = fakeSleep()
  await slackFor('xoxb-t', 'C', { fetch, sleep }).edit('1.0', 'x')
  assert.deepEqual([calls.length, waits], [2, [30000]])
})
