/** Weekly job: rollup of the trailing week, grouped by contributor. */
import { slackFor } from './bot'
import { leaderboardPost, weeklyPost } from './formats'
import { listEmoji } from './inventory'
import { Env, channelFor } from './env'

export async function postWeekly(env: Env, now: number): Promise<string> {
  const all = await listEmoji(env)
  await slackFor(env.SLACK_BOT_TOKEN, channelFor(env)).post(weeklyPost(all, now))
  return `posted weekly rollup (${all.length} emoji total)`
}

export async function postLeaderboard(env: Env): Promise<string> {
  const all = await listEmoji(env)
  await slackFor(env.SLACK_BOT_TOKEN, channelFor(env)).post(leaderboardPost(all))
  return `posted leaderboard (${all.length} emoji total)`
}
