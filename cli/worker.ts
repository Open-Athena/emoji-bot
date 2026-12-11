import { parseArgs } from 'node:util'
import { loadSetting } from './creds'
import { loadWorkspace } from './workspace'
import { loadCreds } from './creds'
import { mkdirSync, writeFileSync } from 'node:fs'
import { adminList } from '../src/session'
import { DigestState, emojiKey, refileWeeks, syncDigest } from '../src/rollup'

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
if (action === 'repost') {
  const weeks = positionals.slice(1)
  const headers = { Authorization: `Bearer ${loadSetting('TRIGGER_KEY', workspace.name)}`, 'Content-Type': 'application/json' }
  const status = await fetch(`${baseUrl}/status`, { headers })
  if (!status.ok) throw new Error(`status: ${status.status} ${await status.text()}`)
  const state = await status.json() as DigestState
  // Replay the Worker's own code against the live state, recording Slack writes instead of making them.
  let preview = refileWeeks(state, weeks, workspace)
  const { session } = await loadCreds(workspace.name)
  await syncDigest(await adminList(session), { get: async () => preview, put: async next => { preview = next } }, {
    post: async (text, threadTs, username, icon) => {
      console.log(`${threadTs ? '  reply' : 'post'} as "${username}"${icon ? ` [${icon.url ?? icon.emoji}]` : ''}: ${JSON.stringify(text)}`)
      return 'preview'
    },
    edit: async (ts, text) => console.log(`edit ${ts}: ${JSON.stringify(text)}`),
    remove: async ts => console.log(`delete ${ts}`),
  }, { ...workspace, avatarUrl: async id => `badged photo of ${id}` })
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
  const state = JSON.parse(text)
  console.log(JSON.stringify(state ? { channel: state.channel, since: state.since, seen: state.seen.length,
    weeks: Object.fromEntries(Object.entries(state.weeks).map(([key, value]) => {
      const w = value as { op?: { ts: string }, days: Record<string, unknown> }
      return [key, { op: w.op?.ts, days: Object.keys(w.days) }]
    })), leaderboard: state.leaderboard ?? null, pending: state.pending ?? null } : null, null, 2))
} else console.log(text.trim())
