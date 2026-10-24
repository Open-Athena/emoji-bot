import { parseArgs } from 'node:util'
import { loadWorkspace, secret } from './workspace'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  workspace: { type: 'string', short: 'w' },
  back: { type: 'string', short: 'b' },
  channel: { type: 'string', short: 'c', multiple: true },
  latest: { type: 'string', short: 'l' },
  oldest: { type: 'string', short: 'o' },
  rescan: { type: 'boolean', short: 'r', default: false },
  json: { type: 'boolean', short: 'j', default: false },
} })
const action = positionals[0]
const usage = 'usage: usage -w NAME enqueue [-c CHANNEL...] [-l LATEST] (-o OLDEST | -b DURATION) [-r] | status [-j] | run'
if (!['enqueue', 'status', 'run'].includes(action)) throw new Error(usage)
const workspace = loadWorkspace(values.workspace)

const UNITS: Record<string, number> = { h: 3600, d: 86400, w: 7 * 86400, m: 30 * 86400, y: 365 * 86400 }
function duration(text: string): number {
  const m = text.match(/^(\d+(?:\.\d+)?)([hdwmy])$/)
  if (!m) throw new Error(`invalid duration ${text} (e.g. 12h, 30d, 6w, 3m, 2y)`)
  return Number(m[1]) * UNITS[m[2]]
}
/** A date/time, a duration ago (`30d`), or `all` (the beginning of time; jobs clamp to channel creation). */
function instant(text: string, now: number): number {
  if (text === 'all') return 0
  if (/^\d+(\.\d+)?[hdwmy]$/.test(text)) return now - duration(text)
  const t = Date.parse(text) / 1000
  if (!Number.isFinite(t)) throw new Error(`invalid date ${text}`)
  return t
}

async function worker(path: string, init: RequestInit = {}) {
  const res = await fetch(new URL(path, workspace.workerUrl), { ...init,
    headers: { ...init.headers, Authorization: `Bearer ${secret(workspace, 'TRIGGER_KEY')}` } })
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return res.json() as Promise<any>
}

const now = Date.now() / 1000
const day = (ts: string | number) => new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace('T', ' ')

if (action === 'enqueue') {
  const latest = values.latest ? instant(values.latest, now) : now
  if (!!values.oldest === !!values.back) throw new Error('give exactly one of --oldest or --back')
  const oldest = values.oldest ? instant(values.oldest, now) : latest - duration(values.back!)
  const { id } = await worker('/usage/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channels: values.channel, oldest, latest, rescan: values.rescan }) })
  console.log(`job ${id}: ${values.rescan ? 'rescan ' : ''}${values.channel?.join(', ') ?? 'all public channels'}, ${day(oldest)} → ${day(latest)}`)
} else if (action === 'run') {
  console.log(JSON.stringify(await worker('/usage/run', { method: 'POST' })))
} else {
  const s = await worker('/usage/status')
  if (values.json) { console.log(JSON.stringify(s, null, 2)); process.exit(0) }
  console.log(`last run: ${s.lastRun ? `${s.lastRun.at} ${s.lastRun.stopped} (${s.lastRun.calls} calls, ${s.lastRun.pages} pages, ${s.lastRun.threads} threads)` : 'never'}`)
  if (s.pausedUntil && s.pausedUntil > now) console.log(`paused (rate limited) until ${day(s.pausedUntil)}`)
  console.log(`threads pending: ${s.pendingThreads}`)
  for (const j of s.jobs) {
    const scope = j.channels === 'all' ? 'all' : j.channels.join(',')
    console.log(`job ${j.id}${j.rescan ? ' (rescan)' : ''} [${scope}] ${day(j.oldest)} → ${day(j.latest)}: ${j.completed_at ? `done ${j.completed_at}` : `${j.remainingGaps} gaps remaining`}`)
  }
  const covered = s.channels.filter((c: any) => c.coverage.length)
  console.log(`channels: ${s.channels.length} public, ${covered.length} with coverage`)
  for (const c of covered) {
    const spans = c.coverage.map((v: any) => `${day(v.oldest)} → ${day(v.latest)}`).join('; ')
    console.log(`  #${c.name}${c.is_ext_shared ? ' (shared)' : ''}: ${c.messages} msgs; ${spans}`)
  }
}
