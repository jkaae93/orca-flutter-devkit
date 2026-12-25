import type {} from 'orca/frame'
import {
  button,
  el,
  client,
  offset,
  position,
  type Pos
} from './ide-client'
import type { CodeSurface, SurfaceDiagnostic } from './surface'
import { placeholderName } from './surface-commands'
import { replaceInProject } from './replace-ui'

export function languageEditor(
  editor: CodeSurface,
  notify: (message: string) => void = () => {}
) {
  const request = client(),
    bar = document.getElementById('language-tools') as HTMLDetailsElement
  const summary = bar.querySelector('summary')!
  const content = el('div', bar),
    file = el('input', content)
  file.placeholder = 'lib/main.dart'
  const status = el('output', content),
    actions = el('div', content),
    results = el('div', content),
    issues = el('div', content)
  const error = (e: unknown) => {
    status.textContent = String(e)
  }
  const labels: Record<string, string> = {
    'Bind Dart file': 'Dart 파일 연결',
    Definition: '정의로 이동',
    References: '참조 찾기',
    Back: '뒤로',
    'Type / docs': '타입·문서',
    Parameters: '매개변수',
    'Quick fixes': '빠른 수정',
    'Rename preview': '이름 변경 미리보기',
    'Run test': '테스트 실행',
    Apply: '적용'
  }
  const label = (value: string) =>
    orca.locale?.startsWith('ko') ? (labels[value] ?? value) : value
  const add = (value: string, fn: () => unknown) =>
    button(actions, label(value), fn, error)
  let boundPath = '',
    uri = '',
    version = 0,
    last = '',
    busy: Promise<void> = Promise.resolve(),
    timer = 0,
    composing = false,
    disposed = false
  let diagnostics: any[] = []
  // LSP DiagnosticSeverity, which counts from 1.
  const severities: Record<number, SurfaceDiagnostic['severity']> = {
    1: 'error',
    2: 'warning',
    3: 'info',
    4: 'hint'
  }
  const goto = (p: Pos, end?: Pos, scrollTop?: number | null) => {
    const start = offset(editor.value, p)
    editor.reveal(start, end ? offset(editor.value, end) : start, scrollTop)
  }
  async function bind() {
    const selectedPath = file.value.trim()
    const text = editor.value,
      v = ++version
    await bound(
      selectedPath,
      text,
      await request('bind', { file: selectedPath, text, version: v })
    )
  }
  async function bound(selectedPath: string, text: string, res: any) {
    boundPath = selectedPath
    uri = res.uri
    last = text
    file.value = selectedPath
    status.textContent = selectedPath
    summary.textContent = 'Dart tools · ' + selectedPath
    document.dispatchEvent(
      new CustomEvent('dart-bound', { detail: selectedPath })
    )
    if (res.location) goto(res.location, res.location.end, res.location.scroll)
    await sync()
  }
  add('Bind Dart file', bind)
  /** Binds without asking when the worker is sure which file this is; otherwise nothing changes. */
  let attempt: Promise<void> = Promise.resolve()
  function autoBind() {
    attempt = attempt
      .then(async () => {
        if (uri || disposed) return
        const text = editor.value
        const res = await request('autoBind', { text, version: ++version })
        if (res) await bound(res.file, text, res)
      })
      .catch(error)
  }
  const korean = orca.locale?.startsWith('ko')
  const files = el('datalist', content)
  files.id = 'workspace-dart-files'
  file.setAttribute('list', files.id)
  file.setAttribute('aria-label', korean ? 'Dart 파일 경로' : 'Dart file path')
  let suggested = false
  bar.addEventListener('toggle', async () => {
    if (!bar.open || suggested || uri || file.value) return
    suggested = true
    const original = editor.value
    try {
      const matches: string[] = await request('fileSuggestions', {
        text: original
      })
      if (!matches?.length || file.value || uri || editor.value !== original)
        return
      if (matches.length === 1) {
        file.value = matches[0]
        status.textContent = korean
          ? '경로를 확인한 뒤 Dart 파일 연결을 누르세요'
          : 'Confirm the suggested path and bind the Dart file'
      } else {
        status.textContent =
          (korean ? '내용이 같은 파일: ' : 'Matching files: ') +
          matches.join(', ')
      }
    } catch (e) {
      error(e)
    }
  })
  file.addEventListener('focus', async () => {
    try {
      const paths: string[] = await request('files')
      files.replaceChildren(
        ...paths.map((path) => {
          const o = document.createElement('option')
          o.value = path
          return o
        })
      )
    } catch (e) {
      error(e)
    }
  })
  async function openFile() {
    if (!file.value.trim()) return
    if (uri)
      await request('remember', {
        ...position(editor.value, editor.selectionStart),
        end: position(editor.value, editor.selectionEnd),
        scroll: editor.scrollTop
      })
    await request('reveal', { file: file.value.trim() })
  }
  add(korean ? '파일 열기' : 'Open file', openFile)
  file.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void openFile().catch(error)
    }
  }

  add(korean ? '프로젝트 검색' : 'Project search', () =>
    request('projectSearch')
  )
  add(korean ? 'Git 변경' : 'Git changes', () => request('sourceControl'))
  const search = el('input', actions),
    replacement = el('input', actions)
  search.placeholder = korean ? '문서에서 찾기' : 'Find in document'
  replacement.placeholder = korean ? '바꿀 내용' : 'Replacement'
  const find = () => {
    const needle = search.value
    if (!needle) return
    let at = editor.value.indexOf(needle, editor.selectionEnd)
    if (at < 0) at = editor.value.indexOf(needle)
    if (at < 0) {
      status.textContent = korean ? '검색 결과 없음' : 'No matches'
      return
    }
    goto(position(editor.value, at), position(editor.value, at + needle.length))
  }
  add(korean ? '다음 찾기' : 'Find next', find)
  add(korean ? '선택 바꾸기' : 'Replace selection', () => {
    if (
      !search.value ||
      editor.value.slice(editor.selectionStart, editor.selectionEnd) !==
        search.value
    )
      return find()
    editor.replace(editor.selectionStart, editor.selectionEnd, replacement.value)
    find()
  })
  const scope = el('input', actions)
  scope.placeholder = korean ? '대상 경로 (예: lib/**, !*.g.dart)' : 'Paths (e.g. lib/**, !*.g.dart)'
  scope.setAttribute('aria-label', korean ? '프로젝트 전체 바꾸기 대상 경로' : 'Paths for project replace')
  const option = (text: string) => {
    const row = el('label', actions),
      box = document.createElement('input')
    box.type = 'checkbox'
    row.append(box, ' ' + text)
    return box
  }
  const ignoreCase = option(korean ? '대소문자 무시' : 'Ignore case'),
    word = option(korean ? '단어 단위' : 'Whole word'),
    regex = option(korean ? '정규식' : 'Regex')
  replaceInProject({
    add,
    results,
    status,
    error,
    request,
    query: () => ({
      find: search.value,
      replace: replacement.value,
      paths: scope.value,
      ignoreCase: ignoreCase.checked,
      word: word.checked,
      regex: regex.checked
    }),
    // The worker compares this document with the saved file, so it has to know the latest text.
    ready: () => sync()
  })
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      find()
    }
  }
  editor.on('keydown', (e) => {
    if (
      !e.isComposing &&
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'f'
    ) {
      e.preventDefault()
      bar.open = true
      if (editor.selectionEnd > editor.selectionStart)
        search.value = editor.value.slice(
          editor.selectionStart,
          editor.selectionEnd
        )
      search.focus()
      search.select()
    }
  })
  function sync() {
    busy = busy
      .catch(() => {})
      .then(async () => {
        if (!uri || composing || editor.value === last) return
        const text = editor.value
        await request('sync', { text, version: ++version })
        last = text
      })
    return busy
  }
  function changed() {
    clearTimeout(timer)
    timer = window.setTimeout(() => sync().catch(error), 100)
  }
  editor.on('compositionstart', () => {
    composing = true
  })
  editor.on('compositionend', () => {
    composing = false
    changed()
  })
  editor.on('input', changed)
  async function query(method: string, params: object = {}) {
    if (!uri) throw Error('Bind Dart file first')
    const text = editor.value
    await sync()
    const v = version
    const result = await request('query', {
      method,
      params: { position: position(text, editor.selectionStart), ...params },
      version: v
    })
    if (text !== editor.value || v !== version) throw Error('Document changed')
    return result
  }
  async function reveal(target: string, p: Pos) {
    if (target === uri) goto(p)
    else {
      const r = await request('reveal', { uri: target, ...p })
      if (r?.preview) {
        bar.open = true
        results.replaceChildren()
        el('small', results, r.file + ' · read only')
        el('pre', results, r.preview)
      }
    }
  }
  async function navigate(method: 'definition' | 'references') {
    const origin = {
      ...position(editor.value, editor.selectionStart),
      end: position(editor.value, editor.selectionEnd),
      scroll: editor.scrollTop
    }
    const result = await query(
      method,
      method === 'references' ? { context: { includeDeclaration: true } } : {}
    )
    const values = Array.isArray(result) ? result : result ? [result] : []
    results.replaceChildren()
    if (!values.length) {
      status.textContent = 'No location'
      return
    }
    for (const v of values) {
      const target = v.uri ?? v.targetUri,
        p = (v.range ?? v.targetSelectionRange).start
      const open = async () => {
        await request('remember', origin)
        await reveal(target, p)
      }
      if (values.length === 1) await open()
      else
        button(
          results,
          decodeURI(target.split('/').pop()) + ':' + (p.line + 1),
          open,
          error
        )
    }
    if (values.length > 1) bar.open = true
  }
  add('Definition', () => navigate('definition'))
  add('References', () => navigate('references'))
  add('Back', async () => {
    await request('back')
  })
  add('Type / docs', async () => {
    const v = await query('hover')
    results.textContent = v?.contents?.value ?? v?.contents ?? ''
  })
  add('Parameters', async () => {
    const v = await query('signatureHelp')
    results.textContent =
      v?.signatures?.map((s: any) => s.label).join('\n') ?? ''
  })
  editor.hover = async (at) => {
    if (!uri || composing) return ''
    try {
      const result = await query('hover', { position: position(editor.value, at) })
      return result?.contents?.value ?? ''
    } catch {
      return ''
    }
  }
  editor.on('keydown', (e) => {
    if (e.key !== 'F8' || e.isComposing || !diagnostics.length) return
    e.preventDefault()
    const sorted = [...diagnostics].sort(
      (a, b) =>
        offset(editor.value, a.range.start) -
        offset(editor.value, b.range.start)
    )
    if (e.shiftKey) sorted.reverse()
    const d =
      sorted.find((item) =>
        e.shiftKey
          ? offset(editor.value, item.range.start) < editor.selectionStart
          : offset(editor.value, item.range.start) > editor.selectionStart
      ) ?? sorted[0]
    goto(d.range.start, d.range.end)
  })
  function changesOf(edit: any) {
    const changes = Object.entries(edit.changes ?? {}).map(([uri, edits]) => ({
      uri,
      edits: edits as any[]
    }))
    for (const d of edit.documentChanges ?? [])
      changes.push({ uri: d.textDocument?.uri, edits: d.edits ?? [] })
    return changes
  }
  function applyEdits(list: any[], base: string) {
    let next = base,
      limit = base.length
    const edits = list
      .map((e, i) => ({
        i,
        a: offset(base, e.range.start),
        b: offset(base, e.range.end),
        s: e.newText
      }))
      // Edits at the same place keep their order, so they are applied back to front.
      .sort((x, y) => y.a - x.a || y.i - x.i)
    for (const e of edits) {
      if (e.b > limit || e.b < e.a) throw Error('Overlapping edits')
      next = next.slice(0, e.a) + e.s + next.slice(e.b)
      limit = e.a
    }
    editor.replaceAll(next)
  }
  const actionNames: Record<string, string> = {
    'Extract Widget': '위젯 추출',
    'Extract Method': '메서드 추출',
    'Extract Local Variable': '지역 변수 추출',
    'Convert to StatefulWidget': 'StatefulWidget으로 변환',
    'Convert to StatelessWidget': 'StatelessWidget으로 변환',
    'Remove this widget': '이 위젯 제거',
    'Swap with parent': '부모 위젯과 교체',
    'Swap with child': '자식 위젯과 교체',
    'Move widget up': '위젯을 위로 이동',
    'Move widget down': '위젯을 아래로 이동',
    'Organize Imports': 'import 정리',
    'Sort Members': '멤버 정렬',
    'Fix All': '모두 수정'
  }
  /** Fixes and refactorings at the cursor, fixes first. `run` applies one and returns what it did. */
  async function codeActions() {
    const base = editor.value
    const list = await query('codeAction', {
      range: {
        start: position(base, editor.selectionStart),
        end: position(base, editor.selectionEnd)
      },
      context: { diagnostics }
    })
    const rank = (kind = '') => ['quickfix', 'refactor', 'source'].indexOf(kind.split('.')[0])
    const usable = ((list ?? []) as any[]).filter(
      (a) => !a.edit || changesOf(a.edit).every((c) => c.uri?.endsWith('.dart'))
    )
    return usable
      .map((action, i) => ({ action, i }))
      .sort((a, b) => rank(a.action.kind) - rank(b.action.kind) || a.i - b.i)
      .map(({ action }) => {
        const title: string = korean ? (actionNames[action.title] ?? action.title) : action.title
        return {
          title,
          kind: String(action.kind ?? '').split('.')[0],
          async run() {
            const unchanged = () => {
              if (editor.value !== base) throw Error('Document changed')
            }
            unchanged()
            // A bare command carries its name as a string; a code action wraps the command.
            const command = typeof action.command === 'string' ? action : action.command
            const edit =
              action.edit ??
              (await request('command', {
                command: command.command,
                args: command.arguments ?? [],
                version
              }))
            unchanged()
            const changes = edit ? changesOf(edit) : []
            if (!changes.some((c) => c.edits.length)) return korean ? '바꿀 내용이 없습니다' : 'Nothing to change'
            if (changes.length > 1 || changes[0].uri !== uri) {
              results.replaceChildren()
              editResult(edit, base, title)
              bar.open = true
              return korean ? '여러 파일이 바뀝니다. 미리보기를 확인하세요' : 'Several files change. Check the preview'
            }
            applyEdits(changes[0].edits, base)
            const name = placeholderName(base, changes[0].edits.map((e) => e.newText))
            if (name && /^Extract/.test(action.title)) {
              editor.selectWord(name)
              return title + (korean ? ' · 이름을 입력하세요' : ' · type a name')
            }
            return title
          }
        }
      })
  }
  function editResult(edit: any, base: string, label: string) {
    if (!edit) {
      status.textContent = 'No edit'
      return
    }
    const changes = changesOf(edit)
    const editVersion = version,
      editUri = uri
    const local = changes.length === 1 && changes[0].uri === uri
    const out = el('details', results)
    el('summary', out, label)
    el(
      'pre',
      out,
      changes
        .map(
          (c) =>
            c.uri +
            '\n' +
            c.edits
              .map((e) => 'L' + (e.range.start.line + 1) + ' → ' + e.newText)
              .join('\n')
        )
        .join('\n')
    )
    if (edit.orcaNotice) el('p', out, edit.orcaNotice)
    if (edit.orcaPreview)
      button(
        out,
        orca.locale?.startsWith('ko')
          ? '저장된 파일에 일괄 적용'
          : 'Apply to saved files',
        async () => {
          if (
            editor.value !== base ||
            uri !== editUri ||
            version !== editVersion
          )
            throw Error('Document changed')
          await sync()
          await request('applyRename', { id: edit.orcaPreview })
          out.remove()
        },
        error
      )
    if (local && changes[0].edits.length)
      button(
        out,
        orca.locale?.startsWith('ko') ? '적용' : 'Apply',
        () => {
          if (
            editor.value !== base ||
            editVersion !== version ||
            editUri !== uri
          )
            throw Error('Document changed')
          applyEdits(changes[0].edits, base)
          out.remove()
        },
        error
      )
  }
  add('Quick fixes', async () => {
    const base = editor.value,
      p = position(base, editor.selectionStart)
    const fixes = await query('codeAction', {
      range: { start: p, end: p },
      context: { diagnostics }
    })
    results.replaceChildren()
    for (const f of fixes ?? []) if (f.edit) editResult(f.edit, base, f.title)
    if (!results.childElementCount) status.textContent = 'No applicable edit'
  })
  const name = el('input', actions)
  name.placeholder = 'New symbol name'
  add('Rename preview', async () => {
    const base = editor.value
    results.replaceChildren()
    editResult(
      await query('rename', { newName: name.value }),
      base,
      'Rename ' + name.value
    )
  })
  function decorate() {
    editor.setDiagnostics(
      diagnostics.map((d) => ({
        from: offset(editor.value, d.range.start),
        to: offset(editor.value, d.range.end),
        severity: severities[d.severity] ?? 'error',
        message: d.message
      }))
    )
  }
  const testName = el('input', actions)
  testName.placeholder = 'Exact test name (optional)'
  add('Run test', async () => {
    const src = await request('currentTest', {
      line: position(editor.value, editor.selectionStart).line + 1
    })
    const name = testName.value || (src.names.length === 1 ? src.names[0] : '')
    await request('test', { ...src, name })
    status.textContent = (name || src.file) + ' · Flutter → Run → Test results'
  })
  async function toggleBreakpoint(line: number) {
    if (!uri) throw Error(korean ? 'Dart 파일을 먼저 연결하세요' : 'Bind Dart file first')
    await request('breakpoint', { file: boundPath, line })
  }
  editor.onLineDoubleClick = (line) => {
    if (uri) void toggleBreakpoint(line).catch(error)
  }

  type FileTest = { name: string; line: number; end: number; state: string; error: string }
  let tests: { folder: string; file: string; saved: boolean; tests: FileTest[] } | null = null
  let testsFor = ''
  const testStates: Record<string, string> = {
    running: '실행 중',
    passed: '통과',
    failed: '실패',
    skipped: '건너뜀',
    cancelled: '취소됨'
  }
  async function showTests(stamp: string | null) {
    const key = version + '/' + stamp
    if (stamp === null || testsFor === key) return
    const v = version
    const found = await request('fileTests')
    if (v !== version || editor.value !== last) return
    testsFor = found.tests.length ? key : ''
    tests = found
    editor.setTests(
      (found.tests as FileTest[]).map((test) => ({
        line: test.line,
        state: test.state,
        title: [
          (korean ? '테스트 실행: ' : 'Run test: ') + test.name,
          korean ? (testStates[test.state] ?? '') : test.state,
          test.error.slice(0, 600)
        ]
          .filter(Boolean)
          .join('\n')
      }))
    )
  }
  editor.onTestClick = (line) => {
    const test = tests?.tests.find((row) => row.line === line)
    if (!tests || !test) return
    void request('fileTests')
      .then(async (now) => {
        await request('test', { folder: tests!.folder, file: tests!.file, name: test.name })
        notify(
          now.saved
            ? (korean ? '테스트 실행: ' : 'Running ') + test.name
            : korean
              ? '저장하지 않은 변경은 이 테스트 실행에 반영되지 않습니다'
              : 'This run does not include unsaved changes'
        )
      })
      .catch(error)
  }
  /** What is wrong on the cursor's line, for asking about it: a failed test or analysis issues. */
  function problem() {
    const at = editor.selectionStart,
      line = position(editor.value, at).line
    const test = tests?.tests.find(
      (row) => row.state === 'failed' && row.line <= line + 1 && row.end >= line + 1
    )
    const issues = diagnostics.filter((d) => d.range.start.line <= line && d.range.end.line >= line)
    if (issues.length)
      return {
        ...editor.blockAround(offset(editor.value, issues[0].range.start)),
        text: issues.map((d) => `L${d.range.start.line + 1} ${d.message}`).join('\n')
      }
    if (!test) return null
    return {
      from: offset(editor.value, { line: test.line - 1, character: 0 }),
      to: offset(editor.value, { line: test.end, character: 0 }),
      text: test.name + '\n' + test.error
    }
  }
  /** Resolves when the analyzer has answered for the current text. */
  async function analyzed() {
    const text = editor.value
    let calm = 0
    for (let i = 0; i < 80 && calm < 2; i++) {
      if (editor.value !== text) throw Error(korean ? '코드가 변경되었습니다' : 'Document changed')
      await sync()
      const d = await request('diagnostics')
      calm = d.closing && d.version === version ? calm + 1 : 0
      if (calm < 2) await new Promise((done) => setTimeout(done, 300))
    }
    if (calm < 2) throw Error(korean ? '분석 시간이 초과되었습니다' : 'Analysis timed out')
  }
  let foldsFor = 0
  async function folds() {
    const v = version
    if (foldsFor === v) return
    try {
      const ranges = await request('query', { method: 'foldingRange', params: {}, version: v })
      // Empty also means the analyzer is still starting, so keep asking.
      if (v !== version || editor.value !== last || !ranges?.length) return
      editor.setFolds(ranges)
      foldsFor = v
    } catch {
      /* The text changed meanwhile; the next poll asks again. */
    }
  }
  let stamp = ''
  async function poll() {
    try {
      if (uri && !composing) {
        await sync()
        const d = await request('diagnostics'),
          key = JSON.stringify(d)
        if (d.version !== version || editor.value !== last) return
        if (key !== stamp) {
          stamp = key
          editor.setBreakpoints(
            (d.breaks ?? []).map((line: number) => ({
              line,
              verified: !!d.verified?.includes(line)
            }))
          )
          editor.setPausedLine(d.paused ?? null)
          if (d.closing) editor.setClosingLabels(d.closing)
          diagnostics = d.items
          issues.replaceChildren()
          for (const item of diagnostics.slice(0, 80))
            button(
              issues,
              'L' + (item.range.start.line + 1) + ' ' + item.message,
              () => goto(item.range.start, item.range.end),
              error
            )
          decorate()
        }
        await folds()
        await showTests(d.tests)
      }
    } catch (e) {
      error(e)
    } finally {
      if (!disposed) setTimeout(poll, 750)
    }
  }
  void poll()
  autoBind()
  orca.plugin.on('ide.opened', autoBind)
  orca.plugin.on('ide.ping', () => void request('alive').catch(() => {}))
  orca.plugin.on('ide.reveal', (p: any) => {
    if (p.uri === uri) {
      goto(p, p.end, p.scroll)
    }
  })
  window.addEventListener(
    'pagehide',
    () => {
      disposed = true
      clearTimeout(timer)
      if (uri) void request('close').catch(() => {})
    },
    { once: true }
  )
  return {
    get bound() {
      return !!uri
    },
    changed,
    codeActions,
    debug: (op: string): Promise<string> => request('debug', { op }),
    navigate,
    problem,
    analyzed,
    errors: (): Promise<{ file: string; line: number; message: string }[]> => request('errors'),
    verify: async (): Promise<{ saved: boolean; id: string | null; files: string[] }> => {
      await sync()
      return request('verify')
    },
    testResult: (id: string): Promise<{ state: string; passed: number; failed: number; error: string }> =>
      request('testResult', { id }),
    query,
    toggleBreakpoint
  }
}
