import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import type { OpenSpecChangeSummary, OpenSpecInfo, OpenSpecSpecSummary } from './protocol'

export function resolveCodeGraphBinary(): string {
  const localBin = join(homedir(), '.local', 'bin', 'codegraph')
  if (existsSync(localBin)) return localBin
  return 'codegraph'
}

export function hasCodeGraphDir(workspacePath: string): boolean {
  return existsSync(join(workspacePath, '.codegraph'))
}

function countTaskCheckboxes(markdown: string): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^\s*[-*]\s+\[([ xX])\]\s+/)
    if (!match) continue
    total++
    if (match[1].toLowerCase() === 'x') done++
  }
  return { done, total }
}

export function scanOpenSpec(workspacePath: string): OpenSpecInfo {
  const openSpecRoot = join(workspacePath, 'openspec')
  if (!existsSync(openSpecRoot)) {
    return { present: false, changes: [], specs: [], archivedCount: 0 }
  }

  const changes: OpenSpecChangeSummary[] = []
  let archivedCount = 0
  const changesDir = join(openSpecRoot, 'changes')
  if (existsSync(changesDir)) {
    try {
      for (const name of readdirSync(changesDir).sort()) {
        if (name.startsWith('.')) continue
        const full = join(changesDir, name)
        if (!statSync(full).isDirectory()) continue
        if (name === 'archive') {
          try {
            archivedCount = readdirSync(full).filter((n) => !n.startsWith('.')).length
          } catch {
            archivedCount = 0
          }
          continue
        }

        const files: { label: string; path: string }[] = []
        for (const fname of ['proposal.md', 'design.md', 'tasks.md']) {
          const fpath = join(full, fname)
          if (existsSync(fpath)) {
            files.push({ label: fname, path: relative(workspacePath, fpath) })
          }
        }

        let tasksDone = 0
        let tasksTotal = 0
        const tasksFile = join(full, 'tasks.md')
        if (existsSync(tasksFile)) {
          try {
            const counts = countTaskCheckboxes(readFileSync(tasksFile, 'utf8'))
            tasksDone = counts.done
            tasksTotal = counts.total
          } catch {
            // Ignore read errors
          }
        }

        changes.push({
          id: name,
          files,
          tasksDone,
          tasksTotal
        })
      }
    } catch {
      // Ignore read errors
    }
  }

  const specs: OpenSpecSpecSummary[] = []
  const specsDir = join(openSpecRoot, 'specs')
  if (existsSync(specsDir)) {
    try {
      for (const name of readdirSync(specsDir).sort()) {
        if (name.startsWith('.')) continue
        const full = join(specsDir, name)
        if (!statSync(full).isDirectory()) continue
        const specPath = join(full, 'spec.md')
        if (!existsSync(specPath)) continue
        let requirementCount = 0
        try {
          const text = readFileSync(specPath, 'utf8')
          const matches = text.match(/^###\s+Requirement:/gm)
          requirementCount = matches ? matches.length : 0
        } catch {
          requirementCount = 0
        }
        specs.push({
          name,
          path: relative(workspacePath, specPath),
          requirementCount
        })
      }
    } catch {
      // Ignore read errors
    }
  }

  return {
    present: true,
    changes,
    specs,
    archivedCount
  }
}

export function extractWorkspaceFilesFromOutput(
  output: string,
  workspacePath: string
): string[] {
  const seen = new Set<string>()
  // Match relative or absolute paths ending in common source/doc extensions
  const pathRegex =
    /(?:[A-Za-z0-9_./-]+\.(?:dart|yaml|yml|md|json|arb|ts|tsx|kt|swift|gradle))/g
  let match: RegExpExecArray | null
  while ((match = pathRegex.exec(output)) !== null) {
    let candidate = match[0]
    if (candidate.startsWith(workspacePath + '/')) {
      candidate = candidate.slice(workspacePath.length + 1)
    }
    candidate = candidate.replace(/^\.\//, '')
    if (seen.has(candidate)) continue
    if (existsSync(join(workspacePath, candidate))) {
      seen.add(candidate)
      if (seen.size >= 30) break
    }
  }
  return [...seen]
}
