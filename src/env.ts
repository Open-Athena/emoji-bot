/** Worker bindings/vars/secrets. (Separate from types.ts so the CLI can typecheck without workers-types.) */
export interface Env {
  DIGEST?: DurableObjectNamespace
  STATE: KVNamespace
  /** Public-channel usage store; absent disables collection. */
  USAGE?: D1Database
  /** Slack user token (public-channel read scopes) for usage collection. */
  SLACK_USER_TOKEN?: string
  /** Optional override; normally xoxc is derived from the d cookie and cached in KV. */
  SLACK_XOXC?: string
  SLACK_XOXD: string
  SLACK_BOT_TOKEN: string
  TRIGGER_KEY: string
  SLACK_TEAM_DOMAIN: string
  SLACK_TEAM_ID: string
  PRESENTATION?: string
  WEEK_STARTS_ON?: string
  /** IANA zone for week and day boundaries; default UTC. */
  TIME_ZONE?: string
  /** This Worker's public origin, which Slack fetches badged avatars from; absent falls back to avatar emoji. */
  PUBLIC_ORIGIN?: string
  EMOJI_CHANNEL: string
  LEADERBOARD_CHANNEL?: string
  LEADERBOARD_TS?: string
  STAGING_CHANNEL: string
  /** "1" routes all posts to STAGING_CHANNEL (private) instead of EMOJI_CHANNEL. */
  STAGE: string
  ADMIN_USER_ID: string
}

export const channelFor = (env: Env): string =>
  env.STAGE === '1' ? env.STAGING_CHANNEL : env.EMOJI_CHANNEL
