import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'dotenv'
import { parsePresentation, timeZone, weekDay, type Presentation } from '../src/presentation'
import { parseHistory, type HistorySegment } from '../src/rollup'

export const projectRoot = fileURLToPath(new URL('../', import.meta.url))

export interface Workspace {
  name: string
  teamDomain: string
  teamId: string
  workerName: string
  workerUrl: string
  secretsFile: string
  channel?: string
  stagingChannel?: string
  adminUserId?: string
  accountId?: string
  kvNamespaceId?: string
  /** D1 database for public-channel usage collection; absent disables the collector. */
  usageDatabaseId?: string
  leaderboard?: { channel: string, ts: string }
  /** Backfill schedule; `historyStart: DATE` is short for `history: [{ start: DATE, every: 'week' }]`. */
  history?: HistorySegment[]
  weekStartsOn: number
  /** IANA zone for week and day boundaries. */
  timeZone: string
  cron: string
  presentation: Presentation
}

export function parseWorkspace(value: unknown, root: string): Workspace {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('workspace must be an object')
  const obj = value as Record<string, unknown>
  const str = (key: string, required = true): string | undefined => {
    const text = obj[key]
    if (text === undefined && !required) return undefined
    if (typeof text !== 'string' || !text.trim() || text.includes('TODO')) throw new Error(`workspace requires ${key}`)
    return text
  }
  const name = str('name')!
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('invalid workspace name')
  const teamDomain = str('teamDomain')!
  if (!/^[a-z0-9-]+$/.test(teamDomain)) throw new Error('invalid Slack team domain')
  const teamId = str('teamId')!
  if (!/^T[A-Z0-9]+$/.test(teamId)) throw new Error('invalid Slack team ID')
  const workerName = str('workerName')!
  if (!/^[a-z0-9-]+$/.test(workerName)) throw new Error('invalid Worker name')
  const workerUrl = str('workerUrl')!
  if (new URL(workerUrl).protocol !== 'https:') throw new Error('workerUrl must use https')
  let leaderboard: Workspace['leaderboard']
  if (obj.leaderboard !== undefined) {
    const pin = obj.leaderboard as Record<string, unknown>
    if (!pin || typeof pin.channel !== 'string' || !/^[CG][A-Z0-9]+$/.test(pin.channel) || typeof pin.ts !== 'string' || !/^\d+\.\d+$/.test(pin.ts)) {
      throw new Error('invalid leaderboard channel/ts')
    }
    leaderboard = { channel: pin.channel, ts: pin.ts }
  }
  const channel = str('channel', false)
  const stagingChannel = str('stagingChannel', false)
  for (const id of [channel, stagingChannel]) if (id && !/^[CGD][A-Z0-9]+$/.test(id)) throw new Error('invalid channel ID')
  const file = str('secretsFile', false) ?? `.dev.vars.${name}`
  const weekStartsOn = weekDay(obj.weekStartsOn === undefined ? undefined : Number(obj.weekStartsOn))
  const historyStart = str('historyStart', false)
  if (historyStart && obj.history !== undefined) throw new Error('set history or historyStart, not both')
  const history = obj.history !== undefined ? parseHistory(obj.history, weekStartsOn)
    : historyStart ? parseHistory([{ start: historyStart, every: 'week' }], weekStartsOn) : undefined
  const usageDatabaseId = str('usageDatabaseId', false)
  if (usageDatabaseId && !/^[a-f0-9-]{36}$/.test(usageDatabaseId)) throw new Error('invalid usageDatabaseId')
  return {
    name, teamDomain, teamId, workerName, workerUrl, channel, stagingChannel, leaderboard,
    adminUserId: str('adminUserId', false), accountId: str('accountId', false), kvNamespaceId: str('kvNamespaceId', false), usageDatabaseId,
    secretsFile: isAbsolute(file) ? file : resolve(root, file),
    history, weekStartsOn,
    timeZone: timeZone(str('timeZone', false)),
    cron: str('cron', false) ?? '7 * * * *', presentation: parsePresentation(obj.presentation),
  }
}

export function loadWorkspace(name?: string): Workspace {
  const selected = name ?? process.env.EMOJI_WORKSPACE
  if (!selected || !/^[a-z0-9-]+$/.test(selected)) throw new Error('select a workspace with --workspace NAME (or EMOJI_WORKSPACE)')
  const root = resolve(process.env.EMOJI_CONFIG_DIR ?? resolve(projectRoot, 'deployments'))
  const file = resolve(root, `${selected}.json`)
  if (!existsSync(file)) throw new Error(`missing workspace config: ${file}; copy examples/workspace.json first`)
  const workspace = parseWorkspace(JSON.parse(readFileSync(file, 'utf8')), resolve(root, '..'))
  if (workspace.name !== selected) throw new Error('workspace name does not match selected configuration')
  return workspace
}

/** Explicit file only: ambient other-workspace tokens must never win. */
export function readSecrets(workspace: Workspace): Record<string, string> {
  if (!existsSync(workspace.secretsFile)) throw new Error(`missing workspace secrets: ${workspace.secretsFile}`)
  return parse(readFileSync(workspace.secretsFile))
}

/** A secrets file's text with `key` set to `value`: its line replaced in place, or appended if it has none. */
export function withSecret(text: string, key: string, value: string): string {
  const line = `${key}=${JSON.stringify(value)}`
  const lines = text.split('\n')
  const i = lines.findIndex(l => l.startsWith(`${key}=`))
  if (i >= 0) lines[i] = line
  else lines.splice(lines.at(-1) === '' ? -1 : lines.length, 0, line)
  return lines.join('\n')
}

export function secret(workspace: Workspace, key: string): string {
  const value = readSecrets(workspace)[key]
  if (!value || value.includes('...') || value.endsWith('TODO')) throw new Error(`missing ${key} in workspace secret file`)
  return value
}
