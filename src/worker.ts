import { registerIde } from './ide-worker'
import { registerReviews, stopReviews } from './review'
import type { OrcaWorkerApi } from 'orca/worker'
import { completeDartCode } from './dart-complete'
import { discoverWorkspacePackages } from './dart-index'
import { parseDartDirectives, resolveDartDefinition } from './dart-resolver'
import {
  buildFlutterRunCommand,
  defaultCliRunner,
  parseAnalyzeOutput,
  parseFlutterDevices,
  shellQuoteIfNeeded,
  type CliRunner
} from './flutter-cli'
import type {
  AnalyzeIssue,
  ArbFileSummary,
  DartSymbol,
  FlutterDevice,
  FlutterState,
  NavDisplayMode,
  OpenSpecInfo,
  ProjectInfo,
  PubDependency
} from './protocol'
import {
  extractWorkspaceFilesFromOutput,
  hasCodeGraphDir,
  resolveCodeGraphBinary,
  scanOpenSpec
} from './workspace-tools'

const STORAGE_SELECTED_DEVICE = 'selectedDeviceId'
const STORAGE_RUN_TERMINALS = 'runTerminalsByWorkspace'

let activeCliRunner: CliRunner = defaultCliRunner

export function setCliRunnerForTests(runner: CliRunner): void {
  activeCliRunner = runner
}

export function resetCliRunnerForTests(): void {
  activeCliRunner = defaultCliRunner
}

interface WorkerSettings {
  formatOnSave: boolean
  formatLineLength: number
  flutterPath: string
  dartPath: string
  extraRunArgs: string
  navDisplayMode: NavDisplayMode
}

async function readSettings(orca: OrcaWorkerApi): Promise<WorkerSettings> {
  const all = await orca.settings.get()
  const formatOnSave = typeof all.formatOnSave === 'boolean' ? all.formatOnSave : true
  const formatLineLength =
    typeof all.formatLineLength === 'number' && Number.isFinite(all.formatLineLength)
      ? Math.max(40, Math.min(200, Math.round(all.formatLineLength)))
      : 80
  const flutterPath =
    typeof all.flutterPath === 'string' && all.flutterPath.trim()
      ? all.flutterPath.trim()
      : 'flutter'
  const dartPath =
    typeof all.dartPath === 'string' && all.dartPath.trim() ? all.dartPath.trim() : 'dart'
  const extraRunArgs = typeof all.extraRunArgs === 'string' ? all.extraRunArgs : ''
  const navDisplayMode: NavDisplayMode =
    all.navDisplayMode === 'icon-label' ? 'icon-label' : 'icon-only'
  return { formatOnSave, formatLineLength, flutterPath, dartPath, extraRunArgs, navDisplayMode }
}

async function readRunTerminals(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  const raw = await orca.storage.get(STORAGE_RUN_TERMINALS)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') map[k] = v
  }
  return map
}

async function writeRunTerminals(
  orca: OrcaWorkerApi,
  map: Record<string, string>
): Promise<void> {
  await orca.storage.set(STORAGE_RUN_TERMINALS, map)
}

let ideService: ReturnType<typeof registerIde> | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const ide = registerIde(orca, () => broadcast(), (...args) => activeCliRunner.run(...args))
  ideService = ide
  registerReviews(orca)
  let devices: FlutterDevice[] = []
  let selectedDeviceId: string | null = null
  const analyses = new Map<
    string,
    { issues: AnalyzeIssue[]; running: boolean; at: number | null; error: string | null }
  >()
  let symbols: DartSymbol[] = []
  let dependencies: PubDependency[] = []
  let arbFiles: ArbFileSummary[] = []
  let hasCodeGraph = false
  let openSpec: OpenSpecInfo = { present: false, changes: [], specs: [], archivedCount: 0 }
  let lastError: string | null = null
  let formatOnSave = true
  let navDisplayMode: NavDisplayMode = 'icon-only'

  interface WorkspaceIndexCache {
    at: number
    packageName: string | null
    isFlutterProject: boolean
    symbols: DartSymbol[]
    packages: Record<string, string>
    dependencies: PubDependency[]
    arbFiles: ArbFileSummary[]
    hasCodeGraph: boolean
    openSpec: OpenSpecInfo
  }

  const CACHE_TTL_MS = 60_000
  const MAX_CACHED_WORKSPACES = 3
  const workspaceCache = new Map<string, WorkspaceIndexCache>()
  let lastContextSyncAt = 0

  function getCachedWorkspaceIndex(workspacePath: string, force = false): WorkspaceIndexCache {
    const now = Date.now()
    const existing = workspaceCache.get(workspacePath)
    if (!force && existing && now - existing.at < CACHE_TTL_MS) {
      return existing
    }
    const inspected = activeCliRunner.inspectProject(workspacePath)
    const entry: WorkspaceIndexCache = {
      at: now,
      packageName: inspected.packageName,
      isFlutterProject: inspected.isFlutterProject,
      symbols: activeCliRunner.indexSymbols ? activeCliRunner.indexSymbols(workspacePath) : [],
      packages: discoverWorkspacePackages(workspacePath),
      dependencies: activeCliRunner.readDependencies
        ? activeCliRunner.readDependencies(workspacePath)
        : [],
      arbFiles: activeCliRunner.scanArbFiles ? activeCliRunner.scanArbFiles(workspacePath) : [],
      hasCodeGraph: hasCodeGraphDir(workspacePath),
      openSpec: scanOpenSpec(workspacePath)
    }
    // Keep cache bounded (LRU eviction)
    if (workspaceCache.has(workspacePath)) {
      workspaceCache.delete(workspacePath)
    } else if (workspaceCache.size >= MAX_CACHED_WORKSPACES) {
      const oldestKey = workspaceCache.keys().next().value
      if (oldestKey) workspaceCache.delete(oldestKey)
    }
    workspaceCache.set(workspacePath, entry)
    return entry
  }

  function invalidateWorkspaceCache(workspacePath?: string | null): void {
    if (workspacePath) {
      workspaceCache.delete(workspacePath)
    } else {
      workspaceCache.clear()
    }
  }

  let project: ProjectInfo = {
    workspaceId: null,
    workspaceName: null,
    workspacePath: null,
    isFlutterProject: false,
    packageName: null,
    activeTerminalId: null,
    running: false
  }

  function snapshot(): FlutterState {
    const analysis = analyses.get(project.workspaceId ?? '')
    const activeFiles = new Set(ide.activeFiles(project.workspaceId))
    const managed = ide.selected(project.workspaceId)
    return {
      project: {
        ...project,
        running: project.running || !!managed,
        ...(managed ? { sessionState: managed.state, debugState: managed.debug.state } : {}),
        canReload: managed
          ? managed.state === 'running' && managed.profile.mode === 'debug'
          : project.running
      },
      devices: [...devices],
      selectedDeviceId,
      issues: [
        ...ide.issues(project.workspaceId),
        ...(analysis?.issues ?? []).filter((issue) => !activeFiles.has(issue.file))
      ].slice(0, 150),
      symbolCount: symbols.length,
      dependencies: dependencies.slice(0, 150),
      arbFiles: arbFiles.slice(0, 50),
      hasCodeGraph,
      openSpec,
      analyzing: analysis?.running ?? false,
      lastAnalyzedAt: analysis?.at ?? null,
      lastError: lastError ?? analysis?.error ?? null,
      formatOnSave,
      navDisplayMode
    }
  }

  async function updateStatusBar(): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const device = devices.find((d) => d.id === selectedDeviceId)
    const managed = ide.selected(project.workspaceId)
    const text = managed
      ? 'Flutter: ' + managed.state + ' · ' + (managed.deviceId || managed.profile.device)
      : project.running
        ? `Flutter: Running${device ? ` (${device.name})` : ''}`
        : device
          ? `Flutter: ${device.name}`
          : 'Flutter'
    const tooltip = managed
      ? 'Flutter IDE · ' + managed.state
      : project.running
        ? 'Flutter app is running — click to run or use Hot Reload (Mod+Alt+R)'
        : project.isFlutterProject
          ? `Flutter project (${project.packageName ?? project.workspaceName ?? 'workspace'})`
          : 'Flutter'
    try {
      await orca.host.call('statusBar.update', {
        id: 'flutter-status',
        text,
        icon: managed || project.running ? 'zap' : 'play',
        tone:
          managed?.state === 'running' || project.running
            ? 'success'
            : project.isFlutterProject
              ? 'accent'
              : 'neutral',
        tooltip,
        visible: true
      })
    } catch {
      // Status bar updates are desktop-only; ignore when unavailable.
    }
  }

  function broadcast(): void {
    orca.panels.post('flutter.stateChanged', snapshot())
    void updateStatusBar()
  }

  async function syncProjectContext(forceReindex = false): Promise<ProjectInfo> {
    const settings = await readSettings(orca)
    formatOnSave = settings.formatOnSave
    navDisplayMode = settings.navDisplayMode

    const storedDevice = await orca.storage.get(STORAGE_SELECTED_DEVICE)
    if (typeof storedDevice === 'string' && storedDevice.length > 0) {
      selectedDeviceId = storedDevice
    }

    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx || !ctx.workspaceId) {
      project = {
        workspaceId: null,
        workspaceName: null,
        workspacePath: null,
        isFlutterProject: false,
        packageName: null,
        activeTerminalId: null,
        running: false
      }
      symbols = []
      dependencies = []
      arbFiles = []
      hasCodeGraph = false
      openSpec = { present: false, changes: [], specs: [], archivedCount: 0 }
      return project
    }

    let workspacePath: string | null = null
    try {
      const listed = await orca.host.call('workspace.list')
      const match = listed.workspaces.find((w) => w.id === ctx.workspaceId)
      workspacePath = match?.path ?? null
    } catch {
      workspacePath = null
    }

    const cached = workspacePath ? getCachedWorkspaceIndex(workspacePath, forceReindex) : null

    const runTerminals = await readRunTerminals(orca)
    const savedTerminalId = runTerminals[ctx.workspaceId] ?? null
    const terminalStillOpen =
      savedTerminalId !== null && ctx.terminals.some((t) => t.id === savedTerminalId)

    if (savedTerminalId && !terminalStillOpen) {
      delete runTerminals[ctx.workspaceId]
      await writeRunTerminals(orca, runTerminals)
    }

    project = {
      workspaceId: ctx.workspaceId,
      workspaceName: ctx.displayName,
      workspacePath,
      isFlutterProject: cached?.isFlutterProject ?? false,
      packageName: cached?.packageName ?? null,
      activeTerminalId: terminalStillOpen ? savedTerminalId : null,
      running: terminalStillOpen
    }

    if (cached) {
      symbols = cached.symbols
      dependencies = cached.dependencies
      arbFiles = cached.arbFiles
      hasCodeGraph = cached.hasCodeGraph
      openSpec = cached.openSpec
    } else {
      symbols = []
      dependencies = []
      arbFiles = []
      hasCodeGraph = false
      openSpec = { present: false, changes: [], specs: [], archivedCount: 0 }
    }

    lastContextSyncAt = Date.now()
    return project
  }

  async function refreshDevices(): Promise<{
    devices: FlutterDevice[]
    selectedDeviceId: string | null
    error: string | null
  }> {
    const settings = await readSettings(orca)
    try {
      const result = await activeCliRunner.run(settings.flutterPath, ['devices', '--machine'], {
        cwd: project.workspacePath ?? undefined,
        timeoutMs: 15000
      })
      if (result.timedOut) {
        lastError = 'Timed out listing Flutter devices.'
        broadcast()
        return { devices, selectedDeviceId, error: lastError }
      }
      if (result.code !== 0 && !result.stdout.includes('[')) {
        lastError = result.stderr.trim() || `flutter devices exited with code ${result.code}`
        broadcast()
        return { devices, selectedDeviceId, error: lastError }
      }
      devices = parseFlutterDevices(result.stdout)
      lastError = null
      if (devices.length > 0 && !devices.some((d) => d.id === selectedDeviceId)) {
        selectedDeviceId = devices[0].id
        await orca.storage.set(STORAGE_SELECTED_DEVICE, selectedDeviceId)
      }
      broadcast()
      return { devices: [...devices], selectedDeviceId, error: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      lastError = `Could not run "${settings.flutterPath} devices": ${message}`
      orca.log(lastError)
      broadcast()
      return { devices: [...devices], selectedDeviceId, error: lastError }
    }
  }

  async function runApp(overrideDeviceId?: string): Promise<{
    terminalId: string
    command: string
  }> {
    await syncProjectContext()
    if (!project.workspaceId) {
      throw new Error('No active workspace. Open a Flutter workspace first.')
    }
    const settings = await readSettings(orca)
    const targetDevice = overrideDeviceId ?? selectedDeviceId
    const command = buildFlutterRunCommand(
      settings.flutterPath,
      targetDevice,
      settings.extraRunArgs
    )

    const created = await orca.host.call('terminal.create', {
      workspaceId: project.workspaceId,
      title: targetDevice ? `Flutter (${targetDevice})` : 'Flutter Run',
      command
    })

    const runTerminals = await readRunTerminals(orca)
    runTerminals[project.workspaceId] = created.terminalId
    await writeRunTerminals(orca, runTerminals)

    project = {
      ...project,
      activeTerminalId: created.terminalId,
      running: true
    }
    lastError = null
    broadcast()
    return { terminalId: created.terminalId, command }
  }

  async function sendRunKey(key: 'r' | 'R' | 'q', label: string): Promise<{ ok: boolean }> {
    await syncProjectContext()
    const managed=ide.selected(project.workspaceId)
    if(managed){if(key==='q')await managed.stop();else await managed.reload(key==='R');return {ok:true}}
    if (!project.activeTerminalId) {
      await orca.host.call('notifications.show', {
        title: 'Flutter',
        body: `No running Flutter session for ${label}. Start the app first.`
      })
      return { ok: false }
    }

    await orca.host.call('terminal.sendText', {
      terminalId: project.activeTerminalId,
      text: key,
      enter: false
    })

    if (key === 'q' && project.workspaceId) {
      const runTerminals = await readRunTerminals(orca)
      delete runTerminals[project.workspaceId]
      await writeRunTerminals(orca, runTerminals)
      project = {
        ...project,
        activeTerminalId: null,
        running: false
      }
      broadcast()
    }
    return { ok: true }
  }

  async function runSimpleTerminalCommand(
    title: string,
    subcommand: string,
    tool: 'flutter' | 'dart' = 'flutter'
  ): Promise<{ terminalId: string }> {
    await syncProjectContext()
    if (!project.workspaceId) {
      throw new Error('No active workspace.')
    }
    const settings = await readSettings(orca)
    const executable = tool === 'dart' ? settings.dartPath : settings.flutterPath
    const command = `${shellQuoteIfNeeded(executable)} ${subcommand}`
    const created = await orca.host.call('terminal.create', {
      workspaceId: project.workspaceId,
      title,
      command
    })
    return { terminalId: created.terminalId }
  }

  async function runAnalyze(): Promise<{
    issues: AnalyzeIssue[]
    analyzedAt: number
    error: string | null
  }> {
    await syncProjectContext()
    const { workspaceId, workspacePath } = project
    if (!workspaceId || !workspacePath)
      return {
        issues: [],
        analyzedAt: Date.now(),
        error: 'No local workspace path available for analysis.'
      }
    const record = {
      issues: analyses.get(workspaceId)?.issues ?? [],
      running: true,
      at: null as number | null,
      error: null as string | null
    }
    analyses.set(workspaceId, record)
    lastError = null
    broadcast()
    try {
      const settings = await readSettings(orca)
      const result = await activeCliRunner.run(settings.dartPath, ['analyze', '--format=machine'], {
        cwd: workspacePath,
        timeoutMs: 60000
      })
      if (result.timedOut) record.error = 'Analysis timed out after 60s.'
      else record.issues = parseAnalyzeOutput(result.stdout + '\n' + result.stderr, workspacePath)
    } catch (e) {
      record.error = 'Could not run Dart analysis: ' + String(e)
    }
    record.running = false
    record.at = Date.now()
    if (project.workspaceId === workspaceId) broadcast()
    return { issues: [...record.issues], analyzedAt: record.at, error: record.error }
  }

  // Hook: Format `.dart` files on explicit save with `dart format`
  orca.hooks.on('editor.save.before', async (event, next) => {
    const isDart =
      event.languageId?.toLowerCase() === 'dart' || event.path.toLowerCase().endsWith('.dart')
    if (!isDart) return

    invalidateWorkspaceCache(project.workspacePath)

    const settings = await readSettings(orca)
    let finalText = event.text
    if (!settings.formatOnSave) { ide.afterSave(event.workspaceId,event.path,finalText); return }

    try {
      const result = await activeCliRunner.run(
        settings.dartPath,
        [
          'format',
          '--output=show',
          '--summary=none',
          '--line-length',
          String(settings.formatLineLength)
        ],
        {
          stdin: event.text,
          timeoutMs: 1500
        }
      )
      if (!result.timedOut && result.code === 0 && result.stdout && result.stdout !== event.text) {
        finalText = result.stdout
        return next({ ...event, text: result.stdout })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      orca.log(`dart format skipped: ${message}`)
    } finally { ide.afterSave(event.workspaceId,event.path,finalText) }
  })

  // Events & settings sync
  orca.events.on('workspace.changed', async () => {
    await syncProjectContext()
    broadcast()
  })

  orca.settings.onDidChange(async () => {
    const settings = await readSettings(orca)
    formatOnSave = settings.formatOnSave
    navDisplayMode = settings.navDisplayMode
    broadcast()
  })

  // Panel request handlers
  orca.panels.handle('flutter.state', async () => {
    await syncProjectContext()
    void updateStatusBar()
    return snapshot()
  })

  orca.panels.handle('flutter.refreshDevices', async () => {
    await syncProjectContext()
    return refreshDevices()
  })

  orca.panels.handle('flutter.selectDevice', async ({ deviceId }) => {
    selectedDeviceId = deviceId
    await orca.storage.set(STORAGE_SELECTED_DEVICE, deviceId)
    broadcast()
    return { selectedDeviceId: deviceId }
  })

  orca.panels.handle('flutter.startManaged', async () => {
    await syncProjectContext()
    if (!project.workspaceId || !project.workspacePath)
      throw Error('Open a local Flutter workspace')
    return ide.startDefault(project.workspaceId, project.workspacePath, selectedDeviceId)
  })
  orca.panels.handle('flutter.run', async (input) => runApp(input?.deviceId))
  orca.panels.handle('flutter.hotReload', async () => sendRunKey('r', 'Hot Reload'))
  orca.panels.handle('flutter.hotRestart', async () => sendRunKey('R', 'Hot Restart'))
  orca.panels.handle('flutter.stop', async () => sendRunKey('q', 'Stop'))
  orca.panels.handle('flutter.pubGet', async () =>
    runSimpleTerminalCommand('Flutter Pub Get', 'pub get')
  )
  orca.panels.handle('flutter.pubUpgrade', async () =>
    runSimpleTerminalCommand('Flutter Pub Upgrade', 'pub upgrade')
  )
  orca.panels.handle('flutter.pubAdd', async ({ packageName, dev }) => {
    const trimmed = packageName.trim()
    if (!/^[a-zA-Z0-9_.-]+(?::[^\s]+)?$/.test(trimmed)) {
      throw new Error(`Invalid package name: "${packageName}"`)
    }
    const args = dev ? `pub add --dev ${shellQuoteIfNeeded(trimmed)}` : `pub add ${shellQuoteIfNeeded(trimmed)}`
    return runSimpleTerminalCommand(`Flutter Pub Add (${trimmed})`, args)
  })
  orca.panels.handle('flutter.pubRemove', async ({ packageName }) => {
    const trimmed = packageName.trim()
    if (!/^[a-zA-Z0-9_.-]+$/.test(trimmed)) {
      throw new Error(`Invalid package name: "${packageName}"`)
    }
    return runSimpleTerminalCommand(
      `Flutter Pub Remove (${trimmed})`,
      `pub remove ${shellQuoteIfNeeded(trimmed)}`
    )
  })
  orca.panels.handle('flutter.genL10n', async () =>
    runSimpleTerminalCommand('Flutter Gen l10n', 'gen-l10n')
  )
  orca.panels.handle('flutter.test', async () =>
    runSimpleTerminalCommand('Flutter Test', 'test')
  )
  orca.panels.handle('flutter.clean', async () =>
    runSimpleTerminalCommand('Flutter Clean', 'clean')
  )
  orca.panels.handle('flutter.doctor', async () =>
    runSimpleTerminalCommand('Flutter Doctor', 'doctor')
  )
  orca.panels.handle('flutter.dartFix', async () =>
    runSimpleTerminalCommand('Dart Fix', 'fix --apply', 'dart')
  )
  orca.panels.handle('flutter.buildRunner', async () =>
    runSimpleTerminalCommand(
      'Flutter build_runner',
      'run build_runner build --delete-conflicting-outputs',
      'dart'
    )
  )
  orca.panels.handle('flutter.analyze', async () => runAnalyze())
  orca.panels.handle('flutter.refreshSymbols', async () => {
    await syncProjectContext(true)
    broadcast()
    return { symbolCount: symbols.length, dependencies: dependencies.slice(0, 150) }
  })

  orca.panels.handle('flutter.searchSymbols', async (input) => {
    const query = (input?.query ?? '').trim().toLowerCase()
    const limit = Math.max(1, Math.min(300, input?.limit ?? 200))
    const matched = query
      ? symbols.filter(
          (s) =>
            s.name.toLowerCase().includes(query) ||
            s.file.toLowerCase().includes(query) ||
            s.detail.toLowerCase().includes(query)
        )
      : symbols
    return {
      symbols: matched.slice(0, limit),
      total: matched.length
    }
  })

  orca.panels.handle(
    'flutter.openFile',
    async ({ path, line, column, workspaceId, workspacePath }) => {
      if ((line || path.toLowerCase().endsWith('.dart')) && workspaceId && workspacePath) {
        await ide.reveal(workspaceId, workspacePath, path, (line ?? 1) - 1, (column ?? 1) - 1)
        return { opened: true }
      }
      await syncProjectContext()
      if (!project.workspaceId) return { opened: false }
      if ((line || path.toLowerCase().endsWith('.dart')) && project.workspacePath) {
        await ide.reveal(
          project.workspaceId,
          project.workspacePath,
          path,
          (line ?? 1) - 1,
          (column ?? 1) - 1
        )
        return { opened: true }
      }
      const result = await orca.host.call('editor.open', {
        workspaceId: project.workspaceId,
        path
      })
      return { opened: result.opened }
    }
  )

  orca.panels.handle('flutter.resolveDefinition', async (input) => {
    if (Date.now() - lastContextSyncAt > 5000 || !project.workspacePath) {
      await syncProjectContext()
    }

    let targetWorkspacePath = project.workspacePath
    let targetWorkspaceId = project.workspaceId
    const primaryCache = project.workspacePath ? getCachedWorkspaceIndex(project.workspacePath) : null
    let result =
      project.workspaceId && project.workspacePath && primaryCache
        ? resolveDartDefinition({
            workspacePath: project.workspacePath,
            packageName: primaryCache.packageName,
            sourceText: input.sourceText,
            importUri: input.importUri,
            symbol: input.symbol,
            prefix: input.prefix,
            workspaceSymbols: primaryCache.symbols,
            workspacePackages: primaryCache.packages
          })
        : {
            found: false,
            path: null,
            line: null,
            reason: 'No active workspace.',
            externalPackage: null
          }

    // If not found in the focused workspace, check other local workspaces using cached index.
    if (!result.found) {
      try {
        const listed = await orca.host.call('workspace.list')
        for (const ws of listed.workspaces) {
          if (!ws.path || ws.id === project.workspaceId) continue
          if (ws.hostId && ws.hostId !== 'local') continue
          const wsCache = getCachedWorkspaceIndex(ws.path)
          const candidate = resolveDartDefinition({
            workspacePath: ws.path,
            packageName: wsCache.packageName,
            sourceText: input.sourceText,
            importUri: input.importUri,
            symbol: input.symbol,
            prefix: input.prefix,
            workspaceSymbols: wsCache.symbols,
            workspacePackages: wsCache.packages
          })
          if (candidate.found && candidate.path) {
            result = candidate
            targetWorkspacePath = ws.path
            targetWorkspaceId = ws.id
            break
          }
        }
      } catch {
        // Keep primary workspace result
      }
    }

    orca.log(
      `resolveDefinition(${input.importUri ?? input.symbol ?? ''}) -> found=${result.found} path=${result.path ?? 'null'} ws=${targetWorkspaceId ?? 'null'} (${result.reason})`
    )

    if (result.found && result.path && targetWorkspaceId && input.open !== false) {
      if(targetWorkspacePath) await ide.reveal(targetWorkspaceId,targetWorkspacePath,result.path,(result.line??1)-1,0)
    }
    return result
  })

  orca.panels.handle('flutter.complete', async (input) => {
    if (Date.now() - lastContextSyncAt > 5000 || !project.workspacePath) {
      await syncProjectContext()
    }

    const primaryCache = project.workspacePath ? getCachedWorkspaceIndex(project.workspacePath) : null
    let wsPath = project.workspacePath
    let pkgName = primaryCache?.packageName ?? project.packageName
    let wsSymbols = primaryCache?.symbols ?? symbols
    let wsPackages = primaryCache?.packages ?? {}

    // If the file imports a package not in the focused workspace, match against cached local workspaces.
    const importedPkgs = new Set<string>()
    for (const d of parseDartDirectives(input.sourceText)) {
      if (d.uri.startsWith('package:')) {
        const pkg = d.uri.slice('package:'.length).split('/')[0]
        if (pkg && pkg !== 'flutter' && pkg !== 'flutter_test') importedPkgs.add(pkg)
      }
    }

    const focusedMatches = [...importedPkgs].some((pkg) => pkg in wsPackages)
    if (!focusedMatches && importedPkgs.size > 0) {
      try {
        const listed = await orca.host.call('workspace.list')
        for (const ws of listed.workspaces) {
          if (!ws.path || ws.id === project.workspaceId) continue
          if (ws.hostId && ws.hostId !== 'local') continue
          const wsCache = getCachedWorkspaceIndex(ws.path)
          if ([...importedPkgs].some((pkg) => pkg in wsCache.packages)) {
            wsPath = ws.path
            pkgName = wsCache.packageName
            wsSymbols = wsCache.symbols
            wsPackages = wsCache.packages
            break
          }
        }
      } catch {
        // Keep focused workspace
      }
    }

    const items = completeDartCode({
      sourceText: input.sourceText,
      offset: input.offset,
      workspacePath: wsPath,
      packageName: pkgName,
      workspaceSymbols: wsSymbols,
      workspacePackages: wsPackages
    })
    return { items }
  })

  orca.panels.handle('flutter.codegraphQuery', async ({ mode, query }) => {
    await syncProjectContext()
    if (!project.workspacePath) {
      return {
        ok: false,
        mode,
        query: query ?? '',
        output: '',
        files: [],
        error: 'No active workspace.'
      }
    }
    const trimmed = (query ?? '').trim()
    if (mode !== 'status' && !trimmed) {
      return {
        ok: false,
        mode,
        query: '',
        output: '',
        files: [],
        error: 'Enter a symbol name or query first.'
      }
    }
    const bin = resolveCodeGraphBinary()
    const args = mode === 'status' ? ['status'] : [mode, trimmed]
    try {
      const result = await activeCliRunner.run(bin, args, {
        cwd: project.workspacePath,
        timeoutMs: 20000
      })
      const raw = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`.trim()
      // Strip ANSI escape codes and cap output size for panel display
      const cleaned = raw.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 12000)
      const files = extractWorkspaceFilesFromOutput(cleaned, project.workspacePath)
      return {
        ok: result.code === 0 && !result.timedOut,
        mode,
        query: trimmed,
        output: cleaned || '(no output)',
        files,
        error: result.timedOut
          ? 'CodeGraph command timed out.'
          : result.code !== 0
            ? `codegraph exited with code ${result.code}`
            : null
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        mode,
        query: trimmed,
        output: '',
        files: [],
        error: `Could not run codegraph: ${msg}`
      }
    }
  })

  orca.panels.handle('flutter.codegraphSync', async () => {
    await syncProjectContext()
    if (!project.workspacePath) {
      return { ok: false, output: '', error: 'No active workspace.' }
    }
    const bin = resolveCodeGraphBinary()
    try {
      const result = await activeCliRunner.run(bin, ['sync'], {
        cwd: project.workspacePath,
        timeoutMs: 30000
      })
      const cleaned = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`
        .replace(/\x1b\[[0-9;]*m/g, '')
        .trim()
        .slice(0, 4000)
      return {
        ok: result.code === 0 && !result.timedOut,
        output: cleaned || 'CodeGraph synced.',
        error: result.timedOut
          ? 'codegraph sync timed out.'
          : result.code !== 0
            ? `codegraph sync exited with code ${result.code}`
            : null
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: '', error: `Could not run codegraph sync: ${msg}` }
    }
  })

  orca.panels.handle('flutter.focusTerminal', async () => {
    await syncProjectContext()
    if (!project.activeTerminalId) return { focused: false }
    const result = await orca.host.call('terminal.focus', {
      terminalId: project.activeTerminalId
    })
    return { focused: result.focused }
  })

  orca.panels.handle('flutter.setFormatOnSave', async ({ enabled }) => {
    await orca.settings.set('formatOnSave', enabled)
    formatOnSave = enabled
    broadcast()
    return { formatOnSave: enabled }
  })

  // Command palette commands
  orca.commands.register('flutter.run', async () => {
    const res = await runApp()
    return `Started ${res.command}`
  })
  orca.commands.register('flutter.hotReload', async () => {
    const res = await sendRunKey('r', 'Hot Reload')
    return res.ok ? 'Sent Hot Reload (r)' : 'No running Flutter session'
  })
  orca.commands.register('flutter.hotRestart', async () => {
    const res = await sendRunKey('R', 'Hot Restart')
    return res.ok ? 'Sent Hot Restart (R)' : 'No running Flutter session'
  })
  orca.commands.register('flutter.stop', async () => {
    const res = await sendRunKey('q', 'Stop')
    return res.ok ? 'Stopped Flutter session' : 'No running Flutter session'
  })
  const debugResults: Record<string, string> = {
    starting: 'Starting the app; the debugger attaches when it is ready',
    startingWithoutDebugger: 'The saved configuration is not in debug mode; starting without the debugger',
    attaching: 'Attaching the debugger',
    running: 'The debugger is already attached',
    notDebugMode: 'Only an app in debug mode can be debugged',
    noSession: 'No app is running',
    notPaused: 'The app is not paused',
    notRunning: 'No running app has a debugger attached'
  }
  for (const [command, op] of [
    ['flutter.debugStart', 'start'],
    ['flutter.debugPause', 'pause'],
    ['flutter.debugStepOver', 'next'],
    ['flutter.debugStepInto', 'stepIn'],
    ['flutter.debugStepOut', 'stepOut']
  ])
    orca.commands.register(command, async () => {
      await syncProjectContext()
      if (!project.workspaceId || !project.workspacePath) return 'Open a local Flutter workspace'
      return debugResults[await ide.debug(project.workspaceId, project.workspacePath, op)]
    })
  orca.commands.register('flutter.pubGet', async () => {
    await runSimpleTerminalCommand('Flutter Pub Get', 'pub get')
    return 'Running flutter pub get'
  })
  orca.commands.register('flutter.pubUpgrade', async () => {
    await runSimpleTerminalCommand('Flutter Pub Upgrade', 'pub upgrade')
    return 'Running flutter pub upgrade'
  })
  orca.commands.register('flutter.dartFix', async () => {
    await runSimpleTerminalCommand('Dart Fix', 'fix --apply', 'dart')
    return 'Running dart fix --apply'
  })
  orca.commands.register('flutter.buildRunner', async () => {
    await runSimpleTerminalCommand(
      'Flutter build_runner',
      'run build_runner build --delete-conflicting-outputs',
      'dart'
    )
    return 'Running dart run build_runner build --delete-conflicting-outputs'
  })
  orca.commands.register('flutter.clean', async () => {
    await runSimpleTerminalCommand('Flutter Clean', 'clean')
    return 'Running flutter clean'
  })
  orca.commands.register('flutter.doctor', async () => {
    await runSimpleTerminalCommand('Flutter Doctor', 'doctor')
    return 'Running flutter doctor'
  })
  orca.commands.register('flutter.analyze', async () => {
    const res = await runAnalyze()
    if (res.error) return res.error
    return `Analysis complete: ${res.issues.length} issue(s)`
  })
  orca.commands.register('flutter.test', async () => {
    await runSimpleTerminalCommand('Flutter Test', 'test')
    return 'Running flutter test'
  })
  orca.commands.register('flutter.refreshDevices', async () => {
    const res = await refreshDevices()
    if (res.error) return res.error
    return `Found ${res.devices.length} Flutter device(s)`
  })

  // Initialize context & status bar when worker activates
  void syncProjectContext().then(() => updateStatusBar())
}

export function deactivate() {
  ideService?.dispose()
  stopReviews()
}
