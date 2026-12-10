import { defineCheck } from 'orca/testing'
import type { FlutterState } from './protocol'

const EMPTY_STATE: FlutterState = {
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

const RUNNING_STATE: FlutterState = {
  project: {
    workspaceId: 'ws-1',
    workspaceName: 'my_flutter_app',
    workspacePath: '/workspace/my_flutter_app',
    isFlutterProject: true,
    packageName: 'my_flutter_app',
    activeTerminalId: 'term-1',
    running: true
  },
  devices: [
    {
      id: 'iphone-16',
      name: 'iPhone 16 Pro',
      targetPlatform: 'ios',
      emulator: true,
      sdk: 'iOS 18.0'
    },
    {
      id: 'macos',
      name: 'macOS',
      targetPlatform: 'darwin',
      emulator: false,
      sdk: 'macOS 15'
    }
  ],
  selectedDeviceId: 'iphone-16',
  issues: [
    {
      id: '1',
      severity: 'warning',
      code: 'unused_import',
      message: "Unused import: 'dart:async'.",
      file: 'lib/main.dart',
      line: 2,
      column: 8
    },
    {
      id: '2',
      severity: 'info',
      code: 'prefer_const_constructors',
      message: 'Prefer const with constant constructors.',
      file: 'lib/home_page.dart',
      line: 14,
      column: 12
    }
  ],
  symbolCount: 2,
  dependencies: [
    { name: 'flutter', version: 'sdk / nested', dev: false },
    { name: 'riverpod', version: '^2.6.1', dev: false },
    { name: 'build_runner', version: '^2.4.13', dev: true }
  ],
  arbFiles: [
    { file: 'lib/l10n/app_en.arb', locale: 'en', keyCount: 42, missingKeys: [] },
    { file: 'lib/l10n/app_ko.arb', locale: 'ko', keyCount: 40, missingKeys: ['loginTitle', 'retryButton'] }
  ],
  hasCodeGraph: true,
  openSpec: {
    present: true,
    changes: [
      {
        id: 'add-dark-mode',
        files: [
          { label: 'proposal.md', path: 'openspec/changes/add-dark-mode/proposal.md' },
          { label: 'tasks.md', path: 'openspec/changes/add-dark-mode/tasks.md' }
        ],
        tasksDone: 3,
        tasksTotal: 5
      }
    ],
    specs: [
      { name: 'app-config', path: 'openspec/specs/app-config/spec.md', requirementCount: 6 }
    ],
    archivedCount: 4
  },
  analyzing: false,
  lastAnalyzedAt: 1700000000000,
  lastError: null,
  formatOnSave: true,
  navDisplayMode: 'icon-only'
}

const SAMPLE_SYMBOLS = [
  {
    id: 'lib/main.dart:5:class:MyApp',
    name: 'MyApp',
    kind: 'class' as const,
    file: 'lib/main.dart',
    line: 5,
    detail: 'extends StatelessWidget'
  },
  {
    id: 'lib/home_page.dart:3:class:HomePage',
    name: 'HomePage',
    kind: 'class' as const,
    file: 'lib/home_page.dart',
    line: 3,
    detail: 'extends StatefulWidget'
  }
]

export default defineCheck({
  empty: {
    requests: {
      'flutter.state': () => EMPTY_STATE,
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 })
    }
  },
  runningWithIssues: {
    storage: { 'flutter.uiLanguage': 'en' },
    requests: {
      'flutter.state': () => RUNNING_STATE,
      'flutter.searchSymbols': () => ({ symbols: SAMPLE_SYMBOLS, total: SAMPLE_SYMBOLS.length })
    }
  },
  runningKorean: {
    storage: { 'flutter.uiLanguage': 'ko' },
    requests: {
      'flutter.state': () => RUNNING_STATE,
      'flutter.searchSymbols': () => ({ symbols: SAMPLE_SYMBOLS, total: SAMPLE_SYMBOLS.length })
    }
  }
})
