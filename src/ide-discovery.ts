import { opendir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

export async function dartFiles(root: string, testsOnly = false) {
  const files: string[] = []
  async function visit(dir: string) {
    for await (const entry of await opendir(dir)) {
      if (
        entry.name.startsWith('.') ||
        ['build', 'node_modules', 'Pods'].includes(entry.name)
      )
        continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await visit(path)
      if (
        entry.isFile() &&
        entry.name.endsWith(testsOnly ? '_test.dart' : '.dart')
      )
        files.push(relative(root, path))
    }
  }
  await visit(root)
  return files.sort()
}

/** Tests of a package that import a file or are named after it, relative to the package. */
export async function relatedTests(dir: string, file: string) {
  const rel = relative(dir, file).split(sep).join('/')
  if (rel.endsWith('_test.dart')) return rel.startsWith('integration_test/') ? [] : [rel]
  const name = /^name:\s*['"]?([\w]+)/m.exec(await readFile(join(dir, 'pubspec.yaml'), 'utf8'))?.[1]
  const lib = rel.startsWith('lib/') ? rel.slice(4) : ''
  const uri = lib && `package:${name}/${lib}`
  const twin = lib && 'test/' + lib.replace(/\.dart$/, '_test.dart')
  const found: string[] = []
  for (const test of await dartFiles(dir, true)) {
    const path = test.split(sep).join('/')
    // These need a device, so they are never started on their own.
    if (path.startsWith('integration_test/')) continue
    const text = await readFile(join(dir, test), 'utf8').catch(() => '')
    const imports = [...text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1])
    if (
      path === twin ||
      imports.some((i) => i === uri || (!i.includes(':') && resolve(dir, dirname(test), i) === file))
    )
      found.push(path)
  }
  return found.slice(0, 20)
}

type SymbolNode = {
  name: string
  range: { start: { line: number }; end: { line: number } }
  children?: SymbolNode[]
}
export function testDeclarations(symbols: SymbolNode[]) {
  const tests: { name: string; line: number; end: number }[] = []
  function visit(node: SymbolNode, groups: string[]) {
    const match = /^(group|testWidgets|test)\("(.*)"\)$/.exec(node.name)
    if (match?.[1] === 'group') groups = [...groups, match[2]]
    else if (match)
      tests.push({
        name: [...groups, match[2]].join(' '),
        line: node.range.start.line + 1,
        end: node.range.end.line + 1
      })
    for (const child of node.children ?? []) visit(child, groups)
  }
  for (const node of symbols) visit(node, [])
  return tests
}

export function coverageReport(lcov: string) {
  const lines = new Map<string, Map<number, number>>()
  let current: Map<number, number> | undefined
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      const file = line.slice(3)
      current = lines.get(file) ?? new Map()
      lines.set(file, current)
    } else if (line === 'end_of_record') current = undefined
    else if (current) {
      const row = /^DA:(\d+),(\d+)/.exec(line)
      if (row) current.set(+row[1], (current.get(+row[1]) ?? 0) + +row[2])
    }
  }
  return [...lines].map(([file, counts]) => ({
    file,
    total: counts.size,
    missed: [...counts].filter(([, hits]) => !hits).map(([line]) => line)
  }))
}
