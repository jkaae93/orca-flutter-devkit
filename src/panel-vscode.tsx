import { atom, read, set, Button, Card, Checkbox, Row, Select, Stack, Text } from 'orca'
import { ide, reloadProfiles, scopeKey } from './panel-tools'
import type { SettingKey, VscodeScan } from './vscode-import'

type Place = 'run' | 'settings'
type Scan = VscodeScan & { offer: boolean; hasMain: boolean }
const blank = () => ({
  scope: '',
  scan: null as Scan | null,
  /** Where the choices are open; the offer itself only shows under Run. */
  open: null as Place | null,
  settings: [] as string[],
  configs: [] as string[],
  main: '',
  busy: false,
  error: '',
  done: ''
})
type Model = ReturnType<typeof blank>
const model = atom<Model>('flutter.vscode', blank())
const patch = (part: Partial<Model>) => set(model, { ...read(model), ...part })
/** A Select cannot have an empty option value. */
const keep = ':keep'

let looked: string | null = null
/** A reloaded panel keeps its atoms, so it has to look again by itself. */
export function setupVscode() {
  looked = null
}
/** Looks for a .vscode folder when a workspace opens, to offer its settings once. */
export async function lookForVscode() {
  const scope = scopeKey()
  if (looked === scope) return
  looked = scope
  set(model, { ...blank(), scope })
  if (!scope) return
  try {
    const scan = (await ide('vscode')) as Scan | null
    if (scopeKey() === scope && scan?.offer) patch({ scan })
  } catch {
    // Only an offer; Settings reports the reason when asked.
  }
}
async function act(fn: (current: () => boolean) => Promise<void>) {
  if (read(model).busy) return
  const scope = scopeKey()
  const current = () => scopeKey() === scope
  patch({ busy: true, error: '', done: '' })
  try {
    await fn(current)
  } catch (e) {
    if (current()) patch({ error: String(e) })
  } finally {
    if (current()) patch({ busy: false })
  }
}
const review = (place: Place) =>
  act(async (current) => {
    const scan = (await ide('vscode')) as Scan
    if (!current()) return
    const configs = scan.configs.filter((c) => !c.replaces).map((c) => c.name)
    patch({
      scan,
      open: place,
      settings: scan.settings.filter((s) => s.untouched).map((s) => s.key),
      configs,
      main: scan.hasMain ? '' : (configs[0] ?? '')
    })
  })
const dismiss = () =>
  act(async (current) => {
    await ide('vscodeDismiss')
    if (current()) patch({ scan: null, open: null })
  })

export function vscodeContent(ko: boolean, place: Place, imported: () => void) {
  const m = read(model),
    t = (en: string, kr: string) => (ko ? kr : en)
  if (!m.scope) return null
  const title = t('Import from VS Code', 'VS Code 설정 가져오기')
  const button = (label: string, press: () => unknown, disabled = false, main = false) => (
    <Button
      size="sm"
      variant={main ? 'solid' : 'outline'}
      {...(main ? { tone: 'accent' as const } : {})}
      disabled={disabled || m.busy}
      onPress={() => void press()}
    >
      {label}
    </Button>
  )
  const error = m.error ? <Text>{m.error}</Text> : null
  const done = m.done ? <Text>{m.done}</Text> : null
  if (m.open !== place) {
    if (place === 'settings')
      return (
        <Card
          title={title}
          description={t(
            "Reads this project's .vscode/settings.json and launch.json. You choose what to import.",
            '현재 프로젝트의 .vscode/settings.json과 launch.json을 읽습니다. 가져올 항목은 직접 고릅니다.'
          )}
        >
          <Stack gap="xs">
            {m.open ? null : error}
            <Row>{button(t('Check settings', '설정 확인'), () => review('settings'))}</Row>
          </Stack>
        </Card>
      )
    const n = m.scan?.offer ? m.scan : null
    if (!n || m.open) return null
    return (
      <Card
        title={t('This project has VS Code settings', '이 프로젝트에 VS Code 설정이 있습니다')}
        description={
          (ko
            ? [n.configs.length ? `실행 구성 ${n.configs.length}개` : '', n.settings.length ? `편집기 설정 ${n.settings.length}개` : '']
            : [n.configs.length ? `Run configurations: ${n.configs.length}` : '', n.settings.length ? `editor settings: ${n.settings.length}` : '']
          )
            .filter(Boolean)
            .join(', ') +
          t('. Nothing changes until you confirm.', '를 가져올 수 있습니다. 확인하기 전에는 아무것도 바뀌지 않습니다.')
        }
      >
        <Stack gap="xs">
          {error}
          <Row gap="xs" wrap>
            {button(t('Review and import', '확인하고 가져오기'), () => review('run'), false, true)}
            {button(t("Don't show again", '다시 표시하지 않기'), dismiss)}
          </Row>
        </Stack>
      </Card>
    )
  }
  const close = () => patch({ open: null, scan: null, error: '', done: '' })
  if (m.done)
    return (
      <Card title={title}>
        <Stack gap="xs">
          {done}
          <Row>{button(t('Close', '닫기'), close)}</Row>
        </Stack>
      </Card>
    )
  const scan = m.scan!
  const names: Record<SettingKey, string> = {
    formatOnSave: t('Format Dart files on save', '저장할 때 Dart 파일 정렬'),
    formatLineLength: t('Line length', '한 줄 최대 길이'),
    flutterPath: t('Flutter executable', 'Flutter 실행 파일'),
    dartPath: t('Dart executable', 'Dart 실행 파일')
  }
  const value = (v: unknown) =>
    v === true ? t('on', '켜짐') : v === false ? t('off', '꺼짐') : String(v)
  const reasons: Record<string, string> = {
    range: t('must be 40 to 200', '40에서 200 사이여야 합니다'),
    value: t('unexpected value', '값의 형식이 맞지 않습니다'),
    variable: t('uses an unsupported variable', '지원하지 않는 변수를 사용합니다'),
    missing: t('SDK not found', 'SDK를 찾을 수 없습니다'),
    project: t('an SDK inside the project cannot be used for every project', '프로젝트 안의 SDK는 모든 프로젝트에 적용할 수 없습니다'),
    duplicate: t('same name as another configuration', '같은 이름의 구성이 있습니다')
  }
  const toggle = (list: string[], name: string, on: boolean) =>
    on ? [...list, name] : list.filter((n) => n !== name)
  const other = scan.skipped.filter((s) => s.reason !== 'unsupported')
  const unsupported = scan.skipped.filter((s) => s.reason === 'unsupported').map((s) => s.name)
  const broken = scan.files.filter((f) => f.error)
  const nothing = !scan.settings.length && !scan.configs.length
  const apply = () =>
    act(async (current) => {
      const { settings, configs, main } = read(model)
      let ok: boolean
      try {
        ok = (await ide('vscodeImport', { id: scan.id, settings, configs, main })) as boolean
      } finally {
        imported()
      }
      if (!current()) return
      if (!ok) {
        patch({ busy: false })
        await review(place)
        patch({
          error: t(
            'The settings changed. Check the updated list and import again.',
            '그사이 설정이 바뀌었습니다. 새로 읽은 목록을 확인하고 다시 가져오세요.'
          )
        })
        return
      }
      patch({
        done:
          (ko
            ? `실행 구성 ${configs.length}개와 편집기 설정 ${settings.length}개를 가져왔습니다.`
            : `Imported run configurations: ${configs.length}, editor settings: ${settings.length}.`) +
          (configs.length
            ? t(
                ' Find the configurations under Run tools → Configuration and debugger.',
                ' 실행 구성은 실행 도구의 실행 구성 및 디버거에서 확인하세요.'
              )
            : '')
      })
      await reloadProfiles(!!main)
    })
  return (
    <Card title={title} description={scan.files.map((f) => f.file).join(', ')}>
      <Stack gap="sm">
        {!scan.files.length ? (
          <Text>
            {t(
              'This project has no .vscode/settings.json or launch.json.',
              '이 프로젝트에 .vscode/settings.json이나 launch.json이 없습니다.'
            )}
          </Text>
        ) : nothing && !broken.length ? (
          <Text>{t('Nothing new to import.', '새로 가져올 설정이 없습니다.')}</Text>
        ) : null}
        {broken.map((f) => (
          <Text key={f.file}>{t('Could not read ', '읽지 못한 파일: ') + f.file + ' · ' + f.error}</Text>
        ))}
        {scan.configs.length ? (
          <Stack gap="xs">
            <Text>{t('Run configurations · this project only', '실행 구성 · 이 프로젝트에만 적용')}</Text>
            {scan.configs.map((c) => (
              <Checkbox
                key={c.name}
                label={c.name}
                description={[
                  [c.profile.folder === '.' ? '' : c.profile.folder, c.profile.entry].filter(Boolean).join('/'),
                  c.profile.mode,
                  c.profile.flavor,
                  c.profile.args.join(' '),
                  c.profile.sdk ? 'SDK ' + c.profile.sdk : '',
                  c.replaces ? t('replaces the saved one', '저장된 같은 이름의 구성을 바꿉니다') : '',
                  c.ignored.length ? t('not applied: ', '적용하지 않는 항목: ') + c.ignored.join(', ') : ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
                checked={m.configs.includes(c.name)}
                onChange={(on) =>
                  patch({
                    configs: toggle(m.configs, c.name, on),
                    ...(!on && m.main === c.name ? { main: '' } : {})
                  })
                }
              />
            ))}
            {m.configs.length ? (
              <Select
                label={t('Run with F5', 'F5로 실행할 구성')}
                value={m.main || keep}
                options={[
                  {
                    value: keep,
                    label: scan.hasMain ? t('Keep the current one', '현재 구성 유지') : t('Do not set', '지정하지 않음')
                  },
                  ...m.configs.map((name) => ({ value: name, label: name }))
                ]}
                onChange={(main) => patch({ main: main === keep ? '' : main })}
              />
            ) : null}
          </Stack>
        ) : null}
        {scan.settings.length ? (
          <Stack gap="xs">
            <Text>{t('Editor settings · every project in Orca', '편집기 설정 · Orca의 모든 프로젝트에 적용')}</Text>
            {scan.settings.map((s) => (
              <Checkbox
                key={s.key}
                label={names[s.key]}
                description={value(s.from) + ' → ' + value(s.to)}
                checked={m.settings.includes(s.key)}
                onChange={(on) => patch({ settings: toggle(m.settings, s.key, on) })}
              />
            ))}
          </Stack>
        ) : null}
        {other.map((s, i) => (
          <Text key={s.name + i} muted>
            {t('Cannot import ', '가져올 수 없음: ') + s.name + ' · ' + (reasons[s.reason] ?? s.reason)}
          </Text>
        ))}
        {unsupported.length ? (
          <Text muted>{t('Not used by this plugin: ', '이 플러그인이 사용하지 않는 설정: ') + unsupported.join(', ')}</Text>
        ) : null}
        {error}
        <Row gap="xs" wrap>
          {nothing
            ? null
            : button(t('Import selected', '선택한 항목 가져오기'), apply, !m.settings.length && !m.configs.length, true)}
          {button(
            nothing ? t('Close', '닫기') : t('Cancel', '취소'),
            () => (scan.offer ? patch({ open: null, error: '' }) : close())
          )}
        </Row>
      </Stack>
    </Card>
  )
}
