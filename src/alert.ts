/**
 * Outage alerts in the administrator's DM: one message per outage, edited as it goes (failure count, latest error)
 * and marked resolved when a run succeeds. Updates (a new error, the daily reminder, the recovery) are thread replies.
 */
import type { SlackClient } from '@open-athena/thrds'
import { SessionAuthError } from './session'

const { floor } = Math

const DAY = 86400000

/** An open outage: where its alert is, and what has happened since. */
export interface Outage {
  /** The administrator's DM (a `D…` ID: `chat.update` needs it, not the user ID). */
  channel: string
  ts: string
  since: number
  last: number
  failures: number
  error: string
  fix: string
  /** Every distinct error this outage, so each new one is threaded once. */
  errors: string[]
  /** When the administrator was last notified (the alert, or a broadcast reminder). */
  notified: number
}

export interface OutageStore {
  get(): Promise<Outage | undefined>
  put(outage: Outage): Promise<void>
  clear(): Promise<void>
}

export const fixFor = (error: Error) => error instanceof SessionAuthError
  ? 'The session cookie is stale: copy a fresh `d` cookie from a signed-in browser and pipe it to `pnpm workspace set-cookie`, then run `pnpm workspace sync-secrets`.'
  : 'Check the Worker logs and authenticated /status before retrying.'

/** A time Slack renders in the reader's own time zone. */
export const when = (ms: number) => `<!date^${floor(ms / 1000)}^{date_short_pretty} {time}|${new Date(ms).toISOString().slice(0, 16)}Z>`

const runs = (n: number) => `${n} failed run${n === 1 ? '' : 's'}`

export const pausedText = (o: Outage) =>
  `:red_circle: Emoji digest paused since ${when(o.since)}: \`${o.error}\`. ${o.fix}` +
  (o.failures > 1 ? `\n${runs(o.failures)}, latest ${when(o.last)}.` : '')

export const resumedText = (o: Outage, now: number) =>
  `:white_check_mark: Emoji digest resumed ${when(now)}, after ${runs(o.failures)} since ${when(o.since)}. Last error: \`${o.error}\`.`

/**
 * Record a failed run. The first failure posts the alert; later ones edit it, thread each new error, and once a day
 * broadcast a reminder reply (so it shows in the DM, as the daily alert used to).
 */
export async function noteFailure(store: OutageStore, client: SlackClient, adminId: string, error: Error, now = Date.now()): Promise<void> {
  const { message } = error
  const fix = fixFor(error)
  const outage = await store.get()
  if (!outage) {
    const opened = await client.api('conversations.open', { users: adminId }) as { channel?: { id?: string } }
    const channel = opened.channel?.id
    if (!channel) throw new Error(`conversations.open: no DM channel for ${adminId}`)
    const next: Outage = { channel, ts: '', since: now, last: now, failures: 1, error: message, fix, errors: [message], notified: now }
    const { id: ts } = await client.in(channel).post(pausedText(next))
    await store.put({ ...next, ts })
    return
  }
  const fresh = !outage.errors.includes(message)
  const remind = now - outage.notified >= DAY
  const next: Outage = {
    ...outage, last: now, failures: outage.failures + 1, error: message, fix,
    errors: fresh ? [...outage.errors, message] : outage.errors, notified: remind ? now : outage.notified,
  }
  await store.put(next)
  const dm = client.in(outage.channel)
  if (fresh || remind) {
    const lead = remind ? `Still paused, ${runs(next.failures)} since ${when(next.since)}` : 'New error'
    await dm.post({ text: `${lead}: \`${message}\`. ${fix}`, replyBroadcast: remind }, outage.ts)
  }
  await dm.edit(outage.ts, pausedText(next))
}

/** A run succeeded: close any open outage, marking its alert resolved and threading the run's result. */
export async function noteRecovery(store: OutageStore, client: SlackClient, result: string, now = Date.now()): Promise<void> {
  const outage = await store.get()
  if (!outage) return
  // Cleared even if Slack refuses the edit (e.g. the alert was deleted), so one bad message can't hold an outage open.
  try {
    const dm = client.in(outage.channel)
    await dm.edit(outage.ts, resumedText(outage, now))
    await dm.post(`Resumed: ${result}.`, outage.ts)
  } finally {
    await store.clear()
  }
}
