import {
  atom,
  read,
  set,
  Badge,
  Button,
  Callout,
  Card,
  Input,
  List,
  ListItem,
  plugin,
  shell,
  Textarea,
  Row,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { ide, review, scopeKey } from './panel-tools'
import type { WorkCheck, WorkStatus } from './work-status'
import type { PullRequest } from './team'
import type { AgentProgress, AgentRow, PlanRow } from './agent-progress'

const blank = () => ({
  scope: '',
  status: null as WorkStatus | null,
  comments: 0,
  goal: '',
  /** undefined until the person asks for it. */
  pr: undefined as PullRequest | null | undefined,
  asking: false,
  issues: { branch: '', keys: [] as string[], urls: [] as string[] },
  issue: '',
  summary: '',
  agents: null as AgentProgress | null,
  agentsError: '',
  error: ''
})
const model = atom('flutter.work', blank())
const patch = (part: Partial<ReturnType<typeof blank>>) => set(model, { ...read(model), ...part })

let loading = false
export async function refreshWork() {
  const scope = scopeKey()
  if (loading || !scope) return
  loading = true
  if (read(model).scope !== scope) set(model, { ...blank(), scope })
  try {
    const [status, comments, issues] = await Promise.all([
      ide('work', { op: 'status' }) as Promise<WorkStatus>,
      review('list').catch(() => []),
      ide('issues')
    ])
    if (scopeKey() !== scope) return
    const m = read(model)
    const moved = m.issues.branch !== issues.branch
    patch({
      status,
      issues,
      ...(moved ? { pr: undefined, summary: '' } : {}),
      comments: comments.filter((r: { pinned: boolean; resolved: boolean }) => r.pinned && !r.resolved)
        .length,
      goal: m.status ? m.goal : String(status.goal ?? ''),
      error: ''
    })
  } catch (e) {
    if (scopeKey() === scope) patch({ error: String(e) })
  } finally {
    loading = false
  }
}
let asked = { scope: '', at: 0 },
  asking = false
/** Asks Orca, which starts a few short commands, so not on every refresh. */
export async function refreshAgents() {
  const scope = scopeKey()
  if (asking || !scope || (asked.scope === scope && Date.now() - asked.at < 10000)) return
  asking = true
  try {
    const agents = (await ide('agents')) as AgentProgress
    if (scopeKey() === scope && read(model).scope === scope) patch({ agents, agentsError: '' })
  } catch (e) {
    if (scopeKey() === scope && read(model).scope === scope) patch({ agents: null, agentsError: String(e) })
  } finally {
    asked = { scope, at: Date.now() }
    asking = false
  }
}
export function setupWork(ctx: PanelContext, active: () => boolean) {
  let timer: ReturnType<typeof setTimeout>
  const tick = async () => {
    if (ctx.signal.aborted) return
    if (active() && read(ctx.visible)) {
      await refreshWork()
      void refreshAgents()
    }
    if (!ctx.signal.aborted) timer = setTimeout(tick, read(model).status?.running ? 1200 : 4000)
  }
  timer = setTimeout(tick, 1000)
  ctx.subscriptions.push({ dispose: () => clearTimeout(timer) })
}
async function act(op: string, params: object = {}) {
  try {
    await ide('work', { op, ...params })
    await refreshWork()
  } catch (e) {
    patch({ error: String(e) })
  }
}
async function saveIssue(change: { add?: string; remove?: string }) {
  try {
    patch({ issues: await ide('issues', change), error: '', ...(change.add ? { issue: '' } : {}) })
  } catch (e) {
    patch({ error: String(e) })
  }
}

type Row = Omit<WorkCheck, 'id'> & { id: WorkCheck['id'] | 'comments' }
/** The checks with the pinned questions, which another part of the plugin stores. */
export function workRows(status: WorkStatus, comments: number): Row[] {
  return comments
    ? [
        ...status.checks,
        { id: 'comments', required: true, state: 'failed', count: comments, extra: 0, items: [], at: null }
      ]
    : status.checks
}
/** Required checks that passed for the current code, and how many there are. */
export function workScore(rows: Row[]) {
  const needed = rows.filter((r) => r.required && r.state !== 'none')
  return { done: needed.filter((r) => r.state === 'passed').length, total: needed.length }
}
const names: Record<Row['id'], [string, string]> = {
  format: ['Formatting', '서식'],
  analysis: ['Analysis errors', '분석 오류'],
  tests: ['Tests', '테스트'],
  l10n: ['Missing translations', '번역 누락'],
  generated: ['Generated code', '생성 코드'],
  tasks: ['Change checklist', '변경 체크리스트'],
  coverage: ['Coverage', '커버리지'],
  comments: ['Open questions', '해결하지 않은 질문']
}
const states: Record<WorkCheck['state'], [string, string]> = {
  passed: ['Passed', '통과'],
  failed: ['Needs work', '확인 필요'],
  running: ['Running', '확인 중'],
  unchecked: ['Not checked', '확인 전'],
  outdated: ['Code changed', '다시 확인 필요'],
  none: ['Nothing to check', '대상 없음']
}
const tones = {
  passed: 'success',
  failed: 'danger',
  running: 'accent',
  unchecked: 'neutral',
  outdated: 'warning',
  none: 'neutral'
} as const

export function workDetail(row: Row, goal: number | null, ko: boolean) {
  const t = (en: string, kr: string) => (ko ? kr : en)
  if (row.state === 'running') return ''
  const checked = row.state === 'passed' || row.state === 'failed' || row.state === 'outdated'
  switch (row.id) {
    case 'format':
      return !checked
        ? t('Changed Dart files', '변경한 Dart 파일을 검사합니다')
        : row.count
          ? t(`${row.count} of ${row.extra} files to format`, `${row.extra}개 파일 중 ${row.count}개에 서식 적용 필요`)
          : t(`${row.extra} changed files`, `변경한 파일 ${row.extra}개`)
    case 'analysis':
      return !checked
        ? t('The whole workspace', '워크스페이스 전체를 분석합니다')
        : t(`${row.count} errors, ${row.extra} other issues`, `오류 ${row.count}개, 경고와 정보 ${row.extra}개`)
    case 'tests':
      return row.state === 'none'
        ? t('The changed packages have no tests', '변경한 패키지에 테스트가 없습니다')
        : !checked
          ? t('Packages with changes', '변경한 패키지의 테스트를 실행합니다')
          : t(`${row.extra} passed, ${row.count} failed`, `통과 ${row.extra}개, 실패 ${row.count}개`)
    case 'coverage': {
      if (row.at === null) return t(`Goal ${goal}%`, `목표 ${goal}%`)
      const parts = [t(`All ${row.count}%`, `전체 ${row.count}%`)]
      if (row.extra >= 0) parts.push(t(`changed files ${row.extra}%`, `변경한 파일 ${row.extra}%`))
      if (goal !== null) parts.push(t(`goal ${goal}%`, `목표 ${goal}%`))
      return parts.join(' · ')
    }
    case 'l10n':
      return row.count ? t(`${row.count} missing keys`, `누락된 키 ${row.count}개`) : ''
    case 'generated':
      return row.state === 'failed'
        ? t('Generated files are missing', '생성된 파일이 없습니다')
        : row.state === 'unchecked'
          ? t('Older than their sources', '원본보다 오래되어 다시 생성해야 할 수 있습니다')
          : ''
    case 'tasks':
      return row.count ? t(`${row.count} unfinished changes`, `끝나지 않은 변경 ${row.count}개`) : ''
    case 'comments':
      return t(`${row.count} pinned`, `고정한 질문 ${row.count}개`)
  }
}

const outcomes: Record<string, [string, string]> = {
  APPROVED: ['approved', '승인'],
  CHANGES_REQUESTED: ['changes requested', '변경 요청'],
  REVIEW_REQUIRED: ['review required', '리뷰 필요'],
  COMMENTED: ['commented', '의견'],
  DISMISSED: ['dismissed', '무효'],
  PENDING: ['pending', '대기'],
  OPEN: ['open', '열림'],
  MERGED: ['merged', '병합됨'],
  CLOSED: ['closed', '닫힘']
}
const outcome = (value: string, ko: boolean) => outcomes[value]?.[ko ? 1 : 0] ?? value
function prLine(pr: PullRequest, ko: boolean) {
  const { passed, failed, pending } = pr.checks
  return [
    pr.draft ? (ko ? '초안' : 'draft') : outcome(pr.state, ko),
    pr.decision && outcome(pr.decision, ko),
    passed + failed + pending
      ? ko
        ? `CI 통과 ${passed}개, 실패 ${failed}개, 진행 중 ${pending}개`
        : `CI ${passed} passed, ${failed} failed, ${pending} running`
      : ko
        ? 'CI 없음'
        : 'no CI'
  ]
    .filter(Boolean)
    .join(' · ')
}
/** What was checked and what was not, to paste into a pull request or an issue. */
export function workSummary(
  rows: Row[],
  status: WorkStatus,
  issues: string[],
  pr: PullRequest | null | undefined,
  ko: boolean
) {
  const lines = [ko ? '## 검증 결과' : '## Verification', '']
  for (const row of rows) {
    const detail = workDetail(row, status.goal, ko)
    const measured = row.id === 'coverage' && status.goal === null
    lines.push(
      `- ${names[row.id][ko ? 1 : 0]}: ` +
        (measured && row.state === 'passed' ? detail : states[row.state][ko ? 1 : 0] + (detail ? ` (${detail})` : ''))
    )
  }
  if (issues.length) lines.push('', ko ? '## 관련 이슈' : '## Issues', '', ...issues.map((url) => '- ' + url))
  if (pr) lines.push('', `PR: ${pr.url}`)
  return lines.join('\n')
}

const toolNames: Record<string, [string, string]> = {
  Bash: ['Running a command', '명령 실행'],
  Edit: ['Editing files', '파일 수정'],
  Write: ['Editing files', '파일 수정'],
  Read: ['Reading files', '파일 읽기'],
  Grep: ['Searching', '검색'],
  Glob: ['Searching', '검색'],
  Agent: ['Working with a helper agent', '하위 에이전트 실행'],
  Task: ['Working with a helper agent', '하위 에이전트 실행'],
  WebFetch: ['Reading the web', '웹 조회'],
  WebSearch: ['Reading the web', '웹 조회']
}
const agentStates = {
  waiting: { tone: 'warning', label: ['Needs you', '응답 필요'] },
  working: { tone: 'accent', label: ['Working', '작업 중'] },
  background: { tone: 'accent', label: ['Running in background', '백그라운드 실행 중'] },
  done: { tone: 'neutral', label: ['Done', '완료'] }
} as const
const stuckStates = {
  decision: { tone: 'warning', label: ['Needs a decision', '결정 필요'] },
  blocked: { tone: 'warning', label: ['Blocked', '막힘'] },
  failed: { tone: 'danger', label: ['Failed', '실패'] }
} as const

function elapsed(ms: number, ko: boolean) {
  const minutes = Math.floor(ms / 60000)
  if (minutes < 60) return ko ? `${minutes}분` : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? (ko ? `${hours}시간` : `${hours} h`) : ko ? `${Math.floor(hours / 24)}일` : `${Math.floor(hours / 24)} d`
}
export function agentLine(a: AgentRow, now: number, ko: boolean) {
  const recent = now - a.since < 60000,
    time = elapsed(now - a.since, ko)
  const when = !a.since
    ? ''
    : a.state === 'done'
      ? recent ? (ko ? '방금' : 'just now') : ko ? time + ' 전' : time + ' ago'
      : a.state === 'background'
        ? recent ? (ko ? '방금 답변 완료' : 'answered just now') : ko ? time + ' 전 답변 완료' : `answered ${time} ago`
        : recent ? (ko ? '방금 시작' : 'just started') : ko ? time + '째' : 'for ' + time
  return [
    a.workspace,
    when,
    a.helpers && (ko ? `하위 에이전트 ${a.helpers}개 실행 중` : `${a.helpers} helper agents running`),
    a.commands && (ko ? `백그라운드 명령 ${a.commands}개 실행 중` : `${a.commands} background commands running`)
  ]
    .filter(Boolean)
    .join(' · ')
}
function progressCard(agents: AgentProgress | null, error: string, plans: PlanRow[], ko: boolean) {
  const t = (en: string, kr: string) => (ko ? kr : en)
  const count = (key: string, title: string, from: string, done: number, total: number) => (
    <Stack key={key} gap="xs">
      <Text weight="medium">{title}</Text>
      <Text size="sm" muted>
        {total
          ? from + t(`: ${done} of ${total} done`, ` ${total}개 중 ${done}개 완료`)
          : t('No tasks yet', '아직 작업이 없습니다')}
      </Text>
    </Stack>
  )
  return (
    <Card
      title={t('Agent progress', '에이전트 진행 상황')}
      description={t(
        'Read from Orca and from the checklists changed on this branch.',
        'Orca의 상태와 이 브랜치에서 변경한 체크리스트를 자동으로 읽습니다.'
      )}
    >
      <Stack gap="sm">
        {error ? (
          <Text size="sm" muted>
            {t('Could not read agents: ', '에이전트 상태를 읽지 못했습니다: ') + error}
          </Text>
        ) : !agents ? (
          <Text size="sm" muted>
            {t('Reading agents…', '에이전트를 확인하고 있습니다')}
          </Text>
        ) : null}
        {agents?.runs.flatMap((r) =>
          r.stuck.map((s, i) => (
            <Row key={r.id + i} gap="xs" align="center" wrap>
              <Badge tone={stuckStates[s.state].tone}>{stuckStates[s.state].label[ko ? 1 : 0]}</Badge>
              <Text size="sm">{s.text}</Text>
            </Row>
          ))
        )}
        {agents?.agents.map((a) => {
          const tool = toolNames[a.tool]?.[ko ? 1 : 0] ?? a.tool
          return (
            <Stack key={a.id} gap="xs">
              <Row gap="xs" align="center" wrap>
                <Badge tone={agentStates[a.state].tone}>{agentStates[a.state].label[ko ? 1 : 0]}</Badge>
                <Text weight="medium">{a.title}</Text>
              </Row>
              <Text size="sm" muted>
                {agentLine(a, Date.now(), ko)}
              </Text>
              {tool ? (
                <Text size="xs" muted>
                  {t('Now: ', '지금: ') + tool + (a.detail ? ' · ' + a.detail : '')}
                </Text>
              ) : null}
            </Stack>
          )
        })}
        {agents && !agents.agents.length ? (
          <Text size="sm" muted>
            {t('No agent worked here in the last day', '최근 하루 동안 이 프로젝트에서 작업한 에이전트가 없습니다')}
          </Text>
        ) : null}
        {agents?.runs.map((r) => count(r.id, r.title, t('Orca tasks', '오케스트레이션 작업'), r.done, r.total))}
        {plans.slice(0, 8).map((p) => count(p.file, p.file, t('Checklist', '체크리스트'), p.done, p.total))}
        {plans.length > 8 ? (
          <Text size="xs" muted>
            {t(`${plans.length - 8} more checklists`, `외 체크리스트 ${plans.length - 8}개`)}
          </Text>
        ) : null}
      </Stack>
    </Card>
  )
}

export function workContent(ko: boolean) {
  const m = read(model)
  const t = (en: string, kr: string) => (ko ? kr : en)
  const { status } = m
  if (!status)
    return m.error ? (
      <Callout tone="danger">
        <Text size="xs">{m.error}</Text>
      </Callout>
    ) : (
      <Text muted>{t('Reading the workspace…', '워크스페이스를 확인하고 있습니다')}</Text>
    )
  const rows = workRows(status, m.comments)
  const score = workScore(rows)
  const card = (row: Row) => (
    <Stack key={row.id} gap="xs">
      <Row gap="xs" align="center" wrap>
        {row.id === 'coverage' && row.state === 'passed' && status.goal === null ? (
          <Badge tone="neutral">{t('Measured', '측정')}</Badge>
        ) : (
          <Badge tone={tones[row.state]}>{states[row.state][ko ? 1 : 0]}</Badge>
        )}
        <Text weight="medium">{names[row.id][ko ? 1 : 0]}</Text>
        <Text size="sm" muted>
          {workDetail(row, status.goal, ko)}
        </Text>
      </Row>
      {row.items.length && row.state !== 'running' ? (
        <List label={names[row.id][ko ? 1 : 0]}>
          {row.items.slice(0, 8).map((item, i) =>
            item.file ? (
              <ListItem
                key={row.id + i}
                title={item.text}
                description={item.text === item.file ? undefined : item.file + (item.line ? ':' + item.line : '')}
                onPress={() => {
                  void ide('reveal', { file: item.file, line: (item.line ?? 1) - 1 }).catch((e) =>
                    patch({ error: String(e) })
                  )
                }}
              />
            ) : (
              <ListItem key={row.id + i} title={item.text} />
            )
          )}
        </List>
      ) : null}
      {row.count > 8 && row.items.length > 8 ? (
        <Text size="xs" muted>
          {t(`${row.count - 8} more`, `외 ${row.count - 8}개`)}
        </Text>
      ) : null}
      {row.id === 'generated' && row.state !== 'passed' ? (
        <Row gap="xs" wrap>
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              void plugin.request('flutter.buildRunner').catch((e) => patch({ error: String(e) }))
            }}
          >
            {t('Run build_runner', 'build_runner 실행')}
          </Button>
          {row.state === 'unchecked' ? (
            <Button size="sm" variant="outline" onPress={() => void act('acceptGenerated')}>
              {t('It is up to date', '최신 상태로 표시')}
            </Button>
          ) : null}
        </Row>
      ) : null}
    </Stack>
  )
  const required = rows.filter((r) => r.required),
    optional = rows.filter((r) => !r.required)
  return (
    <Stack gap="sm">
      {m.error ? (
        <Callout tone="danger">
          <Text size="xs">{m.error}</Text>
        </Callout>
      ) : null}
      <Card
        title={
          score.done === score.total
            ? t('Ready for review', '필수 항목을 모두 통과했습니다')
            : t(`${score.done} of ${score.total} required checks passed`, `필수 ${score.total}개 중 ${score.done}개 통과`)
        }
        description={
          status.base
            ? t(`${status.files} files changed since ${status.base}`, `${status.base} 이후 변경한 파일 ${status.files}개`)
            : t(`${status.files} uncommitted files`, `커밋하지 않은 파일 ${status.files}개`)
        }
      >
        <Row gap="xs" wrap>
          {status.running ? (
            <Button size="sm" variant="outline" icon="stop" onPress={() => void act('cancel')}>
              {t('Stop', '중지')}
            </Button>
          ) : (
            <Button size="sm" variant="solid" tone="accent" icon="check" onPress={() => void act('check')}>
              {t('Check now', '지금 확인')}
            </Button>
          )}
        </Row>
      </Card>
      {progressCard(m.agents, m.agentsError, status.plans, ko)}
      <Card title={t('Required', '필수')}>
        <Stack gap="sm">{required.map(card)}</Stack>
      </Card>
      {optional.length ? (
        <Card title={t('For reference', '참고')}>
          <Stack gap="sm">{optional.map(card)}</Stack>
        </Card>
      ) : null}
      <Card
        title={t('Pull request', 'Pull request')}
        description={t(
          'Read with your GitHub CLI when you press the button.',
          '버튼을 누를 때만 GitHub CLI로 조회하며, 내용을 바꾸지 않습니다.'
        )}
      >
        <Stack gap="xs">
          <Row gap="xs" wrap>
            <Button
              size="sm"
              variant="outline"
              icon="refresh"
              disabled={m.asking}
              onPress={() => {
                patch({ asking: true, error: '' })
                void ide('pullRequest')
                  .then((pr) => patch({ pr }))
                  .catch((e) => patch({ error: String(e) }))
                  .finally(() => patch({ asking: false }))
              }}
            >
              {m.asking ? t('Reading…', '조회 중') : t('Read pull request', 'PR 조회')}
            </Button>
            {m.pr ? (
              <Button size="sm" variant="outline" onPress={() => shell.openExternal(m.pr!.url)}>
                {t('Open in browser', '브라우저에서 열기')}
              </Button>
            ) : null}
          </Row>
          {m.pr === null ? (
            <Text size="sm" muted>
              {t('This branch has no pull request', '이 브랜치의 PR이 없습니다')}
            </Text>
          ) : null}
          {m.pr ? (
            <Stack gap="xs">
              <Text weight="medium">{`#${m.pr.number} ${m.pr.title}`}</Text>
              <Text size="sm" muted>
                {prLine(m.pr, ko)}
              </Text>
              {m.pr.reviews.map((r, i) => (
                <Text key={'review' + i} size="sm">
                  {r.author + ' · ' + outcome(r.state, ko)}
                </Text>
              ))}
              {m.pr.checks.failures.slice(0, 8).map((c, i) => (
                <Button
                  key={'ci' + i}
                  size="sm"
                  variant="ghost"
                  tone="danger"
                  disabled={!/^https?:/.test(c.url)}
                  onPress={() => shell.openExternal(c.url)}
                >
                  {t('Failed: ', '실패: ') + c.name}
                </Button>
              ))}
            </Stack>
          ) : null}
        </Stack>
      </Card>
      <Card
        title={t('Issues', '이슈')}
        description={
          m.issues.keys.length
            ? t('In the branch name: ', '브랜치 이름에 있는 키: ') + m.issues.keys.join(', ')
            : t('Links are kept on this computer for each branch.', '링크는 브랜치별로 이 컴퓨터에만 저장합니다.')
        }
      >
        <Stack gap="xs">
          {m.issues.urls.map((url) => (
            <Row key={url} gap="xs" align="center" justify="between">
              <Button size="sm" variant="ghost" onPress={() => shell.openExternal(url)}>
                {url.replace(/^https?:\/\//, '')}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => void saveIssue({ remove: url })}>
                {t('Remove', '제거')}
              </Button>
            </Row>
          ))}
          <Row gap="xs" align="end">
            <Input
              label={t('Issue address', '이슈 주소')}
              placeholder="https://"
              value={m.issue}
              onChange={(issue) => patch({ issue })}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!m.issue.trim()}
              onPress={() => void saveIssue({ add: m.issue })}
            >
              {t('Add', '추가')}
            </Button>
          </Row>
        </Stack>
      </Card>
      <Card title={t('Summary', '검증 요약')}>
        <Stack gap="xs">
          <Row>
            <Button
              size="sm"
              variant="outline"
              onPress={() => patch({ summary: workSummary(rows, status, m.issues.urls, m.pr, ko) })}
            >
              {t('Write summary', '요약 만들기')}
            </Button>
          </Row>
          {m.summary ? (
            <Textarea
              label={t('Select and copy', '선택해서 복사하세요')}
              rows={10}
              value={m.summary}
              onChange={(summary) => patch({ summary })}
            />
          ) : null}
        </Stack>
      </Card>
      <Card
        title={t('Coverage goal', '커버리지 목표')}
        description={t(
          'Coverage is required only while a goal is set.',
          '목표를 정한 경우에만 커버리지를 필수로 확인합니다.'
        )}
      >
        <Row gap="xs" align="end">
          <Input
            label={t('Percent, empty for none', '퍼센트, 비우면 목표 없음')}
            value={m.goal}
            onChange={(goal) => patch({ goal })}
          />
          <Button size="sm" variant="outline" onPress={() => void act('goal', { goal: m.goal.trim() })}>
            {t('Save', '저장')}
          </Button>
        </Row>
      </Card>
    </Stack>
  )
}
