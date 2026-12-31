import { postLeaderboard, postWeekly } from './weekly'
import { Env } from './env'
import { isAvatarPath, serveAvatar } from './avatar'
import { channelFor } from './env'
import { collect, cronRowsBudget, enqueue, status, userSlack, USAGE_CRON } from './collector'
import { DEFAULT_ROWS_BUDGET, meterCronRowsRead, meterRowsRead } from 'tk-cfw'
export { DigestCoordinator } from './coordinator'

const run = (env: Env): Promise<Response> => env.DIGEST.getByName(channelFor(env)).fetch('https://digest/run')

/** Rows a request may read: `/usage/status` counts every channel's messages (~134k on HCCS, 2026-12-31). */
const fetchRowsBudget = ({ pathname }: URL): number => pathname === '/usage/status' ? 400_000 : DEFAULT_ROWS_BUDGET

async function handleScheduled(controller: ScheduledController, env: Env): Promise<void> {
  if (controller.cron === USAGE_CRON) {
    if (env.USAGE && env.SLACK_USER_TOKEN) console.log(JSON.stringify(await collect(env.USAGE, userSlack(env.SLACK_USER_TOKEN))))
    return
  }
  const response = await run(env)
  const text = await response.text()
  if (!response.ok) throw new Error(text)
  console.log(text)
}

async function handleFetch(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  if (isAvatarPath(url.pathname)) return serveAvatar(env, req)
  if (!env.TRIGGER_KEY || (req.headers.get('Authorization') !== `Bearer ${env.TRIGGER_KEY}` && url.searchParams.get('key') !== env.TRIGGER_KEY)) {
    return new Response('forbidden', { status: 403 })
  }
  const now = Date.now() / 1000
  switch (url.pathname) {
    case '/run': return run(env)
    case '/bootstrap':
    case '/repost':
    case '/status':
      return env.DIGEST.getByName(channelFor(env)).fetch(req)
    case '/weekly': return new Response(await postWeekly(env, now) + '\n')
    case '/leaderboard': return new Response(await postLeaderboard(env) + '\n')
    case '/usage/status':
    case '/usage/jobs':
    case '/usage/run': {
      if (!env.USAGE || !env.SLACK_USER_TOKEN) return new Response('usage collection not configured', { status: 404 })
      if (url.pathname === '/usage/status') return Response.json(await status(env.USAGE))
      if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })
      if (url.pathname === '/usage/run') return Response.json(await collect(env.USAGE, userSlack(env.SLACK_USER_TOKEN)))
      const job = await req.json() as { channels?: string[], oldest: number, latest?: number, rescan?: boolean }
      return Response.json({ id: await enqueue(env.USAGE, { channels: job.channels, oldest: job.oldest, latest: job.latest ?? now, rescan: job.rescan }, now) })
    }
    default: return new Response('not found\n', { status: 404 })
  }
}

export default {
  scheduled: meterCronRowsRead(handleScheduled, { bindings: ['USAGE'], budget: cronRowsBudget }),
  fetch: meterRowsRead(handleFetch, { bindings: ['USAGE'], budget: fetchRowsBudget }),
} satisfies ExportedHandler<Env>
