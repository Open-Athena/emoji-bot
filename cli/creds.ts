import { fetchXoxc, sessionTeamId, type SessionCreds } from '../src/session'
import { botTeamId } from '../src/bot'
import { loadWorkspace, readSecrets, secret, type Workspace } from './workspace'

export async function loadCreds(name?: string): Promise<{ session: SessionCreds, botToken: string, workspace: Workspace }> {
  const workspace = loadWorkspace(name)
  const vars = readSecrets(workspace)
  const botToken = secret(workspace, 'SLACK_BOT_TOKEN')
  const xoxd = secret(workspace, 'SLACK_XOXD')
  const session = { teamDomain: workspace.teamDomain, xoxd, xoxc: vars.SLACK_XOXC || await fetchXoxc(workspace.teamDomain, xoxd) }
  const botTeam = await botTeamId(botToken)
  const userTeam = await sessionTeamId(session)
  if (botTeam !== workspace.teamId || userTeam !== workspace.teamId) throw new Error('workspace identity mismatch; refusing to operate')
  return { session, botToken, workspace }
}

export const loadSetting = (name: string, workspace?: string): string => secret(loadWorkspace(workspace), name)
