import { checkNewEmoji } from './newEmoji'
import { postLeaderboard, postWeekly } from './weekly'
import { Env } from './env'
import { channelFor } from './env'
export { DigestCoordinator } from './coordinator'

async function run(env: Env): Promise<Response> {
  if (env.DIGEST) return env.DIGEST.getByName(channelFor(env)).fetch('https://digest/run')
  return new Response(await checkNewEmoji(env) + '\n')
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const response = await run(env)
    const text = await response.text()
    if (!response.ok) throw new Error(text)
    console.log(text)
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (!env.TRIGGER_KEY || (req.headers.get('Authorization') !== `Bearer ${env.TRIGGER_KEY}` && url.searchParams.get('key') !== env.TRIGGER_KEY)) {
      return new Response('forbidden', { status: 403 })
    }
    const now = Date.now() / 1000
    switch (url.pathname) {
      case '/run': return run(env)
      case '/bootstrap':
      case '/status':
        if (!env.DIGEST) return new Response('threaded digest disabled', { status: 404 })
        return env.DIGEST.getByName(channelFor(env)).fetch(req)
      case '/weekly': return new Response(await postWeekly(env, now) + '\n')
      case '/leaderboard': return new Response(await postLeaderboard(env) + '\n')
      default: return new Response('not found\n', { status: 404 })
    }
  },
} satisfies ExportedHandler<Env>
