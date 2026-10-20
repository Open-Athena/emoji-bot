import { test, mock } from 'node:test'
import { strict as assert } from 'node:assert'
import { postMessage, updateMessage } from '../src/bot'

test('threaded posts and edits disable automatic mentions and preserve sender/thread IDs', async () => {
  const calls: unknown[] = []
  const fetchMock = mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.method, JSON.parse(String(init.body))])
    return Response.json({ ok: true, ts: '123.456' })
  })
  try {
    assert.equal(await postMessage('test-token', 'C', '*1 emoji added*\nAlice — :one:', 'root', '2026-10-16'), '123.456')
    await updateMessage('test-token', 'C', 'root', '*2 emoji added*\nAlice — :one: :two:')
    assert.deepEqual(calls, [
      ['https://slack.com/api/chat.postMessage', 'POST', {
        channel: 'C', text: '*1 emoji added*\nAlice — :one:', unfurl_links: false, unfurl_media: false,
        parse: 'none', link_names: false, username: '2026-10-16', thread_ts: 'root',
      }],
      ['https://slack.com/api/chat.update', 'POST', {
        channel: 'C', ts: 'root', text: '*2 emoji added*\nAlice — :one: :two:', parse: 'none', link_names: false,
      }],
    ])
  } finally {
    fetchMock.mock.restore()
  }
})
