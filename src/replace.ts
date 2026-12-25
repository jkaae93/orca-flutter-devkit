import { realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, Script } from 'node:vm'
import { dartFiles } from './ide-discovery'
import { spawnCli } from './flutter-cli'
import type { Snapshot } from './ide-workspace-edit'

export type ReplaceQuery = {
  find: string
  replace: string
  ignoreCase?: boolean
  word?: boolean
  regex?: boolean
  /** Comma-separated globs; one that starts with `!` leaves files out. */
  paths?: string
}
export type ReplaceFile = {
  path: string
  count: number
  generated: boolean
  /** The first changed lines, before and after. */
  places: { line: number; before: string; after: string }[]
  /** Matches that `places` leaves out. */
  more: number
}
export type ReplacePreview = {
  files: ReplaceFile[]
  total: number
  /** Files with matches that hold unsaved changes in Dart Navigator. */
  unsaved: string[]
  /** Files too large to search. */
  large: string[]
}
type Match = { from: number; to: number; text: string }

const maxBytes = 1024 * 1024,
  maxMatches = 5000,
  maxPlaces = 20,
  budget = 5000
const generated = /\.(?:g|freezed|gr|config|mocks|chopper|swagger)\.dart$/

/** `**` crosses folders, `*` and `?` do not. A pattern without a slash matches a name in any folder. */
export function pathFilter(paths = '') {
  const include: RegExp[] = [],
    exclude: RegExp[] = []
  for (const raw of paths.split(',')) {
    let glob = raw.trim()
    const list = glob.startsWith('!') ? exclude : include
    glob = glob.replace(/^!/, '').trim().replace(/^\.?\//, '')
    if (!glob) continue
    if (glob.endsWith('/')) glob += '**'
    if (!glob.includes('/')) glob = '**/' + glob
    const source = glob.replace(/\*\*\/|\*\*|\*|\?|[\\^$.+()[\]{}|]/g, (t) =>
      t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : '\\' + t
    )
    list.push(new RegExp('^' + source + '$'))
  }
  return (path: string) =>
    (!include.length || include.some((r) => r.test(path))) && !exclude.some((r) => r.test(path))
}

function expand(template: string, groups: (string | undefined)[], named: Record<string, string> = {}) {
  return template.replace(/\\([nt\\])|\$(?:(\$|&)|(\d{1,2})|<([^>]+)>)/g, (all, escape, sign, number, name) => {
    if (escape) return escape === 'n' ? '\n' : escape === 't' ? '\t' : '\\'
    if (sign) return sign === '$' ? '$' : groups[0]!
    if (name) return named[name] ?? ''
    return Number(number) > 0 && Number(number) < groups.length ? (groups[Number(number)] ?? '') : all
  })
}
/** Finds matches; a pattern that takes too long is stopped instead of blocking the worker. */
function matcher(q: ReplaceQuery) {
  let source = q.regex ? q.find : q.find.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  if (q.word) source = `(?<![\\p{L}\\p{N}_$])(?:${source})(?![\\p{L}\\p{N}_$])`
  let re: RegExp
  try {
    re = new RegExp(source, q.ignoreCase ? 'gimu' : 'gmu')
  } catch (e) {
    throw Error('Invalid pattern: ' + (e as Error).message)
  }
  const box: { re: RegExp; text: string; max: number } = { re, text: '', max: maxMatches + 1 }
  const context = createContext(box)
  const script = new Script(
    `(() => { const out = []; for (const m of text.matchAll(re)) { if (m[0]) out.push([m.index, [...m], m.groups]); if (out.length >= max) break } return out })()`
  )
  let left = budget
  return (text: string): Match[] => {
    box.text = text
    const start = performance.now()
    let found: [number, string[], Record<string, string> | undefined][]
    try {
      found = script.runInContext(context, { timeout: Math.max(1, Math.ceil(left)) })
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT')
        throw Error('The search takes too long. Narrow the pattern or the paths.')
      throw e
    }
    left -= performance.now() - start
    return found.map(([from, groups, named]) => ({
      from,
      to: from + groups[0].length,
      text: q.regex ? expand(q.replace, groups, named) : q.replace
    }))
  }
}

async function candidates(root: string) {
  const r = await spawnCli('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root,
    timeoutMs: 15000
  }).catch(() => null)
  if (r?.code === 0) return [...new Set(r.stdout.split('\0').filter(Boolean))].sort()
  // Without Git nothing says which files are build output, so only Dart files are searched.
  return (await dartFiles(root)).map((f) => f.split(sep).join('/'))
}
const clip = (line: string, at: number) => {
  const start = Math.max(0, at - 60)
  return (start ? '…' : '') + line.slice(start, start + 200) + (line.length > start + 200 ? '…' : '')
}
/** One entry for each changed line, however many matches it has. */
function places(before: string, matches: Match[]) {
  const out: ReplaceFile['places'] = []
  let line = 1,
    seen = 0,
    shown = 0
  while (shown < matches.length && out.length < maxPlaces) {
    const first = matches[shown]
    for (; seen < first.from; seen++) if (before[seen] === '\n') line++
    const start = before.lastIndexOf('\n', first.from - 1) + 1
    let end = start,
      at = start,
      after = ''
    do {
      const m = matches[shown++]
      after += before.slice(at, m.from) + m.text
      at = m.to
      const next = before.indexOf('\n', m.to)
      end = next < 0 ? before.length : next
    } while (shown < matches.length && matches[shown].from < end)
    after += before.slice(at, end)
    out.push({
      line,
      before: clip(before.slice(start, end), first.from - start),
      after: clip(after, first.from - start)
    })
  }
  return { places: out, more: matches.length - shown }
}

/** Reads every file that would change. Writes nothing. */
export async function previewReplace(
  root: string,
  q: ReplaceQuery,
  unsaved: (uri: string, text: string) => boolean
): Promise<ReplacePreview & { snapshots: Snapshot[] }> {
  if (typeof q.find !== 'string' || !q.find || typeof q.replace !== 'string') throw Error('Enter text to find')
  const match = matcher(q),
    wanted = pathFilter(q.paths)
  const result: Awaited<ReturnType<typeof previewReplace>> = {
    files: [],
    total: 0,
    unsaved: [],
    large: [],
    snapshots: []
  }
  for (const path of await candidates(root)) {
    if (!wanted(path)) continue
    const full = join(root, path)
    const info = await stat(full).catch(() => null)
    // A link could lead outside the workspace or to a file that is listed already.
    if (!info?.isFile() || realpathSync(full) !== full) continue
    if (info.size > maxBytes) {
      result.large.push(path)
      continue
    }
    const bytes = await readFile(full)
    const before = bytes.toString('utf8')
    if (before.includes('\0') || !Buffer.from(before, 'utf8').equals(bytes)) continue
    const matches = match(before)
    if (!matches.length) continue
    let after = '',
      at = 0
    for (const m of matches) {
      after += before.slice(at, m.from) + m.text
      at = m.to
    }
    after += before.slice(at)
    if (after === before) continue
    const uri = pathToFileURL(full).href
    if (unsaved(uri, before)) {
      result.unsaved.push(path)
      continue
    }
    result.total += matches.length
    if (result.total > maxMatches) throw Error(`More than ${maxMatches} matches. Narrow the search.`)
    result.files.push({
      path,
      count: matches.length,
      generated: generated.test(path),
      ...places(before, matches)
    })
    result.snapshots.push({ uri, path, before, after })
  }
  return result
}
