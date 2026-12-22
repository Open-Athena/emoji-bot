/**
 * Slack calls authenticated as a user browser session: `xoxc` token + `d` cookie (`xoxd`).
 * These power the undocumented endpoints behind /customize/emoji (`emoji.adminList`,
 * `emoji.add`, `emoji.remove`), which are the only way to get created-at / added-by
 * metadata (and to upload emoji) outside Enterprise Grid.
 */
import { AdminEmoji } from './types'

export interface SessionCreds {
  teamDomain: string
  xoxc: string
  xoxd: string
}

export class SessionAuthError extends Error {}

/** Slack stores the d cookie URL-encoded; re-encode if given the decoded form. */
function cookieValue(xoxd: string): string {
  return xoxd.includes('%') ? xoxd : encodeURIComponent(xoxd)
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'

/**
 * Derive a fresh `xoxc` session token from the durable `d` cookie, by fetching the
 * desktop handoff page and extracting the api_token embedded in its boot data. The cookie is
 * the actual login (lives until logout/password change); xoxc tokens can be re-minted
 * from it at will, so it's the only session secret that needs to be stored.
 *
 * Note: `/ssb/redirect` (the desktop app's handoff page) embeds the token for any Chrome. The root sends a current
 * Chrome to the web client (`/client/<team>`), which carries none, and an old one to an "unsupported browser" 403;
 * /customize/emoji 403s a plain fetch — that page applies extra client checks the boot page doesn't.
 */
export async function fetchXoxc(teamDomain: string, xoxd: string): Promise<string> {
  const res = await fetch(`https://${teamDomain}.slack.com/ssb/redirect`, {
    headers: {
      Cookie: `d=${cookieValue(xoxd)}`,
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Upgrade-Insecure-Requests': '1',
    },
  })
  const html = await res.text()
  const m = html.match(/"api_token"\s*:\s*"(xoxc-[^"]+)"/)
  if (!m) {
    // Slack serves this page, with or without a cookie, to Chrome versions it no longer supports.
    if (/browser is not supported/i.test(html)) {
      throw new Error(`Slack refused the boot page as an unsupported browser (status ${res.status}): update \`BROWSER_UA\` in src/session.ts to a current Chrome`)
    }
    throw new SessionAuthError(
      `could not extract xoxc from boot page (status ${res.status}; d cookie stale?)`,
    )
  }
  return m[1]
}

async function sessionApi(
  creds: SessionCreds,
  method: string,
  fields: Record<string, string>,
  file?: { field: string, bytes: ArrayBuffer, name: string, type: string },
): Promise<any> {
  const fd = new FormData()
  fd.append('token', creds.xoxc)
  for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  if (file) fd.append(file.field, new Blob([file.bytes], { type: file.type }), file.name)
  const res = await fetch(`https://${creds.teamDomain}.slack.com/api/${method}`, {
    method: 'POST',
    headers: { Cookie: `d=${cookieValue(creds.xoxd)}` },
    body: fd,
  })
  const json: any = await res.json()
  if (!json.ok) {
    if (['not_authed', 'invalid_auth', 'token_revoked', 'token_expired'].includes(json.error)) {
      throw new SessionAuthError(`${method}: ${json.error}`)
    }
    throw new Error(`${method}: ${json.error}`)
  }
  return json
}

/** Full emoji table, newest first. Paginates until `stopBefore` (exclusive) or exhaustion. */
export async function adminList(creds: SessionCreds, stopBefore = 0): Promise<AdminEmoji[]> {
  const out: AdminEmoji[] = []
  for (let page = 1; ; page++) {
    const json = await sessionApi(creds, 'emoji.adminList', {
      page: String(page),
      count: '100',
      sort_by: 'created',
      sort_dir: 'desc',
    })
    const emoji: AdminEmoji[] = json.emoji
    for (const e of emoji) {
      if (e.created <= stopBefore) return out
      out.push(e)
    }
    if (page >= json.paging.pages) return out
  }
}

export async function emojiAdd(
  creds: SessionCreds,
  name: string,
  bytes: ArrayBuffer,
  contentType: string,
): Promise<void> {
  const ext = contentType.includes('png') ? 'png' : contentType.includes('gif') ? 'gif' : 'jpg'
  await sessionApi(
    creds,
    'emoji.add',
    { mode: 'data', name },
    { field: 'image', bytes, name: `${name}.${ext}`, type: contentType },
  )
}

export async function emojiRemove(creds: SessionCreds, name: string): Promise<void> {
  await sessionApi(creds, 'emoji.remove', { name })
}

export async function emojiAlias(creds: SessionCreds, name: string, target: string): Promise<void> {
  await sessionApi(creds, 'emoji.add', { mode: 'alias', name, alias_for: target })
}

export async function sessionTeamId(creds: SessionCreds): Promise<string> {
  const json = await sessionApi(creds, 'auth.test', {})
  if (typeof json.team_id !== 'string') throw new Error('session auth.test: missing team ID')
  return json.team_id
}
