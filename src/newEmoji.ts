/** Daily job: detect emoji added since the last run and post them, grouped by contributor. */
import { emojiList, postMessage } from './bot'
import { dailyPost, names } from './formats'
import { adminList, fetchXoxc, SessionAuthError, SessionCreds } from './session'
import { Env, channelFor } from './env'
import { AdminEmoji, State } from './types'

const STATE_KEY = 'state'
const XOXC_KEY = 'xoxc'

export async function getCreds(env: Env): Promise<SessionCreds> {
  const xoxc = env.SLACK_XOXC ?? (await env.STATE.get(XOXC_KEY)) ?? (await refreshXoxc(env)).xoxc
  return { teamDomain: env.SLACK_TEAM_DOMAIN, xoxc, xoxd: env.SLACK_XOXD }
}

/** Re-mint xoxc from the durable d cookie and cache it in KV. */
async function refreshXoxc(env: Env): Promise<SessionCreds> {
  const xoxc = await fetchXoxc(env.SLACK_TEAM_DOMAIN, env.SLACK_XOXD)
  await env.STATE.put(XOXC_KEY, xoxc)
  return { teamDomain: env.SLACK_TEAM_DOMAIN, xoxc, xoxd: env.SLACK_XOXD }
}

/** Full emoji table, retrying once with a re-minted xoxc if the cached one has rotated. */
export async function listEmoji(env: Env): Promise<AdminEmoji[]> {
  try {
    return await adminList(await getCreds(env))
  } catch (e) {
    if (!(e instanceof SessionAuthError)) throw e
    return await adminList(await refreshXoxc(env))
  }
}

export async function checkNewEmoji(env: Env): Promise<string> {
  const state = await env.STATE.get<State>(STATE_KEY, 'json')

  let all: AdminEmoji[]
  try {
    all = await listEmoji(env)
  } catch (e) {
    if (e instanceof SessionAuthError) return await fallbackDiff(env, state, e)
    throw e
  }

  const watermark = Math.max(0, ...all.map(e => e.created))
  const emojiNames = all.map(e => e.name).sort()

  if (!state) {
    await env.STATE.put(STATE_KEY, JSON.stringify({ watermark, names: emojiNames } satisfies State))
    return `initialized: tracking ${all.length} emoji, watermark ${watermark}`
  }

  const added = all.filter(e => e.created > state.watermark).sort((a, b) => a.created - b.created)
  if (added.length) await postMessage(env.SLACK_BOT_TOKEN, channelFor(env), dailyPost(added))
  await env.STATE.put(STATE_KEY, JSON.stringify({ watermark, names: emojiNames } satisfies State))
  return added.length ? `posted ${added.length} new emoji` : 'no new emoji'
}

/**
 * Session cookie died: still detect additions by diffing official `emoji.list` names
 * against the snapshot (no author/date available), and DM the admin to refresh it.
 */
async function fallbackDiff(env: Env, state: State | null, cause: SessionAuthError): Promise<string> {
  await postMessage(
    env.SLACK_BOT_TOKEN,
    env.ADMIN_USER_ID,
    `:warning: emoji-bot session cookie is stale (\`${cause.message}\`) — ` +
    `re-extract the \`d\` cookie and \`wrangler secret put SLACK_XOXD\`. ` +
    `Falling back to \`emoji.list\` diffing (no author info) meanwhile.`,
  )
  const current = Object.keys(await emojiList(env.SLACK_BOT_TOKEN)).sort()
  if (!state) {
    await env.STATE.put(STATE_KEY, JSON.stringify({ watermark: 0, names: current } satisfies State))
    return `initialized (fallback): tracking ${current.length} emoji`
  }
  const prev = new Set(state.names)
  const added = current.filter(n => !prev.has(n))
  if (added.length) {
    await postMessage(
      env.SLACK_BOT_TOKEN,
      channelFor(env),
      `*${added.length} new emoji*\n${added.map(n => `:${n}:`).join(' ')}`,
    )
  }
  await env.STATE.put(STATE_KEY, JSON.stringify({ ...state, names: current } satisfies State))
  return `fallback: posted ${added.length} new emoji`
}

/** Exported for the weekly job, which renders from the same table. */
export { names }
