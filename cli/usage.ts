import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { botApi } from '../src/bot'
import { observeMessage, usageReport, validateUsageChannel, type UsageArchive, type UsageMessage } from '../src/usage'
import { loadWorkspace, secret } from './workspace'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  workspace: { type: 'string', short: 'w' },
  channel: { type: 'string', short: 'c', multiple: true },
  file: { type: 'string', short: 'f' },
  since: { type: 'string', short: 's' },
  until: { type: 'string', short: 'u' },
  'include-user': { type: 'string', multiple: true },
  'exclude-user': { type: 'string', multiple: true },
  'exclude-channel': { type: 'string', multiple: true },
  'include-author': { type: 'string', multiple: true },
  'exclude-author': { type: 'string', multiple: true },
} })
const action = positionals[0]
if (!['backfill', 'report'].includes(action)) throw new Error('usage: usage backfill|report -w NAME [-c CHANNEL] [-s DATE] [-u DATE] [-f FILE]')
const workspace = loadWorkspace(values.workspace)
const file = resolve(values.file ?? `tmp/${workspace.name}-usage.json`)
const archive: UsageArchive = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
  : { version: 1, teamId: workspace.teamId, catalog: {}, reactions: [], coverage: [] }
if (archive.version !== 1 || archive.teamId !== workspace.teamId) throw new Error('usage archive version/team mismatch')
const filters = { includeChannels: values.channel, excludeChannels: values['exclude-channel'],
  includeUsers: values['include-user'], excludeUsers: values['exclude-user'],
  includeAuthors: values['include-author'], excludeAuthors: values['exclude-author'] }
if (action === 'backfill') {
  if (!values.channel?.length) throw new Error('backfill requires explicit public channel IDs via -c')
  const latest = values.until ? Date.parse(values.until) / 1000 : Date.now() / 1000
  const oldest = values.since ? Date.parse(values.since) / 1000 : latest - 30 * 86400
  if (!Number.isFinite(oldest) || !Number.isFinite(latest) || oldest >= latest || latest > Date.now() / 1000 || oldest < Date.now() / 1000 - 90 * 86400) {
    throw new Error('range must be within the last 90 days, with since < until <= now')
  }
  const token = secret(workspace, 'SLACK_BOT_TOKEN')
  const auth = await botApi(token, 'auth.test')
  if (auth.team_id !== workspace.teamId || typeof auth.user_id !== 'string') throw new Error('workspace identity mismatch')
  const observedAt = new Date().toISOString()
  archive.catalog = (await botApi(token, 'emoji.list')).emoji
  const channelIds = [...new Set(values.channel)]
  // Validate every requested channel before fetching any message history.
  for (const channel of channelIds) {
    if (!/^C[A-Z0-9]+$/.test(channel)) throw new Error('only explicit public channel IDs are accepted')
    const info = (await botApi(token, 'conversations.info', { channel })).channel
    validateUsageChannel(info)
  }
  for (const channel of channelIds) {
    let cursor: string | undefined
    const cursors = new Set<string>()
    const observedMessages = new Set<string>()
    do {
      const result = await botApi(token, 'conversations.history', { channel, oldest: String(oldest), latest: String(latest),
        inclusive: true, limit: 100, ...(cursor ? { cursor } : {}) })
      if (!Array.isArray(result.messages)) throw new Error('history missing messages')
      for (const message of result.messages as UsageMessage[]) {
        observedMessages.add(message.ts)
        observeMessage(archive, channel, message, observedAt)
      }
      cursor = result.response_metadata?.next_cursor || undefined
      if (cursor && cursors.has(cursor)) throw new Error('history cursor repeated')
      if (cursor) cursors.add(cursor)
      if (result.has_more && !cursor) throw new Error('history incomplete: no continuation cursor')
    } while (cursor)
    archive.reactions = archive.reactions.filter(r => r.channel !== channel || Number(r.messageTs) < oldest ||
      Number(r.messageTs) > latest || observedMessages.has(r.messageTs))
    archive.coverage.push({ channel, oldest: String(oldest), latest: String(latest), observedAt, threads: 'not-imported',
      note: 'Surviving top-level messages only. Missing/deleted messages and earlier reaction activity are unknown.' })
  }
  const cutoff = Date.now() / 1000 - 90 * 86400
  archive.reactions = archive.reactions.filter(r => Number(r.messageTs) >= cutoff)
  archive.coverage = archive.coverage.filter(c => Date.parse(c.observedAt) / 1000 >= cutoff)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.pending-${process.pid}`
  writeFileSync(temporary, JSON.stringify(archive, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(temporary, file)
  console.error(`Saved private normalized reaction snapshot to ${file}; no message text retained.`)
}
if (action === 'report' && !existsSync(file)) throw new Error('usage archive does not exist; run backfill first')
const rangeStart = values.since ? Date.parse(values.since) / 1000 : Date.now() / 1000 - 90 * 86400
const rangeEnd = values.until ? Date.parse(values.until) / 1000 : Date.now() / 1000
if (!Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd) || rangeStart >= rangeEnd) throw new Error('invalid report date range')
const report = usageReport({ ...archive, reactions: archive.reactions.filter(r => Number(r.messageTs) >= rangeStart && Number(r.messageTs) <= rangeEnd) }, filters)
console.log(JSON.stringify({ ...report, messages: report.messages.map(row => ({ ...row,
  url: `https://${workspace.teamDomain}.slack.com/archives/${row.channel}/p${row.messageTs.replace('.', '')}`,
})) }, null, 2))
