import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { profileFromArgs } from './ide-profile'
import type { Profile } from './ide-session'

export type LaunchConfig = {
  name: string
  profile?: Profile
  /** Why this configuration cannot be used. */
  error?: string
  /** Settings that VS Code would honour and this plugin does not. */
  ignored: string[]
}

/** Project settings that VS Code applies to every configuration. */
export type RunDefaults = { args: string[]; sdk?: string; autoReload?: boolean }

/** launch.json allows comments and trailing commas. */
export function parseJsonc(text: string) {
  const string = '("(?:\\\\.|[^"\\\\])*")'
  return JSON.parse(
    text
      .replace(/^\uFEFF/, '')
      .replace(new RegExp(string + '|//[^\\n]*|/\\*[\\s\\S]*?\\*/', 'g'), '$1')
      .replace(new RegExp(string + '|,(?=\\s*[}\\]])', 'g'), '$1')
  )
}

const unsupported = ['env', 'envFile', 'preLaunchTask', 'postDebugTask', 'customTool', 'vmAdditionalArgs']

/** Reads the Dart launch configurations of a workspace without changing or running anything. */
export function launchConfigs(root: string, base: RunDefaults = { args: [] }): LaunchConfig[] {
  const file = join(root, '.vscode', 'launch.json')
  if (!existsSync(file)) return []
  const rows = parseJsonc(readFileSync(file, 'utf8'))?.configurations
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.type === 'dart' && row.request === 'launch' && !row.templateFor)
    .map((row) => {
      const name = String(row.name ?? 'launch.json')
      const ignored = unsupported.filter((key) => row[key] != null)
      try {
        return { name, ignored, profile: read(root, row, base) }
      } catch (e) {
        return { name, ignored, error: e instanceof Error ? e.message : String(e) }
      }
    })
}

function read(root: string, row: any, base: RunDefaults): Profile {
  const expand = (value: unknown) => {
    if (typeof value !== 'string') throw Error('Expected text in launch.json')
    const text = value
      .replaceAll('${workspaceFolder}', root)
      .replaceAll('${workspaceRoot}', root)
      .replaceAll('${workspaceFolderBasename}', basename(root))
      .replaceAll('${pathSeparator}', sep)
      .replaceAll('${/}', sep)
    const left = /\$\{[^}]*\}/.exec(text)
    if (left) throw Error('Unsupported variable ' + left[0])
    return text
  }
  const list = (value: unknown) => {
    if (value == null) return []
    if (!Array.isArray(value)) throw Error('Arguments must be a list')
    return value.map(expand)
  }
  const within = (path: string) => {
    const rel = relative(root, path)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
      throw Error('Path is outside this workspace')
    return rel.split(sep).join('/') || '.'
  }
  const cwd = resolve(root, row.cwd == null ? '.' : expand(row.cwd))
  within(cwd)
  // `flutter run` takes both lists as its own arguments, in this order; so does VS Code.
  const p = profileFromArgs(
    [...base.args, ...list(row.toolArgs), ...list(row.args)],
    row.deviceId == null ? '' : expand(row.deviceId)
  )
  const program = row.program == null ? p.entry : expand(row.program)
  const entry =
    [resolve(cwd, program), resolve(root, program)].find(
      (path) => existsSync(path) && statSync(path).isFile()
    )
  if (!entry) throw Error('Missing entry point ' + program)
  within(entry)
  if (entry.endsWith('_test.dart')) throw Error('Run tests from Test results')
  let folder = existsSync(join(cwd, 'pubspec.yaml')) && row.cwd != null ? cwd : dirname(entry)
  while (!existsSync(join(folder, 'pubspec.yaml'))) {
    if (folder === root || folder === dirname(folder)) throw Error('No pubspec.yaml for ' + program)
    folder = dirname(folder)
  }
  if (row.flutterMode != null) {
    if (!['debug', 'profile', 'release'].includes(row.flutterMode))
      throw Error('Unknown flutterMode')
    p.mode = row.flutterMode
  }
  return {
    ...p,
    ...(base.sdk ? { sdk: base.sdk } : {}),
    ...(base.autoReload === undefined ? {} : { autoReload: base.autoReload }),
    folder: within(folder),
    entry: relative(folder, entry).split(sep).join('/')
  }
}
