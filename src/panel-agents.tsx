import { atom, read, set, Badge, Card, Row, Stack, Text, type PanelContext } from 'orca'
import { ide, scopeKey } from './panel-tools'
import type { AgentProgress, AgentRow, PlanRow } from './agent-progress'

type Progress = AgentProgress & { plans: PlanRow[]; error?: string }
const model = atom('flutter.agents', { scope: '', data: null as Progress | null, error: '' })

let asked = { scope: '', at: 0 },
  asking = false
/** Asks Orca, which starts a few short commands, so not on every tick. */
export async function refreshAgents() {
  const scope = scopeKey()
  if (asking || !scope || (asked.scope === scope && Date.now() - asked.at < 10000)) return
  asking = true
  if (read(model).scope !== scope) set(model, { scope, data: null, error: '' })
  try {
    const data = (await ide('agents')) as Progress
    if (scopeKey() === scope) set(model, { scope, data, error: '' })
  } catch (e) {
    if (scopeKey() === scope) set(model, { scope, data: null, error: String(e) })
  } finally {
    asked = { scope, at: Date.now() }
    asking = false
  }
}
export function setupAgents(ctx: PanelContext, active: () => boolean) {
  const timer = setInterval(() => {
    if (!ctx.signal.aborted && active() && read(ctx.visible)) void refreshAgents()
  }, 1000)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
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
/** What the agents of this project are doing. */
export function progressContent(ko: boolean) {
  const { data: agents, error: failed } = read(model)
  const error = failed || agents?.error,
    plans = agents?.plans ?? []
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
        {agents && !error && !agents.agents.length ? (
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
