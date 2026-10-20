#!/usr/bin/env tsx
/**
 * One-time backfill: upload each user's Slack avatar as an eponymous custom emoji.
 *
 * Idempotent without local state: a user whose target emoji already exists is skipped
 * (unless --force re-uploads it, when we own it). Emoji owned by other users are never
 * touched — conflicts are reported so their owners can be asked to delete them.
 *
 * Credentials come from env vars or .dev.vars (same names the worker uses):
 * SLACK_XOXC, SLACK_XOXD, SLACK_BOT_TOKEN, and optionally SLACK_TEAM_DOMAIN.
 *
 * Read-only audit: node --import tsx cli/headshots.ts --audit [-u name] [-r report.json].
 * Audit mode never enters the upload/remove loop, even with --force.
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { auditAvatars, auditSummary, candidateNames } from './avatar-audit'
import { parseArgs } from 'node:util'
import { loadCreds } from './creds'
import { listUsers } from '../src/bot'
import { adminList, emojiAdd, emojiRemove } from '../src/session'
import { SlackUser } from '../src/types'

const err = (...args: unknown[]) => console.error(...args)

function slug(user: SlackUser): string {
  const base = user.profile.display_name || user.profile.real_name
  return base.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '')
}

function hasCustomAvatar(user: SlackUser): boolean {
  const url = user.profile.image_192 ?? user.profile.image_512 ?? ''
  return !!url && !url.includes('gravatar.com')
}

const { values: opts } = parseArgs({
  // pnpm forwards a literal "--" separator; drop it so flags after it still parse
  args: process.argv.slice(2).filter(a => a !== '--'),
  options: {
    audit: { type: 'boolean', short: 'a', default: false },
    missing: { type: 'boolean', short: 'm', default: false },
    report: { type: 'string', short: 'r', default: 'tmp/avatar-audit.json' },
    'dry-run': { type: 'boolean', short: 'n', default: false },
    workspace: { type: 'string', short: 'w' },
    force: { type: 'boolean', short: 'f', default: false },
    overrides: { type: 'string', short: 'o' },
    user: { type: 'string', short: 'u', multiple: true, default: [] },
  },
})

const { session, botToken, workspace } = await loadCreds(opts.workspace)
const overridesFile = opts.overrides ?? resolve('deployments', `${workspace.name}.headshot-overrides.json`)
const overrides: Record<string, string | null> =
  existsSync(overridesFile) ? JSON.parse(readFileSync(overridesFile, 'utf8')) : {}

const existing = new Map((await adminList(session)).map(e => [e.name, e]))
err(`${existing.size} existing emoji`)
const users = (await listUsers(botToken)).filter(u => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT')
err(`${users.length} active human users`)

if (opts.audit) {
  const report = await auditAvatars(users, [...existing.values()], overrides, opts.user)
  mkdirSync(dirname(opts.report), { recursive: true })
  writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n')
  console.log(auditSummary(report))
  err(`Report: ${opts.report}`)
  process.exit(0)
}

const matchesFilter = (u: SlackUser, name: string): boolean =>
  !opts.user!.length ||
  opts.user!.some(f => u.id === f || name.includes(f.toLowerCase()) ||
    u.profile.real_name.toLowerCase().includes(f.toLowerCase()))

for (const user of users) {
  const firstName = user.profile.real_name.trim().split(/\s+/)[0]
  const uniqueFirstName = users.filter(u => u.profile.real_name.trim().split(/\s+/)[0].toLowerCase() === firstName.toLowerCase()).length === 1
  const name = user.id in overrides ? overrides[user.id] : workspace.presentation.avatarEmoji?.[user.id] ??
    (uniqueFirstName ? firstName.toLowerCase().replace(/[^a-z0-9_-]/g, '') : slug(user))
  if (!name || !matchesFilter(user, name)) continue
  const label = `:${name}: (${user.profile.real_name}, ${user.id})`

  if (opts.missing) {
    const candidates = candidateNames(user, overrides[user.id])
    if ([...existing.values()].some(e => [e.name, ...(e.synonyms ?? [])]
      .some(n => candidates.includes(n.toLowerCase().replace(/[^a-z0-9]+/g, ''))))) {
      err(`skip ${label}: existing name candidate; review with --audit`)
      continue
    }
  }

  if (!hasCustomAvatar(user)) {
    err(`skip ${label}: no custom avatar`)
    continue
  }
  const owned = existing.get(name)
  if (owned && !owned.can_delete) {
    console.log(`CONFLICT ${label}: exists, owned by ${owned.user_display_name} (${owned.user_id})`)
    continue
  }
  if (owned && !opts.force) {
    err(`skip ${label}: already exists (use -f to re-upload)`)
    continue
  }

  if (opts['dry-run']) {
    console.log(`would ${owned ? 're-upload' : 'add'} ${label}`)
    continue
  }
  const url = user.profile.image_192 ?? user.profile.image_512!
  const img = await fetch(url)
  if (!img.ok) {
    console.log(`ERROR ${label}: avatar fetch failed (${img.status})`)
    continue
  }
  if (owned) await emojiRemove(session, name)
  await emojiAdd(session, name, await img.arrayBuffer(), img.headers.get('content-type') ?? 'image/jpeg')
  console.log(`${owned ? 're-uploaded' : 'added'} ${label}`)
}
