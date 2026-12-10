import type {} from 'orca/frame'
import {
  button,
  el,
  client,
  offset,
  position,
  replaceText,
  type Pos
} from './ide-client'

export function languageEditor(
  editor: HTMLTextAreaElement,
  highlight: HTMLElement
) {
  const request = client(),
    bar = document.getElementById('language-tools') as HTMLDetailsElement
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
  const goto = (p: Pos, end?: Pos) => {
    const start = offset(editor.value, p)
    editor.focus()
    editor.setSelectionRange(start, end ? offset(editor.value, end) : start)
    editor.scrollTop = Math.max(
      0,
      p.line * (parseFloat(getComputedStyle(editor).lineHeight) || 20) -
        editor.clientHeight / 3
    )
    editor.dispatchEvent(new Event('scroll'))
  }
  async function bind() {
    const selectedPath = file.value.trim()
    const text = editor.value,
      v = ++version
    const res = await request('bind', {
      file: selectedPath,
      text,
      version: v
    })
    boundPath = selectedPath
    uri = res.uri
    last = text
    status.textContent = selectedPath
    document.dispatchEvent(
      new CustomEvent('dart-bound', { detail: selectedPath })
    )
    if (res.location) {
      goto(res.location, res.location.end)
      if (res.location.scroll != null) editor.scrollTop = res.location.scroll
    }
    await sync()
  }
  add('Bind Dart file', bind)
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
    replaceText(
      editor,
      editor.selectionStart,
      editor.selectionEnd,
      replacement.value
    )
    find()
  })
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      find()
    }
  }
  editor.addEventListener('keydown', (e) => {
    if (
      !e.isComposing &&
      (e.metaKey || e.ctrlKey) &&
      !e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === 'p'
    ) {
      e.preventDefault()
      bar.open = true
      file.focus()
      file.select()
      return
    }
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
  editor.addEventListener('compositionstart', () => {
    composing = true
  })
  editor.addEventListener('compositionend', () => {
    composing = false
    changed()
  })
  editor.addEventListener('input', changed)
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
  let hoverTimer = 0,
    hoverSequence = 0
  editor.addEventListener('mousemove', (e) => {
    const seq = ++hoverSequence
    clearTimeout(hoverTimer)
    if (!uri || composing || e.buttons) return
    hoverTimer = window.setTimeout(async () => {
      const oldInput = editor.style.pointerEvents,
        oldHighlight = highlight.style.pointerEvents
      let point: Range | null = null
      try {
        editor.style.pointerEvents = 'none'
        highlight.style.pointerEvents = 'auto'
        point = document.caretRangeFromPoint(e.clientX, e.clientY)
      } finally {
        editor.style.pointerEvents = oldInput
        highlight.style.pointerEvents = oldHighlight
      }
      if (!point || !highlight.contains(point.startContainer)) return
      const before = document.createRange()
      before.selectNodeContents(highlight)
      before.setEnd(point.startContainer, point.startOffset)
      const index = before.toString().length
      const diag = diagnostics.find(
        (d) =>
          offset(editor.value, d.range.start) <= index &&
          index < offset(editor.value, d.range.end)
      )
      if (diag) {
        editor.title = diag.message
        return
      }
      try {
        const result = await query('hover', {
          position: position(editor.value, index)
        })
        if (seq === hoverSequence) editor.title = result?.contents?.value ?? ''
      } catch {
        if (seq === hoverSequence) editor.title = ''
      }
    }, 450)
  })
  editor.addEventListener('mouseleave', () => {
    clearTimeout(hoverTimer)
    hoverSequence++
    editor.title = ''
  })
  editor.addEventListener('keydown', (e) => {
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
  function editResult(edit: any, base: string, label: string) {
    if (!edit) {
      status.textContent = 'No edit'
      return
    }
    const changes = Object.entries(edit.changes ?? {}).map(([uri, edits]) => ({
      uri,
      edits: edits as any[]
    }))
    for (const d of edit.documentChanges ?? [])
      changes.push({ uri: d.textDocument?.uri, edits: d.edits ?? [] })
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
          let next = base,
            limit = base.length
          const edits = changes[0].edits
            .map((e) => ({
              a: offset(base, e.range.start),
              b: offset(base, e.range.end),
              s: e.newText
            }))
            .sort((x, y) => y.a - x.a)
          for (const e of edits) {
            if (e.b > limit || e.b < e.a) throw Error('Overlapping edits')
            next = next.slice(0, e.a) + e.s + next.slice(e.b)
            limit = e.a
          }
          replaceText(editor, 0, base.length, next)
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
    const api = (CSS as any).highlights,
      Highlight = (window as any).Highlight
    if (!api || !Highlight) return
    const nodes: Text[] = []
    const walker = document.createTreeWalker(highlight, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    const ranges: Range[] = []
    const endpoints = diagnostics.slice(0, 150).map((d) => ({
      start: offset(editor.value, d.range.start),
      end: offset(editor.value, d.range.end)
    }))
    for (const d of endpoints) {
      let n = 0,
        start = false
      const r = document.createRange()
      for (const node of nodes) {
        const end = n + node.length
        if (!start && d.start <= end) {
          r.setStart(node, d.start - n)
          start = true
        }
        if (start && d.end <= end) {
          r.setEnd(node, d.end - n)
          ranges.push(r)
          break
        }
        n = end
      }
    }
    api.set('dart-issues', new Highlight(...ranges))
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
  const gutter = document.getElementById('gutter')!
  gutter.addEventListener('dblclick', (e) => {
    const row = (e.target as Element).closest('#gutter > div')
    if (uri && row)
      void request('breakpoint', {
        file: boundPath,
        line: Array.from(gutter.children).indexOf(row) + 1
      }).catch(error)
  })

  let stamp = ''
  async function poll() {
    try {
      if (uri && !composing) {
        await sync()
        const d = await request('diagnostics'),
          key = JSON.stringify(d)
        if (d.version !== version || editor.value !== last) return
        for (const row of Array.from(
          gutter.querySelectorAll('.bp-on,.bp-pending')
        ))
          row.classList.remove('bp-on', 'bp-pending')
        for (const line of d.breaks ?? [])
          gutter.children[line - 1]?.classList.add(
            d.verified?.includes(line) ? 'bp-on' : 'bp-pending'
          )
        if (key !== stamp) {
          stamp = key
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
      }
    } catch (e) {
      error(e)
    } finally {
      if (!disposed) setTimeout(poll, 750)
    }
  }
  void poll()
  orca.plugin.on('ide.reveal', (p: any) => {
    if (p.uri === uri) {
      goto(p, p.end)
      if (p.scroll != null) editor.scrollTop = p.scroll
    }
  })
  window.addEventListener(
    'pagehide',
    () => {
      disposed = true
      clearTimeout(timer)
      clearTimeout(hoverTimer)
      if (uri) void request('close').catch(() => {})
    },
    { once: true }
  )
  return {
    get bound() {
      return !!uri
    },
    changed,
    navigate,
    query,
    decorate
  }
}
