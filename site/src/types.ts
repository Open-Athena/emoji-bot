import type { AdminEmoji } from '../../src/types'
import type { UsageReport } from '../../src/usage'
import type { Presentation } from '../../src/presentation'

export interface SiteData {
  teamDomain: string
  channel: string
  presentation: Presentation
  /** Feed threads, newest first: weeks (`date` is their first day) and backfilled years/months (`date` is `YYYY`/`YYYY-MM`). */
  weeks: { date: string, label: string, ts?: string, emoji: AdminEmoji[], days: { date: string, ts: string, emoji: AdminEmoji[] }[] }[]
  catalog: AdminEmoji[]
  observedAt: string | null
}

export interface UsageData {
  report: UsageReport
  users: Record<string, { name: string, bot: boolean }>
  channels: { id: string, name: string, shared: boolean, messages: number, coverage: { oldest: string, latest: string }[] }[]
  collection: { lastRun: { at: string, stopped: string } | null, pendingThreads: number,
    jobs: { id: number, channels: string[] | 'all', oldest: string, latest: string, rescan: boolean, remainingGaps: number, done: boolean }[] }
}

export interface UsageMessage { channel: string, ts: string, reactions: number, inline: number }

export interface WorkspaceUser { id: string, name: string, handle: string, bot: boolean }
