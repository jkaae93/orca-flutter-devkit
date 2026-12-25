import { spawnCli } from './flutter-cli'
import { randomUUID } from 'node:crypto'
import { previewRename, applyRename, type Snapshot } from './ide-workspace-edit'
import { previewReplace } from './replace'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir, mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { dartFiles, relatedTests, testDeclarations } from './ide-discovery'
const execute = promisify(execFile)
import type { OrcaWorkerApi } from 'orca/worker'
import { watch, type FSWatcher, existsSync, realpathSync, statSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, sep, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LanguageWorkspace } from './ide-language'
import { initialProfile } from './ide-profile'
import { launchConfigs } from './launch-config'
import { scanVscode } from './vscode-import'
import { changedFiles, WorkChecks } from './work-status'
import { agentProgress, planProgress } from './agent-progress'
import { currentBranch, issueKeys, issueUrl, pullRequest } from './team'
import { AppRun, TestRun, type Profile, type Breakpoint } from './ide-session'

export function inside(root: string, file: string) {
  const path = realpathSync(resolve(root, file)),
    rel = relative(realpathSync(root), path)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw Error('Path is outside this workspace')
  return path
}
function saveBelongsToRun(file: string, run: AppRun) {
  const contains = (root: string) => {
    const rel = relative(root, file)
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  }
  if (contains(run.cwd)) {
    for (
      let dir = dirname(file);
      dir !== run.cwd && dir !== dirname(dir);
      dir = dirname(dir)
    )
      if (existsSync(join(dir, 'pubspec.yaml'))) return includesPackage()
    return true
  }
  return includesPackage()
  function includesPackage() {
    let dir = run.cwd
    while (!existsSync(join(dir, '.dart_tool/package_config.json'))) {
      if (dir === dirname(dir)) return false
      dir = dirname(dir)
    }
    const config = join(dir, '.dart_tool/package_config.json')
    try {
      const packages = JSON.parse(readFileSync(config, 'utf8')).packages
      return packages.some((p: { rootUri: string; packageUri?: string }) => {
        const base = new URL(
          p.rootUri.endsWith('/') ? p.rootUri : p.rootUri + '/',
          pathToFileURL(config)
        )
        const lib = new URL(p.packageUri ?? 'lib/', base)
        return lib.protocol === 'file:' && contains(fileURLToPath(lib))
      })
    } catch {
      return false
    }
  }
}
function sdkBin(
  root: string,
  dir: string,
  tool: 'flutter' | 'dart',
  fallback: string
) {
  const stop = realpathSync(root)
  for (let base = realpathSync(dir); ; base = dirname(base)) {
    const path = join(base, '.fvm', 'flutter_sdk', 'bin', tool)
    if (existsSync(path)) return realpathSync(path)
    if (base === stop || base === dirname(base)) return fallback
  }
}
function profileSdk(
  root: string,
  cwd: string,
  p: Pick<Profile, 'sdk'>,
  tool: 'dart' | 'flutter',
  fallback: string
) {
  return p.sdk
    ? realpathSync(resolve(root, p.sdk, 'bin', tool))
    : sdkBin(root, cwd, tool, fallback)
}
const methods = new Set([
  'completion',
  'definition',
  'references',
  'hover',
  'signatureHelp',
  'rename',
  'codeAction',
  'foldingRange'
])
/** Commands that only edit code, as the analysis server lists them in code actions. */
const refactorings =
  /^(?:refactor\.perform|dart\.edit\.(?:sortMembers|organizeImports|fixAll|codeAction\.apply)|dart\.refactor\.\w+)$/
type Space = {
  browserWatches: Map<string, FSWatcher>
  root: string
  languages: Map<string, LanguageWorkspace>
  runs: Map<string, AppRun>
  tests: Map<string, TestRun>
  work?: WorkChecks
  /** The last project-wide replacement that was previewed, or that would undo the last one. */
  replacement?: { id: string; snapshots: Snapshot[] }
  selectedId: string
  reloadId: string
  breaksReady?: boolean
  breaks: Map<string, Breakpoint[]>
  external: Set<string>
  /** Dart files this plugin opened or had bound, with when each stops counting. */
  opening: Map<string, number>
  history: {
    uri: string
    line: number
    character: number
    end?: { line: number; character: number }
    scroll?: number
  }[]
  locations: Map<
    string,
    {
      line: number
      character: number
      end?: { line: number; character: number }
      scroll?: number
    }
  >
}
export function registerIde(
  orca: OrcaWorkerApi,
  changed: () => void,
  runCli = spawnCli
) {
  const previews = new Map<
    string,
    {
      id: string
      root: string
      uri: string
      files: ReturnType<typeof previewRename>
    }
  >()
  const spaces = new Map<string, Space>()
  const alive = new Map<string, () => void>()
  const owners = new Map<
    string,
    { w: Space; uri: string; lang: LanguageWorkspace }
  >()
  let disposed = false
  const writes = new Map<string, Promise<void>>()
  function storeChange(key: string, update: (prior: any) => unknown) {
    const task = (writes.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const value = update(await orca.storage.get(key))
        await orca.storage.set(key, JSON.parse(JSON.stringify(value)))
      })
    writes.set(key, task)
    return task.finally(() => {
      if (writes.get(key) === task) writes.delete(key)
    })
  }

  async function directoryPage(w: Space, workspaceId: string, directory: string, start = 0, limit = 100) {
    const dir = inside(w.root, directory || '.')
    if (!w.browserWatches.has(directory)) {
      try {
        const watcher = watch(dir, { persistent: false }, (event, name) => {
          if (event !== 'rename') return
          const child = name && (directory ? directory + '/' + name : name)
          if (child) {
            for (const [path, nested] of w.browserWatches) {
              if (path === child || path.startsWith(child + '/')) {
                nested.close()
                w.browserWatches.delete(path)
              }
            }
          }
          orca.panels.post('flutter.directoryChanged', { workspaceId, directory, child })
        })
        watcher.on('error', () => {
          watcher.close()
          w.browserWatches.delete(directory)
        })
        w.browserWatches.set(directory, watcher)
      } catch { /* Manual refresh remains available on unsupported volumes. */ }
    }
    const entries = (await readdir(dir, { withFileTypes: true })).filter(
      (e) => e.isDirectory() || e.isFile()
    )
    entries.sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) ||
        Number(b.isDirectory() && b.name.startsWith('.')) -
          Number(a.isDirectory() && a.name.startsWith('.')) ||
        a.name.localeCompare(b.name)
    )
    const offset = Math.max(
      0,
      Math.min(
        Number(start) || 0,
        Math.max(0, (Math.ceil(entries.length / 100) - 1) * 100)
      )
    )
    return {
      directory: relative(w.root, dir).split(sep).join('/'),
      offset,
      total: entries.length,
      entries: entries
        .slice(offset, offset + limit)
        .map((e) => ({ name: e.name, folder: e.isDirectory() }))
    }
  }
  function cleanup(w: Space) {
    for (const watcher of w.browserWatches.values()) watcher.close()
    for (const l of w.languages.values()) l.stop()
    for (const r of w.runs.values()) r.dispose()
    w.work?.cancel()
    for (const t of w.tests.values()) t.stop()
    for (const [key, d] of owners)
      if (d.w === w) {
        owners.delete(key)
        previews.delete(key)
      }
  }
  orca.events.on('workspace.removed', (e) => {
    for (const [k, w] of spaces)
      if (k === e.workspaceId || w.root === e.path) {
        cleanup(w)
        spaces.delete(k)
      }
  })
  async function space(id: string, root: string) {
    const ws = (await orca.host.call('workspace.list')).workspaces.find(
      (v) =>
        v.id === id && v.path === root && (!v.hostId || v.hostId === 'local')
    )
    if (!ws || disposed) throw Error('Local workspace unavailable')
    let w = spaces.get(id)
    if (!w) {
      w = {
        root: realpathSync(root),
        browserWatches: new Map(),
        languages: new Map(),
        external: new Set(),
        opening: new Map(),
        runs: new Map(),
        tests: new Map(),
        breaks: new Map(),
        locations: new Map(),
        history: [],
        selectedId: '',
        reloadId: ''
      }
      spaces.set(id, w)
    }
    return w
  }
  async function loadBreakpoints(w: Space, workspaceId: string) {
    if (w.breaksReady) return
    const saved = await orca.storage.get('ide.breaks.' + workspaceId)
    if (saved && typeof saved === 'object' && !Array.isArray(saved))
      for (const [file, lines] of Object.entries(saved)) {
        if (existsSync(file) && Array.isArray(lines) && !w.breaks.has(file))
          w.breaks.set(
            inside(w.root, file),
            lines.flatMap((n) => {
              if (typeof n === 'number' && Number.isInteger(n) && n > 0)
                return [{ line: n }]
              if (
                n &&
                typeof n === 'object' &&
                !Array.isArray(n) &&
                typeof n.line === 'number' &&
                Number.isInteger(n.line) &&
                n.line > 0
              )
                return [
                  typeof n.condition === 'string'
                    ? { line: n.line, condition: n.condition }
                    : { line: n.line }
                ]
              return []
            })
          )
      }
    w.breaksReady = true
  }
  function release(id: string) {
    const d = owners.get(id)
    previews.delete(id)
    if (!d) return
    d.lang.close(d.uri, id)
    owners.delete(id)
    // Orca recreates the frame when its tab is shown again; that frame may bind by itself too.
    const path = fileURLToPath(d.uri)
    if (existsSync(path)) d.w.opening.set(path, Date.now() + 3600000)
  }
  /** Orca never says that a frame is gone, so ask the one holding this file, and take it back. */
  async function releaseGone(uri: string, asking: string) {
    const id = [...owners].find(([key, d]) => key !== asking && d.uri === uri)?.[0]
    if (!id) return
    const answered = await new Promise<boolean>((done) => {
      const timer = setTimeout(() => done(false), 700)
      alive.set(id, () => {
        clearTimeout(timer)
        done(true)
      })
      orca.panels.post('ide.ping', {}, { panel: id })
    })
    alive.delete(id)
    if (!answered) release(id)
  }
  async function sameText(w: Space, text: string) {
    const size = Buffer.byteLength(text)
    const matches: string[] = []
    for (const file of await dartFiles(w.root)) {
      try {
        const path = inside(w.root, file)
        if (
          statSync(path).size === size &&
          (await readFile(path, 'utf8')) === text
        )
          matches.push(file)
      } catch {
        /* A file may disappear while the directory is being scanned. */
      }
    }
    return matches
  }
  async function reveal(
    w: Space,
    id: string,
    file: string,
    line: number,
    character: number,
    restore?: { end?: { line: number; character: number }; scroll?: number }
  ) {
    const path = inside(w.root, file),
      uri = pathToFileURL(path).href
    const loc = { line, character, ...restore }
    const frame = [...owners].find(([, d]) => d.w === w && d.uri === uri)?.[0]
    if (path.toLowerCase().endsWith('.dart')) {
      if (!frame) {
        w.locations.set(uri, loc)
        w.opening.set(path, Date.now() + 30000)
      }
      const bundled = '/Applications/Orca.app/Contents/Resources/bin/orca'
      const cli =
        process.env.ORCA_CLI_COMMAND ||
        (process.platform === 'darwin' && existsSync(bundled)
          ? bundled
          : process.platform === 'linux'
            ? 'orca-ide'
            : 'orca')
      try {
        const result = await runCli(
          cli,
          ['plugin', 'open', 'jkaae93.flutter', '--editor', path, '--json'],
          { timeoutMs: 30000 }
        )
        if (
          result.code !== 0 ||
          result.timedOut ||
          !JSON.parse(result.stdout).ok
        )
          throw Error(
            result.stderr || result.stdout || 'Could not open Dart Navigator'
          )
      } catch (error) {
        if (w.locations.get(uri) === loc) w.locations.delete(uri)
        w.opening.delete(path)
        throw error
      }
      if (frame)
        orca.panels.post('ide.reveal', { uri, ...loc }, { panel: frame })
      else if (w.opening.has(path)) {
        // The tab may have been open already, unbound: ask it to try again.
        w.opening.set(path, Date.now() + 10000)
        orca.panels.post('ide.opened', {})
      }
    } else
      await orca.host.call('editor.open', {
        workspaceId: id,
        path: relative(w.root, path)
      })
  }
  function selected(id: string | null) {
    const w = id ? spaces.get(id) : undefined,
      r = w?.runs.get(w.selectedId)
    return r && !['stopped', 'failed'].includes(r.state) ? r : undefined
  }
  const saveVersion = new Map<string, number>()
  function afterSave(id: string | null, file: string, text: string) {
    if (!id) return
    const w = spaces.get(id),
      run = w?.runs.get(w.reloadId)
    if (
      !w ||
      !run ||
      !run.profile.autoReload ||
      !file.endsWith('.dart') ||
      !['running', 'reloading'].includes(run.state)
    )
      return
    let path: string
    try {
      path = inside(w.root, file)
    } catch {
      return
    }
    if (!saveBelongsToRun(path, run)) return
    const before = statSync(path, { bigint: true, throwIfNoEntry: false })
    if (!before) return
    const key = id + '\0' + path,
      version = (saveVersion.get(key) ?? 0) + 1
    saveVersion.set(key, version)
    void (async () => {
      try {
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 80))
          if (
            disposed ||
            saveVersion.get(key) !== version ||
            w.reloadId !== run.id
          )
            return
          const now = statSync(path, { bigint: true, throwIfNoEntry: false })
          if (
            now &&
            (now.mtimeNs !== before.mtimeNs ||
              now.ctimeNs !== before.ctimeNs ||
              now.ino !== before.ino) &&
            (await readFile(path, 'utf8').catch(() => null)) === text
          ) {
            await run.reload(false, true)
            return
          }
        }
      } catch (e) {
        run.error = String(e)
      } finally {
        if (saveVersion.get(key) === version) saveVersion.delete(key)
      }
    })()
  }
  async function start(w: Space, id: string, p: Profile, debug = false) {
    const storeKey = 'ide.profile.' + id
    const cwd = inside(w.root, p.folder || '.')
    inside(cwd, p.entry)
    inside(cwd, 'pubspec.yaml')
    if (
      !['debug', 'profile', 'release'].includes(p.mode) ||
      !Array.isArray(p.args) ||
      p.args.some(
        (arg) =>
          typeof arg !== 'string' ||
          /^(?:-d|-t|--(?:machine|release|profile|debug|device-id|target|flavor))(?:=|$)/.test(
            arg
          )
      )
    )
      throw Error('Invalid launch arguments')
    await orca.storage.set(storeKey, JSON.parse(JSON.stringify(p)))
    const settings = await orca.settings.get()
    const existing = [...w.runs.values()].find(
      (r) =>
        r.cwd === cwd &&
        JSON.stringify(r.profile) === JSON.stringify(p) &&
        !['failed', 'stopped'].includes(r.state)
    )
    if (existing) {
      w.selectedId = existing.id
      if (p.autoReload) w.reloadId = existing.id
      if (debug) {
        existing.autoDebug = true
        attachWhenReady(w, id, existing)
      }
      changed()
      return existing.id
    }
    const recoveryKey = 'ide.sessions.' + id
    let lastState = ''
    function remember() {
      if (lastState !== run.state && !disposed) {
        lastState = run.state
        const record = {
          id: run.id,
          folder: p.folder,
          device: p.device,
          state: ['stopped', 'failed'].includes(run.state)
            ? run.state
            : 'disconnected'
        }
        void storeChange(recoveryKey, (rows) =>
          [
            ...(Array.isArray(rows) ? rows : []).filter(
              (row) => row.id !== run.id
            ),
            record
          ].slice(-20)
        ).catch(() => orca.log('Could not persist Flutter session status'))
      }
      attachWhenReady(w, id, run)
      if (!disposed) changed()
    }
    const run = new AppRun(
      cwd,
      profileSdk(
        w.root,
        cwd,
        p,
        'flutter',
        String(settings.flutterPath || 'flutter')
      ),
      p,
      (uri, line, char) => reveal(w, id, fileURLToPath(uri), line, char),
      remember,
      (path) => {
        try {
          return !!inside(w.root, path)
        } catch {
          return false
        }
      },
      debug && p.mode === 'debug'
    )
    w.runs.set(run.id, run)
    w.selectedId = run.id
    remember()
    if (p.autoReload) w.reloadId = run.id
    return run.id
  }
  function packageOf(w: Space, file: string) {
    let dir = dirname(file)
    while (dir !== w.root && !existsSync(join(dir, 'pubspec.yaml'))) dir = dirname(dir)
    return dir
  }
  async function flutterFor(w: Space, cwd: string, sdk?: string) {
    return profileSdk(
      w.root,
      cwd,
      { sdk },
      'flutter',
      String((await orca.settings.get()).flutterPath || 'flutter')
    )
  }
  const casesIn = (w: Space, file: string) =>
    [...w.tests.values()].flatMap((run) =>
      [...run.cases.values()]
        .filter((c) => c.file && resolve(run.cwd, c.file) === file)
        .map((c) => ({ run, c }))
    )
  function attachWhenReady(w: Space, id: string, run: AppRun) {
    if (!run.autoDebug || !run.vm || run.debug.state !== 'off') return
    run.autoDebug = false
    void loadBreakpoints(w, id)
      .then(() => run.attach(w.breaks))
      .catch((e) => {
        run.error = String(e)
        if (!disposed) changed()
      })
  }
  async function startSaved(w: Space, id: string, device: string | null, debug = false) {
    const saved = await orca.storage.get('ide.profile.' + id)
    const profile: Profile =
      saved && typeof saved === 'object' && !Array.isArray(saved)
        ? (saved as unknown as Profile)
        : initialProfile(
            String((await orca.settings.get()).extraRunArgs || ''),
            device ?? ''
          )
    return start(w, id, { ...profile, device: device ?? profile.device }, debug)
  }
  /** What the debug keys do. The answer names what happened, for the caller to put into words. */
  async function debugStep(w: Space, id: string, op: string) {
    const run = selected(id)
    if (op === 'start') {
      if (!run) {
        const device = await orca.storage.get('selectedDeviceId')
        const started = w.runs.get(
          await startSaved(w, id, typeof device === 'string' ? device : null, true)
        )
        return started?.profile.mode === 'debug' ? 'starting' : 'startingWithoutDebugger'
      }
      if (run.debug.state === 'paused') op = 'continue'
      else if (run.debug.state !== 'off') return 'running'
      else if (run.profile.mode !== 'debug') return 'notDebugMode'
      else {
        run.autoDebug = true
        attachWhenReady(w, id, run)
        return run.vm ? 'attaching' : 'starting'
      }
    }
    if (!run) return 'noSession'
    if (op === 'stop') {
      await run.stop()
      return 'stopped'
    }
    if (op === 'restart') {
      await run.reload(true)
      return 'restarted'
    }
    if (!['continue', 'pause', 'next', 'stepIn', 'stepOut'].includes(op))
      throw Error('Unknown debugger command')
    const { peer, state } = run.debug
    if (!peer || state !== (op === 'pause' ? 'running' : 'paused'))
      return op === 'pause' ? 'notRunning' : 'notPaused'
    let threadId = run.debug.thread
    if (op === 'pause') threadId = (await peer.request('threads', {})).threads?.[0]?.id
    await peer.request(op, { threadId })
    return op
  }
  orca.panels.handle('ide.request', async (raw, ctx) => {
    const q = raw as any
    const w = await space(q.workspaceId, q.root),
      owner = ctx.panel.id
    const prefs = () => orca.settings.get()
    const storeKey = 'ide.profile.' + q.workspaceId
    const live = () => {
      const d = owners.get(owner)
      if (!d || d.w !== w) throw Error('Bind a Dart file first')
      return { uri: d.uri, lang: d.lang }
    }
    const buffer = (uri: string) => {
      const docs = [...w.languages.values()].flatMap((lang) =>
        lang.docs.has(uri) ? [lang.docs.get(uri)!] : []
      )
      if (docs.length > 1)
        throw Error('Close duplicate Navigator bindings before applying edits')
      return docs[0]
    }
    const bind = async (file: string) => {
      if (ctx.panel.surface !== 'editor') throw Error('Editor required')
      const path = inside(w.root, file)
      if (!path.endsWith('.dart') || !statSync(path).isFile())
        throw Error('Select a Dart file')
      const uri = pathToFileURL(path).href,
        prior = owners.get(owner)
      const p = await prefs()
      const lastProfile = (await orca.storage.get(storeKey)) as Profile | null
      const root = lastProfile ? resolve(w.root, lastProfile.folder) : w.root
      const rel = relative(root, path)
      const sdk = profileSdk(
        w.root,
        dirname(path),
        lastProfile &&
          rel !== '..' &&
          !rel.startsWith('..' + sep) &&
          !isAbsolute(rel)
          ? lastProfile
          : {},
        'dart',
        String(p.dartPath || 'dart')
      )
      let lang = w.languages.get(sdk)
      if (!lang) {
        lang = new LanguageWorkspace(w.root, sdk, changed)
        w.languages.set(sdk, lang)
      }
      await releaseGone(uri, owner)
      await lang.sync(uri, owner, q.text, q.version)
      if (prior && (prior.uri !== uri || prior.lang !== lang))
        prior.lang.close(prior.uri, owner)
      owners.set(owner, { w, uri, lang })
      const location = w.locations.get(uri)
      w.locations.delete(uri)
      w.opening.delete(path)
      return { uri, location: location ?? null }
    }
    /** Lets the editor offer an edit of several files for saved files. */
    const preview = (edit: any, uri: string) => {
      previews.delete(owner)
      try {
        const files = previewRename(w.root, edit, buffer)
        if (!files.length) return
        const id = randomUUID()
        previews.set(owner, { id, root: w.root, uri, files })
        edit.orcaPreview = id
      } catch (error) {
        edit.orcaNotice = String(error)
      }
    }
    switch (q.action) {
      case 'applyRename': {
        const preview = previews.get(owner)
        if (
          !preview ||
          preview.root !== w.root ||
          live().uri !== preview.uri ||
          preview.id !== q.id
        )
          throw Error('Preview again')
        applyRename(w.root, preview.files, buffer)
        previews.delete(owner)
        return true
      }
      case 'previewReplace': {
        w.replacement = undefined
        const { snapshots, ...found } = await previewReplace(
          w.root,
          q,
          (uri, text) =>
            [...w.languages.values()].some((lang) => {
              const doc = lang.docs.get(uri)
              return !!doc && doc.text !== text
            })
        )
        const id = randomUUID()
        w.replacement = { id, snapshots }
        return { id, ...found }
      }
      case 'applyReplace': {
        const planned = w.replacement
        if (!planned || planned.id !== q.id || !Array.isArray(q.files)) throw Error('Preview again')
        const files = planned.snapshots.filter((s) => q.files.includes(s.path))
        if (!files.length) throw Error('Select a file')
        applyRename(w.root, files, buffer)
        const id = randomUUID()
        w.replacement = { id, snapshots: files.map((s) => ({ ...s, before: s.after, after: s.before })) }
        return { id, files: files.map((s) => s.path) }
      }
      case 'directory':
        return directoryPage(w, q.workspaceId, q.directory || '', q.offset, Math.max(100, Number(q.limit) || 100))
      case 'directoryTree': {
        const pages = []
        const queue = [{ path: '', depth: 0 }]
        let count = 0
        for (const { path, depth } of queue) {
          if (pages.length >= 64 || count >= 1000) break
          try {
            const page = await directoryPage(w, q.workspaceId, path)
            pages.push(page)
            count += page.entries.length
            if (depth < 2) for (const entry of page.entries) {
              if (entry.folder && !['.git', '.dart_tool', 'build', 'node_modules'].includes(entry.name))
                queue.push({ path: path ? path + '/' + entry.name : entry.name, depth: depth + 1 })
            }
          } catch (error) { if (!path) throw error }
        }
        return pages
      }
      case 'files':
        return dartFiles(w.root)
      case 'fileSuggestions': {
        if (ctx.panel.surface !== 'editor' || typeof q.text !== 'string')
          throw Error('Editor required')
        return sameText(w, q.text)
      }
      case 'testFiles':
        return dartFiles(inside(w.root, q.folder || '.'), true)
      case 'declarations': {
        const dir = inside(w.root, q.folder || '.')
        const path = inside(dir, q.file)
        if (!path.endsWith('_test.dart')) throw Error('Select a test file')
        const sdk = profileSdk(
          w.root,
          dir,
          { sdk: q.sdk },
          'dart',
          String((await prefs()).dartPath || 'dart')
        )
        let lang = w.languages.get(sdk)
        if (!lang) {
          lang = new LanguageWorkspace(w.root, sdk, changed)
          w.languages.set(sdk, lang)
        }
        return testDeclarations(
          (await lang.symbols(pathToFileURL(path).href)) ?? []
        )
      }
      case 'projectSearch':
      case 'sourceControl':
        return orca.host.call('commands.run', {
          action:
            q.action === 'projectSearch'
              ? 'sidebar.search.toggle'
              : 'sidebar.sourceControl.toggle'
        })
      case 'emulators':
      case 'launchEmulator':
      case 'createProject': {
        const bin = sdkBin(
          w.root,
          w.root,
          'flutter',
          String((await prefs()).flutterPath || 'flutter')
        )
        if (q.action === 'createProject') {
          if (typeof q.name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(q.name))
            throw Error('Use a Dart package name')
          const path = join(w.root, q.name)
          await mkdir(path)
          try {
            const stage = await mkdtemp(join(w.root, '.orca-create-'))
            try {
              await execute(
                bin,
                ['create', '--no-pub', '--project-name', q.name, '.'],
                { cwd: stage, timeout: 100000 }
              )
              if (process.platform === 'win32') await rmdir(path)
              await rename(stage, path)
            } finally {
              await rm(stage, { recursive: true, force: true })
            }
          } catch (error) {
            await rmdir(path).catch(() => {})
            throw error
          }
          await reveal(w, q.workspaceId, join(path, 'lib/main.dart'), 0, 0)
          return true
        }
        const list = await execute(bin, ['emulators'], { cwd: w.root })
        const devices = list.stdout
          .split(/\r?\n/)
          .map((s) => s.split(' • ').map((v) => v.trim()))
          .filter((v) => v.length >= 3 && v[0] !== 'Id')
          .map(([value, label]) => ({ value, label }))
        if (q.action === 'emulators') return devices
        if (!devices.some((d) => d.value === q.id))
          throw Error('Select an available emulator')
        await execute(bin, ['emulators', '--launch', q.id], { cwd: w.root })
        return true
      }
      case 'bind':
        return bind(q.file)
      case 'autoBind': {
        // The frame never learns its file's path, so bind without asking only when this plugin
        // opened or had bound the file and no other Dart file in the workspace has the same text.
        if (ctx.panel.surface !== 'editor' || typeof q.text !== 'string')
          throw Error('Editor required')
        const now = Date.now()
        for (const [path, until] of w.opening)
          if (until < now) w.opening.delete(path)
        // A bound page never asks: this one was reloaded under the same id and knows nothing yet.
        release(owner)
        const held = [...owners.values()].some((d) => d.w === w)
        if (!w.opening.size && !held) return null
        const matches = await sameText(w, q.text)
        if (matches.length !== 1) return null
        const path = inside(w.root, matches[0])
        await releaseGone(pathToFileURL(path).href, owner)
        if (!w.opening.delete(path)) return null
        return { file: matches[0], ...(await bind(matches[0])) }
      }
      case 'close': {
        const bound = owners.has(owner)
        release(owner)
        // The frame that replaces this one may have asked already.
        if (bound) orca.panels.post('ide.opened', {})
        return true
      }
      case 'alive':
        alive.get(owner)?.()
        return true
      case 'sync': {
        const { lang, uri } = live()
        await lang.sync(uri, owner, q.text, q.version)
        return true
      }
      case 'query': {
        const { lang, uri } = live()
        if (!methods.has(q.method)) throw Error('Unknown language feature')
        const result = await lang.query(
          uri,
          owner,
          q.version,
          q.method,
          q.params
        )
        if (['definition', 'references'].includes(q.method))
          for (const loc of Array.isArray(result)
            ? result
            : result
              ? [result]
              : []) {
            const target = loc.uri ?? loc.targetUri
            if (
              typeof target === 'string' &&
              target.startsWith('file:') &&
              target.endsWith('.dart')
            )
              w.external.add(target)
          }
        if (q.method === 'rename' && result) preview(result, uri)
        return result
      }
      case 'command': {
        const { lang, uri } = live()
        if (typeof q.command !== 'string' || !refactorings.test(q.command) || !Array.isArray(q.args))
          throw Error('Unknown refactoring')
        const edit = await lang.command(uri, owner, q.version, q.command, q.args)
        if (edit) preview(edit, uri)
        return edit
      }
      case 'diagnostics': {
        const { lang, uri } = live()
        await lang.ensureConnected()
        await loadBreakpoints(w, q.workspaceId)
        const path = fileURLToPath(uri),
          run = selected(q.workspaceId)
        return {
          version: lang.docs.get(uri)?.version,
          items: lang.diagnostics.get(uri) ?? [],
          // null until the analyzer has seen this version; an empty list means there are none.
          closing:
            lang.closingLabels
              .get(uri)
              ?.map((l) => ({ ...l.range.end, label: l.label })) ?? null,
          breaks: w.breaks.get(path)?.map((bp) => bp.line) ?? [],
          // Changes whenever a test of this file starts or ends.
          tests: path.endsWith('_test.dart')
            ? [...w.tests.values()].map((t) => t.state).join() +
              casesIn(w, path)
                .map((row) => row.c.state)
                .join()
            : null,
          paused:
            run?.debug.at && inside(w.root, run.debug.at.path) === path ? run.debug.at.line : null,
          verified: run?.verified.get(path) ?? []
        }
      }
      case 'remember': {
        const { uri } = live()
        w.history.push({
          uri,
          line: q.line,
          character: q.character,
          end: q.end,
          scroll: q.scroll
        })
        if (w.history.length > 100) w.history.shift()
        return true
      }
      case 'back': {
        const loc = w.history.pop()
        if (loc)
          await reveal(
            w,
            q.workspaceId,
            fileURLToPath(loc.uri),
            loc.line,
            loc.character,
            { end: loc.end, scroll: loc.scroll }
          )
        return true
      }
      case 'reveal': {
        if (q.uri && w.external.has(q.uri)) {
          const path = fileURLToPath(q.uri),
            rel = relative(realpathSync(w.root), realpathSync(path))
          if (rel.startsWith('..' + sep) || isAbsolute(rel)) {
            const lines = (await readFile(path, 'utf8')).split('\n'),
              first = Math.max(0, q.line - 12)
            return {
              preview: lines
                .slice(first, q.line + 28)
                .map((s, i) => first + i + 1 + '  ' + s)
                .join('\n'),
              file: path
            }
          }
        }
        await reveal(
          w,
          q.workspaceId,
          q.uri ? fileURLToPath(q.uri) : q.file,
          q.line ?? 0,
          q.character ?? 0
        )
        return true
      }
      case 'currentTest': {
        const { uri, lang } = live(),
          file = fileURLToPath(uri),
          dir = packageOf(w, file)
        return {
          folder: relative(w.root, dir),
          file: relative(dir, file),
          names: [
            ...new Set([
              ...testDeclarations((await lang.symbols(uri)) ?? [])
                .filter((t) => t.line <= q.line && t.end >= q.line)
                .map((t) => t.name),
              ...[...w.tests.values()].flatMap((test) =>
                [...test.cases.values()]
                  .filter(
                    (c) =>
                      c.file &&
                      resolve(test.cwd, c.file) === file &&
                      c.line === q.line
                  )
                  .map((c) => c.name)
              )
            ])
          ]
        }
      }
      case 'profiles':
        return (await orca.storage.get(storeKey + '.list')) ?? []
      case 'saveProfile': {
        if (typeof q.name !== 'string' || !q.name.trim())
          throw Error('Name required')
        await storeChange(storeKey + '.list', (prior) => [
          ...(Array.isArray(prior) ? prior : []).filter(
            (row) => row.name !== q.name
          ),
          { name: q.name, value: q.profile }
        ])
        return true
      }
      case 'fileTests': {
        const { uri, lang } = live(),
          file = fileURLToPath(uri),
          dir = packageOf(w, file)
        const declared = testDeclarations((await lang.symbols(uri)) ?? [])
        const cases = casesIn(w, file)
        const last = [...w.tests.values()].findLast(
          (run) =>
            (run.file && resolve(run.cwd, run.file) === file) || cases.some((row) => row.run === run)
        )
        return {
          folder: relative(w.root, dir),
          file: relative(dir, file),
          saved: (await readFile(file, 'utf8').catch(() => null)) === lang.docs.get(uri)?.text,
          tests: declared.map((t) => {
            const hit = cases.findLast((row) => row.c.name === t.name)
            // A file that does not compile, or has not reached this test yet, has no case for it.
            const pending =
              last && last !== hit?.run && (!last.name || last.name === t.name) ? last : undefined
            const state = pending
              ? pending.state === 'running' || pending.state === 'failed'
                ? pending.state
                : (hit?.c.state ?? '')
              : hit
                ? hit.c.state === 'running' && hit.run.state !== 'running'
                  ? hit.run.state
                  : hit.c.state
                : ''
            const error =
              pending?.state === 'failed'
                ? [...pending.cases.values()].find((c) => c.error)?.error || pending.output
                : (hit?.c.error ?? '')
            return { ...t, state, error: error.trim().slice(0, 4000) }
          })
        }
      }
      case 'errors':
        return [...w.languages.values()]
          .flatMap((lang) => lang.issues())
          .filter((i) => i.severity === 'error')
          .slice(0, 200)
          .map(({ file, line, message }) => ({ file, line, message }))
      case 'verify': {
        const { uri, lang } = live(),
          file = fileURLToPath(uri)
        // Tests read the disk, so they say nothing about unsaved code.
        if ((await readFile(file, 'utf8').catch(() => null)) !== lang.docs.get(uri)?.text)
          return { saved: false }
        const dir = packageOf(w, file)
        const files = await relatedTests(dir, file)
        if (!files.length) return { saved: true, id: null, files }
        const run = new TestRun(
          dir,
          await flutterFor(w, dir),
          files.length === 1 ? join(dir, files[0]) : '',
          '',
          false,
          files.map((f) => join(dir, f))
        )
        w.tests.set(run.id, run)
        return { saved: true, id: run.id, files }
      }
      case 'testResult': {
        const run = w.tests.get(q.id)
        if (!run) throw Error('Test unavailable')
        const all = [...run.cases.values()],
          count = (state: string) => all.filter((c) => c.state === state).length
        const failed = all.find((c) => c.state === 'failed')
        return {
          state: run.state,
          passed: count('passed'),
          failed: count('failed'),
          error: failed
            ? (failed.name + '\n' + failed.error.trim()).slice(0, 4000)
            : run.state === 'failed'
              ? run.output.trim().slice(-4000)
              : ''
        }
      }
      case 'work': {
        const goalKey = 'ide.coverageGoal.' + q.workspaceId
        const work = (w.work ??= new WorkChecks(w.root, {
          dart: async () =>
            profileSdk(w.root, w.root, {}, 'dart', String((await prefs()).dartPath || 'dart')),
          lineLength: async () => Number((await prefs()).formatLineLength) || 80,
          test: async (dir) => {
            const run = new TestRun(dir, await flutterFor(w, dir), '', '', true)
            w.tests.set(run.id, run)
            return run
          }
        }))
        switch (q.op) {
          case 'status': {
            const goal = await orca.storage.get(goalKey)
            return work.status(typeof goal === 'number' ? goal : null)
          }
          case 'check':
            work.check()
            return true
          case 'cancel':
            work.cancel()
            return true
          case 'acceptGenerated':
            await work.acceptGenerated()
            return true
          case 'goal': {
            const goal = q.goal === '' ? null : Number(q.goal)
            if (goal !== null && !(goal >= 0 && goal <= 100)) throw Error('Enter 0 to 100')
            await orca.storage.set(goalKey, goal)
            return true
          }
        }
        throw Error('Unknown action')
      }
      case 'agents': {
        const [progress, { files }] = await Promise.all([
          // The checklists are worth showing without Orca's answer.
          agentProgress(w.root, q.workspaceId).catch((e) => ({ agents: [], runs: [], error: String(e) })),
          changedFiles(w.root)
        ])
        return { ...progress, plans: planProgress(w.root, files) }
      }
      case 'pullRequest':
        return pullRequest(w.root)
      case 'issues': {
        const branch = await currentBranch(w.root),
          key = 'ide.issues.' + q.workspaceId
        if (q.add || q.remove)
          await storeChange(key, (prior) => {
            const all = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {}
            const own = (Array.isArray(all[branch]) ? all[branch] : []).filter(
              (url: string) => url !== q.remove
            )
            if (q.add) own.push(issueUrl(q.add))
            return { ...all, [branch]: [...new Set(own)].slice(-20) }
          })
        const saved = (await orca.storage.get(key)) as Record<string, string[]> | null
        return { branch, keys: issueKeys(branch), urls: saved?.[branch] ?? [] }
      }
      case 'launchConfigs':
        return launchConfigs(w.root)
      case 'vscode':
      case 'vscodeImport':
      case 'vscodeDismiss': {
        const askedKey = 'ide.vscode.' + q.workspaceId
        if (q.action === 'vscodeDismiss') {
          await orca.storage.set(askedKey, true)
          return true
        }
        const [saved, main, asked, settings] = await Promise.all([
          orca.storage.get(storeKey + '.list'),
          orca.storage.get(storeKey),
          orca.storage.get(askedKey),
          prefs()
        ])
        const scan = scanVscode(w.root, settings, (Array.isArray(saved) ? saved : []) as any)
        if (q.action === 'vscode')
          return {
            ...scan,
            hasMain: !!main,
            offer: !asked && scan.settings.length + scan.configs.length > 0
          }
        // Only what the person saw may be imported.
        if (scan.id !== q.id) return false
        const configs = scan.configs.filter((c) => q.configs.includes(c.name))
        const chosen = configs.find((c) => c.name === q.main)
        if (configs.length)
          await storeChange(storeKey + '.list', (prior) => [
            ...(Array.isArray(prior) ? prior : []).filter(
              (row) => !configs.some((c) => c.name === row.name)
            ),
            ...configs.map((c) => ({ name: c.name, value: c.profile }))
          ])
        if (chosen) await orca.storage.set(storeKey, JSON.parse(JSON.stringify(chosen.profile)))
        for (const row of scan.settings)
          if (q.settings.includes(row.key)) await orca.settings.set(row.key, row.to)
        await orca.storage.set(askedKey, true)
        return true
      }
      case 'debug':
        return debugStep(w, q.workspaceId, String(q.op))
      case 'profile':
        return await orca.storage.get(storeKey)
      case 'state': {
        const records = await orca.storage.get('ide.sessions.' + q.workspaceId)
        const previous = (Array.isArray(records) ? records : [])
          .filter((r: any) => r && !w.runs.has(r.id))
          .map((r: any) => ({
            id: r.id,
            state: r.state,
            profile: { folder: r.folder, device: r.device },
            logs: [],
            error: '',
            debug: 'off'
          }))
        const all = [...w.tests.values()],
          active = all.find((t) => t.id === q.testId) ?? all.at(-1),
          selectedRun =
            w.runs.get(q.runId) ??
            selected(q.workspaceId) ??
            [...w.runs.values()].at(-1)
        return {
          runs: [
            ...previous,
            ...[...w.runs.values()].map((r) => ({
              id: r.id,
              state: r.state,
              profile: r.profile,
              device: r.deviceId || r.profile.device,
              logs: r === selectedRun ? r.logs.slice(-25) : [],
              error: r.error,
              inspect: !!r.inspector,
              inspectorUrl: r === selectedRun ? r.inspector : '',
              sourceNavigation: r.sourceNavigation,
              sourceProblem: r.sourceProblem,
              exceptions: r.exceptions,
              debug: r.debug.state,
              epoch: r.debug.epoch,
              thread: r.debug.thread,
              vm: !!r.vm,
              save: r.id === w.reloadId
            }))
          ],
          tests: [...w.tests.values()].map((t) => ({
            id: t.id,
            state: t.state,
            folder: relative(w.root, t.cwd),
            file: t.file,
            name: t.name,
            coverageFiles: t.coverage.length,
            coverage:
              t === active
                ? t.coverage
                    .slice(q.coverFile || 0, (q.coverFile || 0) + 1)
                    .map((c) => ({
                      file: c.file,
                      source: relative(w.root, resolve(t.cwd, c.file)),
                      total: c.total,
                      missedCount: c.missed.length,
                      missed: c.missed.slice(
                        (q.coverChunk || 0) * 40,
                        ((q.coverChunk || 0) + 1) * 40
                      )
                    }))
                : [],
            output: t === active ? t.output : '',
            total: t.cases.size,
            cases:
              t === active
                ? [...t.cases]
                    .slice(q.page * 30 || 0, (q.page * 30 || 0) + 30)
                    .map(([caseId, c]) => ({
                      ...c,
                      caseId,
                      error: c.error.slice(0, 512),
                      duplicate:
                        [...t.cases.values()].filter(
                          (row) => row.file === c.file && row.name === c.name
                        ).length > 1
                    }))
                : []
          }))
        }
      }
      case 'case': {
        const test = w.tests.get(q.id),
          c = test?.cases.get(q.caseId)
        if (!test || !c) throw Error('Test unavailable')
        let location: null | { file: string; line: number; character: number } =
          null
        for (const match of c.error.matchAll(
          /(?:file:\/\/)?(\/[^\n()]+?\.dart):(\d+):(\d+)/g
        )) {
          try {
            const path = inside(w.root, match[1])
            location = {
              file: path,
              line: Number(match[2]) - 1,
              character: Number(match[3]) - 1
            }
            break
          } catch {}
        }
        return { ...c, location }
      }
      case 'start': {
        return start(w, q.workspaceId, q.profile)
      }
      case 'test': {
        const cwd = inside(w.root, q.folder || '.')
        inside(cwd, 'pubspec.yaml')
        const file = q.file ? inside(cwd, q.file) : ''
        if (file && !file.endsWith('_test.dart'))
          throw Error('Select a _test.dart file')
        const run = new TestRun(
            cwd,
            await flutterFor(w, cwd, q.sdk),
            file,
            q.name || '',
            q.coverage === true
          )
        w.tests.set(run.id, run)
        return run.id
      }
      case 'breakpoint': {
        await loadBreakpoints(w, q.workspaceId)
        const path = inside(w.root, q.file),
          line = Number(q.line)
        if (!Number.isInteger(line) || line < 1) throw Error('Invalid line')
        const lines = w.breaks.get(path) ?? []
        const condition = String(q.condition ?? '').trim()
        const existing = lines.find((bp) => bp.line === line)
        const next = lines.filter((bp) => bp.line !== line)
        if (!existing || (condition && condition !== existing.condition))
          next.push(condition ? { line, condition } : { line })
        w.breaks.set(path, next)
        await orca.storage.set(
          'ide.breaks.' + q.workspaceId,
          Object.fromEntries(w.breaks)
        )
        const target = q.id ? w.runs.get(q.id) : selected(q.workspaceId)
        const result = await target?.setBreakpoints(path, next)
        return (
          result?.breakpoints ??
          next.map((bp) => ({ line: bp.line, verified: false }))
        )
      }
      case 'cancelTest':
        w.tests.get(q.id)?.stop()
        return true
    }
    const run = w.runs.get(q.id)
    if (!run) throw Error('Select a session')
    switch (q.action) {
      case 'reload':
      case 'restart':
        await run.reload(q.action === 'restart')
        return true
      case 'stop':
        await run.stop()
        return true
      case 'selectSession':
        w.selectedId = run.id
        changed()
        return true
      case 'selectSave':
        run.profile.autoReload = true
        w.reloadId = run.id
        return true
      case 'inspect':
        if (q.page && run.inspector) {
          if (
            !['performance', 'cpu-profiler', 'memory', 'network'].includes(
              q.page
            )
          )
            throw Error('Unknown DevTools page')
          const url = new URL(run.inspector)
          if (url.hash.startsWith('#/'))
            url.hash = url.hash.replace(/^#\/[^?]*/, '#/' + q.page)
          else
            url.pathname =
              url.pathname
                .replace(
                  /(?:index\.html|inspector|performance|cpu-profiler|memory|network)?\/?$/,
                  ''
                )
                .replace(/\/$/, '') +
              '/' +
              q.page
          return url.href
        }
        if (!run.inspector) throw Error('DevTools unavailable')
        return run.inspector
      case 'attach': {
        await loadBreakpoints(w, q.workspaceId)
        await run.attach(w.breaks)
        return true
      }
      case 'dap': {
        const debug = run.debug
        if (
          !debug.peer ||
          ![
            'threads',
            'stackTrace',
            'scopes',
            'variables',
            'evaluate',
            'setExceptionBreakpoints',
            'continue',
            'next',
            'stepIn',
            'stepOut',
            'pause'
          ].includes(q.method)
        )
          throw Error('Debugger unavailable')
        if (q.epoch != null && q.epoch !== debug.epoch)
          throw Error('Stack changed')
        const result = await debug.peer.request(q.method, {
          threadId: debug.thread,
          ...q.params
        })
        if (
          ['stackTrace', 'scopes', 'variables', 'evaluate'].includes(
            q.method
          ) &&
          q.epoch !== debug.epoch
        )
          throw Error('Stack changed')
        if (q.method === 'setExceptionBreakpoints')
          run.exceptions = q.params.filters[0] ?? 'None'
        return result ?? {}
      }
      default:
        throw Error('Unknown action')
    }
  })
  return {
    afterSave,
    selected,
    async startDefault(id: string, root: string, device: string | null) {
      return startSaved(await space(id, root), id, device)
    },
    async debug(id: string, root: string, op: string) {
      return debugStep(await space(id, root), id, op)
    },
    async reveal(
      id: string,
      root: string,
      file: string,
      line: number,
      character: number
    ) {
      await reveal(await space(id, root), id, file, line, character)
    },
    activeFiles: (id: string | null) =>
      id
        ? [...owners.values()]
            .filter((d) => d.w === spaces.get(id))
            .map((d) => relative(realpathSync(d.w.root), fileURLToPath(d.uri)))
        : [],
    issues: (id: string | null) =>
      id
        ? [...(spaces.get(id)?.languages.values() ?? [])].flatMap((l) =>
            l.issues()
          )
        : [],
    dispose: () => {
      disposed = true
      for (const w of spaces.values()) cleanup(w)
      spaces.clear()
    }
  }
}
