/** Official Web API calls, authenticated with the bot token (`xoxb`). */
import { SlackUser } from './types'

export async function botTeamId(token: string): Promise<string> {
  const json = await botApi(token, 'auth.test')
  if (typeof json.team_id !== 'string') throw new Error('auth.test: missing team ID')
  return json.team_id
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function botApi(
  token: string,
  method: string,
  body: Record<string, unknown> = {},
  attempt = 0,
): Promise<any> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  // Slack signals throttling with HTTP 429 + Retry-After (seconds).
  if (res.status === 429 && attempt < 3) {
    const wait = Number(res.headers.get('Retry-After') ?? 30)
    console.error(`${method}: rate limited, retrying in ${wait}s`)
    await sleep(wait * 1000)
    return botApi(token, method, body, attempt + 1)
  }
  const json: any = await res.json()
  if (!json.ok) {
    if (json.error === 'ratelimited' && attempt < 3) {
      const wait = 30 * (attempt + 1)
      console.error(`${method}: rate limited, retrying in ${wait}s`)
      await sleep(wait * 1000)
      return botApi(token, method, body, attempt + 1)
    }
    throw new Error(`${method}: ${json.error}`)
  }
  return json
}

/** A post's avatar; Slack takes one, so `url` wins. */
export interface Icon { url?: string, emoji?: string }

/** Returns the message ts, for threading replies under it. */
export async function postMessage(
  token: string,
  channel: string,
  text: string,
  threadTs?: string,
  username?: string,
  icon: Icon = {},
): Promise<string> {
  const json = await botApi(token, 'chat.postMessage', {
    channel,
    text,
    unfurl_links: false,
    unfurl_media: false,
    parse: 'none',
    link_names: false,
    ...(username ? { username } : {}),
    ...(icon.url ? { icon_url: icon.url } : icon.emoji ? { icon_emoji: icon.emoji } : {}),
    ...(threadTs ? { thread_ts: threadTs } : {}),
  })
  return json.ts
}

export async function updateMessage(token: string, channel: string, ts: string, text: string): Promise<void> {
  await botApi(token, 'chat.update', { channel, ts, text, parse: 'none', link_names: false })
}

/** Delete one of the bot's own messages; already gone counts as done. */
export async function deleteMessage(token: string, channel: string, ts: string): Promise<void> {
  try {
    await botApi(token, 'chat.delete', { channel, ts })
  } catch (e) {
    if ((e as Error).message !== 'chat.delete: message_not_found') throw e
  }
}

/** Official emoji map (name -> url / "alias:foo"); no dates or authors. Fallback data source. */
export async function emojiList(token: string): Promise<Record<string, string>> {
  const json = await botApi(token, 'emoji.list')
  return json.emoji
}

/** A user's profile photo URL. `users.info` takes a query, not JSON. */
export async function userPhoto(token: string, id: string): Promise<string | null> {
  const res = await fetch(`https://slack.com/api/users.info?${new URLSearchParams({ user: id })}`, { headers: { Authorization: `Bearer ${token}` } })
  const json = await res.json() as { ok: boolean, error?: string, user?: SlackUser }
  if (!json.ok || !json.user) throw new Error(`users.info: ${json.error}`)
  return json.user.profile.image_512 ?? json.user.profile.image_192 ?? null
}

export async function listUsers(token: string): Promise<SlackUser[]> {
  const users: SlackUser[] = []
  let cursor: string | undefined
  do {
    const json = await botApi(token, 'users.list', { limit: 200, ...(cursor ? { cursor } : {}) })
    users.push(...json.members)
    cursor = json.response_metadata?.next_cursor || undefined
  } while (cursor)
  return users
}
