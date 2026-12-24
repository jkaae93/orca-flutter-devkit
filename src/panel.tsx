import { browserIconPath } from './browser-icons'
import { debug, setupTools, toolMode, toolPicker, toolsContent, toolsWorkspace } from './panel-tools'
import { lookForVscode, setupVscode, vscodeContent } from './panel-vscode'
import { progressContent, refreshAgents, setupAgents } from './panel-agents'
import { refreshWork, setupWork, workContent } from './panel-work'
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Code,
  EmptyState,
  env,
  Heading,
  IconButton,
  Image,
  type OrcaNode,
  Input,
  List,
  ListItem,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  settings,
  shell,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Tree,
  type IconName,
  type PanelContext,
  type TreeItem
} from 'orca'
import { getMessages, resolveUiLocale, type UiLanguagePref } from './i18n'
import type {
  AnalyzeIssue,
  CodeGraphMode,
  CodeGraphQueryResult,
  DartSymbol,
  FlutterState
} from './protocol'

const INITIAL_STATE: FlutterState = {
  project: {
    workspaceId: null,
    workspaceName: null,
    workspacePath: null,
    isFlutterProject: false,
    packageName: null,
    activeTerminalId: null,
    running: false
  },
  devices: [],
  selectedDeviceId: null,
  issues: [],
  symbolCount: 0,
  dependencies: [],
  arbFiles: [],
  hasCodeGraph: false,
  openSpec: { present: false, changes: [], specs: [], archivedCount: 0 },
  analyzing: false,
  lastAnalyzedAt: null,
  lastError: null,
  formatOnSave: true,
  navDisplayMode: 'icon-only'
}

const stateAtom = atom<FlutterState>('flutter.state', INITIAL_STATE)
const symbolsAtom = atom<DartSymbol[]>('flutter.symbols', [])
const loadingAtom = atom<boolean>('flutter.loading', true)
const busyActionAtom = atom<string | null>('flutter.busyAction', null)
const activeTabAtom = atom<string>('flutter.activeTab', 'run')
type DirectoryPage = {
  directory: string
  offset: number
  total: number
  entries: { name: string; folder: boolean }[]
}
type CachedDirectory = {
  entries: DirectoryPage['entries']
  total: number
  loading: boolean
  error: string
}
const directories = atom<Record<string, CachedDirectory>>(
  'flutter.files.cache',
  {}
)
const expandedFolders = atom<string[]>('flutter.files.expanded', [])
const selectedFile = atom('flutter.files.selected', '')
let browserGeneration = 0
const dirtyFolders = new Set<string>()
function flushChanges() {
  if (read(activeTabAtom) !== 'files' || read(directories)['dir:']?.loading) return
  for (const path of dirtyFolders) {
    const cached = read(directories)['dir:' + path]
    if (cached?.loading) continue
    dirtyFolders.delete(path)
    if (cached || read(expandedFolders).includes('dir:' + path)) void browse(path, false, true)
  }
}
async function browse(path = '', more = false, refresh = false) {
  const { workspaceId, workspacePath: root } = read(stateAtom).project
  if (!workspaceId || !root) return
  const key = 'dir:' + path,
    old = read(directories)[key]
  if (
    old?.loading ||
    (!refresh && old && !old.error && (!more || old.entries.length >= old.total))
  ) {
    return
  }
  const generation = browserGeneration
  const prior = old ?? { entries: [], total: 0, loading: false, error: '' }
  const update = (value: CachedDirectory) => {
    if (generation === browserGeneration && (read(directories)[key] || !old))
      set(directories, { ...read(directories), [key]: value })
  }
  update({ ...prior, loading: true, error: '' })
  try {
    if (!path && !old && !refresh) {
      const pages = await plugin.request('ide.request', { workspaceId, root, action: 'directoryTree' }) as DirectoryPage[]
      if (generation !== browserGeneration) return
      const next = { ...read(directories) }
      for (const page of pages) next['dir:' + page.directory] = { entries: page.entries, total: page.total, loading: false, error: '' }
      set(directories, next)
      return
    }
    const page = (await plugin.request('ide.request', {
      workspaceId,
      root,
      action: 'directory',
      directory: path,
      offset: refresh ? 0 : prior.entries.length,
      limit: refresh ? Math.max(100, prior.entries.length) : 100
    })) as DirectoryPage
    update({
      entries: [...prior.entries.slice(0, page.offset), ...page.entries],
      total: page.total,
      loading: false,
      error: ''
    })
  } catch (e) {
    update({ ...prior, loading: false, error: String(e) })
  } finally {
    if (generation === browserGeneration) flushChanges()
  }
}
function toggleDirectory(key: string, expanded: boolean) {
  const folders = new Set(read(expandedFolders))
  if (expanded) {
    folders.add(key)
  } else folders.delete(key)
  set(expandedFolders, [...folders])
  if (expanded) void browse(key.slice(4))
}
function refreshBrowser() {
  browserGeneration++
  dirtyFolders.clear()
  set(directories, {})
  const generation = browserGeneration
  void browse().then(() => {
    if (generation === browserGeneration) for (const key of read(expandedFolders)) void browse(key.slice(4))
  })
}
function acceptState(next: FlutterState) {
  const previous = read(stateAtom).project
  const changed =
    previous.workspaceId !== next.project.workspaceId ||
    previous.workspacePath !== next.project.workspacePath
  toolsWorkspace(next)
  set(stateAtom, next)
  void lookForVscode()
  if (changed) {
    browserGeneration++
    dirtyFolders.clear()
    set(directories, {})
    set(expandedFolders, [])
    set(selectedFile, '')
    if (read(activeTabAtom) === 'files') void browse()
  }
}
const severityFilterAtom = atom<string>('flutter.severityFilter', 'all')
const symbolQueryAtom = atom<string>('flutter.symbolQuery', '')
const pubAddQueryAtom = atom<string>('flutter.pubAddQuery', '')
const treeExpandedAtom = atom<string[]>('flutter.treeExpanded', [])
const treeSelectedAtom = atom<string>('flutter.treeSelected', '')
const specQueryAtom = atom<string>('flutter.specQuery', '')
const cgModeAtom = atom<CodeGraphMode>('flutter.cgMode', 'query')
const cgQueryAtom = atom<string>('flutter.cgQuery', '')
const cgResultAtom = atom<CodeGraphQueryResult | null>('flutter.cgResult', null)
const uiLanguageAtom = atom<UiLanguagePref>('flutter.uiLanguage', 'auto', { persist: 'storage' })
const pluginSettingsAtom = atom<Record<string, unknown>>('flutter.pluginSettings', {
  navDisplayMode: 'icon-only',
  showDotFolders: true,
  formatOnSave: true,
  formatLineLength: 80,
  flutterPath: 'flutter',
  dartPath: 'dart',
  extraRunArgs: ''
})

async function loadPluginSettings(): Promise<void> {
  try {
    const all = await settings.get()
    set(pluginSettingsAtom, {
      showDotFolders: all.showDotFolders !== false,
      navDisplayMode: all.navDisplayMode === 'icon-label' ? 'icon-label' : 'icon-only',
      formatOnSave: typeof all.formatOnSave === 'boolean' ? all.formatOnSave : true,
      formatLineLength: typeof all.formatLineLength === 'number' ? all.formatLineLength : 80,
      flutterPath: typeof all.flutterPath === 'string' ? all.flutterPath : 'flutter',
      dartPath: typeof all.dartPath === 'string' ? all.dartPath : 'dart',
      extraRunArgs: typeof all.extraRunArgs === 'string' ? all.extraRunArgs : ''
    })
  } catch {
    // Ignore settings read errors
  }
}

async function fetchSymbols(query: string, signal?: AbortSignal): Promise<void> {
  try {
    const res = await plugin.request('flutter.searchSymbols', { query, limit: 250 }, { signal })
    if (!signal?.aborted) {
      set(symbolsAtom, res.symbols)
    }
  } catch {
    // Ignore aborted or transient search errors
  }
}

async function loadState(signal?: AbortSignal): Promise<void> {
  try {
    const next = await plugin.request('flutter.state', undefined, { signal })
    acceptState(next)
    if (next.project.workspaceId) {
      await fetchSymbols(read(symbolQueryAtom), signal)
    } else {
      set(symbolsAtom, [])
    }
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    set(stateAtom, { ...read(stateAtom), lastError: message })
  } finally {
    if (!signal?.aborted) {
      set(loadingAtom, false)
    }
  }
}

export function setup(ctx: PanelContext): void {
  setupTools(ctx, () => {
    const tab = read(activeTabAtom)
    return tab === 'run' ? toolMode() : null
  })
  setupVscode()
  setupAgents(ctx, () => read(activeTabAtom) === 'agents')
  setupWork(ctx, () => read(activeTabAtom) === 'work')
  ctx.subscriptions.push(
    plugin.on('flutter.directoryChanged', ({ workspaceId, directory, child }) => {
      if (workspaceId !== read(stateAtom).project.workspaceId) return
      dirtyFolders.add(directory)
      if (child) {
        const next = { ...read(directories) }
        for (const key of Object.keys(next)) {
          if (key === 'dir:' + child || key.startsWith('dir:' + child + '/')) delete next[key]
        }
        set(directories, next)
      }
      flushChanges()
    }),
    plugin.on('flutter.stateChanged', (next) => {
      acceptState(next)
      set(loadingAtom, false)
    }),
    settings.onDidChange(({ key }) => {
      void loadPluginSettings()
      if (key === 'navDisplayMode') {
        void settings.get('navDisplayMode').then((val) => {
          const mode = val === 'icon-label' ? 'icon-label' : 'icon-only'
          set(stateAtom, { ...read(stateAtom), navDisplayMode: mode })
        })
      }
    }),
    on('workspace.changed', () => {
      void loadState(ctx.signal)
    })
  )
  void loadState(ctx.signal)
  void loadPluginSettings()
}

async function runAction(label: string, fn: () => Promise<unknown>): Promise<void> {
  if (read(busyActionAtom)) return
  set(busyActionAtom, label)
  try {
    await fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    set(stateAtom, { ...read(stateAtom), lastError: message })
  } finally {
    set(busyActionAtom, null)
  }
}

function issueIcon(severity: AnalyzeIssue['severity']): 'error' | 'warning' | 'info' {
  if (severity === 'error') return 'error'
  if (severity === 'warning') return 'warning'
  return 'info'
}

function symbolIcon(kind: DartSymbol['kind']): IconName {
  if (kind === 'class') return 'blocks'
  if (kind === 'mixin') return 'layers'
  if (kind === 'enum') return 'flag'
  if (kind === 'extension') return 'plug'
  return 'code'
}

interface DirNode {
  name: string
  path: string
  dirs: Map<string, DirNode>
  files: Map<string, DartSymbol[]>
}

function buildSymbolFileTree(symbols: readonly DartSymbol[]): {
  items: TreeItem[]
  allFolderKeys: string[]
  fileByKey: Map<string, string>
} {
  const root: DirNode = { name: '', path: '', dirs: new Map(), files: new Map() }
  const fileByKey = new Map<string, string>()

  for (const sym of symbols) {
    const normalized = sym.file.replace(/\\/g, '/')
    const parts = normalized.split('/').filter(Boolean)
    const fileName = parts.pop() ?? normalized
    let cursor = root
    let currentPath = ''
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part
      let child = cursor.dirs.get(part)
      if (!child) {
        child = { name: part, path: currentPath, dirs: new Map(), files: new Map() }
        cursor.dirs.set(part, child)
      }
      cursor = child
    }
    let list = cursor.files.get(fileName)
    if (!list) {
      list = []
      cursor.files.set(fileName, list)
    }
    list.push(sym)
  }

  const allFolderKeys: string[] = []

  function toTreeItems(node: DirNode): TreeItem[] {
    const out: TreeItem[] = []

    const sortedDirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))
    for (const dir of sortedDirs) {
      let current = dir
      let label = dir.name
      while (current.dirs.size === 1 && current.files.size === 0) {
        const onlyChild = [...current.dirs.values()][0]
        label = `${label}/${onlyChild.name}`
        current = onlyChild
      }
      const key = `dir:${current.path}`
      allFolderKeys.push(key)
      out.push({
        key,
        label,
        icon: 'folder',
        children: toTreeItems(current)
      })
    }

    const sortedFiles = [...node.files.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    for (const [fileName, fileSymbols] of sortedFiles) {
      const filePath = fileSymbols[0].file
      const fileKey = `file:${filePath}`
      fileByKey.set(fileKey, filePath)
      allFolderKeys.push(fileKey)

      const symbolNodes: TreeItem[] = [...fileSymbols]
        .sort((a, b) => a.line - b.line)
        .map((sym) => {
          const symKey = `sym:${sym.id}`
          fileByKey.set(symKey, sym.file)
          return {
            key: symKey,
            label: sym.name,
            description: sym.detail ? `${sym.detail} · :${sym.line}` : `${sym.kind} · :${sym.line}`,
            icon: symbolIcon(sym.kind)
          }
        })

      out.push({
        key: fileKey,
        label: fileName,
        description: `${symbolNodes.length}`,
        icon: 'file-text',
        children: symbolNodes
      })
    }

    return out
  }

  return { items: toTreeItems(root), allFolderKeys, fileByKey }
}

let lastTreeToggleKey = ''
let lastTreeToggleAt = 0

function fileIcon(name: string): IconName {
  const file = name.toLowerCase()
  if (file.endsWith('_test.dart')) return 'check'
  if (/^(pubspec\.(yaml|lock)|package(-lock)?\.json|podfile(\.lock)?|gemfile(\.lock)?)$/.test(file)) return 'package'
  if (/^(makefile|dockerfile|gradlew)(\.|$)|\.gradle(\.kts)?$/.test(file)) return 'hammer'
  if (/^\.(gitignore|gitattributes|gitmodules)$/.test(file)) return 'branch'
  if (/^\.env(?:\.|$)|\.(yaml|yml|jsonc?|toml|ini|plist|properties|xcconfig)$/.test(file)) return 'settings'
  if (/\.(arb|strings|xcstrings)$/.test(file)) return 'globe'
  if (/\.(dart|kt|kts|java|swift|m|mm|h|c|cpp|ts|tsx|js|jsx|py|rb)$/.test(file)) return 'code'
  if (/\.(sh|bash|zsh|ps1|bat|cmd)$/.test(file)) return 'terminal'
  if (/\.(png|jpe?g|gif|webp|svg|ico|avif)$/.test(file)) return 'layers'
  if (/\.(sqlite3?|db|sql)$/.test(file)) return 'database'
  if (/^(readme|license|changelog)(\.|$)|\.(md|rst|pdf)$/.test(file)) return 'book'
  if (/\.(txt|log|csv)$/.test(file)) return 'file-text'
  return 'file'
}

interface NavItem {
  id: string
  label: string
  tooltip: string
  icon: IconName
}

export default function FlutterPanel() {
  const state = read(stateAtom)
  const matchedSymbols = read(symbolsAtom)
  const loading = read(loadingAtom)
  const busy = read(busyActionAtom)
  const activeTab = read(activeTabAtom)
  const filter = read(severityFilterAtom)
  const symbolQuery = read(symbolQueryAtom)
  const pubAddQuery = read(pubAddQueryAtom)
  const expandedKeys = read(treeExpandedAtom)
  const selectedTreeKey = read(treeSelectedAtom)
  const specQuery = read(specQueryAtom)
  const cgMode = read(cgModeAtom)
  const cgQuery = read(cgQueryAtom)
  const cgResult = read(cgResultAtom)
  const pluginSettings = read(pluginSettingsAtom)
  const uiLangPref = read(uiLanguageAtom)

  const locale = resolveUiLocale(uiLangPref, env.locale || 'en')
  const t = getMessages(locale)

  const {
    project,
    devices,
    selectedDeviceId,
    issues,
    symbolCount,
    dependencies,
    arbFiles,
    hasCodeGraph,
    openSpec,
    analyzing,
    lastAnalyzedAt,
    lastError,
    navDisplayMode
  } = state

  const canReload = project.canReload ?? project.running
  const ko = locale === 'ko'
  const paused = project.debugState === 'paused'
  const managed = project.debugState !== undefined
  const debugButton = (op: string, label: string, key: string, tone?: 'accent') => (
    <Button
      size="sm"
      variant={tone ? 'solid' : 'outline'}
      tone={tone}
      disabled={busy !== null}
      tooltip={`${label} (${key})`}
      onPress={() => {
        void runAction(op, () => debug(op))
      }}
    >
      {label}
    </Button>
  )
  const sessionLabel =
    project.sessionState && project.sessionState !== 'running'
      ? locale === 'ko'
        ? (
            { starting: '시작 중', reloading: '리로드 중', stopping: '종료 중' } as Record<
              string,
              string
            >
          )[project.sessionState]
        : project.sessionState
      : t.statusRunning
  const coreNav: NavItem[] = [
    { id: 'run', label: t.navRun, tooltip: t.navRunTip, icon: 'play' },
    { id: 'work', label: ko ? '작업 현황' : 'Work', tooltip: ko ? '작업 현황과 필수 확인 항목' : 'Work status and required checks', icon: 'check' },
    { id: 'agents', label: ko ? '에이전트' : 'Agents', tooltip: ko ? '에이전트 진행 상황' : 'Agent progress', icon: 'agent' },
    { id:'files',label:locale==='ko'?'파일':'Files',tooltip:locale==='ko'?'파일 브라우저':'File browser',icon:'folder'},
    { id: 'symbols', label: t.navClasses, tooltip: `${t.navClasses} (${symbolCount})`, icon: 'blocks' },
    { id: 'analyze', label: t.navAnalyze, tooltip: `${t.navAnalyze} (${issues.length})`, icon: 'bug' },
    { id: 'deps', label: t.navDeps, tooltip: `${t.navDeps} (${dependencies.length})`, icon: 'package' },
    { id: 'l10n', label: t.navL10n, tooltip: `${t.navL10n} (${arbFiles.length})`, icon: 'globe' }
  ]

  const extraNav: NavItem[] = []
  if (openSpec.present) {
    extraNav.push({
      id: 'openspec',
      label: t.navSpecs,
      tooltip: `${t.navSpecs} (${openSpec.specs.length})`,
      icon: 'book'
    })
  }
  if (hasCodeGraph) {
    extraNav.push({
      id: 'codegraph',
      label: t.navGraph,
      tooltip: t.navGraph,
      icon: 'branch'
    })
  }

  const settingsNav: NavItem = {
    id: 'settings',
    label: t.navSettings,
    tooltip: t.navSettingsTip,
    icon: 'settings'
  }

  const allNavIds = new Set([...coreNav, ...extraNav, settingsNav].map((i) => i.id))
  const currentTab = allNavIds.has(activeTab) ? activeTab : 'run'

  const filteredSpecs = specQuery.trim()
    ? openSpec.specs.filter((s) => s.name.toLowerCase().includes(specQuery.trim().toLowerCase()))
    : openSpec.specs

  const symbolTree = buildSymbolFileTree(matchedSymbols)
  const effectiveExpanded = symbolQuery.trim()
    ? symbolTree.allFolderKeys
    : expandedKeys.length > 0
      ? expandedKeys
      : symbolTree.items.map((item) => item.key)

  const errorIssues = issues.filter((i) => i.severity === 'error')
  const warningIssues = issues.filter((i) => i.severity === 'warning')
  const infoIssues = issues.filter((i) => i.severity === 'info')
  const errorCount = errorIssues.length
  const warningCount = warningIssues.length
  const infoCount = infoIssues.length

  const selectedDevice = devices.find((d) => d.id === selectedDeviceId)
  const deviceOptions = devices.map((d) => ({
    value: d.id,
    label: `${d.name} (${d.targetPlatform})`
  }))

  const cache = read(directories),
    expanded = read(expandedFolders)
  function fileRows(path: string, depth = 0): OrcaNode[] {
    const dir = cache['dir:' + path]
    if (!dir) return []
    const rows: OrcaNode[] = []
    for (const entry of dir.entries) {
      const dotFolder = entry.folder && entry.name.startsWith('.')
      if (dotFolder && pluginSettings.showDotFolders === false) continue
      const child = path ? path + '/' + entry.name : entry.name
      const key = (entry.folder ? 'dir:' : 'file:') + child
      const open = entry.folder && expanded.includes(key)
      const logo = browserIconPath(entry.name, entry.folder)
      const icon = entry.folder
        ? (dotFolder ? 'more' : open ? 'collapse' : 'folder')
        : fileIcon(entry.name)
      const activate = () => {
        if (entry.folder) {
          toggleDirectory(key, !open)
          return
        }
        set(selectedFile, key)
        void runAction('openFile', () => plugin.request('ide.request', {
          action: 'reveal', workspaceId: project.workspaceId, root: project.workspacePath, file: child
        }))
      }
      rows.push(
        <Row key={key} align="center" gap="xs">
          {depth > 0 ? <Box width={depth * 12} shrink={false} /> : null}
          <Box width={28} height={28} align="center" justify="center" shrink={false}>
            {logo ? (
              <Box width={16} height={16} shrink={false}>
                <Image src={logo} size="full" fit="contain" alt="" />
              </Box>
            ) : (
              <IconButton icon={icon} size="sm" variant="ghost" label={child} onPress={activate} />
            )}
          </Box>
          {dotFolder ? (
            <List label={child}>
              <ListItem onPress={activate}><Text size="sm" muted>{entry.name}</Text></ListItem>
            </List>
          ) : (
            <Button size="sm" variant={read(selectedFile) === key ? 'outline' : 'ghost'} onPress={activate}>
              {entry.name}
            </Button>
          )}
        </Row>
      )
      if(open)rows.push(...fileRows(child,depth+1))
    }
    if(dir.error || dir.entries.length<dir.total && !dir.loading)
      rows.push(<Button key={'more:'+path} size="sm" onPress={()=>void browse(path,true)}>
        {dir.error ? (locale==='ko'?'다시 시도':'Retry')+' · '+dir.error : locale==='ko'?'더 보기':'Load more'}
      </Button>)
    if(!rows.length && (dir.loading || !dir.error))
      rows.push(<Text key={'status:'+path} muted>{dir.loading ? (locale==='ko'?'불러오는 중…':'Loading…') : dir.entries.length ? (locale==='ko'?'표시할 항목 없음':'No visible items') : (locale==='ko'?'빈 폴더':'Empty folder')}</Text>)
    return rows
  }
  function navigate(id: string) {
    set(activeTabAtom, id)
    if (id === 'files') { void browse(); flushChanges() }
    if (id === 'work') void refreshWork()
    if (id === 'agents') void refreshAgents()
  }
  const renderNavButton = (nav: NavItem) =>
    navDisplayMode === 'icon-only' ? (
      <IconButton
        key={nav.id}
        icon={nav.icon}
        label={nav.label}
        tooltip={nav.tooltip}
        variant={currentTab === nav.id ? 'solid' : 'ghost'}
        tone={currentTab === nav.id ? 'accent' : 'neutral'}
        size="sm"
        onPress={() => navigate(nav.id)}
      />
    ) : (
      <Button
        key={nav.id}
        icon={nav.icon}
        variant={currentTab === nav.id ? 'solid' : 'ghost'}
        tone={currentTab === nav.id ? 'accent' : 'neutral'}
        size="sm"
        tooltip={nav.tooltip}
        onPress={() => navigate(nav.id)}
      >
        {nav.label}
      </Button>
    )

  return (
    <Stack gap="sm">
      <Box
        direction="row"
        justify="between"
        align="center"
        gap="sm"
        padding="sm"
        border
      >
        <Stack gap="none">
          <Row gap="xs" align="center">
            <Heading level={2}>Flutter</Heading>
            {project.running ? (
              <Badge tone="success">{sessionLabel}</Badge>
            ) : project.isFlutterProject ? (
              <Badge tone="accent">{t.statusFlutter}</Badge>
            ) : (
              <Badge tone="neutral">{t.statusIdle}</Badge>
            )}
          </Row>
          <Text size="xs" muted truncate>
            {selectedDevice
              ? `${project.packageName ?? project.workspaceName ?? t.noWorkspace} · ${selectedDevice.name}`
              : (project.packageName ?? project.workspaceName ?? t.noWorkspace)}
          </Text>
        </Stack>

        {!project.running && project.isFlutterProject ? (
          <Row gap="xs" align="center">
            <IconButton
              icon="bug"
              label={ko ? '디버그 시작' : 'Start debugging'}
              tooltip={(ko ? '디버그 시작' : 'Start debugging') + ' (F5)'}
              variant="outline"
              tone="accent"
              size="sm"
              disabled={busy !== null}
              onPress={() => {
                void runAction('debugStart', () => debug('start'))
              }}
            />
          </Row>
        ) : null}
        {project.running ? (
          <Row gap="xs" align="center">
            {paused || project.debugState === 'running' ? (
              <IconButton
                icon={paused ? 'play' : 'pause'}
                label={paused ? (ko ? '계속 실행' : 'Continue') : ko ? '일시 정지' : 'Pause'}
                tooltip={paused ? (ko ? '계속 실행 (F5)' : 'Continue (F5)') : ko ? '일시 정지 (F6)' : 'Pause (F6)'}
                variant={paused ? 'solid' : 'outline'}
                tone={paused ? 'accent' : undefined}
                size="sm"
                disabled={busy !== null}
                onPress={() => {
                  void runAction('debugToggle', () => debug(paused ? 'continue' : 'pause'))
                }}
              />
            ) : null}
            <IconButton
              icon="zap"
              label={t.btnHotReload}
              tooltip={`${t.btnHotReload} (Mod+Alt+R)`}
              variant="outline"
              tone="accent"
              size="sm"
              disabled={!canReload || busy !== null}
              onPress={() => {
                void runAction('hotReload', () =>
                  plugin.request('flutter.hotReload')
                )
              }}
            />
            <IconButton
              icon="refresh"
              label={t.btnHotRestart}
              tooltip={`${t.btnHotRestart} (Mod+Shift+Alt+R)`}
              variant="outline"
              size="sm"
              disabled={!canReload || busy !== null}
              onPress={() => {
                void runAction('hotRestart', () =>
                  plugin.request('flutter.hotRestart')
                )
              }}
            />
            <IconButton
              icon="stop"
              label={ko ? '앱 중지' : 'Stop app'}
              tooltip={ko ? '앱 중지' : 'Stop app'}
              variant="outline"
              tone="danger"
              size="sm"
              disabled={busy !== null}
              onPress={() => {
                void runAction('stop', () => plugin.request('flutter.stop'))
              }}
            />
          </Row>
        ) : null}
      </Box>

      {loading ? (
        <Row gap="sm" align="center">
          <Spinner label={t.loadingWorkspace} />
          <Text size="sm" muted>
            {t.loadingWorkspace}
          </Text>
        </Row>
      ) : null}

      {lastError ? (
        <Callout tone="danger" title={t.flutterError} icon="error">
          <Text size="xs">{lastError}</Text>
        </Callout>
      ) : null}

      {!loading && !project.workspaceId ? (
        <EmptyState
          icon="folder"
          title={t.noWorkspaceTitle}
          description={t.noWorkspaceDesc}
        />
      ) : null}

      {project.workspaceId ? (
        <Box direction="row" gap="sm" align="stretch">
          <Box
            direction="column"
            gap="xs"
            shrink={false}
            padding="xs"
            align={navDisplayMode === 'icon-only' ? 'center' : 'stretch'}
            border
          >
            {coreNav.map(renderNavButton)}
            {extraNav.length > 0 ? <Separator /> : null}
            {extraNav.map(renderNavButton)}
            <Separator />
            {renderNavButton(settingsNav)}
          </Box>

          <Box direction="column" gap="sm" grow>
            {currentTab === 'files' ? (
              <Stack gap="xs">
                <Row align="center" justify="between">
                  <Text>{project.workspaceName}</Text>
                  <IconButton
                    icon="refresh"
                    label={locale === 'ko' ? '새로고침' : 'Refresh files'}
                    onPress={refreshBrowser}
                  />
                </Row>
                <Stack gap="none">{fileRows('')}</Stack>
              </Stack>
            ) : null}
            {currentTab === 'work' ? workContent(ko) : null}
            {currentTab === 'agents' ? progressContent(ko) : null}
            {currentTab === 'run' ? vscodeContent(ko, 'run', () => void loadPluginSettings()) : null}
            {currentTab === 'run'
              ? toolPicker(
                  locale === 'ko',
                  selectedDeviceId,
                  String(pluginSettings.extraRunArgs ?? '')
                )
              : null}
            {currentTab === 'run' && toolMode() !== 'run'
              ? toolsContent(ko, toolMode())
              : null}
            {currentTab === 'run' && toolMode() === 'run' ? (
              <Stack gap="sm">
                <Card title={t.runCardTitle} description={t.runCardDesc}>
                  <Stack gap="sm">
                    <Row gap="xs" align="end">
                      <Select
                        label={t.targetDevice}
                        placeholder={
                          devices.length ? t.selectDevice : t.noDevices
                        }
                        value={selectedDeviceId ?? ''}
                        options={deviceOptions}
                        disabled={devices.length === 0 || busy !== null}
                        onChange={(deviceId) => {
                          void runAction('selectDevice', () =>
                            plugin.request('flutter.selectDevice', { deviceId })
                          )
                        }}
                      />
                      <IconButton
                        icon="refresh"
                        label={t.refreshDevices}
                        tooltip={t.refreshDevices}
                        variant="outline"
                        disabled={busy !== null}
                        onPress={() => {
                          void runAction('refreshDevices', () =>
                            plugin.request('flutter.refreshDevices')
                          )
                        }}
                      />
                    </Row>

                    {managed && paused ? (
                      <Row gap="xs" wrap>
                        {debugButton('continue', ko ? '계속' : 'Continue', 'F5', 'accent')}
                        {debugButton('next', ko ? '다음 줄' : 'Step over', 'F10')}
                        {debugButton('stepIn', ko ? '안으로' : 'Step into', 'F11')}
                        {debugButton('stepOut', ko ? '밖으로' : 'Step out', 'Shift+F11')}
                      </Row>
                    ) : null}
                    <Row gap="xs" wrap>
                      {!project.running
                        ? debugButton('start', ko ? '디버그' : 'Debug', 'F5', 'accent')
                        : null}
                      {project.debugState === 'off' && canReload
                        ? debugButton('start', ko ? '디버거 연결' : 'Attach debugger', 'F5')
                        : null}
                      {project.debugState === 'running'
                        ? debugButton('pause', ko ? '일시 정지' : 'Pause', 'F6')
                        : null}
                      {!project.running ? (
                        <Button
                          icon="play"
                          size="sm"
                          variant="outline"
                          disabled={busy !== null}
                          onPress={() => {
                            void runAction('managedRun', () =>
                              plugin.request('flutter.startManaged')
                            )
                          }}
                        >
                          {locale === 'ko' ? '관리형 실행' : 'Managed run'}
                        </Button>
                      ) : null}
                      {!project.running ? (
                        <Button
                          icon="play"
                          variant="outline"
                          size="sm"
                          disabled={busy !== null}
                          onPress={() => {
                            void runAction('run', () =>
                              plugin.request('flutter.run')
                            )
                          }}
                        >
                          {t.btnRun}
                        </Button>
                      ) : (
                        <Button
                          icon="stop"
                          variant="solid"
                          tone="danger"
                          size="sm"
                          disabled={busy !== null}
                          onPress={() => {
                            void runAction('stop', () =>
                              plugin.request('flutter.stop')
                            )
                          }}
                        >
                          {t.btnStop}
                        </Button>
                      )}

                      <Button
                        icon="zap"
                        variant="outline"
                        size="sm"
                        disabled={!canReload || busy !== null}
                        tooltip={`${t.btnHotReload} (Mod+Alt+R)`}
                        onPress={() => {
                          void runAction('hotReload', () =>
                            plugin.request('flutter.hotReload')
                          )
                        }}
                      >
                        {t.btnHotReload}
                      </Button>

                      <Button
                        icon="refresh"
                        variant="outline"
                        size="sm"
                        disabled={!canReload || busy !== null}
                        tooltip={`${t.btnHotRestart} (Mod+Shift+Alt+R)`}
                        onPress={() => {
                          void runAction('hotRestart', () =>
                            plugin.request('flutter.hotRestart')
                          )
                        }}
                      >
                        {t.btnHotRestart}
                      </Button>

                      {project.running ? (
                        <IconButton
                          icon="terminal"
                          label={t.focusTerminal}
                          tooltip={t.focusTerminal}
                          variant="ghost"
                          size="sm"
                          onPress={() => {
                            void runAction('focusTerminal', () =>
                              plugin.request('flutter.focusTerminal')
                            )
                          }}
                        />
                      ) : null}
                    </Row>
                  </Stack>
                </Card>

                <Card title={t.toolsCardTitle}>
                  <Stack gap="sm">
                    <Row gap="xs" wrap>
                      <Button
                        icon="package"
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        onPress={() => {
                          void runAction('pubGet', () =>
                            plugin.request('flutter.pubGet')
                          )
                        }}
                      >
                        {t.btnPubGet}
                      </Button>
                      <Button
                        icon="search"
                        variant="outline"
                        size="sm"
                        disabled={analyzing || busy !== null}
                        onPress={() => {
                          void runAction('analyze', () =>
                            plugin.request('flutter.analyze')
                          )
                        }}
                      >
                        {analyzing ? t.btnAnalyzing : t.btnAnalyze}
                      </Button>
                      <Button
                        icon="wrench"
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        tooltip="dart fix --apply"
                        onPress={() => {
                          void runAction('dartFix', () =>
                            plugin.request('flutter.dartFix')
                          )
                        }}
                      >
                        {t.btnDartFix}
                      </Button>
                      <Button
                        icon="hammer"
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        tooltip="dart run build_runner build --delete-conflicting-outputs"
                        onPress={() => {
                          void runAction('buildRunner', () =>
                            plugin.request('flutter.buildRunner')
                          )
                        }}
                      >
                        {t.btnBuildRunner}
                      </Button>
                      <Button
                        icon="check"
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        onPress={() => {
                          void runAction('test', () =>
                            plugin.request('flutter.test')
                          )
                        }}
                      >
                        {t.btnTest}
                      </Button>
                      <Button
                        icon="delete"
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onPress={() => {
                          void runAction('clean', () =>
                            plugin.request('flutter.clean')
                          )
                        }}
                      >
                        {t.btnClean}
                      </Button>
                      <Button
                        icon="activity"
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onPress={() => {
                          void runAction('doctor', () =>
                            plugin.request('flutter.doctor')
                          )
                        }}
                      >
                        {t.btnDoctor}
                      </Button>
                    </Row>

                    <Separator />

                    <Switch
                      label={t.formatOnSave}
                      checked={state.formatOnSave}
                      disabled={busy !== null}
                      onChange={(enabled) => {
                        void runAction('formatOnSave', () =>
                          plugin.request('flutter.setFormatOnSave', { enabled })
                        )
                      }}
                    />
                  </Stack>
                </Card>
              </Stack>
            ) : null}

            {currentTab === 'symbols' ? (
              <Stack gap="sm">
                <Row gap="xs" align="end">
                  <Input
                    label={t.searchSymbolLabel}
                    type="search"
                    placeholder={t.searchSymbolPlaceholder}
                    value={symbolQuery}
                    onChange={(value) => {
                      set(symbolQueryAtom, value)
                      void fetchSymbols(value)
                    }}
                  />
                  <IconButton
                    icon="expand"
                    label={t.expandAll}
                    tooltip={t.expandAll}
                    variant="ghost"
                    size="sm"
                    disabled={symbolTree.allFolderKeys.length === 0}
                    onPress={() =>
                      set(treeExpandedAtom, symbolTree.allFolderKeys)
                    }
                  />
                  <IconButton
                    icon="collapse"
                    label={t.collapseAll}
                    tooltip={t.collapseAll}
                    variant="ghost"
                    size="sm"
                    disabled={symbolTree.allFolderKeys.length === 0}
                    onPress={() => set(treeExpandedAtom, [])}
                  />
                  <IconButton
                    icon="refresh"
                    label={t.reindexSymbols}
                    tooltip={t.reindexSymbols}
                    variant="outline"
                    disabled={busy !== null}
                    onPress={() => {
                      void runAction('refreshSymbols', async () => {
                        await plugin.request('flutter.refreshSymbols')
                        await fetchSymbols(read(symbolQueryAtom))
                      })
                    }}
                  />
                </Row>

                {symbolTree.items.length > 0 ? (
                  <Tree
                    label={t.treeLabel}
                    items={symbolTree.items}
                    selected={selectedTreeKey}
                    expanded={effectiveExpanded}
                    onToggle={({ key, expanded }) => {
                      lastTreeToggleKey = key
                      lastTreeToggleAt = Date.now()
                      const current = new Set(effectiveExpanded)
                      if (expanded) {
                        current.add(key)
                      } else {
                        current.delete(key)
                      }
                      set(treeExpandedAtom, [...current])
                    }}
                    onSelect={({ key }) => {
                      if (key.startsWith('dir:') || key.startsWith('file:')) {
                        if (
                          key === lastTreeToggleKey &&
                          Date.now() - lastTreeToggleAt < 100
                        ) {
                          return
                        }
                        const current = new Set(effectiveExpanded)
                        if (current.has(key)) {
                          current.delete(key)
                        } else {
                          current.add(key)
                        }
                        set(treeExpandedAtom, [...current])
                        set(treeSelectedAtom, '')
                        return
                      }
                      set(treeSelectedAtom, key)
                      if (key.startsWith('sym:')) {
                        const filePath = symbolTree.fileByKey.get(key)
                        if (filePath) {
                          void plugin.request('flutter.openFile', {
                            path: filePath
                          })
                        }
                      }
                    }}
                    onAction={({ key }) => {
                      const filePath = symbolTree.fileByKey.get(key)
                      if (filePath) {
                        void plugin.request('flutter.openFile', {
                          path: filePath
                        })
                      }
                    }}
                  />
                ) : (
                  <EmptyState
                    icon="search"
                    title={
                      symbolCount === 0
                        ? t.noClassesTitle
                        : t.noMatchingClassesTitle
                    }
                    description={
                      symbolCount === 0
                        ? t.noClassesDesc
                        : t.noMatchingClassesDesc
                    }
                  />
                )}
              </Stack>
            ) : null}

            {currentTab === 'analyze' ? (
              <Stack gap="sm">
                <Row justify="between" align="center" gap="xs" wrap>
                  <Row gap="xs">
                    <Badge tone={errorCount > 0 ? 'danger' : 'neutral'}>
                      {`${errorCount} ${t.errShort}`}
                    </Badge>
                    <Badge tone={warningCount > 0 ? 'warning' : 'neutral'}>
                      {`${warningCount} ${t.warnShort}`}
                    </Badge>
                    <Badge tone="neutral">{`${infoCount} ${t.infoShort}`}</Badge>
                  </Row>
                  <Row gap="xs" align="center">
                    {lastAnalyzedAt ? (
                      <Text size="xs" muted>
                        <RelativeTime at={lastAnalyzedAt} />
                      </Text>
                    ) : null}
                    <IconButton
                      icon="refresh"
                      label={t.runAnalyzeTip}
                      tooltip={t.runAnalyzeTip}
                      variant="outline"
                      size="sm"
                      disabled={analyzing || busy !== null}
                      onPress={() => {
                        void runAction('analyze', () =>
                          plugin.request('flutter.analyze')
                        )
                      }}
                    />
                  </Row>
                </Row>

                {analyzing ? (
                  <Row gap="sm" align="center">
                    <Spinner label={t.runningAnalyze} />
                    <Text size="xs" muted>
                      {t.runningAnalyze}
                    </Text>
                  </Row>
                ) : null}

                {!analyzing && issues.length > 0 ? (
                  <Tabs
                    label={t.filterDiagnostics}
                    value={filter}
                    onChange={(next) => set(severityFilterAtom, next)}
                  >
                    <Tab value="all" label={`${t.tabAll} (${issues.length})`}>
                      <List label={t.tabAll}>
                        {issues.slice(0, 100).map((issue) => (
                          <ListItem
                            key={issue.id}
                            icon={issueIcon(issue.severity)}
                            title={issue.message}
                            description={`${issue.file}:${issue.line}:${issue.column} · ${issue.code}`}
                            onPress={() => {
                              void plugin.request('flutter.openFile', {
                                path: issue.file,
                                line: issue.line,
                                column: issue.column,
                                workspaceId: project.workspaceId,
                                workspacePath: project.workspacePath
                              })
                            }}
                          />
                        ))}
                      </List>
                    </Tab>
                    <Tab value="error" label={`${t.tabErrors} (${errorCount})`}>
                      <List label={t.tabErrors}>
                        {errorIssues.slice(0, 100).map((issue) => (
                          <ListItem
                            key={issue.id}
                            icon="error"
                            title={issue.message}
                            description={`${issue.file}:${issue.line}:${issue.column} · ${issue.code}`}
                            onPress={() => {
                              void plugin.request('flutter.openFile', {
                                path: issue.file,
                                line: issue.line,
                                column: issue.column,
                                workspaceId: project.workspaceId,
                                workspacePath: project.workspacePath
                              })
                            }}
                          />
                        ))}
                      </List>
                    </Tab>
                    <Tab
                      value="warning"
                      label={`${t.tabWarnings} (${warningCount})`}
                    >
                      <List label={t.tabWarnings}>
                        {warningIssues.slice(0, 100).map((issue) => (
                          <ListItem
                            key={issue.id}
                            icon="warning"
                            title={issue.message}
                            description={`${issue.file}:${issue.line}:${issue.column} · ${issue.code}`}
                            onPress={() => {
                              void plugin.request('flutter.openFile', {
                                path: issue.file,
                                line: issue.line,
                                column: issue.column,
                                workspaceId: project.workspaceId,
                                workspacePath: project.workspacePath
                              })
                            }}
                          />
                        ))}
                      </List>
                    </Tab>
                    <Tab value="info" label={`${t.tabInfo} (${infoCount})`}>
                      <List label={t.tabInfo}>
                        {infoIssues.slice(0, 100).map((issue) => (
                          <ListItem
                            key={issue.id}
                            icon="info"
                            title={issue.message}
                            description={`${issue.file}:${issue.line}:${issue.column} · ${issue.code}`}
                            onPress={() => {
                              void plugin.request('flutter.openFile', {
                                path: issue.file,
                                line: issue.line,
                                column: issue.column,
                                workspaceId: project.workspaceId,
                                workspacePath: project.workspacePath
                              })
                            }}
                          />
                        ))}
                      </List>
                    </Tab>
                  </Tabs>
                ) : null}

                {!analyzing && issues.length === 0 ? (
                  <EmptyState
                    icon="check"
                    title={
                      lastAnalyzedAt ? t.noIssuesTitle : t.notAnalyzedTitle
                    }
                    description={
                      lastAnalyzedAt ? t.noIssuesDesc : t.notAnalyzedDesc
                    }
                  />
                ) : null}
              </Stack>
            ) : null}

            {currentTab === 'deps' ? (
              <Stack gap="sm">
                <Row gap="xs" align="end">
                  <Input
                    label={t.addPackageLabel}
                    placeholder={t.addPackagePlaceholder}
                    value={pubAddQuery}
                    onChange={(value) => set(pubAddQueryAtom, value)}
                    onSubmit={(value) => {
                      const pkg = value.trim()
                      if (!pkg) return
                      void runAction('pubAdd', async () => {
                        await plugin.request('flutter.pubAdd', {
                          packageName: pkg,
                          dev: false
                        })
                        set(pubAddQueryAtom, '')
                      })
                    }}
                  />
                  <Button
                    icon="add"
                    variant="solid"
                    tone="accent"
                    size="sm"
                    disabled={!pubAddQuery.trim() || busy !== null}
                    onPress={() => {
                      const pkg = read(pubAddQueryAtom).trim()
                      if (!pkg) return
                      void runAction('pubAdd', async () => {
                        await plugin.request('flutter.pubAdd', {
                          packageName: pkg,
                          dev: false
                        })
                        set(pubAddQueryAtom, '')
                      })
                    }}
                  >
                    {t.btnAdd}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!pubAddQuery.trim() || busy !== null}
                    tooltip={t.btnAddDevTip}
                    onPress={() => {
                      const pkg = read(pubAddQueryAtom).trim()
                      if (!pkg) return
                      void runAction('pubAddDev', async () => {
                        await plugin.request('flutter.pubAdd', {
                          packageName: pkg,
                          dev: true
                        })
                        set(pubAddQueryAtom, '')
                      })
                    }}
                  >
                    {t.btnAddDev}
                  </Button>
                </Row>

                <Row gap="xs" wrap>
                  <Button
                    icon="file-text"
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      void plugin.request('flutter.openFile', {
                        path: 'pubspec.yaml'
                      })
                    }}
                  >
                    {t.openPubspec}
                  </Button>
                  <Button
                    icon="download"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onPress={() => {
                      void runAction('pubUpgrade', () =>
                        plugin.request('flutter.pubUpgrade')
                      )
                    }}
                  >
                    {t.btnPubUpgrade}
                  </Button>
                </Row>

                {dependencies.length > 0 ? (
                  <List label="Pubspec dependencies">
                    {dependencies.slice(0, 120).map((dep) => (
                      <ListItem
                        key={`${dep.dev ? 'dev' : 'dep'}:${dep.name}`}
                        icon="package"
                        title={dep.name}
                        description={`${dep.version}${dep.dev ? ' · dev' : ''}`}
                        onPress={() => {
                          if (
                            dep.name === 'flutter' ||
                            dep.name === 'flutter_test'
                          ) {
                            void plugin.request('flutter.openFile', {
                              path: 'pubspec.yaml'
                            })
                            return
                          }
                          void shell.openExternal(
                            `https://pub.dev/packages/${dep.name}`
                          )
                        }}
                      />
                    ))}
                  </List>
                ) : (
                  <EmptyState
                    icon="package"
                    title={t.noDepsTitle}
                    description={t.noDepsDesc}
                  />
                )}
              </Stack>
            ) : null}

            {currentTab === 'l10n' ? (
              <Stack gap="sm">
                <Row gap="xs" wrap>
                  <Button
                    icon="globe"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onPress={() => {
                      void runAction('genL10n', () =>
                        plugin.request('flutter.genL10n')
                      )
                    }}
                  >
                    {t.btnGenL10n}
                  </Button>
                  <Button
                    icon="refresh"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onPress={() => {
                      void runAction('refreshArb', () =>
                        plugin.request('flutter.refreshSymbols')
                      )
                    }}
                  >
                    {t.btnRescanArb}
                  </Button>
                </Row>

                {arbFiles.length > 0 ? (
                  <List label="ARB localization files">
                    {arbFiles.map((arb) => (
                      <ListItem
                        key={arb.file}
                        icon={arb.missingKeys.length > 0 ? 'warning' : 'globe'}
                        title={`${arb.locale} · ${arb.keyCount} ${t.keysLabel}${arb.missingKeys.length > 0 ? ` (${arb.missingKeys.length} ${t.missingLabel})` : ''}`}
                        description={
                          arb.missingKeys.length > 0
                            ? `${arb.file} · ${t.missingLabel}: ${arb.missingKeys.slice(0, 4).join(', ')}`
                            : arb.file
                        }
                        onPress={() => {
                          void plugin.request('flutter.openFile', {
                            path: arb.file
                          })
                        }}
                      />
                    ))}
                  </List>
                ) : (
                  <EmptyState
                    icon="globe"
                    title={t.noArbTitle}
                    description={t.noArbDesc}
                  />
                )}
              </Stack>
            ) : null}

            {currentTab === 'openspec' && openSpec.present ? (
              <Stack gap="sm">
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs">
                    <Badge
                      tone={openSpec.changes.length > 0 ? 'accent' : 'neutral'}
                    >
                      {`${openSpec.changes.length} ${t.activeBadge}`}
                    </Badge>
                    <Badge tone="neutral">
                      {`${openSpec.archivedCount} ${t.archivedBadge}`}
                    </Badge>
                  </Row>
                  <IconButton
                    icon="refresh"
                    label={t.refreshOpenSpec}
                    tooltip={t.refreshOpenSpec}
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onPress={() => {
                      void runAction('refreshOpenSpec', () =>
                        plugin.request('flutter.refreshSymbols')
                      )
                    }}
                  />
                </Row>

                {openSpec.changes.length > 0 ? (
                  <Card title={t.activeChangesTitle}>
                    <Stack gap="sm">
                      {openSpec.changes.map((change) => (
                        <Stack key={change.id} gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Text size="sm" weight="medium" truncate>
                              {change.id}
                            </Text>
                            {change.tasksTotal > 0 ? (
                              <Badge
                                tone={
                                  change.tasksDone === change.tasksTotal
                                    ? 'success'
                                    : 'accent'
                                }
                              >
                                {`${change.tasksDone}/${change.tasksTotal}`}
                              </Badge>
                            ) : null}
                          </Row>
                          <Row gap="xs" wrap>
                            {change.files.map((file) => (
                              <Button
                                key={file.path}
                                icon="file-text"
                                variant="outline"
                                size="xs"
                                onPress={() => {
                                  void plugin.request('flutter.openFile', {
                                    path: file.path
                                  })
                                }}
                              >
                                {file.label}
                              </Button>
                            ))}
                          </Row>
                        </Stack>
                      ))}
                    </Stack>
                  </Card>
                ) : null}

                <Input
                  label={t.filterSpecsLabel}
                  type="search"
                  placeholder={t.filterSpecsPlaceholder}
                  value={specQuery}
                  onChange={(value) => set(specQueryAtom, value)}
                />

                {filteredSpecs.length > 0 ? (
                  <List label="OpenSpec feature specs">
                    {filteredSpecs.map((spec) => (
                      <ListItem
                        key={spec.path}
                        icon="book"
                        title={spec.name}
                        description={`${spec.requirementCount} ${t.requirementsSuffix} · ${spec.path}`}
                        onPress={() => {
                          void plugin.request('flutter.openFile', {
                            path: spec.path
                          })
                        }}
                      />
                    ))}
                  </List>
                ) : (
                  <EmptyState
                    icon="book"
                    title={t.noMatchingSpecsTitle}
                    description={t.noMatchingSpecsDesc}
                  />
                )}
              </Stack>
            ) : null}

            {currentTab === 'codegraph' && hasCodeGraph ? (
              <Stack gap="sm">
                <Row gap="xs" align="end">
                  <Select
                    label={t.cgModeLabel}
                    value={cgMode}
                    options={[
                      { value: 'query', label: 'Query' },
                      { value: 'callers', label: 'Callers' },
                      { value: 'callees', label: 'Callees' },
                      { value: 'impact', label: 'Impact' },
                      { value: 'explore', label: 'Explore' },
                      { value: 'status', label: 'Status' }
                    ]}
                    onChange={(value) =>
                      set(cgModeAtom, value as CodeGraphMode)
                    }
                  />
                  <Button
                    icon="refresh"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    tooltip="codegraph sync"
                    onPress={() => {
                      void runAction('cgSync', async () => {
                        const res = await plugin.request(
                          'flutter.codegraphSync'
                        )
                        set(cgResultAtom, {
                          ok: res.ok,
                          mode: 'status',
                          query: 'sync',
                          output: res.output,
                          files: [],
                          error: res.error
                        })
                      })
                    }}
                  >
                    {t.btnSync}
                  </Button>
                </Row>

                <Row gap="xs" align="end">
                  <Input
                    label={t.cgSymbolLabel}
                    type="search"
                    placeholder={
                      cgMode === 'status'
                        ? t.cgStatusPlaceholder
                        : t.cgQueryPlaceholder
                    }
                    value={cgQuery}
                    disabled={cgMode === 'status'}
                    onChange={(value) => set(cgQueryAtom, value)}
                    onSubmit={(value) => {
                      void runAction('cgQuery', async () => {
                        const res = await plugin.request(
                          'flutter.codegraphQuery',
                          {
                            mode: read(cgModeAtom),
                            query: value
                          }
                        )
                        set(cgResultAtom, res)
                      })
                    }}
                  />
                  <Button
                    icon="search"
                    variant="solid"
                    tone="accent"
                    size="sm"
                    disabled={
                      busy !== null || (cgMode !== 'status' && !cgQuery.trim())
                    }
                    onPress={() => {
                      void runAction('cgQuery', async () => {
                        const res = await plugin.request(
                          'flutter.codegraphQuery',
                          {
                            mode: read(cgModeAtom),
                            query: read(cgQueryAtom)
                          }
                        )
                        set(cgResultAtom, res)
                      })
                    }}
                  >
                    {t.cgRunBtn}
                  </Button>
                </Row>

                {cgResult?.error ? (
                  <Callout tone="danger" title="CodeGraph" icon="error">
                    <Text size="xs">{cgResult.error}</Text>
                  </Callout>
                ) : null}

                {cgResult && cgResult.files.length > 0 ? (
                  <Card
                    title={`${t.cgReferencedFiles} (${cgResult.files.length})`}
                  >
                    <List label={t.cgReferencedFiles}>
                      {cgResult.files.map((file) => (
                        <ListItem
                          key={file}
                          icon="file-text"
                          title={file.split('/').pop() ?? file}
                          description={file}
                          onPress={() => {
                            void plugin.request('flutter.openFile', {
                              path: file
                            })
                          }}
                        />
                      ))}
                    </List>
                  </Card>
                ) : null}

                {cgResult?.output ? (
                  <Card title={`${t.cgOutputTitle} (${cgResult.mode})`}>
                    <Code block>{cgResult.output}</Code>
                  </Card>
                ) : (
                  <EmptyState
                    icon="branch"
                    title={t.cgConnectedTitle}
                    description={t.cgConnectedDesc}
                  />
                )}
              </Stack>
            ) : null}

            {currentTab === 'settings' ? vscodeContent(ko, 'settings', () => void loadPluginSettings()) : null}
            {currentTab === 'settings' ? (
              <Card title={t.settingsTitle} description={t.settingsDesc}>
                <Stack gap="sm">
                  <Select
                    label={t.settingLanguage}
                    value={uiLangPref}
                    options={[
                      { value: 'auto', label: t.langAuto },
                      { value: 'ko', label: t.langKo },
                      { value: 'en', label: t.langEn }
                    ]}
                    onChange={(value) => {
                      const next: UiLanguagePref =
                        value === 'ko' || value === 'en' ? value : 'auto'
                      set(uiLanguageAtom, next)
                    }}
                  />

                  <Select
                    label={t.settingNavDisplay}
                    value={String(pluginSettings.navDisplayMode ?? 'icon-only')}
                    options={[
                      { value: 'icon-only', label: t.navIconsOnly },
                      { value: 'icon-label', label: t.navIconsAndLabels }
                    ]}
                    onChange={(value) => {
                      const mode =
                        value === 'icon-label' ? 'icon-label' : 'icon-only'
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        navDisplayMode: mode
                      })
                      set(stateAtom, {
                        ...read(stateAtom),
                        navDisplayMode: mode
                      })
                      void settings.set('navDisplayMode', mode)
                    }}
                  />

                  <Switch
                    label={t.settingShowDotFolders}
                    checked={pluginSettings.showDotFolders !== false}
                    onChange={(checked) => {
                      set(pluginSettingsAtom, { ...read(pluginSettingsAtom), showDotFolders: checked })
                      void settings.set('showDotFolders', checked)
                    }}
                  />

                  <Switch
                    label={t.settingFormatOnSave}
                    checked={Boolean(pluginSettings.formatOnSave ?? true)}
                    onChange={(checked) => {
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        formatOnSave: checked
                      })
                      void plugin.request('flutter.setFormatOnSave', {
                        enabled: checked
                      })
                    }}
                  />

                  <Input
                    label={t.settingLineLength}
                    value={String(pluginSettings.formatLineLength ?? 80)}
                    placeholder="80"
                    onChange={(value) => {
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        formatLineLength: value
                      })
                    }}
                    onSubmit={(value) => {
                      const parsed = Number.parseInt(value.trim(), 10)
                      if (
                        Number.isFinite(parsed) &&
                        parsed >= 40 &&
                        parsed <= 200
                      ) {
                        void settings.set('formatLineLength', parsed)
                      }
                    }}
                  />

                  <Input
                    label={t.settingFlutterPath}
                    value={String(pluginSettings.flutterPath ?? 'flutter')}
                    placeholder="flutter"
                    onChange={(value) => {
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        flutterPath: value
                      })
                    }}
                    onSubmit={(value) => {
                      void settings.set(
                        'flutterPath',
                        value.trim() || 'flutter'
                      )
                    }}
                  />

                  <Input
                    label={t.settingDartPath}
                    value={String(pluginSettings.dartPath ?? 'dart')}
                    placeholder="dart"
                    onChange={(value) => {
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        dartPath: value
                      })
                    }}
                    onSubmit={(value) => {
                      void settings.set('dartPath', value.trim() || 'dart')
                    }}
                  />

                  <Input
                    label={t.settingExtraRunArgs}
                    value={String(pluginSettings.extraRunArgs ?? '')}
                    placeholder="--flavor dev"
                    onChange={(value) => {
                      set(pluginSettingsAtom, {
                        ...read(pluginSettingsAtom),
                        extraRunArgs: value
                      })
                    }}
                    onSubmit={(value) => {
                      void settings.set('extraRunArgs', value)
                    }}
                  />

                  <Button
                    icon="check"
                    variant="solid"
                    tone="accent"
                    size="sm"
                    onPress={() => {
                      const cur = read(pluginSettingsAtom)
                      const lineLen = Number.parseInt(
                        String(cur.formatLineLength ?? 80).trim(),
                        10
                      )
                      void runAction('saveSettings', async () => {
                        if (
                          Number.isFinite(lineLen) &&
                          lineLen >= 40 &&
                          lineLen <= 200
                        ) {
                          await settings.set('formatLineLength', lineLen)
                        }
                        await settings.set(
                          'flutterPath',
                          String(cur.flutterPath ?? 'flutter').trim() ||
                            'flutter'
                        )
                        await settings.set(
                          'dartPath',
                          String(cur.dartPath ?? 'dart').trim() || 'dart'
                        )
                        await settings.set(
                          'extraRunArgs',
                          String(cur.extraRunArgs ?? '')
                        )
                      })
                    }}
                  >
                    {t.btnSaveSettings}
                  </Button>
                </Stack>
              </Card>
            ) : null}
          </Box>
        </Box>
      ) : null}
    </Stack>
  )
}
