export interface FlutterDevice {
  id: string
  name: string
  targetPlatform: string
  emulator: boolean
  sdk: string
}

export type AnalyzeSeverity = 'error' | 'warning' | 'info'

export interface AnalyzeIssue {
  id: string
  severity: AnalyzeSeverity
  code: string
  message: string
  file: string
  line: number
  column: number
}

export type DartSymbolKind = 'class' | 'mixin' | 'enum' | 'extension' | 'typedef' | 'function'

export interface DartSymbol {
  id: string
  name: string
  kind: DartSymbolKind
  file: string
  line: number
  detail: string
}

export interface PubDependency {
  name: string
  version: string
  dev: boolean
}

export interface ArbFileSummary {
  file: string
  locale: string
  keyCount: number
  missingKeys: string[]
}

export interface OpenSpecChangeSummary {
  id: string
  files: { label: string; path: string }[]
  tasksDone: number
  tasksTotal: number
}

export interface OpenSpecSpecSummary {
  name: string
  path: string
  requirementCount: number
}

export interface OpenSpecInfo {
  present: boolean
  changes: OpenSpecChangeSummary[]
  specs: OpenSpecSpecSummary[]
  archivedCount: number
}

export type CodeGraphMode = 'query' | 'callers' | 'callees' | 'impact' | 'explore' | 'status'

export interface CodeGraphQueryResult {
  ok: boolean
  mode: CodeGraphMode
  query: string
  output: string
  files: string[]
  error: string | null
}

export interface ResolveDefinitionInput {
  sourceText: string
  importUri?: string
  symbol?: string
  prefix?: string
  open?: boolean
}

export interface ResolveDefinitionResult {
  found: boolean
  path: string | null
  line: number | null
  reason: string
  externalPackage: string | null
}

export type CompletionKind =
  | 'class'
  | 'function'
  | 'widget'
  | 'snippet'
  | 'keyword'
  | 'import'
  | 'member'
  | 'variable'

export interface CompletionItem {
  label: string
  insertText: string
  kind: CompletionKind
  detail: string
  replaceLength: number
}

export interface CompleteInput {
  sourceText: string
  offset: number
}

export interface CompleteResult {
  items: CompletionItem[]
}

export interface ProjectInfo {
  workspaceId: string | null
  workspaceName: string | null
  workspacePath: string | null
  isFlutterProject: boolean
  packageName: string | null
  activeTerminalId: string | null
  running: boolean
  sessionState?: string
  canReload?: boolean
  /** The debugger of the managed session: off, connecting, running or paused. */
  debugState?: string
}

export type NavDisplayMode = 'icon-only' | 'icon-label'

export interface FlutterState {
  project: ProjectInfo
  devices: FlutterDevice[]
  selectedDeviceId: string | null
  issues: AnalyzeIssue[]
  symbolCount: number
  dependencies: PubDependency[]
  arbFiles: ArbFileSummary[]
  hasCodeGraph: boolean
  openSpec: OpenSpecInfo
  analyzing: boolean
  lastAnalyzedAt: number | null
  lastError: string | null
  formatOnSave: boolean
  navDisplayMode: NavDisplayMode
}

declare module 'orca' {
  interface PluginRequests {
    'flutter.state': { input?: Record<string, never>; output: FlutterState }
    'flutter.refreshDevices': {
      input?: Record<string, never>
      output: { devices: FlutterDevice[]; selectedDeviceId: string | null; error: string | null }
    }
    'flutter.selectDevice': { input: { deviceId: string }; output: { selectedDeviceId: string } }
    'flutter.run': { input: { deviceId?: string } | undefined; output: { terminalId: string; command: string } }
    'flutter.hotReload': { input?: Record<string, never>; output: { ok: boolean } }
    'flutter.hotRestart': { input?: Record<string, never>; output: { ok: boolean } }
    'flutter.stop': { input?: Record<string, never>; output: { ok: boolean } }
    'flutter.pubGet': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.pubUpgrade': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.pubAdd': { input: { packageName: string; dev?: boolean }; output: { terminalId: string } }
    'flutter.pubRemove': { input: { packageName: string }; output: { terminalId: string } }
    'flutter.genL10n': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.test': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.clean': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.doctor': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.dartFix': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.buildRunner': { input?: Record<string, never>; output: { terminalId: string } }
    'flutter.analyze': {
      input?: Record<string, never>
      output: { issues: AnalyzeIssue[]; analyzedAt: number; error: string | null }
    }
    'flutter.refreshSymbols': {
      input?: Record<string, never>
      output: { symbolCount: number; dependencies: PubDependency[] }
    }
    'flutter.searchSymbols': {
      input: { query?: string; limit?: number } | undefined
      output: { symbols: DartSymbol[]; total: number }
    }
    'flutter.openFile': { input: { path: string; line?:number; column?:number; workspaceId?:string|null; workspacePath?:string|null }; output: { opened: boolean } }
    'flutter.resolveDefinition': {
      input: ResolveDefinitionInput
      output: ResolveDefinitionResult
    }
    'flutter.complete': {
      input: CompleteInput
      output: CompleteResult
    }
    'flutter.codegraphQuery': {
      input: { mode: CodeGraphMode; query?: string }
      output: CodeGraphQueryResult
    }
    'flutter.codegraphSync': {
      input?: Record<string, never>
      output: { ok: boolean; output: string; error: string | null }
    }
    'flutter.focusTerminal': { input?: Record<string, never>; output: { focused: boolean } }
    'flutter.setFormatOnSave': { input: { enabled: boolean }; output: { formatOnSave: boolean } }
  }

  interface PluginPanelEvents {
    'flutter.directoryChanged': { workspaceId: string; directory: string; child: string | null }
    'flutter.stateChanged': FlutterState
  }
}
