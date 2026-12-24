import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { profileFromArgs } from './ide-profile'
import { launchConfigs, parseJsonc, type RunDefaults } from './launch-config'
import type { Profile } from './ide-session'

export type SettingKey = 'formatOnSave' | 'formatLineLength' | 'flutterPath' | 'dartPath'
export type VscodeSetting = {
  key: SettingKey
  from: string | number | boolean
  to: string | number | boolean
  /** Whether the current value is still the default, so that importing loses nothing. */
  untouched: boolean
}
export type VscodeConfig = {
  name: string
  profile: Profile
  /** A different configuration with this name is already saved. */
  replaces: boolean
  ignored: string[]
}
export type VscodeScan = {
  /** Changes when what would be imported does. */
  id: string
  files: { file: string; error?: string }[]
  settings: VscodeSetting[]
  configs: VscodeConfig[]
  skipped: { name: string; reason: string }[]
}
const defaults: Record<SettingKey, string | number | boolean> = {
  formatOnSave: true,
  formatLineLength: 80,
  flutterPath: 'flutter',
  dartPath: 'dart'
}
const object = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {}

const executable = (sdk: string, tool: string) =>
  (process.platform === 'win32' ? ['.bat', '.exe', ''] : [''])
    .map((end) => join(sdk, 'bin', tool + end))
    .find(existsSync)

/** Reads what a workspace's .vscode folder has for this plugin, without changing anything. */
export function scanVscode(
  root: string,
  current: Record<string, unknown>,
  saved: { name: string; value: Profile }[]
): VscodeScan {
  const files: VscodeScan['files'] = []
  const skipped: VscodeScan['skipped'] = []
  const load = <T>(name: string, fallback: T, read: () => T) => {
    const file = '.vscode/' + name
    if (!existsSync(join(root, file))) return fallback
    try {
      const value = read()
      files.push({ file })
      return value
    } catch (e) {
      files.push({ file, error: e instanceof Error ? e.message : String(e) })
      return fallback
    }
  }
  const all = load('settings.json', {} as Record<string, any>, () =>
    object(parseJsonc(readFileSync(join(root, '.vscode', 'settings.json'), 'utf8')))
  )
  const used = new Set<string>()
  const take = (key: string) => {
    used.add(key)
    return all[key]
  }
  const values: Partial<Record<SettingKey, string | number | boolean>> = {}

  const onSave = object(all['[dart]'])['editor.formatOnSave'] ?? all['editor.formatOnSave']
  if (typeof onSave === 'boolean') values.formatOnSave = onSave
  const length = take('dart.lineLength')
  if (Number.isInteger(length) && length >= 40 && length <= 200) values.formatLineLength = length
  else if (length != null) skipped.push({ name: 'dart.lineLength', reason: 'range' })

  const base: RunDefaults = { args: [] }
  const real = realpathSync(root)
  const sdk = (key: string, tool: 'flutter' | 'dart') => {
    const value = take(key)
    if (value == null) return
    const skip = (reason: string) => void skipped.push({ name: key, reason })
    if (typeof value !== 'string' || !value.trim()) return skip('value')
    const text = value
      .trim()
      .replace(/^~(?=$|[\\/])/, homedir())
      .replace(/\$\{workspace(?:Folder|Root)\}/g, root)
    if (text.includes('${')) return skip('variable')
    const folder = resolve(root, text)
    const path = executable(folder, tool)
    if (!path) return skip('missing')
    // The path as written decides: a link kept inside the project still belongs to it.
    const rel = relative(root, folder)
    const inside = rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
    return { folder: inside ? rel.split(sep).join('/') : folder, path, inside }
  }
  const flutter = sdk('dart.flutterSdkPath', 'flutter')
  if (flutter) {
    // The plugin finds .fvm by itself, for every tool; naming it would only pin it.
    const fvm = join(real, '.fvm', 'flutter_sdk')
    if (!existsSync(fvm) || realpathSync(fvm) !== realpathSync(resolve(root, flutter.folder)))
      base.sdk = flutter.folder
    if (!flutter.inside) {
      values.flutterPath = flutter.path
      const dart = executable(flutter.folder, 'dart')
      if (dart) values.dartPath = dart
    }
  }
  const dart = sdk('dart.sdkPath', 'dart')
  if (dart && !dart.inside) values.dartPath ??= dart.path
  else if (dart && !flutter) skipped.push({ name: 'dart.sdkPath', reason: 'project' })

  const args = take('dart.flutterRunAdditionalArgs')
  if (Array.isArray(args) && args.every((arg) => typeof arg === 'string')) base.args = args
  else if (args != null) skipped.push({ name: 'dart.flutterRunAdditionalArgs', reason: 'value' })
  const reload = take('dart.flutterHotReloadOnSave')
  if (reload != null) base.autoReload = reload !== 'never' && reload !== false

  const launch = load('launch.json', [], () => launchConfigs(root, base))
  const configs: VscodeConfig[] = []
  const add = (name: string, profile: Profile, ignored: string[]) => {
    if (configs.some((c) => c.name === name)) return void skipped.push({ name, reason: 'duplicate' })
    const prior = saved.find((row) => row.name === name)
    if (prior && same(prior.value, profile)) return
    configs.push({ name, profile, replaces: !!prior, ignored })
  }
  for (const row of launch)
    if (row.profile) add(row.name, row.profile, row.ignored)
    else skipped.push({ name: row.name, reason: row.error ?? 'value' })
  // Settings for running still need a configuration to live in.
  if (
    !launch.some((row) => row.profile) &&
    (base.sdk || base.args.length || base.autoReload) &&
    existsSync(join(root, 'pubspec.yaml'))
  )
    try {
      const profile = { ...profileFromArgs(base.args, ''), ...rest(base) }
      if (existsSync(join(root, profile.entry))) add('VS Code', profile, [])
    } catch (e) {
      skipped.push({ name: 'dart.flutterRunAdditionalArgs', reason: String(e) })
    }

  for (const key of Object.keys(all))
    if (key.startsWith('dart.') && !used.has(key)) skipped.push({ name: key, reason: 'unsupported' })
  const settings = (Object.keys(values) as SettingKey[])
    .map((key) => {
      const from = (current[key] || current[key] === false ? current[key] : defaults[key]) as string
      return { key, from, to: values[key]!, untouched: from === defaults[key] }
    })
    .filter((row) => row.from !== row.to)
  const id = createHash('sha256').update(JSON.stringify([settings, configs])).digest('hex')
  return { id, files, settings, configs, skipped }
}
function rest(base: RunDefaults) {
  return {
    ...(base.sdk ? { sdk: base.sdk } : {}),
    ...(base.autoReload === undefined ? {} : { autoReload: base.autoReload })
  }
}
/** Compares what a launch configuration decides; the device is chosen in Orca. */
function same(a: Profile, b: Profile) {
  const key = (p: Profile) =>
    JSON.stringify([p.folder, p.entry, p.flavor, p.mode, p.args, p.sdk || '', !!p.autoReload])
  return key(a) === key(b)
}
