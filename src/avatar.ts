/** Sender avatars for `person-day` replies: the contributor's Slack photo with a robot badge folded into the corner. */
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import wasm from '@resvg/resvg-wasm/index_bg.wasm'
import { BADGES, avatarResponse, badgedAvatarUrl } from '@open-athena/thrds/avatar'
import { kvAvatarStore } from '@open-athena/thrds/kv'
import { userPhoto } from './bot'
import type { Env } from './env'

const PREFIX = '/avatars'
const store = (env: Env) => kvAvatarStore(env.STATE, { prefix: 'avatars/' })
const memo = new Map<string, string>()
let ready: Promise<void> | undefined

async function rasterize(svg: string): Promise<Uint8Array> {
  await (ready ??= initWasm(wasm))
  const resvg = new Resvg(svg, { font: { loadSystemFonts: false } })
  try {
    return resvg.render().asPng()
  } finally {
    resvg.free()
  }
}

/** Public URL of a user's badged photo, or null if it can't be made; a post never fails over its avatar. */
export async function avatarUrl(env: Env, userId: string): Promise<string | null> {
  if (!env.PUBLIC_ORIGIN) return null
  const onError = (e: unknown) => console.error(`avatar ${userId}:`, e)
  try {
    return await badgedAvatarUrl(await userPhoto(env.SLACK_BOT_TOKEN, userId), BADGES.automated,
      { store: store(env), origin: env.PUBLIC_ORIGIN, prefix: PREFIX, rasterize, memo, onError })
  } catch (e) {
    onError(e)
    return null
  }
}

/** Slack fetches these without credentials. Names are content hashes, and nothing lists them. */
export const isAvatarPath = (path: string) => path.startsWith(`${PREFIX}/`)
export const serveAvatar = (env: Env, req: Request) => avatarResponse(store(env), req, PREFIX)
