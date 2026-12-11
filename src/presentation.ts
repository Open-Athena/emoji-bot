export type ThreadReplies = 'day' | 'person-day'

export interface Presentation {
  avatarEmoji?: Record<string, string>
  avatarAliases?: Record<string, string>
  contributorNames?: Record<string, string>
  /** Thread replies: one per day (default), or one per contributor per day, posted under that contributor's name and avatar emoji. */
  threadReplies?: ThreadReplies
}

export function parsePresentation(value: unknown = {}): Presentation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('presentation must be an object')
  const result: Presentation = {}
  for (const key of ['avatarEmoji', 'avatarAliases', 'contributorNames'] as const) {
    const map = (value as Record<string, unknown>)[key]
    if (map === undefined) continue
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`invalid presentation.${key}`)
    const entries = Object.entries(map)
    for (const [name, text] of entries) {
      if (typeof text !== 'string' || !text || (key !== 'contributorNames' && !/^[a-z0-9_+-]+$/i.test(text))) {
        throw new Error(`invalid presentation.${key} entry: ${name}`)
      }
    }
    result[key] = Object.fromEntries(entries) as Record<string, string>
  }
  const replies = (value as Record<string, unknown>).threadReplies
  if (replies !== undefined) {
    if (replies !== 'day' && replies !== 'person-day') throw new Error('invalid presentation.threadReplies')
    result.threadReplies = replies
  }
  return result
}

export const mapped = (map: Record<string, string> | undefined, id: string): string | undefined =>
  map && Object.hasOwn(map, id) ? map[id] : undefined

export function weekDay(value: number = 5): number {
  if (!Number.isInteger(value) || value < 0 || value > 6) throw new Error('weekStartsOn must be 0 (Sunday) through 6 (Saturday)')
  return value
}

export function timeZone(value: string = 'UTC'): string {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }) } catch { throw new Error(`invalid timeZone: ${value}`) }
  return value
}
