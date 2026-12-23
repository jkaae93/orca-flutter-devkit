import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseAnalyzeOutput, spawnCli } from './flutter-cli'
import { scanWorkspaceArbFiles } from './dart-index'
import { scanOpenSpec } from './workspace-tools'
import { planProgress, type PlanRow } from './agent-progress'
import type { TestRun } from './ide-session'

export type WorkItem = { text: string; file?: string; line?: number }
export type WorkCheck = {
  id: 'format' | 'analysis' | 'tests' | 'l10n' | 'generated' | 'tasks' | 'coverage'
  required: boolean
  /** `outdated`: checked, but the code changed since. `none`: there is nothing to check. */
  state: 'passed' | 'failed' | 'running' | 'unchecked' | 'outdated' | 'none'
  /** How many things were found wrong, or how much is covered in percent. */
  count: number
  /** A second number: checked files, warnings, passed tests, or covered percent of the changed files. */
  extra: number
  items: WorkItem[]
  at: number | null
}
export type WorkStatus = {
  base: string | null
  files: number
  goal: number | null
  running: boolean
  checks: WorkCheck[]
  /** Checklists in the Markdown files this branch changed. */
  plans: PlanRow[]
}
type Result = Pick<WorkCheck, 'state' | 'count' | 'extra' | 'items'> & { print: string; at: number }
type Tools = {
  dart: () => Promise<string>
  lineLength: () => Promise<number>
  /** Starts the tests of one package with coverage. */
  test: (dir: string) => Promise<TestRun>
}

const generated = /\.(?:g|freezed|gr|config|mocks|chopper|swagger)\.dart$/

/** What this branch changed since it left the default branch, including uncommitted files. */
export async function changedFiles(root: string) {
  const git = async (...args: string[]) => {
    const r = await spawnCli('git', args, { cwd: root, timeoutMs: 15000 }).catch(() => null)
    return r?.code === 0 ? r.stdout : null
  }
  let base: string | null = null
  let sha: string | null = null
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    sha = (await git('merge-base', 'HEAD', ref))?.trim() || null
    if (sha) {
      base = ref
      break
    }
  }
  const [diff, untracked] = await Promise.all([
    git('diff', '--name-only', '--relative', '-z', sha ?? 'HEAD', '--'),
    git('ls-files', '-o', '--exclude-standard', '-z')
  ])
  const files = [...new Set(((diff ?? '') + (untracked ?? '')).split('\0').filter(Boolean))].sort()
  // The content, so that committing the same code keeps its results.
  const hash = createHash('sha256').update(sha ?? '')
  for (const file of files) {
    if (/\.(?:md|txt)$/i.test(file)) continue
    hash.update('\0' + file + '\0')
    try {
      const stat = statSync(join(root, file))
      hash.update(stat.size > 2_000_000 ? String(stat.mtimeMs) : readFileSync(join(root, file)))
    } catch {
      hash.update('deleted')
    }
  }
  return { base, files, print: hash.digest('hex') }
}

/** Changed sources whose generated part is missing, or older than the source. */
export function generatedParts(root: string, files: string[]) {
  const missing: WorkItem[] = [],
    older: WorkItem[] = []
  let sources = 0
  for (const file of files) {
    const path = join(root, file)
    if (!file.endsWith('.dart') || generated.test(file) || !existsSync(path)) continue
    const parts = [...readFileSync(path, 'utf8').matchAll(/^\s*part\s+['"]([^'"]+)['"]/gm)]
      .map((m) => m[1])
      .filter((part) => generated.test(part))
    if (parts.length) sources++
    for (const part of parts) {
      const target = join(dirname(path), part)
      if (!existsSync(target)) missing.push({ file, text: part })
      else if (statSync(target).mtimeMs + 2000 < statSync(path).mtimeMs) older.push({ file, text: part })
    }
  }
  return { sources, missing, older }
}

export class WorkChecks {
  private results = new Map<string, Result>()
  private busy: Promise<void> | null = null
  private pending = new Set<string>()
  private active: TestRun | null = null
  private cancelled = false
  constructor(
    private root: string,
    private tools: Tools
  ) {}

  async status(goal: number | null): Promise<WorkStatus> {
    const { base, files, print } = await changedFiles(this.root)
    const row = (id: WorkCheck['id'], required: boolean): WorkCheck => {
      const r = this.results.get(id)
      const { state, count, extra, items, at } = r ?? {
        state: 'unchecked' as const, count: 0, extra: 0, items: [], at: null
      }
      if (this.pending.has(id))
        return { id, required, state: 'running', count: 0, extra: 0, items: [], at }
      return { id, required, state: r && r.print !== print ? 'outdated' : state, count, extra, items, at }
    }
    const now = (
      id: WorkCheck['id'], required: boolean, state: WorkCheck['state'], items: WorkItem[]
    ): WorkCheck => ({ id, required, state, count: items.length, extra: 0, items: items.slice(0, 30), at: null })
    const checks = [row('format', true), row('analysis', true), row('tests', true)]
    const arb = scanWorkspaceArbFiles(this.root)
    if (arb.length > 1) {
      const items = arb.flatMap((a) => a.missingKeys.map((text) => ({ file: a.file, text })))
      checks.push(now('l10n', files.some((f) => f.endsWith('.arb')), items.length ? 'failed' : 'passed', items))
    }
    const parts = generatedParts(this.root, files)
    if (parts.sources) {
      const seen = this.results.get('generated')?.print === print
      const state = parts.missing.length ? 'failed' : parts.older.length && !seen ? 'unchecked' : 'passed'
      checks.push(now('generated', true, state, [...parts.missing, ...(state === 'passed' ? [] : parts.older)]))
    }
    const tasks = scanOpenSpec(this.root).changes.filter(
      (c) => c.tasksTotal > 0 && files.some((f) => f.startsWith(`openspec/changes/${c.id}/`))
    )
    if (tasks.length) {
      const open = tasks.filter((c) => c.tasksDone < c.tasksTotal)
      checks.push(
        now('tasks', true, open.length ? 'failed' : 'passed',
          open.map((c) => ({ text: `${c.id} ${c.tasksDone}/${c.tasksTotal}` })))
      )
    }
    if (this.results.has('coverage') || goal !== null) {
      const c = row('coverage', goal !== null)
      if (goal !== null && c.state === 'passed' && c.count < goal) c.state = 'failed'
      checks.push(c)
    }
    return { base, files: files.length, goal, running: !!this.busy, checks, plans: planProgress(this.root, files) }
  }

  /** The generated parts are older than their sources but were built again or need no build. */
  async acceptGenerated() {
    const { print } = await changedFiles(this.root)
    this.results.set('generated', { print, at: Date.now(), state: 'passed', count: 0, extra: 0, items: [] })
  }

  cancel() {
    this.cancelled = true
    this.active?.stop()
  }

  /** Runs the checks in the background; a second call while they run changes nothing. */
  check() {
    if (this.busy) return
    this.cancelled = false
    this.pending = new Set(['format', 'analysis', 'tests'])
    this.busy = this.run().finally(() => {
      this.busy = null
      this.pending.clear()
    })
  }
  private async run() {
    const { files, print } = await changedFiles(this.root)
    const dart = await this.tools.dart()
    const step = async (id: string, work: () => Promise<Omit<Result, 'print' | 'at'> | null>) => {
      try {
        const result = await work()
        if (result) this.results.set(id, { ...result, print, at: Date.now() })
        else this.results.delete(id)
      } catch (e) {
        this.results.set(id, {
          print, at: Date.now(), state: 'failed', count: 1, extra: 0, items: [{ text: String(e) }]
        })
      }
      this.pending.delete(id)
    }
    await Promise.all([
      step('format', () => this.format(dart, files)),
      step('analysis', () => this.analysis(dart))
    ])
    await step('tests', () => this.tests(files, print))
  }

  private async format(dart: string, files: string[]) {
    const sources = files.filter(
      (f) => f.endsWith('.dart') && !generated.test(f) && existsSync(join(this.root, f))
    )
    const items: WorkItem[] = []
    for (let i = 0; i < sources.length; i += 100) {
      const r = await spawnCli(
        dart,
        ['format', '--output=none', '--show=changed', '--summary=none', '--line-length',
          String(await this.tools.lineLength()), '--', ...sources.slice(i, i + 100)],
        { cwd: this.root, timeoutMs: 60000 }
      )
      for (const m of r.stdout.matchAll(/^Changed (.+\.dart)\s*$/gm)) items.push({ file: m[1], text: m[1] })
      if (r.code !== 0 || r.timedOut)
        items.push({ text: r.timedOut ? 'dart format timed out' : r.stderr.trim().split('\n')[0] })
    }
    return result(items, sources.length)
  }

  private async analysis(dart: string) {
    const r = await spawnCli(dart, ['analyze', '--format=machine'], { cwd: this.root, timeoutMs: 300000 })
    if (r.timedOut) throw Error('dart analyze timed out')
    const issues = parseAnalyzeOutput(r.stdout + '\n' + r.stderr, this.root)
    if (r.code !== 0 && !issues.length) throw Error(r.stderr.trim().split('\n')[0] || 'dart analyze failed')
    const errors = issues.filter((i) => i.severity === 'error')
    return result(
      errors.map((i) => ({ file: i.file, line: i.line, text: i.message })),
      issues.length - errors.length
    )
  }

  private async tests(files: string[], print: string) {
    const packages = new Set<string>()
    for (const file of files) {
      if (!/\.(?:dart|yaml|arb)$/.test(file)) continue
      let dir = dirname(join(this.root, file))
      while (dir.length > this.root.length && !existsSync(join(dir, 'pubspec.yaml'))) dir = dirname(dir)
      packages.add(dir.length < this.root.length ? this.root : dir)
    }
    if (!packages.size) packages.add(this.root)
    const dirs = [...packages].filter(
      (dir) => existsSync(join(dir, 'pubspec.yaml')) && existsSync(join(dir, 'test'))
    )
    if (!dirs.length) {
      this.results.delete('coverage')
      return { state: 'none' as const, count: 0, extra: 0, items: [] }
    }
    const items: WorkItem[] = []
    let passed = 0,
      total = 0,
      hit = 0,
      changedTotal = 0,
      changedHit = 0
    for (const dir of dirs) {
      if (this.cancelled) return null
      const run = await this.tools.test(dir)
      this.active = run
      while (run.state === 'running') await new Promise((done) => setTimeout(done, 300))
      this.active = null
      if (this.cancelled || run.state === 'cancelled') return null
      const cases = [...run.cases.values()]
      passed += cases.filter((c) => c.state === 'passed').length
      const failed = cases.filter((c) => c.state === 'failed')
      items.push(...failed.map((c) => ({ file: relative(this.root, resolve(dir, c.file)), line: c.line,
        // A file that does not compile is reported as a test named "loading".
        text: c.name.startsWith('loading ')
          ? c.error.split('\n').find((s) => s.includes('Error:'))?.trim() || c.name
          : c.name })))
      if (run.state === 'failed' && !failed.length)
        items.push({ text: run.output.trim().split('\n').at(-1) || 'flutter test failed' })
      for (const c of run.coverage) {
        const covered = c.total - c.missed.length
        total += c.total
        hit += covered
        if (files.some((f) => join(this.root, f) === join(dir, c.file))) {
          changedTotal += c.total
          changedHit += covered
        }
      }
    }
    const percent = (a: number, b: number) => (b ? Math.floor((a / b) * 1000) / 10 : -1)
    if (total)
      this.results.set('coverage', {
        print, at: Date.now(), state: 'passed', items: [],
        count: percent(hit, total), extra: percent(changedHit, changedTotal)
      })
    else this.results.delete('coverage')
    return result(items, passed)
  }
}
function result(items: WorkItem[], extra: number) {
  return {
    state: items.length ? ('failed' as const) : ('passed' as const),
    count: items.length,
    extra,
    items: items.slice(0, 30)
  }
}
