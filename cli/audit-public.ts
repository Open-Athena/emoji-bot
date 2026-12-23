import { execFileSync } from 'node:child_process'

const ref = process.argv[2] ?? 'HEAD'
const git = (...args: string[]) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 })
const commits = git('rev-list', ref).toString().trim().split('\n')
const findings: string[] = []
for (const commit of commits) {
  const files = git('ls-tree', '-r', '--name-only', commit).toString().trim().split('\n')
  for (const file of files) {
    if (/^(deployments|slck|drafts|tmp)\//.test(file) || /(^|\/)\.envrc$/.test(file) || /(^|\/)\.dev\.vars(?!\.example$)/.test(file)) {
      findings.push(`${commit.slice(0, 8)} ${file}: private artifact`)
      continue
    }
    const body = git('show', `${commit}:${file}`).toString()
    const checks: [string, RegExp][] = [
      ['Slack credential', /xox[bpcds]-[A-Za-z0-9%+\/=]{12,}/],
      ['GitHub credential', /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/],
      ['workspace identifier', /\b[TCUGD]0[A-Z0-9]{8,}\b/],
      ['private workspace URL', /openathena\.slack\.com|emoji\.slack-edge\.com\/T[A-Z0-9]{8,}/],
      ['Gist reference', /gist\.github(?:usercontent)?\.com/],
      ['local absolute path', /\/Users\/[a-z]+\//],
    ]
    for (const [label, pattern] of checks) if (pattern.test(body)) findings.push(`${commit.slice(0, 8)} ${file}: ${label}`)
  }
}
if (findings.length) {
  console.error(findings.join('\n'))
  process.exitCode = 1
} else console.log(`Public-history checks passed: ${commits.length} commit(s). Manual review is still required.`)
