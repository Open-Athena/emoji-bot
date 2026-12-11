import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import { loadCreds, loadSetting } from './creds'
import { loadWorkspace } from './workspace'
import { adminList } from '../src/session'
import { leaderboardPost } from '../src/formats'
import { DigestStatus, emojiKey, localDate, postedRecord, rollupBody, weekKey, weekSender, weekThread } from '../src/rollup'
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
interface Snapshot { teamId: string, capturedAt: number, start: number, until: number, emoji: AdminEmoji[] }
const markdown = (body: string) => body.replace(/^\*([^*]+)\*/, '**$1**')
function windows(snapshot: Snapshot) {
  // Like the live Worker, only weeks with an emoji get a thread.
  const weeks = new Map<string, AdminEmoji[]>()
  for (const e of snapshot.emoji) {
    if (e.created < snapshot.start || e.created >= snapshot.until) continue
    const key = weekKey(e.created, workspace.weekStartsOn, workspace.timeZone)
    weeks.set(key, [...weeks.get(key) ?? [], e])
  }
  return [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([key, emoji]) => ({ key, emoji }))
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
  const weeks = windows(snapshot)
  if (values.prepare) {
    const files = [{ slug: 'snapshot', sender: 'Emoji leaderboard', body: snapshotBody(snapshot) },
      ...weeks.map(w => ({ slug: `week-${w.key}`, sender: weekSender(Date.parse(w.key) / 1000), body: rollupBody(w.emoji, workspace.presentation) }))]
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
    for (const w of weeks) {
      const entry = session.threads[`week-${w.key}`]
      const posted = entry?.remotes?.prod
      if (entry?.state !== 'posted' || posted?.channel !== channel || typeof posted.ts !== 'string') throw new Error(`week ${w.key} not posted to production`)
      state.weeks[w.key] = { emoji: w.emoji, ...(workspace.timeZone === 'UTC' ? {} : { timeZone: workspace.timeZone }) }
      const thread = weekThread(w.key)
      state.slots[thread] = { channel, parent: postedRecord(thread, null, posted.ts, rollupBody(w.emoji, workspace.presentation)), slots: {} }
    }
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
  const startDate = values.start ?? workspace.historyStart
  if (!startDate) throw new Error('provide --start YYYY-MM-DD or historyStart; use worker init to track from now')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(startDate))) throw new Error(`invalid start date: ${startDate}`)
  const start = midnight(startDate)
  const capturedAt = Math.floor(Date.now() / 1000)
  const until = values.until ? Date.parse(values.until) / 1000 : capturedAt
  if (!Number.isFinite(until) || until <= start || until > capturedAt || weekKey(start, workspace.weekStartsOn, workspace.timeZone) !== startDate) {
    throw new Error(`invalid range; start must be the first day of a configured week (${workspace.timeZone})`)
  }
  const { session } = await loadCreds(workspace.name)
  const emoji = (await adminList(session)).filter(e => e.created < until)
  const snapshot: Snapshot = { teamId: workspace.teamId, capturedAt, start, until, emoji }
  const doc = [`=== snapshot\n${markdown(snapshotBody(snapshot))}`,
    ...windows(snapshot).map(w => `=== week-${w.key}\n${markdown(rollupBody(w.emoji, workspace.presentation))}`)]
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${doc.join('\n\n')}\n`)
  writeFileSync(`${output}.json`, `${JSON.stringify(snapshot, null, 2)}\n`)
  console.error(`wrote snapshot + ${doc.length - 1} weeks to ${output}; ${emoji.length} surviving emoji`)
}

function snapshotBody(snapshot: Snapshot): string {
  return `${leaderboardPost(snapshot.emoji, { presentation: workspace.presentation })}\n\nAs of ${localDate(snapshot.until, workspace.timeZone)}. Counts include aliases and currently existing emoji; weekly history below starts ${localDate(snapshot.start, workspace.timeZone)} (${workspace.timeZone}).`
}
