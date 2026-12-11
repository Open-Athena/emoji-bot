/** Official Web API calls with the bot token (`xoxb`), through `@open-athena/thrds`' `SlackClient`. */
import { SlackClient, type SlackClientOptions } from '@open-athena/thrds'
import type { SlackUser } from './types'

/** Posts and edits send `parse: 'none'` and `link_names: false`, so names in emoji text never become mentions. */
export const CLIENT_OPTIONS = { parse: 'none', linkNames: false } as const satisfies Partial<SlackClientOptions>

/** The bot's client, acting in `channel` (a user ID posts to their DM). */
export const slackFor = (token: string, channel?: string, options: Partial<SlackClientOptions> = {}) =>
  new SlackClient({ token, ...(channel ? { channel } : {}), ...CLIENT_OPTIONS, ...options })

export async function botTeamId(token: string): Promise<string> {
  const { teamId } = await slackFor(token).auth()
  if (!teamId) throw new Error('auth.test: missing team ID')
  return teamId
}

/** Official emoji map (name -> url / "alias:foo"); no dates or authors. Fallback data source. */
export async function emojiList(token: string): Promise<Record<string, string>> {
  return (await slackFor(token).api('emoji.list'))['emoji'] as Record<string, string>
}

/** A user's largest profile photo, or null for an unknown user. */
export async function userPhoto(token: string, id: string): Promise<string | null> {
  const user = await slackFor(token).userInfo(id)
  return user?.images['512'] ?? user?.images['192'] ?? null
}

/** Every member as Slack returns it (`profile.*`), for the headshot tools. */
export async function listUsers(token: string): Promise<SlackUser[]> {
  const users: SlackUser[] = []
  for await (const user of slackFor(token).paginate<SlackUser>('users.list', { limit: 200 }, 'members', { get: true })) users.push(user)
  return users
}
