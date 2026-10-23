import type { AdminEmoji } from '../../src/types'
import type { UsageArchive } from '../../src/usage'
import type { Presentation } from '../../src/presentation'

export interface SiteData {
  teamDomain: string
  channel: string
  presentation: Presentation
  weeks: { date: string, ts?: string, emoji: AdminEmoji[], days: { date: string, ts: string, emoji: AdminEmoji[] }[] }[]
  catalog: AdminEmoji[]
  usage: UsageArchive | null
  observedAt: string | null
}
