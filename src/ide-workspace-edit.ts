import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

type Pos = { line: number; character: number }
type Edit = { range: { start: Pos; end: Pos }; newText: string }
type Changes = {
  changes?: Record<string, Edit[]>
  documentChanges?: {
    textDocument?: { uri: string; version?: number | null }
    edits?: Edit[]
  }[]
}
export type Snapshot = { uri: string; path: string; before: string; after: string }
function index(text: string, p: Pos) {
  const lines = text.split('\n')
  if (
    !Number.isInteger(p.line) ||
    !Number.isInteger(p.character) ||
    p.line < 0 ||
    p.line >= lines.length ||
    p.character < 0 ||
    p.character > lines[p.line].replace(/\r$/, '').length
  )
    throw Error('Invalid edit range')
  return (
    lines.slice(0, p.line).reduce((n, line) => n + line.length + 1, 0) +
    p.character
  )
}
export function previewRename(
  root: string,
  edit: Changes,
  buffer: (uri: string) => { text: string; version: number } | undefined
): Snapshot[] {
  const docs =
    edit.documentChanges ??
    Object.entries(edit.changes ?? {}).map(([uri, edits]) => ({
      textDocument: { uri, version: null },
      edits
    }))
  if (docs.length < 2) return []
  const snapshots: Snapshot[] = []
  for (const d of docs) {
    if (!d.textDocument || !d.edits)
      throw Error('File operations require manual review')
    const { uri, version } = d.textDocument,
      path = fileURLToPath(uri),
      rel = relative(root, path)
    if (
      !rel ||
      isAbsolute(rel) ||
      rel.split(sep).includes('..') ||
      realpathSync(path) !== path ||
      !path.endsWith('.dart') ||
      !statSync(path).isFile()
    )
      throw Error('Select workspace Dart sources')
    if (snapshots.some((s) => s.path === rel)) throw Error('Repeated file edit')
    const before = readFileSync(path, 'utf8'),
      open = buffer(uri)
    if (
      open &&
      (open.text !== before || (version != null && open.version !== version))
    )
      throw Error('Save affected documents and preview again')
    let after = before,
      limit = before.length
    for (const e of d.edits
      .map((e) => ({
        start: index(before, e.range.start),
        end: index(before, e.range.end),
        text: e.newText
      }))
      .sort((a, b) => b.start - a.start)) {
      if (e.start > e.end || e.end > limit) throw Error('Overlapping edits')
      after = after.slice(0, e.start) + e.text + after.slice(e.end)
      limit = e.start
    }
    snapshots.push({ uri, path: rel, before, after })
  }
  return snapshots
}
function patchLines(text: string, marker: string) {
  if (!text) return []
  const lines = text.split('\n'),
    terminated = lines.at(-1) === ''
  if (terminated) lines.pop()
  const result = lines.map((line) => marker + line)
  if (!terminated) result.push('\\ No newline at end of file')
  return result
}
export function applyRename(
  root: string,
  files: Snapshot[],
  buffer: (uri: string) => { text: string } | undefined
) {
  const patches: string[] = []
  for (const f of files) {
    const path = fileURLToPath(f.uri),
      open = buffer(f.uri)
    if (
      realpathSync(path) !== path ||
      readFileSync(path, 'utf8') !== f.before ||
      (open && open.text !== f.before)
    )
      throw Error('Files changed. Preview again.')
    if (f.before === f.after) continue
    const count = (s: string) =>
      s ? s.split('\n').length - Number(s.endsWith('\n')) : 0
    const range = (n: number) => (n ? 1 : 0) + ',' + n
    patches.push(
      '--- ' + JSON.stringify('a/' + f.path),
      '+++ ' + JSON.stringify('b/' + f.path),
      '@@ -' + range(count(f.before)) + ' +' + range(count(f.after)) + ' @@',
      ...patchLines(f.before, '-'),
      ...patchLines(f.after, '+')
    )
  }
  if (!patches.length) return
  const result = spawnSync(
    'git',
    ['apply', '--no-index', '--whitespace=nowarn', '-'],
    {
      cwd: root,
      input: patches.join('\n') + '\n',
      encoding: 'utf8',
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) }
    }
  )
  if (result.error || result.status !== 0)
    throw Error(result.error?.message || result.stderr || 'Rename failed')
}
