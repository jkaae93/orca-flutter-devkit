import type {} from 'orca/frame'
import { button, el } from './ide-client'
import type { ReplacePreview, ReplaceQuery } from '../src/replace'

/** Adds "replace in project": it lists every change first and writes only the files that stay selected. */
export function replaceInProject(tools: {
  add: (label: string, fn: () => unknown) => HTMLButtonElement
  results: HTMLElement
  status: HTMLElement
  error: (e: unknown) => void
  request: (action: string, input?: object) => Promise<any>
  query: () => ReplaceQuery
  ready: () => Promise<unknown>
}) {
  const korean = orca.locale?.startsWith('ko')
  const t = (en: string, ko: string) => (korean ? ko : en)
  const { results, status, request } = tools
  const reasons: [RegExp, string][] = [
    [/Enter text to find/, '찾을 내용을 입력하세요'],
    [/Invalid pattern/, '정규식이 올바르지 않습니다'],
    [/takes too long/, '검색이 너무 오래 걸립니다. 조건이나 대상 경로를 좁혀 주세요'],
    [/More than (\d+) matches/, '일치 항목이 $1개를 넘습니다. 검색 범위를 좁혀 주세요'],
    [/Files changed|Preview again/, '미리보기 이후 파일이 바뀌어 적용하지 않았습니다. 미리보기를 다시 실행하세요'],
    [/Select a file/, '바꿀 파일을 하나 이상 선택하세요']
  ]
  const fail = (e: unknown) => {
    const found = korean ? reasons.find(([r]) => r.test(String(e))) : undefined
    if (!found) return tools.error(e)
    status.textContent = found[1].replace('$1', found[0].exec(String(e))![1] ?? '')
  }
  const guarded = (fn: () => Promise<void>) => () => fn().catch(fail)
  const list = (title: string, paths: string[]) => {
    if (!paths.length) return
    el('p', results, title + ' ' + paths.slice(0, 10).join(', ') + (paths.length > 10 ? ' …' : ''))
  }

  function applied(id: string, files: string[], text: string) {
    results.replaceChildren()
    status.textContent = text
    button(
      results,
      t('Undo this replacement', '바꾸기 되돌리기'),
      guarded(async () => {
        await request('applyReplace', { id, files })
        results.replaceChildren()
        status.textContent = t(`Restored ${files.length} files`, `파일 ${files.length}개를 되돌렸습니다`)
      }),
      fail
    )
  }
  function show(found: ReplacePreview & { id: string }) {
    results.replaceChildren()
    list(
      t('Skipped, save first:', '저장하지 않은 변경이 있어 제외한 파일:'),
      found.unsaved
    )
    list(t('Skipped, over 1 MB:', '1MB를 넘어 제외한 파일:'), found.large)
    if (!found.files.length) {
      status.textContent = t('Nothing to replace', '바꿀 내용이 없습니다')
      return
    }
    const boxes = new Map<string, HTMLInputElement>()
    const apply = button(
      results,
      '',
      guarded(async () => {
        const files = found.files.filter((f) => boxes.get(f.path)!.checked)
        const done = await request('applyReplace', { id: found.id, files: files.map((f) => f.path) })
        const count = files.reduce((n, f) => n + f.count, 0)
        applied(
          done.id,
          done.files,
          t(`Replaced ${count} places in ${files.length} files`, `파일 ${files.length}개에서 ${count}곳을 바꿨습니다`)
        )
      }),
      fail
    )
    const count = () => {
      const files = found.files.filter((f) => boxes.get(f.path)!.checked)
      const places = files.reduce((n, f) => n + f.count, 0)
      apply.textContent = t(
        `Replace ${places} places in ${files.length} files`,
        `파일 ${files.length}개, ${places}곳 바꾸기`
      )
      apply.disabled = !files.length
    }
    el(
      'small',
      results,
      t(
        'Changes saved files. Unsaved text in tabs that are not bound here is not seen.',
        '저장된 파일을 바꿉니다. 연결하지 않은 탭의 저장 전 내용은 확인할 수 없으므로 먼저 저장하세요.'
      )
    )
    for (const f of found.files) {
      const out = el('details', results)
      out.className = 'replace-file'
      out.open = found.files.length <= 5
      const head = el('summary', out),
        box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = !f.generated
      box.setAttribute('aria-label', t('Replace in ', '바꿀 파일: ') + f.path)
      box.onchange = count
      boxes.set(f.path, box)
      head.append(box, ` ${f.path} (${f.count})` + (f.generated ? t(' · generated', ' · 자동 생성 파일') : ''))
      const pre = el('pre', out)
      for (const p of f.places) {
        el('span', pre, `${p.line} - ${p.before}\n`).className = 'replace-before'
        el('span', pre, `${p.line} + ${p.after}\n`).className = 'replace-after'
      }
      if (f.more) el('small', out, t(`${f.more} more`, `외 ${f.more}곳`))
    }
    count()
    status.textContent = t(
      `${found.total} places in ${found.files.length} files`,
      `파일 ${found.files.length}개에서 ${found.total}곳을 찾았습니다`
    )
  }
  tools.add(
    t('Preview replace in project', '프로젝트 전체 바꾸기 미리보기'),
    guarded(async () => {
      results.replaceChildren()
      status.textContent = t('Searching…', '검색 중…')
      await tools.ready()
      show(await request('previewReplace', tools.query()))
    })
  )
}
