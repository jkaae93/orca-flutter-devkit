import {
  atom,
  read,
  set,
  plugin,
  shell,
  Button,
  Card,
  Checkbox,
  Code,
  Input,
  Row,
  Select,
  Stack,
  Textarea,
  Text,
  type PanelContext
} from 'orca'
import { initialProfile } from './ide-profile'
import type { Profile } from './ide-session'
import type { LaunchConfig } from './launch-config'
import { redact } from './redact'
import type { Review } from './review-types'
import type { FlutterState } from './protocol'

type Mode = 'run' | 'session' | 'tests' | 'logcat'
type Option = { value: string; label: string }
type RowData = { seq: number; text: string }
type Run = {
  id: string
  state: string
  device: string
  profile: Profile
  logs: string[]
  error: string
  debug: string
  vm: boolean
  epoch: number
  thread: number
  exceptions?: string
  inspectorUrl?: string
  sourceNavigation?: boolean
  sourceProblem?: string
}
type TestCase = {
  caseId: number
  state: string
  name: string
  file: string
  error: string
  duplicate: boolean
}
type Test = {
  id: string
  state: string
  folder: string
  file: string
  name: string
  total: number
  coverageFiles?: number
  coverage?: {
    file: string
    total: number
    source: string
    missedCount: number
    missed: number[]
  }[]
  cases: TestCase[]
  output: string
}
const mode = atom<Mode>('flutter.tools.mode', 'run')
export const toolMode = () => read(mode)
/** A question being written. A follow-up has its own, so opening a record never changes another one. */
type Draft = {
  question: string
  logs: string
  target: string
  code: Review['code']
  parentId?: string
}
/** The part of these tools on screen: one of the Run tools, or the past questions under Agents. */
type View = Mode | 'agents'
let onScreen: () => View | null = () => null
const blank = () => ({
  profile: initialProfile('', ''),
  args: '[]',
  profiles: [] as { name: string; value: Profile }[],
  launch: [] as LaunchConfig[],
  launchName: '',
  name: '',
  loaded: false,
  runs: [] as Run[],
  tests: [] as Test[],
  runId: '',
  testId: '',
  page: 0,
  testFile: '',
  testName: '',
  testDetail: null as (TestCase & { location?: object }) | null,
  bpFile: 'lib/main.dart',
  bpLine: '1',
  condition: '',
  expression: '',
  watchSession: '',
  watchExpression: '',
  watchValue: '',
  devPage: 'performance',
  projectName: '',
  emulators: [] as Option[],
  emulator: '',
  testFiles: [] as string[],
  testCases: [] as { name: string; line: number }[],
  coverage: false,
  coverFile: 0,
  coverChunk: 0,
  debugText: '',
  frames: [] as {
    id: number
    name: string
    line: number
    column: number
    source?: { path: string }
  }[],
  frameKey: '',
  variables: '',
  serial: '',
  uid: '',
  devices: [] as string[],
  apps: [] as { name: string; uid: string }[],
  stream: '',
  cursor: 0,
  rows: [] as RowData[],
  status: '',
  paused: false,
  filter: '',
  level: '',
  offset: 0,
  selected: [] as RowData[],
  evidence: '',
  question: '',
  target: 'codex-readonly',
  chats: [] as { id: string; title: string }[],
  reviews: [] as Pick<Review, 'id' | 'question' | 'resolved'>[],
  review: null as Review | null,
  asking: false,
  asked: null as Review | null,
  followUps: {} as Record<string, Draft>,
  sendError: '',
  resolved: false,
  notice: '',
  busy: false
})
type Model = ReturnType<typeof blank>
const model = atom<Model>('flutter.tools.model', blank())
let bootScan: {
  workspace: number
  known: Set<string>
  until: number
  next: number
} | null = null
let scope: { workspaceId: string; root: string } | null = null
let generation = 0,
  polling = false
function patch(part: Partial<Model>) {
  set(model, { ...read(model), ...part })
}
function profile(part: Partial<Profile>) {
  const m = read(model)
  const resetTests =
    part.folder !== undefined && part.folder !== m.profile.folder
  patch({
    profile: { ...m.profile, ...part },
    ...(resetTests
      ? { testFiles: [], testCases: [], testFile: '', testName: '' }
      : {})
  })
}
function call<T = any>(name: string, params: object = {}): Promise<T> {
  if (!scope) throw Error('Local workspace unavailable')
  const current = generation
  return plugin
    .request(name, { ...scope, ...params } as never, { timeoutMs: 120000 })
    .then((result) => {
      if (current !== generation) throw Error('Workspace changed')
      return result as T
    })
}
export const scopeKey = () => (scope ? scope.workspaceId + '\n' + scope.root : '')
export const ide = (action: string, params: object = {}) =>
  call('ide.request', { action, ...params })
/** Drives the managed session from the Run card, with the same commands as the editor's keys. */
export const debug = (op: string) => ide('debug', { op })
export const review = (action: string, params: object = {}) =>
  call('review.' + action, params)
export function toolsWorkspace(s: FlutterState) {
  const { workspaceId, workspacePath: root } = s.project
  if (
    (scope && scope.workspaceId === workspaceId && scope.root === root) ||
    (!scope && !workspaceId)
  )
    return
  generation++
  scope = workspaceId && root ? { workspaceId, root } : null
  set(model, { ...blank(), serial: s.selectedDeviceId ?? '' })
  set(mode, 'run')
}
function logs(batch: any) {
  if (!batch) {
    patch({ rows: [], stream: '', cursor: 0, status: '', selected: [] })
    return
  }
  const m = read(model),
    same = m.stream === batch.id
  const fresh = (batch.rows as RowData[]).filter(
    (row) => !same || row.seq > m.cursor
  )
  patch({
    stream: batch.id,
    status: batch.serial + ' · ' + batch.state,
    rows: [...(same ? m.rows : []), ...fresh].slice(-5000),
    cursor: fresh.at(-1)?.seq ?? (same ? m.cursor : 0),
    selected: same ? m.selected : []
  })
}
export async function refresh() {
  const view = onScreen()
  if (!scope || !view || view === 'run' || polling) return
  const g = generation,
    m = read(model)
  polling = true
  try {
    if (view !== 'agents' && m.asked?.state === 'waiting') {
      const answer = await review('get', { id: m.asked.id })
      const now = read(model)
      if (now.asked?.id === m.asked.id)
        patch({
          asked: answer ?? { ...m.asked, state: 'lost' },
          // A failed question stays in the box, ready to be sent again.
          ...(['answered', 'chat'].includes(answer?.state) &&
          now.question === m.asked.question
            ? { question: '' }
            : {})
        })
    }
    if (view === 'logcat') {
      if (!m.paused)
        logs(
          await review('logs', {
            action: 'read',
            after: m.cursor,
            streamId: m.stream
          })
        )
    } else if (view === 'agents') {
      const list = await review('list')
      patch({ reviews: list })
      if (m.review?.state === 'waiting') {
        const r = await review('get', { id: m.review.id })
        if (r && read(model).review?.id === r.id) patch({ review: r })
      }
    } else {
      const v = await ide('state', {
        runId: m.runId,
        testId: m.testId,
        page: m.page,
        coverFile: m.coverFile,
        coverChunk: m.coverChunk
      })
      if (
        m.runId !== read(model).runId ||
        m.testId !== read(model).testId ||
        m.coverFile !== read(model).coverFile ||
        m.coverChunk !== read(model).coverChunk ||
        m.page !== read(model).page
      )
        return
      const r = v.runs.find((r: Run) => r.id === m.runId) ?? v.runs.at(-1),
        test = v.tests.find((r: Test) => r.id === m.testId) ?? v.tests.at(-1)
      patch({
        runs: v.runs,
        tests: v.tests,
        runId: r?.id ?? '',
        testId: test?.id ?? ''
      })
      const key = r?.debug === 'paused' ? r.id + '/' + r.epoch : ''
      if (key !== m.frameKey) {
        patch({ frameKey: key, frames: [], variables: '', watchValue: '' })
        if (key) {
          const frames = await ide('dap', {
            id: r.id,
            method: 'stackTrace',
            epoch: r.epoch,
            params: { threadId: r.thread, levels: 30 }
          })
          if (read(model).frameKey === key) {
            patch({ frames: frames.stackFrames ?? [] })
            if (
              m.watchSession === r.id &&
              m.watchExpression &&
              frames.stackFrames?.length
            ) {
              const value = await ide('dap', {
                id: r.id,
                method: 'evaluate',
                epoch: r.epoch,
                params: {
                  frameId: frames.stackFrames[0].id,
                  expression: m.watchExpression,
                  context: 'watch'
                }
              })
              if (
                read(model).frameKey === key &&
                read(model).watchExpression === m.watchExpression
              )
                patch({ watchValue: value.result })
            }
          }
        }
      }
    }
  } catch (e) {
    if (g === generation) patch({ notice: String(e) })
  } finally {
    polling = false
  }
}
export function setupTools(ctx: PanelContext, view: () => View | null) {
  onScreen = view
  let timer: ReturnType<typeof setTimeout>
  const tick = async () => {
    if (ctx.signal.aborted) return
    if (view() && read(ctx.visible)) {
      const scan = bootScan
      if (scan && (scan.workspace !== generation || Date.now() > scan.until))
        bootScan = null
      if (scan && scan === bootScan && Date.now() >= scan.next) {
        scan.next = Date.now() + 5000
        try {
          const result = await plugin.request(
            'flutter.refreshDevices',
            undefined,
            { signal: ctx.signal }
          )
          if (result.devices.some((d) => !scan.known.has(d.id))) bootScan = null
        } catch {
          if (ctx.signal.aborted) return
        }
      }
      await refresh()
    }
    if (!ctx.signal.aborted) timer = setTimeout(tick, 1000)
  }
  timer = setTimeout(tick, 1000)
  ctx.subscriptions.push({ dispose: () => clearTimeout(timer) })
}
async function act(fn: () => unknown) {
  if (read(model).busy) return
  const g = generation
  patch({ busy: true, notice: '' })
  try {
    await fn()
    await refresh()
  } catch (e) {
    if (g === generation) patch({ notice: String(e) })
  } finally {
    if (g === generation) patch({ busy: false })
  }
}
/** Why the Inspector may not open the source of a widget, or nothing when it can. */
function sourceNote(r: Run, ko: boolean) {
  if (r.profile.mode !== 'debug')
    return ko
      ? '위젯의 소스 위치는 debug 모드로 실행한 앱에서만 제공됩니다'
      : 'Widgets only know their source in debug mode'
  if (r.profile.args.includes('--no-track-widget-creation'))
    return ko
      ? '--no-track-widget-creation 때문에 위젯의 소스 위치를 알 수 없습니다'
      : '--no-track-widget-creation hides the source of widgets'
  if (r.sourceProblem?.includes('outside this workspace'))
    return ko
      ? 'SDK나 외부 패키지의 위젯이어서 이 워크스페이스에서 열 수 없습니다'
      : 'That widget belongs to the SDK or a package outside this workspace'
  if (r.sourceProblem) return (ko ? '소스를 열지 못했습니다: ' : 'Could not open the source: ') + r.sourceProblem
  if (!r.sourceNavigation)
    return ko
      ? 'Inspector의 소스 이동이 연결되지 않았습니다. 이 Flutter 버전이 Dart Tooling Daemon을 지원하는지 확인하세요'
      : 'Source navigation is not connected; check that this Flutter version has the Dart Tooling Daemon'
  return ''
}
export function toolPicker(ko: boolean, device: string | null, extra: string) {
  const modes: Option[] = [
    { value: 'run', label: ko ? '실행' : 'Run' },
    {
      value: 'session',
      label: ko ? '실행 구성 및 디버거' : 'Configuration and debugger'
    },
    { value: 'tests', label: ko ? '테스트 결과' : 'Test results' },
    { value: 'logcat', label: 'Logcat' }
  ]
  return (
    <Select
      label={ko ? '실행 도구' : 'Run tools'}
      value={read(mode)}
      options={modes}
      onChange={(value) => {
        set(mode, value as Mode)
        void act(async () => {
          if (
            (value === 'session' || value === 'tests') &&
            !read(model).loaded
          ) {
            const [p, profiles] = await Promise.all([
              ide('profile'),
              ide('profiles')
            ])
            const chosen = p ?? initialProfile(extra, device ?? '')
            patch({
              profile: chosen,
              args: JSON.stringify(chosen.args),
              profiles,
              loaded: true
            })
          }
        })
      }}
    />
  )
}
export function toolsContent(ko: boolean, view: View, history: () => void) {
  const m = read(model),
    t = (en: string, kr: string) => (ko ? kr : en)
  const btn = (name: string, fn: () => unknown, disabled = false) => (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled || m.busy}
      onPress={() => {
        void act(fn)
      }}
    >
      {name}
    </Button>
  )
  const input = (
    label: string,
    value: string,
    onChange: (v: string) => void
  ) => <Input label={label} value={value} onChange={onChange} />
  const choose = (
    label: string,
    value: string,
    options: Option[],
    onChange: (v: string) => void
  ) => (
    <Select label={label} value={value} options={options} onChange={onChange} />
  )
  const option = (v: string) => ({ value: v, label: v })
  const r = m.runs.find((v) => v.id === m.runId),
    test = m.tests.find((v) => v.id === m.testId)
  const data = () => ({ ...m.profile, args: JSON.parse(m.args) })
  const run = (action: string) => ide(action, { id: m.runId })
  const dap = (method: string, params: object = {}) =>
    ide('dap', { id: m.runId, epoch: r?.epoch ?? null, method, params })
  const startTest = async (folder: string, file: string, name: string) =>
    patch({
      testId: await ide('test', {
        folder,
        file,
        name,
        coverage: m.coverage,
        sdk: m.profile.sdk ?? ''
      }),
      page: 0,
      testDetail: null,
      coverFile: 0,
      coverChunk: 0
    })
  const share = async () => {
    await review('attachment', { text: m.evidence })
    patch({
      notice: t(
        'Available in the editor under Import shared logs',
        '에디터에서 공유 로그 가져오기를 선택하세요'
      )
    })
  }
  const code = (s: string) => (s ? <Code block>{s}</Code> : null)
  const loadChats = async () => patch({ chats: await review('chats') })
  const chatName = (id: string) =>
    m.chats.find((c) => c.id === id)?.title ?? t('Earlier Orca chat', '이전에 선택한 Orca 채팅')
  const send = async (draft: Draft, sent: (item: Review) => void) => {
    const g = generation
    patch({ sendError: '' })
    const { parentId, ...rest } = draft
    const item: Review = {
      ...rest,
      id: 'log-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
      answer: '',
      state: 'waiting',
      resolved: false,
      ...(parentId ? { parentId } : {})
    }
    try {
      await review('ask', { item, suggest: false })
    } catch (e) {
      if (g !== generation) throw e
      patch({
        sendError: String(e).includes('INVALID_QUESTION_OR_ATTACHMENT_SIZE')
          ? t(
              'Too long to send. Shorten the question or the attachment.',
              '내용이 너무 길어 보낼 수 없습니다. 질문이나 첨부 내용을 줄이세요.'
            )
          : t('Could not send: ', '질문을 보내지 못했습니다: ') + String(e)
      })
      return
    }
    sent(item)
  }
  const compose = (
    draft: Draft,
    change: (part: Partial<Draft>) => void,
    sent: (item: Review) => void,
    close: () => void,
    waiting = false
  ) => {
    const blocked =
      waiting || !draft.question.trim() || (!draft.logs.trim() && !draft.code)
    const submit = () => send(draft, sent)
    const fixed = draft.target === 'codex-readonly'
    return (
      <Stack gap="xs">
        {choose(
          t('Send to', '질문을 받을 에이전트'),
          draft.target,
          [
            { value: 'codex-readonly', label: t('New read-only Codex', '새 읽기 전용 Codex') },
            ...m.chats.map((c) => ({ value: c.id, label: 'Orca · ' + c.title })),
            ...(fixed || m.chats.some((c) => c.id === draft.target)
              ? []
              : [{ value: draft.target, label: chatName(draft.target) }])
          ],
          (target) => change({ target })
        )}
        <Text muted>
          {fixed
            ? t(
                'Starts a separate Codex that sees only this question. Agents already at work do not receive it.',
                '이 질문만 전달받는 별도의 Codex를 실행합니다. 이미 작업 중인 에이전트에게는 전달되지 않습니다.'
              )
            : t(
                'Sends a message to this chat, which keeps its own tools and permissions.',
                '선택한 채팅에 메시지를 보냅니다. 그 채팅의 도구와 권한이 그대로 적용됩니다.'
              )}
        </Text>
        <Textarea
          label={t('Question', '질문')}
          value={draft.question}
          onChange={(question) => change({ question })}
          onSubmit={() => {
            if (!blocked) void act(submit)
          }}
        />
        {m.sendError ? <Text>{m.sendError}</Text> : null}
        <Row gap="xs" wrap>
          {btn(t('Ask agent', '에이전트에 질문'), submit, blocked)}
          {btn(t('Refresh chats', '채팅 조회'), loadChats)}
          {btn(t('Close', '닫기'), close)}
        </Row>
      </Stack>
    )
  }
  const result = (item: Review) => {
    const chat = item.target === 'codex-readonly' ? '' : chatName(item.target)
    const states: Record<string, string> = {
      waiting: t('Waiting for an answer', '답변을 기다리는 중입니다'),
      answered: t('Answered', '답변을 받았습니다'),
      chat: t('Sent. Read the answer in that chat.', '질문을 전달했습니다. 답변은 해당 채팅에서 확인하세요'),
      needsChat: t('Delivery is uncertain. Check that chat.', '전달 여부를 확인하지 못했습니다. 해당 채팅을 확인하세요'),
      failed: t('No answer. You can ask again.', '답변을 받지 못했습니다. 다시 질문할 수 있습니다'),
      lost: t('This question is no longer available.', '질문 기록을 찾을 수 없습니다. 다시 질문하세요')
    }
    return (
      <Stack gap="xs">
        <Text>{item.question}</Text>
        <Text muted>
          {(chat || t('Read-only Codex', '읽기 전용 Codex')) + ' · ' + (states[item.state] ?? item.state)}
        </Text>
        {item.state === 'needsChat' ? null : code(item.answer)}
      </Stack>
    )
  }
  const draftFor = (id: string, draft: Draft | null) => {
    const { [id]: _, ...others } = read(model).followUps
    patch({ followUps: draft ? { ...others, [id]: draft } : others, sendError: '' })
  }
  /** Opens a record with a box to ask on from it. A failed question is asked again instead. */
  const followUp = (item: Review) => {
    patch({ review: item })
    if (read(model).followUps[item.id]) return
    const again = item.state === 'failed'
    const parentId = again ? item.parentId : item.id
    draftFor(item.id, {
      question: again ? item.question : '',
      logs: item.logs,
      target: item.target,
      code: item.code,
      ...(parentId ? { parentId } : {})
    })
  }
  const attachment = (
    <Stack gap="xs">
      <Textarea
        label={t('Question attachment', '질문 첨부')}
        value={m.evidence}
        onChange={(evidence) => patch({ evidence })}
      />
      <Row gap="xs" wrap>
        {m.asking ? null : (
          <Button
            size="sm"
            variant="outline"
            icon="agent"
            disabled={!m.evidence.trim() || m.busy}
            onPress={() => {
              patch({ asking: true, asked: null, sendError: '' })
              void act(loadChats)
            }}
          >
            {t('Ask about this', '이 내용으로 질문')}
          </Button>
        )}
        {btn(t('Share with editor', '에디터와 공유'), share, !m.evidence)}
        {btn(t('Import shared logs', '공유 로그 가져오기'), async () =>
          patch({ evidence: await review('attachment') })
        )}
      </Row>
      {m.asking ? (
        <Card title={t('Ask about this attachment', '첨부한 내용으로 질문')}>
          <Stack gap="xs">
            {compose(
              { question: m.question, logs: m.evidence, target: m.target, code: null },
              ({ question, target }) =>
                patch({
                  ...(question === undefined ? {} : { question }),
                  ...(target === undefined ? {} : { target })
                }),
              (asked) => patch({ asked }),
              () => patch({ asking: false, asked: null, sendError: '' }),
              m.asked?.state === 'waiting'
            )}
            {m.asked ? (
              <Stack gap="xs">
                {result(m.asked)}
                {btn(
                  t('Continue in question history', '질문 기록에서 이어서 질문'),
                  () => {
                    history()
                    followUp(m.asked!)
                  },
                  m.asked.state === 'waiting' || m.asked.state === 'lost'
                )}
              </Stack>
            ) : null}
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
  let body
  if (view === 'session') {
    body = (
      <Stack gap="sm">
        <Card title={t('Project and devices', '프로젝트 및 기기')}>
          <Stack gap="xs">
            {input(
              t('New project name', '새 프로젝트 이름'),
              m.projectName,
              (projectName) => patch({ projectName })
            )}
            {btn(
              t('Create Flutter app', 'Flutter 앱 생성'),
              async () => {
                await ide('createProject', { name: m.projectName })
                profile({ folder: m.projectName })
                patch({ notice: m.projectName + '/lib/main.dart' })
              },
              !m.projectName
            )}
            {btn(t('List emulators', '가상 기기 조회'), async () => {
              const emulators: Option[] = await ide('emulators')
              patch({
                emulators,
                emulator: emulators[0]?.value ?? '',
                notice: emulators.length
                  ? ''
                  : t(
                      'No available emulators',
                      '사용 가능한 가상 기기가 없습니다'
                    )
              })
            })}
            {choose(
              t('Virtual device', '가상 기기'),
              m.emulator,
              m.emulators,
              (emulator) => patch({ emulator })
            )}
            {btn(
              t('Boot device', '기기 부팅'),
              async () => {
                const g = generation
                const prior = await plugin.request('flutter.state')
                if (g !== generation) return
                await ide('launchEmulator', { id: m.emulator })
                bootScan = {
                  workspace: g,
                  known: new Set(prior.devices.map((d) => d.id)),
                  until: Date.now() + 90000,
                  next: 0
                }
                patch({
                  notice: t(
                    'Boot requested. Select the device in Run when it appears.',
                    '부팅을 요청했습니다. 실행 화면의 기기 목록에 나타나면 선택하세요.'
                  )
                })
              },
              !m.emulator
            )}
          </Stack>
        </Card>
        <Card title={t('Run configuration', '실행 구성')}>
          <Stack gap="xs">
            {choose(
              t('Saved profiles', '저장한 구성'),
              m.name,
              m.profiles.map((p) => option(p.name)),
              (name) => {
                const p = m.profiles.find((x) => x.name === name)
                if (p)
                  patch({
                    profile: p.value,
                    name,
                    args: JSON.stringify(p.value.args)
                  })
              }
            )}
            {btn(t('Read VS Code launch.json', 'VS Code launch.json 읽기'), async () => {
              const launch: LaunchConfig[] = await ide('launchConfigs')
              patch({
                launch,
                launchName: '',
                notice: launch.length
                  ? ''
                  : t(
                      'No Dart launch configuration in .vscode/launch.json',
                      '.vscode/launch.json에 Dart 실행 구성이 없습니다'
                    )
              })
            })}
            {m.launch.length
              ? choose(
                  t('VS Code configurations', 'VS Code 구성'),
                  m.launchName,
                  m.launch.map((c) => ({
                    value: c.name,
                    label: c.error ? c.name + ' · ' + c.error : c.name
                  })),
                  (launchName) => {
                    const c = m.launch.find((row) => row.name === launchName)
                    if (!c?.profile) {
                      patch({ notice: (c?.name ?? '') + ' · ' + (c?.error ?? '') })
                      return
                    }
                    // launch.json rarely names a device; keep the one that is chosen here.
                    const value = {
                      ...c.profile,
                      device: c.profile.device || m.profile.device
                    }
                    patch({
                      launchName,
                      name: launchName,
                      profile: value,
                      args: JSON.stringify(value.args),
                      notice: c.ignored.length
                        ? t('Not applied: ', '적용하지 않은 설정: ') + c.ignored.join(', ')
                        : ''
                    })
                  }
                )
              : null}
            {input(t('Configuration name', '구성 이름'), m.name, (name) =>
              patch({ name })
            )}
            {input(
              t('Package directory', '패키지 디렉터리'),
              m.profile.folder,
              (folder) => profile({ folder })
            )}
            {input(t('Entry point', '엔트리포인트'), m.profile.entry, (entry) =>
              profile({ entry })
            )}
            {input(
              t('Flutter SDK directory', 'Flutter SDK 경로'),
              m.profile.sdk ?? '',
              (sdk) => profile({ sdk })
            )}
            {input(t('Device ID', '기기 ID'), m.profile.device, (device) =>
              profile({ device })
            )}
            {input('Flavor', m.profile.flavor, (flavor) => profile({ flavor }))}
            {choose(
              t('Mode', '모드'),
              m.profile.mode,
              ['debug', 'profile', 'release'].map(option),
              (mode) => profile({ mode })
            )}
            {input(
              t('Arguments (JSON array)', '추가 인자 (JSON 배열)'),
              m.args,
              (args) => patch({ args })
            )}
            <Checkbox
              label={t('Reload after save', '저장 후 리로드')}
              checked={m.profile.autoReload}
              onChange={(autoReload) => profile({ autoReload })}
            />
            <Row wrap>
              {btn(
                t('Save profile', '구성 저장'),
                async () => {
                  await ide('saveProfile', { name: m.name, profile: data() })
                  patch({ profiles: await ide('profiles') })
                },
                !m.name
              )}
              {btn(t('Launch', '실행'), async () =>
                patch({ runId: await ide('start', { profile: data() }) })
              )}
            </Row>
          </Stack>
        </Card>
        <Card title={t('App session', '앱 세션')}>
          <Stack gap="xs">
            {choose(
              t('Session', '세션'),
              m.runId,
              m.runs.map((s) => ({
                value: s.id,
                label:
                  s.profile.folder +
                  ' · ' +
                  s.profile.device +
                  ' · ' +
                  s.id.slice(0, 6)
              })),
              (id) => {
                void act(async () => {
                  await ide('selectSession', { id })
                  patch({ runId: id })
                })
              }
            )}
            {r ? (
              <Text>
                {[r.state, r.debug, r.error].filter(Boolean).join(' · ')}
              </Text>
            ) : null}
            <Row wrap>
              {btn(
                'Hot Reload',
                () => run('reload'),
                r?.state !== 'running' || r.profile.mode !== 'debug'
              )}
              {btn(
                'Hot Restart',
                () => run('restart'),
                r?.state !== 'running' || r.profile.mode !== 'debug'
              )}
              {btn(
                t('Stop', '중지'),
                () => run('stop'),
                !r || ['stopped', 'failed', 'disconnected'].includes(r.state)
              )}
              {btn(
                t('Reload this session on save', '저장 시 이 세션 선택'),
                () => run('selectSave'),
                r?.state !== 'running'
              )}
              {btn(
                'Inspector / DevTools',
                () => shell.openExternal(r!.inspectorUrl!),
                !r?.inspectorUrl
              )}
            </Row>
            {r?.inspectorUrl && sourceNote(r, ko) ? <Text>{sourceNote(r, ko)}</Text> : null}
            {choose(
              t('DevTools screen', 'DevTools 화면'),
              m.devPage,
              ['performance', 'cpu-profiler', 'memory', 'network'].map(option),
              (devPage) => patch({ devPage })
            )}
            {btn(
              t('Open analysis screen', '분석 화면 열기'),
              async () =>
                shell.openExternal(
                  await ide('inspect', { id: m.runId, page: m.devPage })
                ),
              !r?.inspectorUrl
            )}
            {code(r?.logs.join('\n') ?? '')}
            {btn(
              t('Attach output', '출력 첨부'),
              () => patch({ evidence: redact(r!.logs.join('\n')) }),
              !r?.logs.length
            )}
            {btn(
              'Logcat',
              () => {
                patch({ serial: r?.device ?? m.serial, uid: '', apps: [] })
                set(mode, 'logcat')
              },
              !r
            )}
          </Stack>
        </Card>
        <Card title={t('Debugger', '디버거')}>
          <Stack gap="xs">
            {input(
              t('Breakpoint file', '브레이크포인트 파일'),
              m.bpFile,
              (bpFile) => patch({ bpFile })
            )}
            {input(t('Line', '줄'), m.bpLine, (bpLine) => patch({ bpLine }))}
            <Row wrap>
              {btn(
                t('Attach debugger', '디버거 연결'),
                () => run('attach'),
                !r?.vm || r.debug !== 'off'
              )}
              {btn(
                t('Toggle breakpoint', '브레이크포인트 전환'),
                async () => {
                  const b = await ide('breakpoint', {
                    id: m.runId,
                    file: m.bpFile,
                    condition: m.condition,
                    line: Number(m.bpLine)
                  })
                  patch({
                    debugText: b
                      .map((v: any) => (v.verified ? '● ' : '○ ') + v.line)
                      .join(' ')
                  })
                }
              )}
              {['pause', 'continue', 'next', 'stepIn', 'stepOut'].map(
                (method) =>
                  btn(
                    (
                      {
                        pause: 'Pause',
                        continue: 'Continue',
                        next: 'Step over',
                        stepIn: 'Step in',
                        stepOut: 'Step out'
                      } as Record<string, string>
                    )[method],
                    async () => {
                      const threads = await dap('threads')
                      const thread =
                        threads.threads.find((x: any) => x.id === r?.thread) ??
                        threads.threads[0]
                      if (thread) await dap(method, { threadId: thread.id })
                    },
                    method === 'pause'
                      ? r?.debug !== 'running'
                      : r?.debug !== 'paused'
                  )
              )}
            </Row>
            {input(
              t('Breakpoint condition', '중단점 조건'),
              m.condition,
              (condition) => patch({ condition })
            )}
            {choose(
              t('Break on exceptions', '예외 중단'),
              r?.exceptions ?? 'None',
              ['None', 'Unhandled', 'All'].map(option),
              (exceptions) => {
                void act(async () => {
                  await dap('setExceptionBreakpoints', {
                    filters: exceptions === 'None' ? [] : [exceptions]
                  })
                })
              }
            )}
            {input(
              t('Watch expression', '조사식'),
              m.expression,
              (expression) => patch({ expression })
            )}
            {btn(
              t('Watch in top frame', '최상위 프레임에서 조사'),
              async () => {
                const value = await dap('evaluate', {
                  expression: m.expression,
                  frameId: m.frames[0].id,
                  context: 'watch'
                })
                if (read(model).frameKey === m.frameKey)
                  patch({
                    watchSession: m.runId,
                    watchExpression: m.expression,
                    watchValue: value.result
                  })
              },
              !m.expression || !m.frames.length
            )}
            {m.watchSession === m.runId && m.watchExpression ? (
              <Row wrap>
                <Text>{m.watchExpression + ' = ' + (m.watchValue || '…')}</Text>
                {btn(t('Remove watch', '조사식 해제'), () =>
                  patch({
                    watchExpression: '',
                    watchValue: '',
                    watchSession: ''
                  })
                )}
              </Row>
            ) : null}
            {code(m.debugText)}
            {m.frames.map((f) => (
              <Row wrap>
                {btn(f.name + ' · ' + f.line, async () => {
                  const scopes = await dap('scopes', { frameId: f.id })
                  const out = []
                  for (const s of scopes.scopes) {
                    const v = await dap('variables', {
                      variablesReference: s.variablesReference,
                      count: 100
                    })
                    out.push(
                      s.name,
                      ...v.variables.map((x: any) => x.name + ' = ' + x.value)
                    )
                  }
                  if (read(model).frameKey === m.frameKey)
                    patch({ variables: out.join('\n') })
                })}
                {f.source?.path
                  ? btn(t('Open source', '소스 열기'), () =>
                      ide('reveal', {
                        file: f.source!.path,
                        line: f.line - 1,
                        character: Math.max(0, f.column - 1)
                      })
                    )
                  : null}
              </Row>
            ))}
            {code(m.variables)}
          </Stack>
        </Card>
        {attachment}
      </Stack>
    )
  } else if (view === 'tests') {
    body = (
      <Stack gap="sm">
        {input(
          t('Package directory', '패키지 디렉터리'),
          m.profile.folder,
          (folder) => profile({ folder })
        )}
        {btn(t('Discover test files', '테스트 파일 찾기'), async () => {
          const testFiles: string[] = await ide('testFiles', {
            folder: m.profile.folder
          })
          patch({
            testFiles,
            testFile: testFiles[0] ?? '',
            testName: '',
            testCases: [],
            notice: testFiles.length
              ? ''
              : t('No tests found', '테스트 파일이 없습니다')
          })
        })}
        {m.testFiles.length
          ? choose(
              t('Discovered files', '발견한 파일'),
              m.testFile,
              m.testFiles.map(option),
              (testFile) => patch({ testFile, testName: '', testCases: [] })
            )
          : null}
        {btn(
          t('Discover test cases', '테스트 사례 찾기'),
          async () => {
            const testCases = await ide('declarations', {
              folder: m.profile.folder,
              file: m.testFile,
              sdk: m.profile.sdk ?? ''
            })
            patch({
              testCases,
              testName: testCases[0]?.name ?? '',
              notice: testCases.length
                ? ''
                : t(
                    'Run the whole file for dynamic tests',
                    '동적 테스트는 파일 단위로 실행하세요'
                  )
            })
          },
          !m.testFile
        )}
        {m.testCases.length
          ? choose(
              t('Discovered cases', '발견한 사례'),
              m.testName,
              m.testCases.map((c) => option(c.name)),
              (testName) => patch({ testName })
            )
          : null}
        <Checkbox
          label={t('Collect coverage', '커버리지 수집')}
          checked={m.coverage}
          onChange={(coverage) => patch({ coverage })}
        />
        {input(t('Test file', '테스트 파일'), m.testFile, (testFile) =>
          patch({ testFile, testCases: [], testName: '' })
        )}
        {input(
          t('Exact test name', '테스트 이름 전체'),
          m.testName,
          (testName) => patch({ testName })
        )}
        <Row wrap>
          {btn(t('Run tests', '테스트 실행'), () =>
            startTest(m.profile.folder, m.testFile, m.testName)
          )}
          {btn(
            t('Cancel', '취소'),
            () => ide('cancelTest', { id: m.testId }),
            test?.state !== 'running'
          )}
        </Row>
        {choose(
          t('Test run', '테스트 실행 기록'),
          m.testId,
          m.tests.map((s) => ({
            value: s.id,
            label: (s.file || s.folder || '.') + ' · ' + s.id.slice(0, 6)
          })),
          (testId) => {
            patch({
              testId,
              page: 0,
              testDetail: null,
              coverFile: 0,
              coverChunk: 0
            })
            void refresh()
          }
        )}
        {test ? (
          <Text>
            {test.state} · {test.total}
          </Text>
        ) : null}
        {(test?.coverage ?? []).map((c) => (
          <Stack gap="xs">
            <Text>
              {c.file + ' · ' + (c.total - c.missedCount) + '/' + c.total}
            </Text>
            <Row wrap>
              {c.missed.map((line) =>
                btn(t('Missed L', '미실행 L') + line, () =>
                  ide('reveal', {
                    file: c.source,
                    line: line - 1
                  })
                )
              )}
            </Row>
            <Row wrap>
              {m.coverChunk > 0
                ? btn(t('Previous lines', '이전 줄'), () =>
                    patch({ coverChunk: m.coverChunk - 1 })
                  )
                : null}
              {(m.coverChunk + 1) * 40 < c.missedCount
                ? btn(t('Next lines', '다음 줄'), () =>
                    patch({ coverChunk: m.coverChunk + 1 })
                  )
                : null}
              {m.coverFile > 0
                ? btn(t('Previous source', '이전 파일'), () =>
                    patch({ coverFile: m.coverFile - 1, coverChunk: 0 })
                  )
                : null}
              {m.coverFile + 1 < (test?.coverageFiles ?? 0)
                ? btn(t('Next source', '다음 파일'), () =>
                    patch({ coverFile: m.coverFile + 1, coverChunk: 0 })
                  )
                : null}
            </Row>
          </Stack>
        ))}
        {code(test?.output ?? '')}
        {(test?.cases ?? []).map((c) => (
          <Row wrap>
            {c.error ? (
              btn(c.state + ' · ' + c.name, async () =>
                patch({
                  testDetail: await ide('case', {
                    id: m.testId,
                    caseId: c.caseId
                  })
                })
              )
            ) : (
              <Text>
                {c.state} · {c.name}
              </Text>
            )}
            {c.state === 'failed'
              ? btn(
                  c.duplicate
                    ? t('Rerun file', '파일 재실행')
                    : t('Rerun failure', '실패 재실행'),
                  () =>
                    startTest(test!.folder, c.file, c.duplicate ? '' : c.name)
                )
              : null}
          </Row>
        ))}
        <Row wrap>
          {m.page > 0 ? btn('←', () => patch({ page: m.page - 1 })) : null}
          {test && (m.page + 1) * 30 < test.total
            ? btn('→', () => patch({ page: m.page + 1 }))
            : null}
        </Row>
        {m.testDetail ? (
          <Stack gap="xs">
            {code(m.testDetail.error)}
            <Row wrap>
              {m.testDetail.location
                ? btn(t('Open failure location', '실패 위치 열기'), () =>
                    ide('reveal', m.testDetail!.location)
                  )
                : null}
              {btn(t('Attach failure', '실패 내용 첨부'), () =>
                patch({
                  evidence: redact(m.testDetail!.name + '\n' + m.testDetail!.error)
                })
              )}
            </Row>
          </Stack>
        ) : null}
        {attachment}
      </Stack>
    )
  } else if (view === 'agents') {
    const follow = m.review ? m.followUps[m.review.id] : undefined
    const change = (part: Partial<Draft>) => {
      const id = m.review!.id
      const draft = read(model).followUps[id]
      if (draft) patch({ followUps: { ...read(model).followUps, [id]: { ...draft, ...part } } })
    }
    body = (
      <Stack gap="sm">
        <Card
          title={t('Question history', '질문 기록')}
          description={t(
            'Start a question where you see the problem: Ask about this under Run, or Cmd/Ctrl+K on code in Dart Navigator.',
            '새 질문은 문제를 확인한 화면에서 시작합니다. 실행 메뉴에서는 이 내용으로 질문을 누르고, 코드는 Dart Navigator에서 Cmd/Ctrl+K를 누르세요.'
          )}
        >
          <Stack gap="xs">
            <Checkbox
              label={t('Show resolved', '해결된 질문 보기')}
              checked={m.resolved}
              onChange={(resolved) => patch({ resolved })}
            />
            {choose(
              t('Past questions', '지난 질문'),
              m.review?.id ?? '',
              m.reviews
                .filter((r) => !r.resolved || m.resolved)
                .map((r) => ({ value: r.id, label: r.question })),
              (id) => {
                void act(async () => {
                  const r = await review('get', { id })
                  patch({ review: r, sendError: '' })
                })
              }
            )}
            {m.review ? (
              <Stack gap="xs">
                {result(m.review)}
                <Row wrap>
                  {btn(
                    m.review.state === 'failed'
                      ? t('Ask again', '다시 질문')
                      : t('Follow up', '후속 질문'),
                    async () => {
                      followUp(m.review!)
                      await loadChats()
                    },
                    m.review.state === 'waiting' || Boolean(m.followUps[m.review.id])
                  )}
                  {btn(
                    t('Pin', '고정'),
                    async () => {
                      await review('save', { action: 'pin', item: m.review })
                      patch({ review: await review('get', { id: m.review!.id }) })
                    },
                    m.review.state === 'waiting'
                  )}
                  {btn(
                    m.review.resolved
                      ? t('Reopen', '재열기')
                      : t('Resolve', '해결'),
                    async () => {
                      await review('save', {
                        action: 'pin',
                        item: { ...m.review, resolved: !m.review!.resolved }
                      })
                      patch({ review: await review('get', { id: m.review!.id }) })
                    }
                  )}
                  {btn(t('Delete', '삭제'), async () => {
                    await review('save', { action: 'delete', item: m.review })
                    draftFor(m.review!.id, null)
                    patch({ review: null })
                  })}
                </Row>
                {follow ? (
                  <Stack gap="xs">
                    {follow.code ? <Text muted>{t('Code: ', '첨부한 코드: ') + follow.code.path}</Text> : null}
                    {code(follow.code?.text ?? '')}
                    <Textarea
                      label={t('Question attachment', '질문 첨부')}
                      value={follow.logs}
                      onChange={(logs) => change({ logs })}
                    />
                    {compose(
                      follow,
                      change,
                      (item) => {
                        draftFor(m.review!.id, null)
                        patch({ review: item })
                      },
                      () => draftFor(m.review!.id, null)
                    )}
                  </Stack>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
        </Card>
      </Stack>
    )
  } else {
    const visible = m.rows.filter(
      (r) =>
        r.text.toLowerCase().includes(m.filter.toLowerCase()) &&
        (!m.level || new RegExp('\\s' + m.level + '\\s+[^:]+:').test(r.text))
    )
    const end = Math.max(0, visible.length - m.offset)
    const shown = visible.slice(Math.max(0, end - 40), end)
    const apps = async (serial: string) => {
      const options = serial ? await review('apps', { serial }) : []
      patch({ serial, apps: options, uid: options[0]?.uid ?? '' })
    }
    const append = (rows: RowData[]) =>
      patch({
        evidence: [
          m.evidence,
          '[' + (m.status.split(' · ')[0] || m.serial) + ']',
          ...rows.map((r) => r.text)
        ]
          .filter(Boolean)
          .join('\n'),
        selected: []
      })
    body = (
      <Stack gap="xs">
        {btn(t('Refresh devices', '기기 조회'), async () => {
          const devices = await review('devices')
          patch({ devices })
          await apps(devices.includes(m.serial) ? m.serial : (devices[0] ?? ''))
        })}
        {choose(
          t('Android device', 'Android 기기'),
          m.serial,
          m.devices.map(option),
          (s) => {
            void act(() => apps(s))
          }
        )}
        {choose(
          t('Android application', 'Android 앱'),
          m.uid,
          [
            { value: '', label: t('Entire device', '기기 전체') },
            ...m.apps.map((a) => ({ value: a.uid, label: a.name }))
          ],
          (uid) => patch({ uid })
        )}
        <Row wrap>
          {btn(
            t('Start collection', '수집 시작'),
            async () =>
              logs(
                await review('logs', {
                  action: 'start',
                  serial: m.serial,
                  uid: m.uid,
                  after: m.cursor,
                  streamId: m.stream
                })
              ),
            !m.serial
          )}
          {btn(
            t('Stop', '중지'),
            async () =>
              logs(
                await review('logs', {
                  action: 'stop',
                  after: m.cursor,
                  streamId: m.stream
                })
              ),
            !m.stream
          )}
          {btn(
            m.paused
              ? t('Resume view', '표시 재개')
              : t('Pause view', '표시 일시정지'),
            () => patch({ paused: !m.paused })
          )}
        </Row>
        {m.status ? <Text>{m.status}</Text> : null}
        {input(t('Filter logs', '로그 필터'), m.filter, (filter) =>
          patch({ filter, offset: 0 })
        )}
        {choose(
          t('Priority', '로그 레벨'),
          m.level,
          [
            { value: '', label: t('All', '전체') },
            ...'VDIWEF'.split('').map(option)
          ],
          (level) => patch({ level, offset: 0 })
        )}
        {shown.map((r) => (
          <Checkbox
            label={r.text || ' '}
            checked={m.selected.some((s) => s.seq === r.seq)}
            onChange={(v) =>
              patch({
                selected: v
                  ? [...m.selected, r]
                  : m.selected.filter((s) => s.seq !== r.seq)
              })
            }
          />
        ))}
        <Row wrap>
          {btn('←', () => patch({ offset: m.offset + 40 }), end <= 40)}
          {btn(
            '→',
            () => patch({ offset: Math.max(0, m.offset - 40) }),
            !m.offset
          )}
          {btn(
            t('Attach selected', '선택 행 첨부'),
            () => append([...m.selected].sort((a, b) => a.seq - b.seq)),
            !m.selected.length || m.selected.length > 200
          )}
          {btn(t('Recent error', '최근 오류'), () => {
            const i = m.rows
              .map((row) => /\s[EF]\s+[^:]+:/.test(row.text))
              .lastIndexOf(true)
            if (i < 0)
              throw Error(t('No error in buffer', '버퍼에 오류가 없습니다'))
            const pid = (s: string) => /^\S+\s+\S+\s+(\d+\s+\d+)/.exec(s)?.[1]
            let first = i
            while (
              first > 0 &&
              i - first < 49 &&
              pid(m.rows[i].text) &&
              pid(m.rows[first - 1].text) === pid(m.rows[i].text)
            )
              first--
            append(m.rows.slice(first, i + 1))
          })}
        </Row>
        {attachment}
      </Stack>
    )
  }
  return (
    <Stack gap="xs">
      {m.notice ? <Text>{m.notice}</Text> : null}
      {body}
    </Stack>
  )
}
