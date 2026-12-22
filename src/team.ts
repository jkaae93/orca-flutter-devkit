import { spawnCli } from './flutter-cli'

export type PullRequest = {
  number: number
  title: string
  url: string
  state: string
  draft: boolean
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or empty when no review is asked for. */
  decision: string
  reviews: { author: string; state: string }[]
  checks: { passed: number; failed: number; pending: number; failures: { name: string; url: string }[] }
}

const fields = 'number,title,url,state,isDraft,reviewDecision,latestReviews,statusCheckRollup'

/** Reads the pull request of the current branch with the person's own `gh`. Changes nothing. */
export async function pullRequest(root: string, run: typeof spawnCli = spawnCli): Promise<PullRequest | null> {
  let r
  try {
    r = await run('gh', ['pr', 'view', '--json', fields], { cwd: root, timeoutMs: 20000 })
  } catch {
    throw Error('GitHub CLI (gh) is not installed')
  }
  if (r.timedOut) throw Error('gh timed out')
  if (r.code !== 0) {
    if (/no pull requests found/i.test(r.stderr)) return null
    throw Error(r.stderr.trim().split('\n')[0] || 'gh failed')
  }
  const pr = JSON.parse(r.stdout)
  const checks: PullRequest['checks'] = { passed: 0, failed: 0, pending: 0, failures: [] }
  for (const c of pr.statusCheckRollup ?? []) {
    // A check run has a status and a conclusion; a commit status only has a state.
    const outcome = String(c.state ?? (c.status === 'COMPLETED' ? c.conclusion : 'PENDING'))
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(outcome)) checks.passed++
    else if (['PENDING', 'EXPECTED', ''].includes(outcome)) checks.pending++
    else {
      checks.failed++
      checks.failures.push({
        name: String(c.name ?? c.context ?? ''),
        url: String(c.detailsUrl ?? c.targetUrl ?? '')
      })
    }
  }
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    draft: !!pr.isDraft,
    decision: pr.reviewDecision ?? '',
    reviews: (pr.latestReviews ?? []).map((v: any) => ({ author: v.author?.login ?? '', state: v.state })),
    checks
  }
}

export async function currentBranch(root: string) {
  const r = await spawnCli('git', ['branch', '--show-current'], { cwd: root, timeoutMs: 5000 }).catch(() => null)
  return r?.code === 0 ? r.stdout.trim() : ''
}
/** Issue keys such as ABC-12 that the branch name mentions. */
export function issueKeys(branch: string) {
  return [...new Set(branch.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [])]
}
export function issueUrl(value: unknown) {
  const url = new URL(String(value).trim())
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Enter a web address')
  return url.href
}
