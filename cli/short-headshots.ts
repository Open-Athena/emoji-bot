import { parseArgs } from 'node:util'
import { loadCreds } from './creds'
import { listUsers } from '../src/bot'
import { adminList, emojiAlias } from '../src/session'
import { resolveEmoji } from './avatar-audit'

const { values } = parseArgs({ options: {
  'dry-run': { type: 'boolean', short: 'n', default: false }, workspace: { type: 'string', short: 'w' },
} })
const { session, botToken, workspace } = await loadCreds(values.workspace)
const users = (await listUsers(botToken)).filter(u => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT')
const inventory = new Map((await adminList(session)).map(e => [e.name, e]))
const first = (name: string) => name.trim().split(/\s+/)[0].toLowerCase()
const counts = new Map<string, number>()
for (const user of users) {
  const name = first(user.profile.real_name)
  counts.set(name, (counts.get(name) ?? 0) + 1)
}
for (const user of users) {
  const target = workspace.presentation.avatarEmoji?.[user.id]
  if (!target) continue
  const name = first(user.profile.real_name)
  if (!/^[a-z0-9_-]+$/.test(name) || counts.get(name) !== 1) {
    console.log(`AMBIGUOUS ${user.profile.real_name}: retain :${target}:`)
    continue
  }
  const source = inventory.get(target)
  if (!source) throw new Error(`verified avatar :${target}: no longer exists`)
  const existing = inventory.get(name)
  if (existing) {
    if (resolveEmoji(existing, inventory)?.name === resolveEmoji(source, inventory)?.name) {
      console.log(`exists :${name}: (${user.profile.real_name})`)
    } else {
      console.log(`CONFLICT :${name}: owned by ${existing.user_display_name}; retain :${target}: (${user.profile.real_name})`)
    }
    continue
  }
  if (values['dry-run']) console.log(`would alias :${name}: → :${target}: (${user.profile.real_name})`)
  else {
    try {
      await emojiAlias(session, name, target)
    } catch (error) {
      // Slack's built-in emoji names are absent from the custom inventory.
      if (!(error instanceof Error) || error.message !== 'emoji.add: error_name_taken_i18n') throw error
      console.log(`RESERVED :${name}: is a built-in emoji; retain :${target}: (${user.profile.real_name})`)
      continue
    }
    console.log(`aliased :${name}: → :${target}: (${user.profile.real_name})`)
  }
}
