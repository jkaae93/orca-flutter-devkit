import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { ArbFileSummary, DartSymbol, DartSymbolKind, PubDependency } from './protocol'

const IGNORED_DIRS = new Set([
  '.git',
  '.dart_tool',
  'build',
  '.idea',
  '.vscode',
  '.orca',
  'ios',
  'android',
  'macos',
  'linux',
  'windows',
  'web',
  'node_modules'
])

const SYMBOL_PATTERNS: { kind: DartSymbolKind; regex: RegExp }[] = [
  {
    kind: 'class',
    regex:
      /^\s*(?:(?:abstract|base|interface|final|sealed|mixin)\s+)*class\s+([A-Za-z_]\w*)(?:<[^>]*>)?(?:\s+(extends|implements|with)\s+([A-Za-z_]\w*))?/
  },
  {
    kind: 'mixin',
    regex: /^\s*(?:base\s+)?mixin\s+([A-Za-z_]\w*)(?:<[^>]*>)?(?:\s+on\s+([A-Za-z_]\w*))?/
  },
  {
    kind: 'enum',
    regex: /^\s*enum\s+([A-Za-z_]\w*)/
  },
  {
    kind: 'extension',
    regex: /^\s*extension\s+(?:type\s+)?([A-Za-z_]\w*)(?:<[^>]*>)?\s+on\s+([A-Za-z_]\w*)/
  },
  {
    kind: 'typedef',
    regex: /^\s*typedef\s+([A-Za-z_]\w*)/
  },
  {
    kind: 'function',
    regex:
      /^(?:(?:FutureOr?|Stream|Widget|void|bool|int|double|num|String|dynamic|Object|List|Map|Set|[A-Z]\w*)(?:<[^>()]*>)?\??\s+)+([a-zA-Z_]\w*)\s*(?:<[^>]*>)?\s*\(/
  }
]

function walkDartFiles(root: string, dir: string, out: string[], maxFiles: number): void {
  if (out.length >= maxFiles) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }

  for (const name of entries) {
    if (out.length >= maxFiles) return
    if (name.startsWith('.') || IGNORED_DIRS.has(name)) continue
    const full = join(dir, name)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      walkDartFiles(root, full, out, maxFiles)
    } else if (st.isFile() && name.endsWith('.dart')) {
      out.push(full)
    }
  }
}

export function extractDartSymbolsFromText(file: string, content: string): DartSymbol[] {
  const symbols: DartSymbol[] = []
  const lines = content.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue
    }

    for (const { kind, regex } of SYMBOL_PATTERNS) {
      const match = line.match(regex)
      if (!match) continue
      const name = match[1]
      if (!name) continue
      let detail = ''
      if (kind === 'class' && match[2] && match[3]) {
        detail = `${match[2]} ${match[3]}`
      } else if (kind === 'mixin' && match[2]) {
        detail = `on ${match[2]}`
      } else if (kind === 'extension' && match[2]) {
        detail = `on ${match[2]}`
      }
      symbols.push({
        id: `${file}:${i + 1}:${kind}:${name}`,
        name,
        kind,
        file,
        line: i + 1,
        detail
      })
      break
    }
  }

  return symbols
}

export function indexWorkspaceDartSymbols(workspacePath: string, maxFiles = 2000): DartSymbol[] {
  const files: string[] = []
  walkDartFiles(workspacePath, workspacePath, files, maxFiles)
  const symbols: DartSymbol[] = []

  for (const fullPath of files) {
    try {
      const content = readFileSync(fullPath, 'utf8')
      const rel = relative(workspacePath, fullPath)
      symbols.push(...extractDartSymbolsFromText(rel, content))
    } catch {
      // Skip unreadable files
    }
  }

  symbols.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file))
  return symbols
}

export function parsePubspecDependencies(content: string): PubDependency[] {
  const deps: PubDependency[] = []
  const lines = content.split(/\r?\n/)
  let section: 'dependencies' | 'dev_dependencies' | null = null

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+#.*$/, '')
    if (!line.trim()) continue

    const topMatch = line.match(/^([A-Za-z0-9_-]+):\s*$/)
    if (topMatch) {
      const key = topMatch[1]
      if (key === 'dependencies' || key === 'dev_dependencies') {
        section = key
      } else {
        section = null
      }
      continue
    }

    if (!section) continue
    if (!/^\s/.test(line)) {
      section = null
      continue
    }

    const depMatch = line.match(/^  ([a-zA-Z0-9_]+):\s*(.*)$/)
    if (!depMatch) continue
    const [, name, rawVersion] = depMatch
    const version = rawVersion.trim().replace(/^['"]|['"]$/g, '') || 'sdk / nested'
    deps.push({
      name,
      version,
      dev: section === 'dev_dependencies'
    })
  }

  return deps
}

export function readWorkspaceDependencies(workspacePath: string): PubDependency[] {
  try {
    const content = readFileSync(join(workspacePath, 'pubspec.yaml'), 'utf8')
    return parsePubspecDependencies(content)
  } catch {
    return []
  }
}

export function discoverWorkspacePackages(
  workspacePath: string,
  maxDepth = 4
): Record<string, string> {
  const packages: Record<string, string> = {}

  function scan(dir: string, depth: number): void {
    if (depth > maxDepth) return
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }

    if (entries.includes('pubspec.yaml')) {
      try {
        const content = readFileSync(join(dir, 'pubspec.yaml'), 'utf8')
        const nameMatch = content.match(/^\s*name:\s*([^\s#]+)/m)
        if (nameMatch) {
          const pkgName = nameMatch[1].replace(/^['"]|['"]$/g, '')
          const relDir = relative(workspacePath, dir) || '.'
          packages[pkgName] = relDir
        }
      } catch {
        // Ignore unreadable pubspec
      }
    }

    if (depth === maxDepth) return
    for (const name of entries) {
      if (IGNORED_DIRS.has(name) || name.startsWith('.')) continue
      const full = join(dir, name)
      try {
        if (statSync(full).isDirectory()) {
          scan(full, depth + 1)
        }
      } catch {
        // Ignore stat errors
      }
    }
  }

  scan(workspacePath, 0)
  return packages
}

export function scanWorkspaceArbFiles(workspacePath: string, maxFiles = 50): ArbFileSummary[] {
  const arbPaths: string[] = []

  function walk(dir: string): void {
    if (arbPaths.length >= maxFiles) return
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      if (arbPaths.length >= maxFiles) return
      if (name.startsWith('.') || IGNORED_DIRS.has(name)) continue
      const full = join(dir, name)
      try {
        const st = statSync(full)
        if (st.isDirectory()) {
          walk(full)
        } else if (st.isFile() && name.endsWith('.arb')) {
          arbPaths.push(full)
        }
      } catch {
        // Ignore stat errors
      }
    }
  }

  walk(workspacePath)
  if (arbPaths.length === 0) return []

  interface ParsedArb {
    file: string
    dir: string
    locale: string
    keys: Set<string>
  }

  const parsed: ParsedArb[] = []
  for (const full of arbPaths) {
    try {
      const json = JSON.parse(readFileSync(full, 'utf8')) as Record<string, unknown>
      const keys = new Set(Object.keys(json).filter((k) => !k.startsWith('@')))
      const rel = relative(workspacePath, full)
      const locale =
        typeof json['@@locale'] === 'string'
          ? json['@@locale']
          : rel.match(/_([a-zA-Z]{2}(?:_[a-zA-Z0-9]+)?)\.arb$/)?.[1] ?? 'default'
      parsed.push({ file: rel, dir: dirname(rel), locale, keys })
    } catch {
      // Skip malformed arb
    }
  }

  // Group by directory to find missing keys compared to the union of keys in that l10n folder
  const unionByDir = new Map<string, Set<string>>()
  for (const item of parsed) {
    let set = unionByDir.get(item.dir)
    if (!set) {
      set = new Set<string>()
      unionByDir.set(item.dir, set)
    }
    for (const k of item.keys) set.add(k)
  }

  return parsed
    .map((item) => {
      const union = unionByDir.get(item.dir) ?? item.keys
      const missingKeys: string[] = []
      for (const k of union) {
        if (!item.keys.has(k)) missingKeys.push(k)
      }
      return {
        file: item.file,
        locale: item.locale,
        keyCount: item.keys.size,
        missingKeys: missingKeys.slice(0, 50)
      }
    })
    .sort((a, b) => a.file.localeCompare(b.file))
}
