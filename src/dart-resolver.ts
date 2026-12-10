import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import {
  discoverWorkspacePackages,
  extractDartSymbolsFromText,
  indexWorkspaceDartSymbols
} from './dart-index'
import type { DartSymbol, ResolveDefinitionResult } from './protocol'

export interface ParsedDirective {
  kind: 'import' | 'export' | 'part'
  uri: string
  alias: string | null
  show: string[]
  hide: string[]
  line: number
}

const DIRECTIVE_BLOCK_REGEX =
  /(^|\n)\s*(import|export|part)\s+['"]([^'"]+)['"](?:\s+deferred)?(?:\s+as\s+([A-Za-z_]\w*))?([^;]*);/g

export function parseDartDirectives(sourceText: string): ParsedDirective[] {
  const directives: ParsedDirective[] = []
  let match: RegExpExecArray | null

  DIRECTIVE_BLOCK_REGEX.lastIndex = 0
  while ((match = DIRECTIVE_BLOCK_REGEX.exec(sourceText)) !== null) {
    const [full, , kind, uri, alias, rest] = match
    if (kind === 'part' && /\bpart\s+of\b/.test(full)) continue

    const before = sourceText.slice(0, match.index)
    let line = 1
    for (let i = 0; i < before.length; i++) {
      if (before.charCodeAt(i) === 10) line++
    }
    if (match[1] === '\n') line++

    const showMatch = rest?.match(/\bshow\s+([^;]+?)(?=\bhide\b|$)/)
    const hideMatch = rest?.match(/\bhide\s+([^;]+?)(?=\bshow\b|$)/)

    const splitIdents = (raw?: string): string[] =>
      raw
        ? raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []

    directives.push({
      kind: kind as ParsedDirective['kind'],
      uri,
      alias: alias ?? null,
      show: splitIdents(showMatch?.[1]),
      hide: splitIdents(hideMatch?.[1]),
      line
    })
  }

  return directives
}

export function resolveImportUriToWorkspacePath(
  uri: string,
  workspacePath: string,
  packageName: string | null,
  currentFileRelPath: string | null,
  fileExists: (absPath: string) => boolean = existsSync,
  workspacePackages: Record<string, string> = {}
): { path: string | null; externalPackage: string | null } {
  if (uri.startsWith('dart:')) {
    return { path: null, externalPackage: uri }
  }

  if (uri.startsWith('package:')) {
    const rest = uri.slice('package:'.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx === -1) return { path: null, externalPackage: rest }
    const pkg = rest.slice(0, slashIdx)
    const inner = rest.slice(slashIdx + 1)

    const mappedDir = workspacePackages[pkg]
    if (mappedDir !== undefined) {
      const relPath = normalize(mappedDir === '.' ? join('lib', inner) : join(mappedDir, 'lib', inner))
      const absPath = join(workspacePath, relPath)
      if (fileExists(absPath)) {
        return { path: relPath, externalPackage: null }
      }
    }

    if (packageName && pkg === packageName) {
      const relPath = normalize(join('lib', inner))
      const absPath = join(workspacePath, relPath)
      if (fileExists(absPath)) {
        return { path: relPath, externalPackage: null }
      }
    }
    return { path: null, externalPackage: pkg }
  }

  // Relative import
  if (currentFileRelPath) {
    const baseDir = dirname(currentFileRelPath)
    const relPath = normalize(join(baseDir, uri))
    if (!relPath.startsWith('..')) {
      const absPath = join(workspacePath, relPath)
      if (fileExists(absPath)) {
        return { path: relPath, externalPackage: null }
      }
    }
  }

  // Fallback: try from lib/ if current file wasn't identified
  const libCandidate = normalize(join('lib', uri))
  if (!libCandidate.startsWith('..') && fileExists(join(workspacePath, libCandidate))) {
    return { path: libCandidate, externalPackage: null }
  }

  return { path: null, externalPackage: null }
}

export function inferCurrentFilePath(
  sourceText: string,
  workspaceSymbols: DartSymbol[]
): string | null {
  const localSymbols = extractDartSymbolsFromText('<current>', sourceText)
  if (localSymbols.length === 0) return null

  const counts = new Map<string, number>()
  for (const sym of localSymbols) {
    for (const candidate of workspaceSymbols) {
      if (candidate.name === sym.name && candidate.kind === sym.kind) {
        counts.set(candidate.file, (counts.get(candidate.file) ?? 0) + 1)
      }
    }
  }

  let bestFile: string | null = null
  let bestScore = 0
  for (const [file, score] of counts.entries()) {
    if (score > bestScore) {
      bestScore = score
      bestFile = file
    }
  }
  return bestFile
}

export interface ResolverFs {
  exists: (absPath: string) => boolean
  readFile: (absPath: string) => string
  indexSymbols: (workspacePath: string) => DartSymbol[]
  discoverPackages?: (workspacePath: string) => Record<string, string>
}

const defaultResolverFs: ResolverFs = {
  exists: existsSync,
  readFile: (absPath) => readFileSync(absPath, 'utf8'),
  indexSymbols: indexWorkspaceDartSymbols,
  discoverPackages: discoverWorkspacePackages
}

function collectExportedFiles(
  workspacePath: string,
  packageName: string | null,
  workspacePackages: Record<string, string>,
  relPath: string,
  fs: ResolverFs,
  visited = new Set<string>(),
  depth = 0
): string[] {
  if (depth > 2 || visited.has(relPath)) return []
  visited.add(relPath)
  const results = [relPath]
  const absPath = join(workspacePath, relPath)
  if (!fs.exists(absPath)) return results

  try {
    const text = fs.readFile(absPath)
    const directives = parseDartDirectives(text)
    for (const d of directives) {
      if (d.kind !== 'export' && d.kind !== 'part') continue
      const resolved = resolveImportUriToWorkspacePath(
        d.uri,
        workspacePath,
        packageName,
        relPath,
        fs.exists,
        workspacePackages
      )
      if (resolved.path) {
        results.push(
          ...collectExportedFiles(
            workspacePath,
            packageName,
            workspacePackages,
            resolved.path,
            fs,
            visited,
            depth + 1
          )
        )
      }
    }
  } catch {
    // Ignore unreadable files
  }
  return results
}

export function resolveDartDefinition(params: {
  workspacePath: string
  packageName: string | null
  sourceText: string
  importUri?: string
  symbol?: string
  prefix?: string
  workspaceSymbols?: DartSymbol[]
  workspacePackages?: Record<string, string>
  fs?: ResolverFs
}): ResolveDefinitionResult {
  const fs = params.fs ?? defaultResolverFs
  const allSymbols = params.workspaceSymbols ?? fs.indexSymbols(params.workspacePath)
  const workspacePackages =
    params.workspacePackages ??
    (fs.discoverPackages ? fs.discoverPackages(params.workspacePath) : {})
  const currentFile = inferCurrentFilePath(params.sourceText, allSymbols)

  // Case 1: Direct click on an import / export / part URI string
  if (params.importUri) {
    const resolved = resolveImportUriToWorkspacePath(
      params.importUri,
      params.workspacePath,
      params.packageName,
      currentFile,
      fs.exists,
      workspacePackages
    )
    if (resolved.path) {
      return {
        found: true,
        path: resolved.path,
        line: 1,
        reason: `Resolved import ${params.importUri}`,
        externalPackage: null
      }
    }
    return {
      found: false,
      path: null,
      line: null,
      reason: resolved.externalPackage
        ? `External package: ${resolved.externalPackage}`
        : `Could not locate ${params.importUri} in workspace`,
      externalPackage: resolved.externalPackage
    }
  }

  // Case 2: Click on a class / symbol identifier
  const symbol = params.symbol?.trim()
  if (!symbol) {
    return {
      found: false,
      path: null,
      line: null,
      reason: 'No symbol or import selected',
      externalPackage: null
    }
  }

  const directives = parseDartDirectives(params.sourceText)
  const importDirectives = directives.filter((d) => d.kind === 'import' || d.kind === 'part')

  // Filter by alias prefix if present (e.g. `prefix.MyClass`)
  const matchingDirectives = params.prefix
    ? importDirectives.filter((d) => d.alias === params.prefix)
    : importDirectives

  // Prioritize directives whose `show` clause explicitly names this symbol
  const orderedDirectives = [...matchingDirectives].sort((a, b) => {
    const aShow = a.show.includes(symbol) ? 0 : 1
    const bShow = b.show.includes(symbol) ? 0 : 1
    return aShow - bShow
  })

  const candidateFiles = new Set<string>()
  const externalPackages: string[] = []

  for (const directive of orderedDirectives) {
    if (directive.hide.includes(symbol)) continue
    const resolved = resolveImportUriToWorkspacePath(
      directive.uri,
      params.workspacePath,
      params.packageName,
      currentFile,
      fs.exists,
      workspacePackages
    )
    if (resolved.path) {
      for (const file of collectExportedFiles(
        params.workspacePath,
        params.packageName,
        workspacePackages,
        resolved.path,
        fs
      )) {
        candidateFiles.add(file)
      }
    } else if (resolved.externalPackage) {
      externalPackages.push(resolved.externalPackage)
    }
  }

  // Search symbols declared in imported / re-exported files first
  for (const file of candidateFiles) {
    const hit = allSymbols.find((s) => s.file === file && s.name === symbol)
    if (hit) {
      return {
        found: true,
        path: hit.file,
        line: hit.line,
        reason: `Resolved via import (${hit.kind} ${hit.name})`,
        externalPackage: null
      }
    }
  }

  // Fallback 1b: scan imported files directly for top-level declarations (functions, getters, const/final vars)
  const escapedSym = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const topLevelDeclRegex = new RegExp(
    `^[^\\s/][^;]*\\b${escapedSym}\\b\\s*(?:[<(={;])`,
    'm'
  )
  for (const file of candidateFiles) {
    const absPath = join(params.workspacePath, file)
    if (!fs.exists(absPath)) continue
    try {
      const content = fs.readFile(absPath)
      const match = content.match(topLevelDeclRegex)
      if (match && match.index !== undefined) {
        let line = 1
        for (let i = 0; i < match.index; i++) {
          if (content.charCodeAt(i) === 10) line++
        }
        return {
          found: true,
          path: file,
          line,
          reason: `Resolved via import (${symbol})`,
          externalPackage: null
        }
      }
    } catch {
      // Ignore unreadable files
    }
  }

  // Fallback: search workspace-wide symbols
  const workspaceHit = allSymbols.find(
    (s) => s.name === symbol && (!currentFile || relative(currentFile, s.file) !== '')
  )
  if (workspaceHit) {
    return {
      found: true,
      path: workspaceHit.file,
      line: workspaceHit.line,
      reason: `Resolved in workspace (${workspaceHit.kind} ${workspaceHit.name})`,
      externalPackage: null
    }
  }

  // Check if it might live in an external imported package (e.g. flutter)
  const firstExternal = externalPackages[0] ?? null
  return {
    found: false,
    path: null,
    line: null,
    reason: firstExternal
      ? `"${symbol}" was not found in workspace (possibly from ${firstExternal})`
      : `"${symbol}" was not found in workspace`,
    externalPackage: firstExternal
  }
}
