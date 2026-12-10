import { opendir } from 'node:fs/promises'
import { join, relative } from 'node:path'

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
