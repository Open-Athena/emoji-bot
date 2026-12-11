#!/usr/bin/env tsx
/**
 * Render candidate digest posts from live emoji data, and optionally stage them to Slack.
 *
 * Prints to stdout by default (stats to stderr), so formats can be iterated on without
 * sending anything. `-p/--post` sends to `-c/--channel`, which is required (no default, so
 * a workshop render can't land in a live channel by accident).
 */
import { parseArgs } from 'node:util'
import { loadCreds } from './creds'
import { slackFor } from '../src/bot'
import { dailyPost, leaderboardPost, weeklyPost, windowRank, byUser } from '../src/formats'
import { adminList } from '../src/session'

const err = (...args: unknown[]) => console.error(...args)

const { values: opts } = parseArgs({
  args: process.argv.slice(2).filter(a => a !== '--'),
  options: {
    channel: { type: 'string', short: 'c' },
    days: { type: 'string', short: 'd', default: '7' },
    workspace: { type: 'string', short: 'w' },
    format: { type: 'string', short: 'f', default: 'weekly' },
    mentions: { type: 'boolean', short: 'm', default: false },
    'no-mentions': { type: 'boolean', short: 'M', default: false },
    post: { type: 'boolean', short: 'p', default: false },
    until: { type: 'string', short: 'u' },
  },
})

/** Per-format default, unless -m/-M forces it. */
const mentionsFor = (dflt: boolean) =>
  opts.mentions ? true : opts['no-mentions'] ? false : dflt

const days = Number(opts.days)
const until = opts.until ? Date.parse(opts.until) / 1000 : Date.now() / 1000

if (opts.post && !opts.channel) throw new Error('-p/--post requires -c/--channel')

const { session, botToken, workspace } = await loadCreds(opts.workspace)
const all = await adminList(session)
const window = all.filter(e => e.created > until - days * 86400 && e.created <= until)
const { rank, windows } = windowRank(all, until, days)
err(
  `${all.length} total; ${window.length} in the ${days}d window ` +
  `(${rank} of ${windows} windows); ${byUser(window).length} contributors`,
)

const formats: Record<string, () => string> = {
  daily: () => dailyPost(window, mentionsFor(false), workspace.presentation),
  weekly: () => weeklyPost(all, until, days, mentionsFor(false), workspace.presentation),
  leaderboard: () => leaderboardPost(all, { mentions: mentionsFor(false), presentation: workspace.presentation }),
}
const render = formats[opts.format!]
if (!render) throw new Error(`unknown format: ${opts.format} (${Object.keys(formats).join('|')})`)

const text = render()
console.log(text)

if (opts.post) {
  const { id: ts } = await slackFor(botToken, opts.channel!).post(text)
  err(`posted to ${opts.channel} (ts ${ts})`)
}
