import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import { loadCreds, loadSetting } from './creds'
import { loadWorkspace } from './workspace'
import { adminList } from '../src/session'
import { leaderboardPost } from '../src/formats'
import {
  emojiKey, localDate, parseHistory, periodKey, periodThread, postedRecord, rollupBody, threadSender, weekThread,
  type DigestStatus, type Every, type HistorySegment, type PeriodRecord,
} from '../src/rollup'
import { AdminEmoji } from '../src/types'

const { values } = parseArgs({ options: {
  bootstrap: { type: 'string', short: 'b' },
  output: { type: 'string', short: 'o' },
  prepare: { type: 'string', short: 'p' },
  snapshot: { type: 'string', short: 'j' },
  start: { type: 'string', short: 's' },
  until: { type: 'string', short: 'u' },
  workspace: { type: 'string', short: 'w' },
} })
const workspace = loadWorkspace(values.workspace)
const output = values.output ?? `tmp/${workspace.name}-backfill.md`
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'))
interface Snapshot { teamId: string, capturedAt: number, start: number, until: number, emoji: AdminEmoji[], history?: HistorySegment[] }
const markdown = (body: string) => body.replace(/^\*([^*]+)\*/, '**$1**')
/** The segment containing `date`: the last one starting on or before it. */
const segmentAt = (history: HistorySegment[], date: string) => [...history].reverse().find(s => s.start <= date)
/** The schedule a snapshot was taken with (weekly from its start, if it predates `history`). */
const scheduleOf = (snapshot: Snapshot): HistorySegment[] => snapshot.history ?? [{ start: localDate(snapshot.start, workspace.timeZone), every: 'week' }]
interface HistoryThread { slug: string, key: string, every: Every, emoji: AdminEmoji[] }
function threads(snapshot: Snapshot): HistoryThread[] {
  // Like the live Worker, only periods with an emoji get a thread.
  const history = scheduleOf(snapshot)
  const bySlug = new Map<string, HistoryThread>()
  for (const e of snapshot.emoji) {
    if (e.created < snapshot.start || e.created >= snapshot.until) continue
    const { every } = segmentAt(history, localDate(e.created, workspace.timeZone))!
    const key = periodKey(e.created, every, workspace)
    const slug = `${every}-${key}`
    const thread = bySlug.get(slug) ?? { slug, key, every, emoji: [] }
    thread.emoji.push(e)
    bySlug.set(slug, thread)
  }
  return [...bySlug.values()].sort((a, b) => a.key.localeCompare(b.key))
}
/** Midnight starting `date` in the workspace's zone (offsets are multiples of 15 minutes, at most 14 hours). */
function midnight(date: string): number {
  let ts = Date.parse(`${date}T00:00:00Z`) / 1000 - 14 * 3600
  while (localDate(ts, workspace.timeZone) < date) ts += 900
  return ts
}

if (values.prepare || values.bootstrap) {
  if (!values.snapshot) throw new Error('--snapshot is required with --prepare/--bootstrap')
  const snapshot = readJson<Snapshot>(values.snapshot)
  if (snapshot.teamId !== workspace.teamId || snapshot.emoji.some(e => e.team_id !== workspace.teamId)) throw new Error('snapshot belongs to a different workspace')
  const history = threads(snapshot)
  if (values.prepare) {
    const files = [{ slug: 'snapshot', sender: 'Emoji leaderboard', body: snapshotBody(snapshot) },
      ...history.map(t => ({ slug: t.slug, sender: threadSender(t.key), body: rollupBody(t.emoji, workspace.presentation) }))]
    for (const [i, item] of files.entries()) {
      const path = join(values.prepare, `${String(i + 1).padStart(2, '0')}-${item.slug}.md`)
      if (!existsSync(path)) throw new Error(`missing migrated thread: ${path}`)
      writeFileSync(path, `---\nop_sender: digest\nsender.digest.name: ${item.sender}\n---\n\n${markdown(item.body)}\n`)
    }
    console.error(`prepared ${files.length} plain-name threads in ${values.prepare}`)
  } else {
    const session = parse(readFileSync(values.bootstrap!, 'utf8'))
    const channel = workspace.channel
    if (!channel || session.prod_channel !== channel) throw new Error('thrds production channel does not match workspace channel')
    const state: DigestStatus = { version: 2, channel, since: snapshot.until, seen: snapshot.emoji.map(emojiKey), weeks: {}, slots: {} }
    const periods: Record<string, PeriodRecord> = {}
    for (const t of history) {
      const entry = session.threads[t.slug]
      const posted = entry?.remotes?.prod
      if (entry?.state !== 'posted' || posted?.channel !== channel || typeof posted.ts !== 'string') throw new Error(`${t.slug} not posted to production`)
      const thread = t.every === 'week' ? weekThread(t.key) : periodThread(t.key)
      if (t.every === 'week') state.weeks[t.key] = { emoji: t.emoji, ...(workspace.timeZone === 'UTC' ? {} : { timeZone: workspace.timeZone }) }
      else periods[t.key] = { emoji: t.emoji }
      state.slots[thread] = { channel, parent: postedRecord(thread, null, posted.ts, rollupBody(t.emoji, workspace.presentation)), slots: {} }
    }
    if (Object.keys(periods).length) state.periods = periods
    const key = loadSetting('TRIGGER_KEY', workspace.name)
    const response = await fetch(`${workspace.workerUrl}/bootstrap`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(state),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`bootstrap ${response.status}: ${text}`)
    console.log(text.trim())
  }
} else {
  if (existsSync(output)) throw new Error(`refusing to overwrite ${output}`)
  const configured = workspace.history
  let history: HistorySegment[]
  if (values.start) {
    // A later start keeps the configured schedule from that date on.
    const at = configured ? segmentAt(configured, values.start) ?? configured[0] : undefined
    history = parseHistory([{ start: values.start, every: at?.every ?? 'week' }, ...(configured ?? []).filter(s => s.start > values.start!)], workspace.weekStartsOn)
  } else if (configured) history = configured
  else throw new Error('provide --start YYYY-MM-DD, or history (or historyStart) in the workspace; use worker init to track from now')
  const start = midnight(history[0].start)
  const capturedAt = Math.floor(Date.now() / 1000)
  const until = values.until ? Date.parse(values.until) / 1000 : capturedAt
  if (!Number.isFinite(until) || until <= start || until > capturedAt) throw new Error('invalid range: need start < until <= now')
  const { session } = await loadCreds(workspace.name)
  const emoji = (await adminList(session)).filter(e => e.created < until)
  const snapshot: Snapshot = { teamId: workspace.teamId, capturedAt, start, until, emoji, history }
  const doc = [`=== snapshot\n${markdown(snapshotBody(snapshot))}`,
    ...threads(snapshot).map(t => `=== ${t.slug}\n${markdown(rollupBody(t.emoji, workspace.presentation))}`)]
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${doc.join('\n\n')}\n`)
  writeFileSync(`${output}.json`, `${JSON.stringify(snapshot, null, 2)}\n`)
  console.error(`wrote snapshot + ${doc.length - 1} history threads to ${output}; ${emoji.length} surviving emoji`)
}

function snapshotBody(snapshot: Snapshot): string {
  return `${leaderboardPost(snapshot.emoji, { presentation: workspace.presentation })}\n\nAs of ${localDate(snapshot.until, workspace.timeZone)}. Counts include aliases and currently existing emoji; history below is ${describe(scheduleOf(snapshot))} (${workspace.timeZone}).`
}

function describe(history: HistorySegment[]): string {
  const every = { year: 'yearly', month: 'monthly', week: 'weekly' }
  return history.map(s => `${every[s.every]} from ${s.start}`).join(', ')
}
