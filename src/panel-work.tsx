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
  Row,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { ide, review, scopeKey } from './panel-tools'
import type { WorkCheck, WorkStatus } from './work-status'

const blank = () => ({
  scope: '',
  status: null as WorkStatus | null,
  comments: 0,
  goal: '',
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
    const [status, comments] = await Promise.all([
      ide('work', { op: 'status' }) as Promise<WorkStatus>,
      review('list').catch(() => [])
    ])
    if (scopeKey() !== scope) return
    const m = read(model)
    patch({
      status,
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
export function setupWork(ctx: PanelContext, active: () => boolean) {
  let timer: ReturnType<typeof setTimeout>
  const tick = async () => {
    if (ctx.signal.aborted) return
    if (active() && read(ctx.visible)) await refreshWork()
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
      <Card title={t('Required', '필수')}>
        <Stack gap="sm">{required.map(card)}</Stack>
      </Card>
      {optional.length ? (
        <Card title={t('For reference', '참고')}>
          <Stack gap="sm">{optional.map(card)}</Stack>
        </Card>
      ) : null}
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
