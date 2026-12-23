import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'dotenv'
import { loadWorkspace, readSecrets, projectRoot, withSecret } from './workspace'
import { loadCreds } from './creds'
import { deploymentConfig, usageDatabaseName } from './deployment'
import { botTeamId } from '../src/bot'
import { fetchXoxc, sessionTeamId } from '../src/session'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  workspace: { type: 'string', short: 'w' },
  'dry-run': { type: 'boolean', short: 'n', default: false },
  'from-file': { type: 'string', short: 'f' },
  'bot-token-env': { type: 'string', short: 'b', default: 'SLACK_BOT_TOKEN' },
} })
const action = positionals[0]
if (!['config', 'deploy', 'dev', 'doctor', 'import-env', 'set-cookie', 'sync-secrets', 'tail', 'usage-db', 'usage-migrate'].includes(action)) {
  throw new Error('usage: manage --workspace NAME config|deploy|dev|doctor|import-env|set-cookie|sync-secrets|tail|usage-db|usage-migrate [-n]')
}
const workspace = loadWorkspace(values.workspace)
if (action === 'import-env') {
  if (existsSync(workspace.secretsFile)) throw new Error('refusing to overwrite existing workspace secrets')
  const vars = values['from-file'] ? parse(readFileSync(values['from-file'])) : {}
  const botToken = process.env[values['bot-token-env']!] ?? vars.SLACK_BOT_TOKEN
  const xoxd = process.env.SLACK_XOXD ?? vars.SLACK_XOXD
  const trigger = process.env.TRIGGER_KEY ?? vars.TRIGGER_KEY
  if (!botToken || !xoxd || !trigger) throw new Error('import requires bot token, session cookie, and TRIGGER_KEY')
  const session = { teamDomain: workspace.teamDomain, xoxd, xoxc: await fetchXoxc(workspace.teamDomain, xoxd) }
  if (await botTeamId(botToken) !== workspace.teamId || await sessionTeamId(session) !== workspace.teamId) {
    throw new Error('workspace identity mismatch; no secrets written')
  }
  const imported = { SLACK_BOT_TOKEN: botToken, SLACK_XOXD: xoxd, TRIGGER_KEY: trigger,
    ...(process.env.CLOUDFLARE_ACCOUNT_ID === workspace.accountId && process.env.CLOUDFLARE_API_TOKEN
      ? { CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN } : {}) }
  writeFileSync(workspace.secretsFile, Object.entries(imported).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' })
  console.log(`imported and verified secrets for ${workspace.name}; no secret values printed`)
  process.exit(0)
}
if (action === 'set-cookie') {
  const xoxd = readFileSync(0, 'utf8').trim()
  if (!/^xoxd-\S{40,}$/.test(xoxd)) throw new Error(`stdin is not a Slack d cookie (${xoxd.length} characters); secrets unchanged`)
  const session = { teamDomain: workspace.teamDomain, xoxd, xoxc: await fetchXoxc(workspace.teamDomain, xoxd) }
  if (await sessionTeamId(session) !== workspace.teamId) throw new Error('cookie belongs to another workspace; secrets unchanged')
  writeFileSync(workspace.secretsFile, withSecret(readFileSync(workspace.secretsFile, 'utf8'), 'SLACK_XOXD', xoxd), { mode: 0o600 })
  chmodSync(workspace.secretsFile, 0o600)
  console.log(`verified and saved the session cookie for ${workspace.name}; run sync-secrets to update the Worker`)
  process.exit(0)
}
if (action === 'doctor') {
  await loadCreds(workspace.name)
  console.log(`Slack bot and session both verified for workspace ${workspace.name}`)
  console.log(`Worker: ${workspace.workerUrl}; deployment configured: ${!!workspace.channel && !!workspace.accountId && !!workspace.kvNamespaceId}`)
  process.exit(0)
}
const config = deploymentConfig(workspace, projectRoot)
const configDir = resolve(process.env.EMOJI_CONFIG_DIR ?? resolve(projectRoot, 'deployments'), 'generated', workspace.name)
mkdirSync(configDir, { recursive: true })
const configFile = resolve(configDir, 'wrangler.json')
writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n')
if (action === 'config') { console.log(configFile); process.exit(0) }
const secrets = readSecrets(workspace)
const token = secrets.CLOUDFLARE_API_TOKEN
if (action !== 'dev' && !values['dry-run'] && !token) throw new Error('workspace secret file requires CLOUDFLARE_API_TOKEN')
if (action !== 'dev' && !values['dry-run']) await loadCreds(workspace.name)
function run(args: string[], input?: string, capture = false): string {
  const result = spawnSync('pnpm', ['exec', 'wrangler', ...args, '--config', configFile], {
    cwd: projectRoot, encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: workspace.accountId, CLOUDFLARE_API_TOKEN: token ?? '',
      CLOUDFLARE_API_KEY: '', CLOUDFLARE_EMAIL: '' },
    stdio: [input === undefined ? 'inherit' : 'pipe', capture ? 'pipe' : 'inherit', 'inherit'], input,
  })
  if (result.error) throw result.error
  if (capture) process.stdout.write(result.stdout)
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result.stdout
}
if (action === 'usage-db') {
  if (workspace.usageDatabaseId) throw new Error(`workspace already has usageDatabaseId ${workspace.usageDatabaseId}`)
  const name = usageDatabaseName(workspace)
  if (values['dry-run']) { console.log(`would create D1 database ${name} and record its id in the workspace config`); process.exit(0) }
  const id = run(['d1', 'create', name], undefined, true).match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/)?.[0]
  if (!id) throw new Error('could not parse database id from wrangler output')
  const file = resolve(process.env.EMOJI_CONFIG_DIR ?? resolve(projectRoot, 'deployments'), `${workspace.name}.json`)
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), usageDatabaseId: id }, null, 2) + '\n')
  console.log(`recorded usageDatabaseId ${id} in ${file}`)
} else if (action === 'usage-migrate') {
  if (!workspace.usageDatabaseId) throw new Error('run usage-db first')
  run(['d1', 'migrations', values['dry-run'] ? 'list' : 'apply', usageDatabaseName(workspace), '--remote'])
} else if (action === 'sync-secrets') {
  const keys = ['SLACK_BOT_TOKEN', 'SLACK_XOXD', 'TRIGGER_KEY', ...(secrets.SLACK_USER_TOKEN ? ['SLACK_USER_TOKEN'] : [])]
  const payload = Object.fromEntries(keys.map(key => {
    if (!secrets[key]) throw new Error(`missing ${key} in workspace secret file`)
    return [key, secrets[key]]
  }))
  if (values['dry-run']) console.log(`would sync ${keys.join(', ')} (values hidden)`)
  else run(['secret', 'bulk'], JSON.stringify(payload))
} else if (action === 'dev') {
  writeFileSync(resolve(configDir, '.dev.vars'), ['SLACK_BOT_TOKEN', 'SLACK_XOXD', 'TRIGGER_KEY']
    .map(key => `${key}=${JSON.stringify(secrets[key] ?? '')}`).join('\n') + '\n', { mode: 0o600 })
  run(['dev', '--test-scheduled', '--port', '6132'])
} else if (action === 'tail') run(['tail'])
else run(['deploy', ...(values['dry-run'] ? ['--dry-run'] : [])])
