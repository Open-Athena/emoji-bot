import { parseArgs } from 'node:util'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { loadWorkspace, readSecrets, projectRoot } from './workspace'
import { siteFavicon, usageDatabaseName } from './deployment'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  workspace: { type: 'string', short: 'w' }, 'dry-run': { type: 'boolean', short: 'n', default: false },
} })
const action = positionals[0]
if (!['config', 'create-db', 'deploy', 'migrate', 'put-secret', 'sync-secrets'].includes(action)) throw new Error('usage: site -w NAME config|create-db|deploy|migrate|sync-secrets [-n] | put-secret KEY < value')
const workspace = loadWorkspace(values.workspace)
const root = resolve(process.env.EMOJI_CONFIG_DIR ?? resolve(projectRoot, 'deployments'))
const siteFile = resolve(root, `${workspace.name}.site.json`)
const site = JSON.parse(readFileSync(siteFile, 'utf8'))
if (!/^[a-z0-9-]+$/.test(site.workerName) || !/^[a-z0-9-]+$/.test(site.databaseName) ||
  (action !== 'create-db' && !/^[a-f0-9-]{36}$/.test(site.databaseId))) throw new Error('invalid site Worker/database configuration')
const origin = new URL(site.origin)
if (origin.origin !== site.origin || origin.protocol !== 'https:') throw new Error('site origin must be an exact HTTPS origin')
if (!Array.isArray(site.authDomains) || !site.authDomains.every((v: unknown) => typeof v === 'string') ||
  !Array.isArray(site.adminEmails) || !site.adminEmails.every((v: unknown) => typeof v === 'string')) throw new Error('invalid auth policy configuration')
/** The org's sign-in broker, beside or instead of Google: its issuer, this site's client there, and the org's name for the button. */
const oaLogin: { issuer: string, clientId: string, name: string } | undefined = site.oaLogin
if (oaLogin && (typeof oaLogin.issuer !== 'string' || new URL(oaLogin.issuer).protocol !== 'https:' || new URL(oaLogin.issuer).origin !== oaLogin.issuer ||
  !/^[a-z0-9-]+$/.test(oaLogin.clientId) || typeof oaLogin.name !== 'string' || !oaLogin.name)) throw new Error('oaLogin needs an exact HTTPS issuer origin, a client ID and an org name')
const favicon = siteFavicon(site.favicon, projectRoot)
const configDir = resolve(root, 'generated', `${workspace.name}-site`)
mkdirSync(configDir, { recursive: true })
const configFile = resolve(configDir, 'wrangler.json')
writeFileSync(configFile, JSON.stringify({ name: site.workerName, main: resolve(projectRoot, 'site/worker/index.ts'),
  account_id: workspace.accountId, compatibility_date: '2026-10-01',
  assets: { directory: resolve(projectRoot, 'site/dist'), binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: ['/api/*', '/auth/*'] },
  d1_databases: [{ binding: 'AUTH_DB', database_name: site.databaseName, database_id: site.databaseId,
    migrations_dir: resolve(projectRoot, 'node_modules/@open-athena/auth/migrations') },
    ...(workspace.usageDatabaseId ? [{ binding: 'USAGE', database_name: usageDatabaseName(workspace), database_id: workspace.usageDatabaseId }] : [])],
  kv_namespaces: [{ binding: 'DATA', id: workspace.kvNamespaceId }],
  services: [{ binding: 'BOT', service: workspace.workerName }],
  routes: [{ pattern: origin.hostname, custom_domain: true }],
  dev: { port: 6141 },
  observability: { enabled: true },
  vars: { TEAM_DOMAIN: workspace.teamDomain, TEAM_ID: workspace.teamId, PRESENTATION: JSON.stringify(workspace.presentation),
    AUTH_DOMAINS: JSON.stringify(site.authDomains), ADMIN_EMAILS: JSON.stringify(site.adminEmails),
    AUTH_ORIGINS: JSON.stringify([site.origin, 'http://localhost:6140', 'http://localhost:6141']), GOOGLE_CLIENT_ID: site.googleClientId ?? '',
    ...(oaLogin ? { OA_LOGIN_ISSUER: oaLogin.issuer, OA_LOGIN_CLIENT_ID: oaLogin.clientId } : {}) },
}, null, 2) + '\n')
if (action === 'config') { console.log(configFile); process.exit(0) }
const secrets = readSecrets(workspace)
if (!secrets.CLOUDFLARE_API_TOKEN) throw new Error('workspace file requires CLOUDFLARE_API_TOKEN')
function run(args: string[], input?: string, capture = false) {
  const result = spawnSync('pnpm', ['exec', 'wrangler', ...args, '--config', configFile], { cwd: projectRoot, encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_API_TOKEN: secrets.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: workspace.accountId,
      CLOUDFLARE_API_KEY: '', CLOUDFLARE_EMAIL: '' }, stdio: [input === undefined ? 'inherit' : 'pipe', capture ? 'pipe' : 'inherit', 'inherit'], input })
  if (result.error) throw result.error
  if (capture) process.stdout.write(result.stdout)
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result.stdout
}
if (action === 'create-db') {
  if (/^[a-f0-9-]{36}$/.test(site.databaseId) && !/^0{8}-/.test(site.databaseId)) throw new Error(`${siteFile} already has databaseId ${site.databaseId}`)
  if (values['dry-run']) { console.log(`would create D1 database ${site.databaseName} and record its id in ${siteFile}`); process.exit(0) }
  const id = run(['d1', 'create', site.databaseName], undefined, true).match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/)?.[0]
  if (!id) throw new Error('could not parse database id from wrangler output')
  writeFileSync(siteFile, JSON.stringify({ ...site, databaseId: id }, null, 2) + '\n')
  console.log(`recorded databaseId ${id} in ${siteFile}`)
} else if (action === 'sync-secrets') {
  const payload: Record<string, string> = {}
  for (const key of ['TRIGGER_KEY', 'SESSION_SECRET']) {
    if (!secrets[key]) throw new Error(`missing ${key} in workspace secrets`)
    payload[key] = secrets[key]
  }
  if (secrets.GOOGLE_CLIENT_SECRET) payload.GOOGLE_CLIENT_SECRET = secrets.GOOGLE_CLIENT_SECRET
  if (values['dry-run']) console.log(`would sync ${Object.keys(payload).join(', ')} (values hidden)`)
  else run(['secret', 'bulk'], JSON.stringify(payload))
} else if (action === 'put-secret') {
  // One secret, from stdin straight into the Worker: e.g. the broker's `oa-client.mjs create` output as OA_LOGIN_CLIENT_SECRET.
  const key = positionals[1]
  if (!key || !/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error('usage: site -w NAME put-secret KEY < value')
  const value = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
  if (!value || /[\r\n]/.test(value)) throw new Error(`${key}: expected one non-empty line on stdin`)
  if (values['dry-run']) console.log(`would put ${key} (${value.length} chars, value hidden)`)
  else run(['secret', 'put', key], value)
} else if (action === 'migrate') {
  if (values['dry-run']) run(['d1', 'migrations', 'list', site.databaseName, '--remote'])
  else run(['d1', 'migrations', 'apply', site.databaseName, '--remote'])
} else {
  const google = !!(site.googleClientId && secrets.GOOGLE_CLIENT_SECRET)
  if (!values['dry-run'] && (!secrets.SESSION_SECRET || !(google || oaLogin))) {
    throw new Error('provision site auth before deployment: SESSION_SECRET, and a dedicated Google client ID/secret or oaLogin (whose OA_LOGIN_CLIENT_SECRET goes in by put-secret)')
  }
  const build = spawnSync('pnpm', ['run', 'site:build'], { cwd: projectRoot, stdio: 'inherit',
    env: { ...process.env, VITE_GOOGLE_CLIENT_ID: site.googleClientId ?? '', VITE_OA_LOGIN_NAME: oaLogin?.name ?? '' } })
  if (build.error) throw build.error
  if (build.status !== 0) process.exit(build.status ?? 1)
  if (favicon) copyFileSync(favicon, resolve(projectRoot, 'site/dist/favicon.svg'))
  run(['deploy', ...(values['dry-run'] ? ['--dry-run'] : [])])
}
