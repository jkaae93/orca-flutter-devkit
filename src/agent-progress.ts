import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnCli } from './flutter-cli'
import { redact } from './redact'

export type AgentRow = {
  id: string
  title: string
  /** `waiting`: the agent needs a person. `background`: it answered, but something it started still runs. */
  state: 'waiting' | 'working' | 'background' | 'done'
  since: number
  /** The branch or name of the workspace, when it is another one of the same project. */
  workspace: string
  tool: string
  detail: string
  /** Commands and helper agents that run now. Their final number is not known ahead. */
  commands: number
  helpers: number
}
export type RunRow = {
  id: string
  title: string
  done: number
  total: number
  running: number
  stuck: { text: string; state: 'blocked' | 'failed' | 'decision' }[]
}
export type AgentProgress = { agents: AgentRow[]; runs: RunRow[] }
export type PlanRow = { file: string; done: number; total: number }

const day = 24 * 60 * 60 * 1000
const line = (value: unknown, max: number) => {
  const text = redact(String(value ?? '')).replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

/** Ticked and all items of the checklists in the given Markdown files. */
export function planProgress(root: string, files: string[]): PlanRow[] {
  const plans: PlanRow[] = []
  for (const file of files) {
    if (!/\.(?:md|markdown)$/i.test(file)) continue
    let text
    try {
      const stat = lstatSync(join(root, file))
      if (!stat.isFile() || stat.size > 1_000_000) continue
      text = readFileSync(join(root, file), 'utf8')
    } catch {
      continue
    }
    let fence = '',
      done = 0,
      total = 0
    for (const row of text.split(/\r?\n/)) {
      const mark = /^\s*(`{3,}|~{3,})/.exec(row)?.[1]
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ''
        continue
      }
      if (mark) {
        fence = mark
        continue
      }
      const box = /^[\s>]*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s/.exec(row)
      if (!box) continue
      total++
      if (box[1] !== ' ') done++
    }
    if (total) plans.push({ file, done, total })
  }
  return plans
}

/** Reads what Orca already knows about the agents of this project. Sends nothing to them. */
export async function agentProgress(
  root: string,
  workspaceId: string,
  run: typeof spawnCli = spawnCli,
  now = Date.now()
): Promise<AgentProgress> {
  const orca = async (...args: string[]) => {
    const r = await run('orca', [...args, '--environment', 'local', '--json'], { cwd: root, timeoutMs: 10000 })
    if (r.timedOut) throw Error('orca timed out')
    if (r.code !== 0) throw Error(r.stderr.trim().split('\n')[0] || 'orca failed')
    return JSON.parse(r.stdout).result
  }
  const [{ worktrees }, { workers }, { runs: known }] = await Promise.all([
    orca('worktree', 'ps', '--limit', '200'),
    orca('orchestration', 'worker-list', '--limit', '100', '--full'),
    orca('orchestration', 'run-list', '--full')
  ])
  // A plugin knows a Git workspace by its identity, the commands list it under another id.
  const own =
    worktrees.find((w: any) => w.worktreeId === workspaceId || 'identity:' + w.identity?.key === workspaceId) ??
    worktrees.find((w: any) => w.path === root)
  const project = own ? worktrees.filter((w: any) => w === own || w.repoId === own.repoId) : []
  const agents: AgentRow[] = project.flatMap((w: any) =>
    (w.agents ?? [])
      .filter((a: any) => a.activity?.listed !== false)
      .map((a: any): AgentRow => {
        const state = a.activity?.status ?? a.state
        const live = (a.children ?? []).filter((c: any) => c.membership === 'live' && c.state === 'working')
        const working = state === 'working'
        return {
          id: String(a.orcaSessionId ?? a.paneKey),
          title: line(a.taskTitle || a.activity?.title || a.conversationName || a.agentType, 90),
          state: state === 'blocked' || state === 'waiting' ? 'waiting' : working ? 'working' : live.length ? 'background' : 'done',
          since: Number(a.stateStartedAt) || 0,
          workspace: w === own ? '' : line(w.displayName || String(w.branch ?? '').replace('refs/heads/', ''), 60),
          tool: working ? line(a.toolName, 60) : '',
          detail: working ? line(a.toolInput, 100) : '',
          commands: live.filter((c: any) => c.kind === 'command').length,
          helpers: live.filter((c: any) => c.kind === 'agent').length
        }
      })
  )
  const rank = { waiting: 0, working: 1, background: 2, done: 3 }
  agents.sort((a, b) => rank[a.state] - rank[b.state] || b.since - a.since)
  const finished = agents.filter((a) => a.state === 'done' && now - a.since < day).slice(0, 3)

  const places = new Set(project.map((w: any) => w.worktreeId))
  const ids = new Set(
    workers.filter((w: any) => places.has(w.projection?.workspace?.id ?? w.resource?.worktreeId)).map((w: any) => w.runId)
  )
  const runs = await Promise.all(
    known
      .filter((r: any) => ids.has(r.id) && !r.legacy)
      .slice(0, 5)
      .map(async (r: any): Promise<RunRow | null> => {
        const [{ tasks }, { gates }] = await Promise.all([
          orca('orchestration', 'task-list', '--run', r.id, '--full'),
          orca('orchestration', 'gate-list', '--run', r.id, '--status', 'pending', '--full')
        ])
        const done = tasks.filter((t: any) => t.status === 'completed')
        // A run that ended long ago says nothing about the work at hand.
        const last = Math.max(0, ...done.map((t: any) => Date.parse(t.completed_at) || 0))
        if (done.length === tasks.length && !gates.length && now - last > day) return null
        return {
          id: r.id,
          title: line(r.objective, 90),
          done: done.length,
          total: tasks.length,
          running: tasks.filter((t: any) => t.status === 'dispatched').length,
          stuck: [
            ...gates.map((g: any) => ({ text: line(g.question, 160), state: 'decision' as const })),
            ...tasks
              .filter((t: any) => t.status === 'blocked' || t.status === 'failed')
              // Its open question is listed already.
              .filter((t: any) => !gates.some((g: any) => (g.task_id ?? g.taskId) === t.id))
              .map((t: any) => ({ text: line(t.display_name || t.task_title || t.id, 120), state: t.status }))
          ].slice(0, 8)
        }
      })
  )
  return {
    agents: [...agents.filter((a) => a.state !== 'done'), ...finished],
    runs: runs
      .filter((r): r is RunRow => !!r)
      .sort((a, b) => Number(!!b.stuck.length) - Number(!!a.stuck.length))
  }
}
