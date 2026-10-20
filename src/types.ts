/** One row from the undocumented `emoji.adminList` endpoint (what /customize/emoji uses). */
export interface AdminEmoji {
  name: string
  is_alias: 0 | 1
  alias_for: string
  url: string
  created: number
  team_id: string
  user_id: string
  user_display_name: string
  can_delete: boolean
  synonyms: string[]
  /** Inferred from a complete inventory poll, not a Slack deletion event. */
  unavailable?: 'replaced' | 'deleted'
}

/** Persisted in KV under "state". */
export interface State {
  /** Max `created` timestamp seen so far. */
  watermark: number
  /** Name snapshot, for fallback diffing via official `emoji.list` when session auth dies. */
  names: string[]
}

export interface SlackUser {
  id: string
  deleted: boolean
  is_bot: boolean
  is_restricted?: boolean
  profile: {
    display_name: string
    real_name: string
    avatar_hash: string
    image_192?: string
    image_512?: string
  }
}
