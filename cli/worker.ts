import { parseArgs } from 'node:util'
import { mkdirSync, writeFileSync } from 'node:fs'
import { memoryStore, toMsg, type SlotClient } from '@open-athena/thrds'
import { loadCreds, loadSetting } from './creds'
import { loadWorkspace } from './workspace'
import { adminList } from '../src/session'
import { DigestStatus, emojiKey, periodThread, refileWeeks, syncDigest, weekThread } from '../src/rollup'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  'dry-run': { type: 'boolean', short: 'n', default: false },
  url: { type: 'string', short: 'u' },
  workspace: { type: 'string', short: 'w' },
} })
const workspace = loadWorkspace(values.workspace)
const baseUrl = values.url ?? workspace.workerUrl
const action = positionals[0]
if (!['run', 'status', 'smoke', 'init', 'repost'].includes(action)) throw new Error('usage: worker --workspace NAME [--url URL] run|status|smoke|init|repost [--dry-run] WEEK...')
if (action === 'init') {
  if (!workspace.channel) throw new Error('workspace requires channel')
  const since = Math.floor(Date.now() / 1000)
  const { session } = await loadCreds(workspace.name)
  const seen = (await adminList(session)).filter(e => e.created < since).map(emojiKey)
  const response = await fetch(`${baseUrl}/bootstrap`, {
    method: 'POST', headers: { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 2, channel: workspace.channel, since, seen, weeks: {}, slots: {} } satisfies DigestStatus),
  })
  if (!response.ok) throw new Error(`init: ${response.status} ${await response.text()}`)
  console.log('initialized from now; no historical messages posted')
  process.exit(0)
}
if (action === 'smoke') {
  const url = new URL(baseUrl)
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('smoke is local-only')
  const key = loadSetting('TRIGGER_KEY', workspace.name)
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
  const unauth = await fetch(`${url.origin}/status`)
  if (unauth.status !== 403) throw new Error(`unauthenticated status: ${unauth.status}`)
  const state: DigestStatus = { version: 2, channel: workspace.channel!, since: 9999999999, seen: [], weeks: {}, slots: {} }
  const first = await fetch(`${url.origin}/bootstrap`, { method: 'POST', headers, body: JSON.stringify(state) })
  if (first.status !== 200) throw new Error(`local bootstrap: ${first.status} ${await first.text()}`)
  const second = await fetch(`${url.origin}/bootstrap`, { method: 'POST', headers, body: JSON.stringify(state) })
  if (second.status !== 409) throw new Error(`repeat bootstrap: ${second.status}`)
  const status = await fetch(`${url.origin}/status`, { headers })
  const actual = await status.json()
  const { isDeepStrictEqual } = await import('node:util')
  if (!isDeepStrictEqual(actual, state)) throw new Error('local stored state differs')
  console.log('local smoke passed: authorization, bootstrap, overwrite protection, persisted status')
  process.exit(0)
}
if (action === 'repost') {
  const weeks = positionals.slice(1)
  const headers = { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}`, 'Content-Type': 'application/json' }
  const status = await fetch(`${baseUrl}/status`, { headers })
  if (!status.ok) throw new Error(`status: ${status.status} ${await status.text()}`)
  const state = await status.json() as DigestStatus
  // Replay the Worker's own code against the live state, recording Slack writes instead of making them.
  const { slots, ...refiled } = refileWeeks(state, weeks, workspace)
  let preview = refiled
  const { session } = await loadCreds(workspace.name)
  await syncDigest(await adminList(session), { get: async () => structuredClone(preview), put: async next => { preview = structuredClone(next) } },
    previewClient(state.channel), memoryStore(slots), { ...workspace, avatarUrl: async id => `badged photo of ${id}` })
  if (values['dry-run']) process.exit(0)
  mkdirSync('tmp', { recursive: true })
  const backup = `tmp/${workspace.name}-digest-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  writeFileSync(backup, `${JSON.stringify(state, null, 2)}\n`)
  console.error(`saved previous state to ${backup}`)
  const response = await fetch(`${baseUrl}/repost`, { method: 'POST', headers, body: JSON.stringify({ weeks }) })
  const text = await response.text()
  if (!response.ok) throw new Error(`repost: ${response.status} ${text}`)
  console.log(text.trim())
  process.exit(0)
}
const response = await fetch(`${baseUrl}/${action}`, { headers: { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}` } })
const text = await response.text()
if (!response.ok) throw new Error(`${action}: ${response.status} ${text}`)
if (action === 'status') {
  const state = JSON.parse(text) as DigestStatus | null
  const threads = Object.entries(state?.slots ?? {})
  console.log(JSON.stringify(state ? { channel: state.channel, since: state.since, seen: state.seen.length,
    weeks: Object.fromEntries(Object.keys(state.weeks).sort().map(key => {
      const thread = state.slots[weekThread(key)]
      return [key, { op: thread?.parent?.ts, days: Object.keys(thread?.slots ?? {}) }]
    })),
    periods: Object.fromEntries(Object.keys(state.periods ?? {}).sort().map(key => [key, state.slots[periodThread(key)]?.parent?.ts])),
    leaderboard: threads.filter(([key]) => key.startsWith('leaderboard:')).map(([, t]) => t.parent?.ts),
    pending: threads.filter(([, t]) => t.pending).map(([key, t]) => `${key}/${t.pending!.slot ?? 'OP'}`),
    deleting: state.deleting ?? [] } : null, null, 2))
} else console.log(text.trim())

/** A Slack client that prints each write instead of making it (no reads: a run with a pending post needs the real one). */
function previewClient(channel: string): SlotClient {
  let posts = 0
  const noReads = async (): Promise<never> => { throw new Error('preview: a pending post needs a real run to resolve it first') }
  return {
    channel,
    async post(m, threadTs) {
      const { text, username, iconUrl, iconEmoji } = toMsg(m)
      const icon = iconUrl ?? iconEmoji
      console.log(`${threadTs ? '  reply' : 'post'} as "${username}"${icon ? ` [${icon}]` : ''}: ${JSON.stringify(text)}`)
      return { id: `new-${++posts}`, content: text }
    },
    async edit(ts, m) {
      console.log(`edit ${ts}: ${JSON.stringify(toMsg(m).text)}`)
      return { id: ts, content: toMsg(m).text }
    },
    async delete(ts) { console.log(`delete ${ts}`) },
    list: noReads,
    find: noReads,
  }
}
