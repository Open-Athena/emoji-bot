import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Workspace } from './workspace'
import { USAGE_CRON } from '../src/collector'

export const usageDatabaseName = (workspace: Workspace) => `${workspace.workerName}-usage`

/** A workspace's own site icon (`favicon` in its site config, an SVG relative to the project root), or `undefined` for the default smiley. */
export function siteFavicon(favicon: unknown, root = process.cwd()): string | undefined {
  if (favicon === undefined) return undefined
  if (typeof favicon !== 'string' || !favicon.endsWith('.svg')) throw new Error('site favicon must be the path of an SVG')
  const file = resolve(root, favicon)
  if (!existsSync(file)) throw new Error(`missing site favicon: ${file}`)
  return file
}

export function deploymentConfig(workspace: Workspace, root = process.cwd()) {
  for (const key of ['channel', 'adminUserId', 'accountId', 'kvNamespaceId'] as const) {
    if (!workspace[key]) throw new Error(`workspace requires ${key} before deployment`)
  }
  for (const id of [workspace.accountId, workspace.kvNamespaceId]) {
    if (!/^[a-f0-9]{32}$/.test(id!)) throw new Error('accountId/kvNamespaceId must be 32-character hex IDs')
  }
  return {
    name: workspace.workerName, main: resolve(root, 'src/index.ts'),
    account_id: workspace.accountId, compatibility_date: '2026-08-01',
    dev: { port: 6132 },
    kv_namespaces: [{ binding: 'STATE', id: workspace.kvNamespaceId }],
    durable_objects: { bindings: [{ name: 'DIGEST', class_name: 'DigestCoordinator' }] },
    migrations: [{ tag: 'weekly-threads-v1', new_sqlite_classes: ['DigestCoordinator'] }],
    ...(workspace.usageDatabaseId ? { d1_databases: [{ binding: 'USAGE', database_name: usageDatabaseName(workspace),
      database_id: workspace.usageDatabaseId, migrations_dir: resolve(root, 'migrations/usage') }] } : {}),
    observability: { enabled: true }, triggers: { crons: [workspace.cron, ...(workspace.usageDatabaseId ? [USAGE_CRON] : [])] },
    vars: {
      SLACK_TEAM_DOMAIN: workspace.teamDomain, SLACK_TEAM_ID: workspace.teamId,
      EMOJI_CHANNEL: workspace.channel, STAGING_CHANNEL: workspace.stagingChannel ?? workspace.channel,
      STAGE: '0', ADMIN_USER_ID: workspace.adminUserId,
      WEEK_STARTS_ON: String(workspace.weekStartsOn), TIME_ZONE: workspace.timeZone, PUBLIC_ORIGIN: new URL(workspace.workerUrl).origin, PRESENTATION: JSON.stringify(workspace.presentation),
      ...(workspace.leaderboard ? { LEADERBOARD_CHANNEL: workspace.leaderboard.channel, LEADERBOARD_TS: workspace.leaderboard.ts } : {}),
    },
  }
}
