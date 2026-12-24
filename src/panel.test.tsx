import { browserIconPath } from './browser-icons'
import { agentLine } from './panel-agents'
import {
  afterEach,
  assert,
  mockHost,
  mount,
  test,
  type TestPanel
} from 'orca/testing'
import * as panelModule from './panel'
import type { FlutterState } from './protocol'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

function makeState(overrides: Partial<FlutterState> = {}): FlutterState {
  return {
    project: {
      workspaceId: 'ws-1',
      workspaceName: 'my_flutter_app',
      workspacePath: '/repo/my_flutter_app',
      isFlutterProject: true,
      packageName: 'my_flutter_app',
      activeTerminalId: null,
      running: false
    },
    devices: [
      {
        id: 'macos',
        name: 'macOS',
        targetPlatform: 'darwin',
        emulator: false,
        sdk: 'macOS 15'
      }
    ],
    selectedDeviceId: 'macos',
    issues: [
      {
        id: '1',
        severity: 'warning',
        code: 'unused_import',
        message: "Unused import: 'dart:async'.",
        file: 'lib/main.dart',
        line: 1,
        column: 8
      }
    ],
    symbolCount: 1,
    dependencies: [{ name: 'riverpod', version: '^2.6.1', dev: false }],
    arbFiles: [
      {
        file: 'lib/l10n/app_ko.arb',
        locale: 'ko',
        keyCount: 10,
        missingKeys: ['retry']
      }
    ],
    hasCodeGraph: true,
    openSpec: {
      present: true,
      changes: [],
      specs: [
        {
          name: 'app-config',
          path: 'openspec/specs/app-config/spec.md',
          requirementCount: 3
        }
      ],
      archivedCount: 2
    },
    analyzing: false,
    lastAnalyzedAt: 1700000000000,
    lastError: null,
    formatOnSave: true,
    navDisplayMode: 'icon-only',
    ...overrides
  }
}

test('renders Flutter workspace state and opens file on issue press', async () => {
  const openedPaths: string[] = []
  let runPressed = false

  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({
        symbols: [
          {
            id: 'lib/home_page.dart:3:class:HomePage',
            name: 'HomePage',
            kind: 'class',
            file: 'lib/home_page.dart',
            line: 3,
            detail: 'extends StatefulWidget'
          }
        ],
        total: 1
      }),
      'flutter.run': () => {
        runPressed = true
        return { terminalId: 'term-1', command: 'flutter run -d macos' }
      },
      'flutter.openFile': (input: unknown) => {
        const { path } = input as { path: string }
        openedPaths.push(path)
        return { opened: true }
      }
    }
  })

  panel = await mount(panelModule, { host })

  assert.ok(panel.find({ text: /my_flutter_app/ }))
  assert.ok(panel.find({ role: 'button', text: 'Run' }))

  await panel.press({ role: 'button', text: 'Run' })
  assert.equal(runPressed, true)

  await panel.press({ label: 'Classes' })
  await panel.type({ label: 'Go to class or symbol' }, 'Home')
  await panel.selectItem(
    { label: 'Dart classes and symbols' },
    'sym:lib/home_page.dart:3:class:HomePage'
  )
  assert.deepEqual(openedPaths, ['lib/home_page.dart'])

  await panel.press({ label: 'Analyze' })
  await panel.press({ text: /Unused import/ })
  assert.deepEqual(openedPaths, ['lib/home_page.dart', 'lib/main.dart'])

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('updates controls when worker broadcasts running state', async () => {
  let hotReloaded = false
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'flutter.hotReload': () => {
        hotReloaded = true
        return { ok: true }
      }
    }
  })

  panel = await mount(panelModule, { host })

  await panel.post(
    'flutter.stateChanged',
    makeState({
      project: {
        workspaceId: 'ws-1',
        workspaceName: 'my_flutter_app',
        workspacePath: '/repo/my_flutter_app',
        isFlutterProject: true,
        packageName: 'my_flutter_app',
        activeTerminalId: 'term-1',
        running: true
      }
    })
  )

  assert.ok(panel.find({ text: 'Running' }))
  assert.ok(panel.find({ role: 'button', text: 'Stop' }))

  await panel.press({ role: 'button', text: 'Hot Reload' })
  assert.equal(hotReloaded, true)

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('renders Korean menu labels when Orca locale is ko', async () => {
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState({ navDisplayMode: 'icon-label' }),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 })
    }
  })

  panel = await mount(panelModule, { host, locale: 'ko-KR' })
  assert.ok(panel.find({ text: '실행' }))
  assert.ok(panel.find({ text: '클래스' }))
  assert.ok(panel.find({ text: '설정' }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('switches debugger, tests and Logcat within the same Run panel', async () => {
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'ide.request': (input: unknown) => {
        const { action } = input as { action: string }
        if (action === 'state') return { runs: [], tests: [] }
        return action === 'profiles' ? [] : null
      },
      'review.logs': () => null,
      'review.list': () => []
    }
  })
  panel = await mount(panelModule, { host })
  const picker = { label: 'Run tools' }
  await panel.select(picker, 'session')
  assert.ok(panel.find({ label: 'Saved profiles' }))
  await panel.select(picker, 'tests')
  assert.ok(panel.find({ label: 'Test file' }))
  await panel.select(picker, 'logcat')
  assert.ok(panel.find({ text: 'Refresh devices' }))
  await panel.select(picker, 'run')
  assert.ok(panel.find({ role: 'button', text: 'Run' }))
  assert.deepEqual(panel.errors, [])
})

test('discovers and runs a test with coverage from the existing Flutter panel', async () => {
  const calls: { action: string; [key: string]: unknown }[] = []
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'ide.request': (input: unknown) => {
        const q = input as (typeof calls)[number]
        calls.push(q)
        switch (q.action) {
          case 'state':
            return { runs: [], tests: [] }
          case 'profile':
            return null
          case 'profiles':
            return []
          case 'testFiles':
            return ['test/login_test.dart']
          case 'declarations':
            return [{ name: 'login opens', line: 7 }]
          case 'test':
            return 'test-id'
          default:
            throw Error(q.action)
        }
      }
    }
  })
  panel = await mount(panelModule, { host })
  await panel.select({ label: 'Run tools' }, 'tests')
  await panel.press({ text: 'Discover test files' })
  await panel.press({ text: 'Discover test cases' })
  await panel.toggle({ label: 'Collect coverage' })
  await panel.press({ text: 'Run tests' })
  const request = calls.find((c) => c.action === 'test')
  assert.equal(request?.file, 'test/login_test.dart')
  assert.equal(request?.name, 'login opens')
  assert.equal(request?.coverage, true)
  assert.deepEqual(panel.errors, [])
})

test('keeps nested file folders open and reuses listings until refreshed', async () => {
  const calls: string[] = []
  const opened: string[] = []
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'ide.request': (input: unknown) => {
        const q = input as { action: string; directory: string; file: string }
        if (q.action === 'reveal') {
          opened.push(q.file)
          return true
        }
        if (q.action === 'directoryTree') {
          calls.push('tree')
          return [
            {directory:'', offset:0,total:1, entries:[{name:'lib',folder:true}]},
            {directory:'lib', offset:0,total:3, entries:[{name:'.cache',folder:true},{name:'src',folder:true},{name:'.env',folder:false}]},
            {directory:'lib/src', offset:0,total:1, entries:[{name:'app.dart',folder:false}]}
          ]
        }
        calls.push(q.directory)
        const entries =
          q.directory === 'lib/src'
            ? [{ name: 'app.dart', folder: false }, { name: 'new.dart', folder: false }]
            : [{ name: q.directory ? 'src' : 'lib', folder: true }]
        if (!q.directory) entries.push({ name: '.git', folder: true }, { name: 'README.md', folder: false })
        return { directory: q.directory, offset: 0, total: entries.length, entries }
      }
    }
  })
  panel = await mount(panelModule, { host })
  await panel.press({ label: 'Files' })
  assert.deepEqual(calls, ['tree'])
  await panel.press({text:'lib'})
  assert.deepEqual(calls, ['tree'])
  assert.ok(panel.find({text:'.cache'}))
  await panel.press({label:'Settings'})
  await panel.toggle({label:'Show folders starting with a dot'})
  await panel.press({label:'Files'})
  assert.ok(!panel.find({text:'.cache'}))
  assert.ok(panel.find({text:'.env'}))
  await panel.press({label:'Settings'})
  await panel.toggle({label:'Show folders starting with a dot'})
  await panel.press({label:'Files'})
  assert.ok(panel.find({text:'.cache'}))
  await panel.press({text:'src'})
  await panel.press({text:'lib'})
  await panel.press({text:'lib'})
  await panel.press({ label: 'Analyze' })
  await panel.press({ label: 'Files' })
  assert.ok(panel.find({type:'Image'}))
  await panel.press({text:'app.dart'})
  assert.deepEqual(opened, ['lib/src/app.dart'])
  assert.deepEqual(calls, ['tree'])
  await panel.press({ label: 'Refresh files' })
  assert.deepEqual(calls, ['tree','tree'])
  await panel.post('flutter.directoryChanged', { workspaceId: 'ws-1', directory: 'lib/src', child: 'lib/src/new.dart' })
  assert.deepEqual(calls, ['tree','tree','lib/src'])
  await panel.press({text:'new.dart'})
  assert.deepEqual(opened, ['lib/src/app.dart', 'lib/src/new.dart'])
  assert.deepEqual(calls, ['tree','tree','lib/src'])
  assert.deepEqual(panel.errors, [])
})

test('matches project names and compound suffixes before general file extensions', () => {
  assert.equal(browserIconPath('build.gradle.kts'), 'assets/material/gradle.png')
  assert.equal(browserIconPath('api.d.ts'), 'assets/material/typescript-def.png')
  assert.equal(browserIconPath('user.freezed.dart'), 'assets/material/dart_generated.png')
  assert.equal(browserIconPath('pubspec.yaml'), 'assets/languages/dart.png')
  assert.equal(browserIconPath('IMAGE.PNG'), 'assets/material/image.png')
  assert.equal(browserIconPath('main.dart'), 'assets/languages/dart.png')
  assert.equal(browserIconPath('test', true), 'assets/material/folder-test.png')
  assert.equal(browserIconPath('.git', true), undefined)
  assert.equal(browserIconPath('file.unknown'), undefined)
})

test('puts the debugger controls first while the app is paused', async () => {
  const ops: string[] = []
  const project = {
    workspaceId: 'ws-1',
    workspaceName: 'my_flutter_app',
    workspacePath: '/repo/my_flutter_app',
    isFlutterProject: true,
    packageName: 'my_flutter_app',
    activeTerminalId: null,
    running: false
  }
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState({ project }),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'ide.request': (input: unknown) => {
        const { action, op } = input as { action: string; op: string }
        if (action === 'debug') ops.push(op)
        return op
      }
    }
  })
  panel = await mount(panelModule, { host })
  await panel.press({ role: 'button', text: 'Debug' })
  const running = { ...project, running: true, canReload: true, sessionState: 'running' }
  await panel.post('flutter.stateChanged', makeState({ project: { ...running, debugState: 'running' } }))
  await panel.press({ role: 'button', text: 'Pause' })
  await panel.post('flutter.stateChanged', makeState({ project: { ...running, debugState: 'paused' } }))
  await panel.press({ role: 'button', text: 'Step over' })
  await panel.press({ role: 'button', text: 'Continue' })
  assert.deepEqual(ops, ['start', 'pause', 'next', 'continue'])
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('shows which required checks are left and opens what needs work', async () => {
  const calls: any[] = []
  const check = (id: string, required: boolean, state: string, count = 0, extra = 0, items: object[] = []) =>
    ({ id, required, state, count, extra, items, at: 1 })
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState({ project: { workspaceId: 'ws-1', workspaceName: 'a', workspacePath: '/repo/a', isFlutterProject: true, packageName: 'a', activeTerminalId: null, running: false } }),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'review.list': () => [{ pinned: true, resolved: false }, { pinned: true, resolved: true }],
      'ide.request': (input: unknown) => {
        const q = input as any
        calls.push(q)
        if (q.action === 'issues')
          return { branch: 'feat/abc-12', keys: ['ABC-12'], urls: ['https://issues.example/ABC-12'] }
        if (q.action === 'pullRequest')
          return {
            number: 7, title: 'Login', url: 'https://example/pull/7', state: 'OPEN', draft: false,
            decision: 'REVIEW_REQUIRED', reviews: [{ author: 'kim', state: 'COMMENTED' }],
            checks: { passed: 2, failed: 1, pending: 0, failures: [{ name: 'lint', url: 'https://example/ci' }] }
          }
        if (q.op !== 'status') return true
        return {
          base: 'origin/main', files: 3, goal: null, running: false,
          checks: [
            check('format', true, 'passed', 0, 2),
            check('analysis', true, 'failed', 1, 0, [{ file: 'lib/a.dart', line: 7, text: 'Broken' }]),
            check('tests', true, 'outdated', 0, 4),
            check('coverage', false, 'passed', 75, 50)
          ]
        }
      }
    }
  })
  panel = await mount(panelModule, { host, locale: 'ko-KR' })
  await panel.press({ label: '작업 현황' })
  await new Promise((done) => setTimeout(done, 30))
  assert.ok(JSON.stringify(panel.tree()).includes('필수 4개 중 1개 통과'))
  assert.ok(panel.find({ text: '고정한 질문 1개' }))
  assert.ok(panel.find({ text: '전체 75% · 변경한 파일 50%' }))
  await panel.press({ text: /Broken/ })
  assert.deepEqual([calls.at(-1).action, calls.at(-1).file, calls.at(-1).line], ['reveal', 'lib/a.dart', 6])
  await panel.press({ text: '지금 확인' })
  await new Promise((done) => setTimeout(done, 30))
  assert.ok(calls.some((q) => q.action === 'work' && q.op === 'check'))
  // GitHub is only asked when the button is pressed.
  assert.ok(!calls.some((q) => q.action === 'pullRequest'))
  await panel.press({ text: 'PR 조회' })
  await new Promise((done) => setTimeout(done, 30))
  assert.ok(panel.find({ text: '열림 · 리뷰 필요 · CI 통과 2개, 실패 1개, 진행 중 0개' }))
  await panel.press({ text: '요약 만들기' })
  const drawn = JSON.stringify(panel.tree())
  for (const line of ['- 테스트: 다시 확인 필요 (통과 4개, 실패 0개)', '- 커버리지: 전체 75%', '- https://issues.example/ABC-12', 'PR: https://example/pull/7'])
    assert.ok(drawn.includes(line), line)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('questions are asked where the problem shows, and the Agents tab keeps progress and history', async () => {
  const asked: any[] = []
  const tree = () => JSON.stringify(panel!.tree())
  const settle = (ms = 30) => new Promise((done) => setTimeout(done, ms))
  const old = { id: 'c', question: 'Why slow?', answer: 'Because', state: 'answered', target: 'chat', logs: 'E old', code: null, resolved: false }
  const other = { ...old, id: 'd', question: 'About code', logs: '', target: 'codex-readonly', code: { path: 'lib/a.dart', text: 'build()', start: 0, bufferHash: '', prefix: '', suffix: '' } }
  const answers: Record<string, any> = { c: old, d: other }
  let refuse = false
  const host = mockHost({
    requests: {
      'flutter.state': () => makeState(),
      'flutter.searchSymbols': () => ({ symbols: [], total: 0 }),
      'review.logs': () => null,
      'review.list': () => Object.values(answers),
      'review.get': (q: any) => answers[q.id] ?? null,
      'review.chats': () => [{ id: 'chat', title: 'Main chat' }],
      'review.ask': (q: any) => {
        if (refuse) throw Error('INVALID_QUESTION_OR_ATTACHMENT_SIZE')
        asked.push(q.item)
        answers[q.item.id] = { ...q.item, state: 'answered', answer: 'Answer ' + asked.length }
        return q.item.id
      },
      'ide.request': (input: unknown) => {
        const q = input as any
        if (q.action === 'agents')
          return {
            agents: [
              { id: 'a', title: 'Fix login', state: 'working', since: Date.now() - 12 * 60000, workspace: 'feat/x',
                tool: 'Bash', detail: 'flutter test', commands: 0, helpers: 2 }
            ],
            plans: [{ file: 'docs/plan.md', done: 7, total: 12 }],
            runs: [{ id: 'r', title: 'Release', done: 3, total: 5, running: 1, stuck: [{ text: 'Which API?', state: 'decision' }] }]
          }
        return null
      }
    }
  })
  panel = await mount(panelModule, { host, locale: 'ko-KR' })
  await panel.select({ label: '실행 도구' }, 'logcat')
  assert.equal(panel.find({ label: '질문' }), null)
  await panel.type({ label: '질문 첨부' }, 'E crash')
  await panel.press({ text: '이 내용으로 질문' })
  await settle()
  await panel.type({ label: '질문' }, '원인이 뭐예요?')
  // A question that could not be sent stays in the box.
  refuse = true
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.ok(panel.find({ text: '내용이 너무 길어 보낼 수 없습니다. 질문이나 첨부 내용을 줄이세요.' }))
  refuse = false
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[0].question, asked[0].logs, asked[0].target], ['원인이 뭐예요?', 'E crash', 'codex-readonly'])
  assert.ok(tree().includes('Answer 1'))
  // Reading history leaves the question being written, and its attachment, alone.
  await panel.type({ label: '질문' }, '새 질문')
  await panel.press({ label: '에이전트' })
  await settle()
  assert.equal(panel.find({ label: '질문' }), null)
  const row = (state: string, ago: number) =>
    agentLine({ id: '', title: '', state, since: 1e9 - ago * 60000, workspace: '', tool: '', detail: '', commands: 0, helpers: 0 } as any, 1e9, true)
  assert.deepEqual(
    [row('done', 0), row('done', 90), row('background', 0), row('background', 9), row('working', 0), row('waiting', 3)],
    ['방금', '1시간 전', '방금 답변 완료', '9분 전 답변 완료', '방금 시작', '3분째']
  )
  for (const text of ['feat/x · 12분째 · 하위 에이전트 2개 실행 중', '지금: 명령 실행 · flutter test', '결정 필요', 'Which API?'])
    assert.ok(panel.find({ text }), text)
  for (const label of ['오케스트레이션 작업 5개 중 3개 완료', '체크리스트 12개 중 7개 완료'])
    assert.ok(JSON.stringify(panel.tree()).includes(label), label)
  await panel.select({ label: '지난 질문' }, 'c')
  await settle()
  assert.ok(tree().includes('Because'))
  await panel.press({ text: '후속 질문' })
  await settle()
  await panel.type({ label: '질문' }, '다음은?')
  // Each record keeps its own follow-up.
  await panel.select({ label: '지난 질문' }, 'd')
  await settle()
  assert.equal(panel.find({ label: '질문' }), null)
  await panel.press({ text: '후속 질문' })
  await settle()
  await panel.type({ label: '질문' }, '이 코드는?')
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[1].parentId, asked[1].code.path, asked[1].target], ['d', 'lib/a.dart', 'codex-readonly'])
  await panel.select({ label: '지난 질문' }, 'c')
  await settle()
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[2].question, asked[2].parentId, asked[2].logs, asked[2].target], ['다음은?', 'c', 'E old', 'chat'])
  await panel.press({ label: '실행' })
  await settle()
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[3].question, asked[3].logs, asked[3].parentId], ['새 질문', 'E crash', undefined])
  // Continuing from an answer opens its record with an empty follow-up.
  await panel.press({ text: '질문 기록에서 이어서 질문' })
  await settle()
  await panel.type({ label: '질문' }, '더 자세히')
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[4].question, asked[4].parentId], ['더 자세히', asked[3].id])
  // A failed question is asked again as it was, not as a follow-up of the failure.
  answers.e = { ...old, id: 'e', question: '실패한 질문', state: 'failed', answer: 'CODEX_FAILED' }
  await panel.press({ label: '에이전트' })
  await settle()
  await panel.select({ label: '지난 질문' }, 'e')
  await settle()
  await panel.press({ text: '다시 질문' })
  await settle()
  await panel.press({ text: '에이전트에 질문' })
  await settle()
  assert.deepEqual([asked[5].question, asked[5].parentId], ['실패한 질문', undefined])
  await panel.press({ label: '작업 현황' })
  assert.ok(!JSON.stringify(panel.tree()).includes('Fix login'))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})
