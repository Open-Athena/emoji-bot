import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'dotenv'
import { loadWorkspace, parseWorkspace, projectRoot, readSecrets, secret, withSecret } from '../cli/workspace'
import { deploymentConfig, siteFavicon } from '../cli/deployment'
import { loadCreds } from '../cli/creds'

const base = {
  name: 'test', teamDomain: 'test', teamId: 'TTEST', workerName: 'test-emoji-bot',
  workerUrl: 'https://test-emoji-bot.example.workers.dev', channel: 'CTEST', adminUserId: 'UTEST',
  accountId: '0'.repeat(32), kvNamespaceId: '1'.repeat(32),
}

test('workspace validation and deployment bindings are explicit and independent', () => {
  const workspace = parseWorkspace(base, '/project')
  assert.equal(workspace.secretsFile, '/project/.dev.vars.test')
  const config = deploymentConfig(workspace, '/project')
  assert.deepEqual(config.kv_namespaces, [{ binding: 'STATE', id: '1'.repeat(32) }])
  assert.deepEqual(config.durable_objects, { bindings: [{ name: 'DIGEST', class_name: 'DigestCoordinator' }] })
  assert.deepEqual(config.triggers, { crons: ['7 * * * *'] })
  assert.deepEqual(config.vars, {
    SLACK_TEAM_DOMAIN: 'test', SLACK_TEAM_ID: 'TTEST', EMOJI_CHANNEL: 'CTEST', STAGING_CHANNEL: 'CTEST',
    STAGE: '0', ADMIN_USER_ID: 'UTEST', WEEK_STARTS_ON: '5', TIME_ZONE: 'UTC', PUBLIC_ORIGIN: 'https://test-emoji-bot.example.workers.dev', PRESENTATION: '{}',
  })
  assert.throws(() => parseWorkspace({ ...base, timeZone: 'America/Nowhere' }, '/project'), { message: 'invalid timeZone: America/Nowhere' })
  assert.throws(() => parseWorkspace({ ...base, teamId: '' }, '/project'), { message: 'workspace requires teamId' })
  assert.throws(() => deploymentConfig(parseWorkspace({ ...base, channel: undefined }, '/project')), { message: 'workspace requires channel before deployment' })
})

test('history schedules: explicit segments, `historyStart` as weekly shorthand, never both', () => {
  const history = [{ start: '2022-01-01', every: 'year' }, { start: '2026-01-01', every: 'month' }]
  assert.deepEqual([
    parseWorkspace(base, '/project').history,
    parseWorkspace({ ...base, history }, '/project').history,
    parseWorkspace({ ...base, weekStartsOn: 1, historyStart: '2026-08-03' }, '/project').history,
  ], [undefined, history, [{ start: '2026-08-03', every: 'week' }]])
  assert.throws(() => parseWorkspace({ ...base, history, historyStart: '2026-08-07' }, '/project'), { message: 'set history or historyStart, not both' })
  assert.throws(() => parseWorkspace({ ...base, historyStart: '2026-08-03' }, '/project'), { message: 'history[0]: 2026-08-03 does not start a week' })
})

test('workspace secret files win over ambient credentials and team mismatches fail closed', async () => {
  mkdirSync('tmp', { recursive: true })
  const root = mkdtempSync(resolve('tmp/workspace-test-'))
  const configDir = resolve(root, 'deployments')
  mkdirSync(configDir)
  writeFileSync(resolve(configDir, 'test.json'), JSON.stringify(base))
  writeFileSync(resolve(root, '.dev.vars.test'), 'SLACK_BOT_TOKEN="file-bot"\nSLACK_XOXD="file-cookie"\nSLACK_XOXC="file-session"\nTRIGGER_KEY="file-trigger"\n')
  const savedEnv = { root: process.env.EMOJI_CONFIG_DIR, bot: process.env.SLACK_BOT_TOKEN, cookie: process.env.SLACK_XOXD }
  const originalFetch = globalThis.fetch
  const calls: string[] = []
  process.env.EMOJI_CONFIG_DIR = configDir
  process.env.SLACK_BOT_TOKEN = 'ambient-wrong-workspace'
  process.env.SLACK_XOXD = 'ambient-wrong-cookie'
  try {
    const workspace = loadWorkspace('test')
    assert.deepEqual(readSecrets(workspace), {
      SLACK_BOT_TOKEN: 'file-bot', SLACK_XOXD: 'file-cookie', SLACK_XOXC: 'file-session', TRIGGER_KEY: 'file-trigger',
    })
    assert.equal(secret(workspace, 'SLACK_BOT_TOKEN'), 'file-bot')
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      calls.push(url)
      if (url === 'https://slack.com/api/auth.test') {
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer file-bot')
        return Response.json({ ok: true, team_id: 'TTEST' })
      }
      assert.equal(new Headers(init?.headers).get('Cookie'), 'd=file-cookie')
      return Response.json({ ok: true, team_id: 'TOTHER' })
    }
    await assert.rejects(loadCreds('test'), { message: 'workspace identity mismatch; refusing to operate' })
    assert.deepEqual(calls, ['https://slack.com/api/auth.test', 'https://test.slack.com/api/auth.test'])
    assert.throws(() => loadWorkspace('unconfigured'), { message: `missing workspace config: ${resolve(configDir, 'unconfigured.json')}; copy examples/workspace.json first` })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries({ EMOJI_CONFIG_DIR: savedEnv.root, SLACK_BOT_TOKEN: savedEnv.bot, SLACK_XOXD: savedEnv.cookie })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true })
  }
})

test('`withSecret` replaces one secret in place, or appends it, leaving the other lines as they were', () => {
  const file = 'SLACK_BOT_TOKEN=bot\nSLACK_XOXD=old-cookie\n# note\nTRIGGER_KEY="trigger"\n'
  assert.equal(withSecret(file, 'SLACK_XOXD', 'xoxd-a%2Fb'),
    'SLACK_BOT_TOKEN=bot\nSLACK_XOXD="xoxd-a%2Fb"\n# note\nTRIGGER_KEY="trigger"\n')
  assert.equal(withSecret('SLACK_BOT_TOKEN=bot\n', 'SLACK_XOXD', 'xoxd-new'), 'SLACK_BOT_TOKEN=bot\nSLACK_XOXD="xoxd-new"\n')
  assert.equal(withSecret('SLACK_BOT_TOKEN=bot', 'SLACK_XOXD', 'xoxd-new'), 'SLACK_BOT_TOKEN=bot\nSLACK_XOXD="xoxd-new"')
  assert.deepEqual(parse(withSecret(file, 'SLACK_XOXD', 'xoxd-a%2Fb')),
    { SLACK_BOT_TOKEN: 'bot', SLACK_XOXD: 'xoxd-a%2Fb', TRIGGER_KEY: 'trigger' })
})

test('a site favicon is an SVG in the project, or absent for the default', () => {
  assert.equal(siteFavicon(undefined, projectRoot), undefined)
  assert.equal(siteFavicon('assets/favicon/oa.svg', projectRoot), resolve(projectRoot, 'assets/favicon/oa.svg'))
  assert.throws(() => siteFavicon('assets/avatar/emoji-bot-oa.png', projectRoot), { message: 'site favicon must be the path of an SVG' })
  assert.throws(() => siteFavicon('assets/favicon/nope.svg', projectRoot), { message: `missing site favicon: ${resolve(projectRoot, 'assets/favicon/nope.svg')}` })
})

test('each org\'s favicon is its bot avatar with rounded corners', () => {
  for (const org of ['hccs', 'oa']) {
    const avatar = readFileSync(resolve(projectRoot, `assets/avatar/emoji-bot-${org}.svg`), 'utf8')
    assert.equal(readFileSync(resolve(projectRoot, `assets/favicon/${org}.svg`), 'utf8'),
      avatar.replace('<rect width="512" height="512"', '<rect width="512" height="512" rx="96"'))
  }
})
