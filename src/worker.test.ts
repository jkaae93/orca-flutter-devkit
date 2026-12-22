import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { completeDartCode } from './dart-complete'
import { extractDartSymbolsFromText, parsePubspecDependencies } from './dart-index'
import { resolveDartDefinition } from './dart-resolver'
import { buildFlutterRunCommand, parseAnalyzeOutput, parseFlutterDevices } from './flutter-cli'
import * as main from './worker'

afterEach(() => {
  main.resetCliRunnerForTests()
})

test('parses flutter devices JSON even with banner text', () => {
  const stdout = `Checking for updates...\n[{"id":"macos","name":"macOS","targetPlatform":"darwin","emulator":false,"sdk":"macOS 15"}]`
  const devices = parseFlutterDevices(stdout)
  assert.equal(devices.length, 1)
  assert.equal(devices[0].id, 'macos')
  assert.equal(devices[0].name, 'macOS')
})

test('parses dart analyze machine output and flutter analyze bullet output', () => {
  const output = [
    'WARNING|STATIC_WARNING|UNUSED_IMPORT|/repo/lib/main.dart|3|8|12|Unused import: dart:async',
    'info • Prefer const constructors • lib/home.dart:10:5 • prefer_const_constructors'
  ].join('\n')
  const issues = parseAnalyzeOutput(output, '/repo')
  assert.equal(issues.length, 2)
  assert.equal(issues[0].severity, 'warning')
  assert.equal(issues[0].file, 'lib/main.dart')
  assert.equal(issues[0].line, 3)
  assert.equal(issues[1].severity, 'info')
  assert.equal(issues[1].code, 'prefer_const_constructors')
})

test('builds flutter run command with device and extra args', () => {
  assert.equal(
    buildFlutterRunCommand('flutter', 'iPhone 16', '--flavor dev'),
    "flutter run -d 'iPhone 16' --flavor dev"
  )
})

test('extracts Dart classes, mixins, enums, extensions, and typedefs', () => {
  const source = [
    '// class CommentedOut {}',
    'class HomePage extends StatefulWidget {}',
    'abstract final class AuthState {}',
    'mixin LoggerMixin on Object {}',
    'enum LoadStatus { idle, loading }',
    'extension StringX on String {}',
    'typedef JsonMap = Map<String, Object?>;'
  ].join('\n')

  const symbols = extractDartSymbolsFromText('lib/home.dart', source)
  assert.equal(symbols.length, 6)
  assert.equal(symbols[0].name, 'HomePage')
  assert.equal(symbols[0].detail, 'extends StatefulWidget')
  assert.equal(symbols[0].line, 2)
  assert.equal(symbols[2].kind, 'mixin')
  assert.equal(symbols[3].kind, 'enum')
  assert.equal(symbols[4].kind, 'extension')
  assert.equal(symbols[5].kind, 'typedef')
})

test('parses pubspec dependencies and dev_dependencies', () => {
  const yaml = [
    'name: demo',
    'dependencies:',
    '  flutter:',
    '    sdk: flutter',
    '  riverpod: ^2.6.1 # state',
    'dev_dependencies:',
    '  build_runner: ^2.4.13'
  ].join('\n')

  const deps = parsePubspecDependencies(yaml)
  assert.equal(deps.length, 3)
  assert.deepEqual(deps[1], { name: 'riverpod', version: '^2.6.1', dev: false })
  assert.deepEqual(deps[2], { name: 'build_runner', version: '^2.4.13', dev: true })
})

test('resolves Dart class definitions from package imports, relative imports, and barrel exports', () => {
  const files: Record<string, string> = {
    '/repo/lib/screens/home_screen.dart': [
      "import 'package:my_app/widgets/widgets.dart';",
      "import '../models/user.dart' as models;",
      'class HomeScreen {}'
    ].join('\n'),
    '/repo/lib/widgets/widgets.dart': "export 'primary_button.dart';\n",
    '/repo/lib/widgets/primary_button.dart': 'class PrimaryButton {}\n',
    '/repo/lib/models/user.dart': 'class UserModel {}\n'
  }

  const workspaceSymbols = [
    {
      id: '1',
      name: 'HomeScreen',
      kind: 'class' as const,
      file: 'lib/screens/home_screen.dart',
      line: 3,
      detail: ''
    },
    {
      id: '2',
      name: 'PrimaryButton',
      kind: 'class' as const,
      file: 'lib/widgets/primary_button.dart',
      line: 1,
      detail: ''
    },
    {
      id: '3',
      name: 'UserModel',
      kind: 'class' as const,
      file: 'lib/models/user.dart',
      line: 1,
      detail: ''
    }
  ]

  const fakeFs = {
    exists: (p: string) => p in files,
    readFile: (p: string) => files[p] ?? '',
    indexSymbols: () => workspaceSymbols
  }

  const sourceText = files['/repo/lib/screens/home_screen.dart']

  // 1. Barrel-exported class via package:my_app/... import
  const button = resolveDartDefinition({
    workspacePath: '/repo',
    packageName: 'my_app',
    sourceText,
    symbol: 'PrimaryButton',
    workspaceSymbols,
    fs: fakeFs
  })
  assert.equal(button.found, true)
  assert.equal(button.path, 'lib/widgets/primary_button.dart')

  // 2. Prefixed relative import (models.UserModel)
  const user = resolveDartDefinition({
    workspacePath: '/repo',
    packageName: 'my_app',
    sourceText,
    symbol: 'UserModel',
    prefix: 'models',
    workspaceSymbols,
    fs: fakeFs
  })
  assert.equal(user.found, true)
  assert.equal(user.path, 'lib/models/user.dart')

  // 3. Direct click on relative import URI
  const direct = resolveDartDefinition({
    workspacePath: '/repo',
    packageName: 'my_app',
    sourceText,
    importUri: '../models/user.dart',
    workspaceSymbols,
    fs: fakeFs
  })
  assert.equal(direct.found, true)
  assert.equal(direct.path, 'lib/models/user.dart')

  // 4. Monorepo cross-package import resolution
  const monoFiles: Record<string, string> = {
    '/mono/apps/tms-driver/lib/main.dart':
      "import 'package:core_domain/use_cases/language_use_case.dart';\n",
    '/mono/packages/core_domain/lib/use_cases/language_use_case.dart':
      'class LanguageUseCase {}\n'
  }
  const monoHit = resolveDartDefinition({
    workspacePath: '/mono',
    packageName: null,
    sourceText: monoFiles['/mono/apps/tms-driver/lib/main.dart'],
    importUri: 'package:core_domain/use_cases/language_use_case.dart',
    workspaceSymbols: [],
    workspacePackages: {
      tms_driver: 'apps/tms-driver',
      core_domain: 'packages/core_domain'
    },
    fs: {
      exists: (p) => p in monoFiles,
      readFile: (p) => monoFiles[p] ?? '',
      indexSymbols: () => []
    }
  })
  assert.equal(monoHit.found, true)
  assert.equal(monoHit.path, 'packages/core_domain/lib/use_cases/language_use_case.dart')
})

test('provides Dart/Flutter completions for snippets, dot members, imports, and workspace classes', () => {
  const symbols = [
    {
      id: '1',
      name: 'AppLocaleController',
      kind: 'class' as const,
      file: 'apps/tms-driver/lib/core/app/app_locale_controller.dart',
      line: 6,
      detail: 'extends ChangeNotifier'
    }
  ]

  // 1. Flutter snippet completion
  const snippetSrc = 'stle'
  const snpItems = completeDartCode({
    sourceText: snippetSrc,
    offset: snippetSrc.length,
    workspacePath: null,
    packageName: null,
    workspaceSymbols: symbols
  })
  assert.equal(snpItems[0]?.label, 'stless')
  assert.equal(snpItems[0]?.kind, 'snippet')

  // 2. Dot member completion (EdgeInsets.)
  const dotSrc = 'padding: EdgeInsets.sy'
  const dotItems = completeDartCode({
    sourceText: dotSrc,
    offset: dotSrc.length,
    workspacePath: null,
    packageName: null,
    workspaceSymbols: symbols
  })
  assert.equal(dotItems[0]?.label, 'symmetric')
  assert.equal(dotItems[0]?.replaceLength, 2)

  // 3. Monorepo import path completion
  const impSrc = "import 'package:tms_driver/core"
  const impItems = completeDartCode({
    sourceText: impSrc,
    offset: impSrc.length,
    workspacePath: null,
    packageName: null,
    workspaceSymbols: symbols,
    workspacePackages: { tms_driver: 'apps/tms-driver' }
  })
  assert.equal(impItems[0]?.label, 'package:tms_driver/core/app/app_locale_controller.dart')
  assert.equal(impItems[0]?.kind, 'import')

  // 4. BLoC & Awesome Flutter snippets
  const blocItems = completeDartCode({
    sourceText: 'blocb',
    offset: 5,
    workspacePath: null,
    packageName: null,
    workspaceSymbols: []
  })
  assert.equal(blocItems[0]?.label, 'blocbuilder')
  assert.equal(blocItems[0]?.kind, 'snippet')

  const listItems = completeDartCode({
    sourceText: 'listViewB',
    offset: 9,
    workspacePath: null,
    packageName: null,
    workspaceSymbols: []
  })
  assert.equal(listItems[0]?.label, 'listViewB')
  assert.equal(listItems[0]?.kind, 'snippet')
})

test('formats .dart files on editor.save.before when enabled', async () => {
  main.setCliRunnerForTests({
    async run(command, args, options) {
      assert.equal(command, 'dart')
      assert.ok(args.includes('format'))
      assert.equal(options?.stdin, 'void main(){print(1);}')
      return {
        code: 0,
        stdout: 'void main() {\n  print(1);\n}\n',
        stderr: '',
        timedOut: false
      }
    },
    inspectProject: () => ({ isFlutterProject: true, packageName: 'demo' })
  })

  const host = mockHost({
    results: {
      'workspace.readContext': null
    },
    settings: {
      formatOnSave: true,
      formatLineLength: 80,
      dartPath: 'dart'
    }
  })

  const worker = await mountWorker(main, { host })
  const decision = await worker.hooks.fire('editor.save.before', {
    workspaceId: 'ws-1',
    path: 'lib/main.dart',
    languageId: 'dart',
    text: 'void main(){print(1);}'
  })
  assert.equal(decision.kind, 'continue')
  assert.equal(decision.event.text, 'void main() {\n  print(1);\n}\n')

  // Non-dart files pass through untouched
  const nonDart = await worker.hooks.fire('editor.save.before', {
    workspaceId: 'ws-1',
    path: 'README.md',
    languageId: 'markdown',
    text: '# hi'
  })
  assert.equal(nonDart.kind, 'continue')
  assert.equal(nonDart.event.text, '# hi')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('runs flutter app, sends hot reload, and analyzes workspace', async (t) => {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'orca-files-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'lib'))
  writeFileSync(join(root,'lib/app.dart'),'void main() {}')
  writeFileSync(join(root,'pubspec.yaml'),'name: my_app')
  const editorCalls:string[][]=[]
  main.setCliRunnerForTests({
    async run(command, args) {
      if(args[0]==='plugin'){
        editorCalls.push(args)
        return {code:0,stdout:'{"ok":true}',stderr:'',timedOut:false}
      }
      if (command === 'flutter' && args[0] === 'devices') {
        return {
          code: 0,
          stdout: JSON.stringify([
            { id: 'macos', name: 'macOS', targetPlatform: 'darwin', emulator: false, sdk: 'macOS' }
          ]),
          stderr: '',
          timedOut: false
        }
      }
      if (command === 'dart' && args[0] === 'analyze') {
        return {
          code: 0,
          stdout: 'ERROR|COMPILE_TIME_ERROR|UNDEFINED_IDENTIFIER|'+join(root,'lib/app.dart')+'|12|3|4|Undefined name foo',
          stderr: '',
          timedOut: false
        }
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    },
    inspectProject: () => ({ isFlutterProject: true, packageName: 'my_app' })
  })

  const terminals: { id: string; title?: string }[] = []
  const host = mockHost({
    results: {
      'workspace.readContext': () => ({
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'my_app',
        terminals
      }),
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'folder',
            name: 'my_app',
            path: root,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.create': () => {
        terminals.push({ id: 'term-flutter', title: 'Flutter (macos)' })
        return { terminalId: 'term-flutter' }
      },
      'terminal.sendText': { accepted: true },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const idleState = await worker.request('flutter.state')
  assert.deepEqual(idleState, JSON.parse(JSON.stringify(idleState)))

  const refreshed = await worker.request('flutter.refreshDevices')
  assert.equal(refreshed.devices.length, 1)
  assert.equal(refreshed.selectedDeviceId, 'macos')

  const started = await worker.request('flutter.run')
  assert.equal(started.terminalId, 'term-flutter')
  assert.equal(started.command, 'flutter run -d macos')

  const reloaded = await worker.request('flutter.hotReload')
  assert.equal(reloaded.ok, true)
  const sentCalls = host.callsOf('terminal.sendText')
  assert.equal(sentCalls.length, 1)
  assert.deepEqual(sentCalls[0], {
    terminalId: 'term-flutter',
    text: 'r',
    enter: false
  })

  const analyzed = await worker.request('flutter.analyze')
  assert.equal(analyzed.error, null)
  assert.equal(analyzed.issues.length, 1)
  assert.equal(analyzed.issues[0].file, 'lib/app.dart')

  const opened = await worker.request('flutter.openFile', { path: 'lib/app.dart' })
  assert.equal(opened.opened, true)
  assert.deepEqual(editorCalls,[['plugin','open','jkaae93.flutter','--editor',join(root,'lib/app.dart'),'--json']])
  for (const folder of ['zebra', '.git', 'assets', '.dart_tool']) mkdirSync(join(root,folder))
  writeFileSync(join(root,'aaa.txt'),'')
  const page=await worker.request('ide.request',{action:'directory',workspaceId:'ws-1',root,directory:''})
  assert.deepEqual((page as {entries:unknown[]}).entries,[
    ...['.dart_tool','.git','assets','lib','zebra'].map(name=>({name,folder:true})),
    ...['aaa.txt','pubspec.yaml'].map(name=>({name,folder:false}))
  ])
  await worker.request('ide.request',{action:'reveal',workspaceId:'ws-1',root,file:'pubspec.yaml'})
  assert.deepEqual(host.callsOf('editor.open'),[{workspaceId:'ws-1',path:'pubspec.yaml'}])

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('debug commands say when there is nothing to debug', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-debug-command-')))
  const workspace = { id: 'w', path: root, name: 'w', kind: 'worktree' as const, hostId: 'local', branch: 'w' }
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [workspace], truncated: false },
      'workspace.readContext': { workspaceId: 'w', displayName: 'w', branch: 'w', terminals: [] }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    assert.equal(await worker.command('flutter.debugPause'), 'No app is running')
    assert.equal(await worker.command('flutter.debugStepOver'), 'No app is running')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})
