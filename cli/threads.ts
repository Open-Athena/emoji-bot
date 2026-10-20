import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadCreds } from './creds'

const { values, positionals: args } = parseArgs({ strict: false, allowPositionals: true, options: {
  workspace: { type: 'string', short: 'w' },
} })
// Only consume workspace selection; preserve every downstream thrds flag verbatim.
const raw = process.argv.slice(2)
const forwarded: string[] = []
for (let i = 0; i < raw.length; i++) {
  if (raw[i] === '--workspace' || raw[i] === '-w') { i++; continue }
  if (raw[i].startsWith('--workspace=')) continue
  forwarded.push(raw[i])
}
const { botToken: token } = await loadCreds(values.workspace as string | undefined)
function run(args: string[]): void {
  const result = spawnSync('thrds', ['slack', ...args], {
  stdio: 'inherit',
  env: { ...process.env, THRDS_SLACK_TOKEN: token },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (forwarded[0] === 'publish-all') {
  const dry = forwarded.includes('--dry-run')
  for (const file of readdirSync('.').filter(f => /^\d\d-.*\.md$/.test(f)).sort()) {
    run(['promote', file.slice(3, -3), ...(dry ? ['--dry-run'] : ['--yes'])])
  }
} else {
  run(forwarded)
}
