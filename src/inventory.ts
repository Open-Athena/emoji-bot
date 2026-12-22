/** The full emoji inventory, through the browser-session endpoint (`emoji.adminList`), with session credentials. */
import { adminList, fetchXoxc, SessionAuthError, SessionCreds, sessionTeamId } from './session'
import { Env } from './env'
import { AdminEmoji } from './types'

const XOXC_KEY = 'xoxc'

export async function getCreds(env: Env): Promise<SessionCreds> {
  const xoxc = env.SLACK_XOXC ?? (await env.STATE.get(XOXC_KEY)) ?? (await refreshXoxc(env)).xoxc
  return { teamDomain: env.SLACK_TEAM_DOMAIN, xoxc, xoxd: env.SLACK_XOXD }
}

/** Session credentials and the team they sign in to, re-minting xoxc once if the cached one has been revoked. */
export async function sessionTeam(env: Env): Promise<{ creds: SessionCreds, teamId: string }> {
  const creds = await getCreds(env)
  try {
    return { creds, teamId: await sessionTeamId(creds) }
  } catch (e) {
    if (!(e instanceof SessionAuthError)) throw e
    const fresh = await refreshXoxc(env)
    return { creds: fresh, teamId: await sessionTeamId(fresh) }
  }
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
