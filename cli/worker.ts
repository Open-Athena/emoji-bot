import { parseArgs } from 'node:util'
import { loadSetting } from './creds'
import { loadWorkspace } from './workspace'
import { loadCreds } from './creds'
import { adminList } from '../src/session'
import { emojiKey } from '../src/rollup'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  url: { type: 'string', short: 'u' },
  workspace: { type: 'string', short: 'w' },
} })
const workspace = loadWorkspace(values.workspace)
const baseUrl = values.url ?? workspace.workerUrl
const action = positionals[0]
if (!['run', 'status', 'smoke', 'init'].includes(action)) throw new Error('usage: worker --workspace NAME [--url URL] run|status|smoke|init')
if (action === 'init') {
  if (!workspace.channel) throw new Error('workspace requires channel')
  const since = Math.floor(Date.now() / 1000)
  const { session } = await loadCreds(workspace.name)
  const seen = (await adminList(session)).filter(e => e.created < since).map(emojiKey)
  const response = await fetch(`${baseUrl}/bootstrap`, {
    method: 'POST', headers: { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: workspace.channel, since, seen, weeks: {} }),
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
  const state = { channel: workspace.channel, since: 9999999999, seen: [], weeks: {} }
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
const response = await fetch(`${baseUrl}/${action}`, { headers: { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}` } })
const text = await response.text()
if (!response.ok) throw new Error(`${action}: ${response.status} ${text}`)
if (action === 'status') {
  const state = JSON.parse(text)
  console.log(JSON.stringify(state ? { channel: state.channel, since: state.since, seen: state.seen.length,
    weeks: Object.fromEntries(Object.entries(state.weeks).map(([key, value]) => {
      const w = value as { op?: { ts: string }, days: Record<string, unknown> }
      return [key, { op: w.op?.ts, days: Object.keys(w.days) }]
    })), leaderboard: state.leaderboard ?? null, pending: state.pending ?? null } : null, null, 2))
} else console.log(text.trim())
