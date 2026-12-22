import { languageEditor } from './language'
import { offset as textOffset } from './ide-client'
import { DART_KEYWORDS } from './dart-highlight'
import { CodeSurface } from './surface'
import { reviewUI } from './review-ui'
import { verifier } from './verify'
import type {} from 'orca/frame'
import type { CompleteResult, CompletionItem, ResolveDefinitionResult } from '../src/protocol'
import { startDartDocumentSession } from './sync'

interface WrapAction {
  label: string
  detail: string
  wrap: (expr: string, indent: string) => string
}

const WRAP_ACTIONS: WrapAction[] = [
  {
    label: 'Wrap with Padding',
    detail: 'Padding(padding: EdgeInsets.all(8), child: ...)',
    wrap: (expr, indent) =>
      `Padding(\n${indent}  padding: const EdgeInsets.all(8.0),\n${indent}  child: ${expr},\n${indent})`
  },
  {
    label: 'Wrap with Center',
    detail: 'Center(child: ...)',
    wrap: (expr, indent) => `Center(\n${indent}  child: ${expr},\n${indent})`
  },
  {
    label: 'Wrap with Column',
    detail: 'Column(children: [...])',
    wrap: (expr, indent) => `Column(\n${indent}  children: [\n${indent}    ${expr},\n${indent}  ],\n${indent})`
  },
  {
    label: 'Wrap with Row',
    detail: 'Row(children: [...])',
    wrap: (expr, indent) => `Row(\n${indent}  children: [\n${indent}    ${expr},\n${indent}  ],\n${indent})`
  },
  {
    label: 'Wrap with SizedBox',
    detail: 'SizedBox(child: ...)',
    wrap: (expr, indent) => `SizedBox(\n${indent}  child: ${expr},\n${indent})`
  },
  {
    label: 'Wrap with Expanded',
    detail: 'Expanded(child: ...)',
    wrap: (expr, indent) => `Expanded(\n${indent}  child: ${expr},\n${indent})`
  },
  {
    label: 'Wrap with Container',
    detail: 'Container(child: ...)',
    wrap: (expr, indent) => `Container(\n${indent}  child: ${expr},\n${indent})`
  },
  {
    label: 'Wrap with BlocBuilder',
    detail: 'BlocBuilder<MyBloc, MyState>(...)',
    wrap: (expr, indent) =>
      `BlocBuilder<MyBloc, MyState>(\n${indent}  builder: (context, state) {\n${indent}    return ${expr};\n${indent}  },\n${indent})`
  }
]

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const MAX_AUTO_SUGGEST_CHARS = 200_000

function extractTargetAtOffset(
  source: string,
  offset: number
): { importUri?: string; symbol?: string; prefix?: string } | null {
  const lineStart = source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const lineEndIdx = source.indexOf('\n', offset)
  const lineEnd = lineEndIdx === -1 ? source.length : lineEndIdx
  const line = source.slice(lineStart, lineEnd)

  const directiveMatch = line.match(/^\s*(?:import|export|part)\s+['"]([^'"]+)['"]/)
  if (directiveMatch && !/^\s*part\s+of\b/.test(line)) {
    return { importUri: directiveMatch[1] }
  }

  let start = offset
  let end = offset
  while (start > 0 && /[A-Za-z0-9_]/.test(source[start - 1])) start--
  while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end++

  const symbol = source.slice(start, end)
  if (!symbol || DART_KEYWORDS.has(symbol)) return null

  let prefix: string | undefined
  if (start >= 2 && source[start - 1] === '.') {
    let pStart = start - 1
    while (pStart > 0 && /[A-Za-z0-9_]/.test(source[pStart - 1])) pStart--
    const candidate = source.slice(pStart, start - 1)
    if (/^[A-Za-z_]\w*$/.test(candidate)) {
      prefix = candidate
    }
  }
  return { symbol, prefix }
}

function applyTypographyValues(typo: {
  cssFontFamily?: string
  fontSize?: number
  fontWeight?: string
  lineHeight?: number
  fontLigatures?: boolean
  wordWrap?: 'on' | 'off'
}): void {
  const root = document.documentElement
  if (typo.cssFontFamily) {
    root.style.setProperty('--code-font', typo.cssFontFamily)
  }
  const fontSize =
    typeof typo.fontSize === 'number' && typo.fontSize >= 8 && typo.fontSize <= 48
      ? typo.fontSize
      : 13
  root.style.setProperty('--code-size', `${fontSize}px`)

  if (typo.fontWeight) {
    root.style.setProperty('--code-weight', typo.fontWeight)
  }

  let lineHeight = Math.round(fontSize * 1.55)
  if (typeof typo.lineHeight === 'number' && Number.isFinite(typo.lineHeight) && typo.lineHeight > 0) {
    lineHeight =
      typo.lineHeight > 4
        ? Math.max(typo.lineHeight, fontSize + 2)
        : Math.round(fontSize * Math.max(1.2, typo.lineHeight))
  }
  root.style.setProperty('--code-line-height', `${lineHeight}px`)
  root.style.setProperty('--code-ligatures', typo.fontLigatures === false ? 'none' : 'normal')
}

async function applyTypography(): Promise<boolean> {
  try {
    const typo = await orca.host.call('editor.readTypography')
    applyTypographyValues(typo)
    return typo.wordWrap === 'on'
  } catch {
    // Fallback to defaults
    return false
  }
}

/** The debug keys of VS Code. */
function debugKey(e: KeyboardEvent): string | null {
  const mod = e.metaKey || e.ctrlKey
  const key = (mod ? 'Mod+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.altKey ? 'Alt+' : '') + e.key
  return (
    {
      F5: 'start',
      'Shift+F5': 'stop',
      'Mod+Shift+F5': 'restart',
      F6: 'pause',
      F9: 'breakpoint',
      F10: 'next',
      F11: 'stepIn',
      'Shift+F11': 'stepOut'
    }[key] ?? null
  )
}
const DEBUG_RESULTS: Record<string, [string, string]> = {
  starting: ['앱을 시작합니다. 준비되면 디버거를 연결합니다', 'Starting the app; the debugger attaches when it is ready'],
  startingWithoutDebugger: [
    '저장된 실행 구성이 debug 모드가 아니어서 디버거 없이 시작합니다',
    'The saved configuration is not in debug mode; starting without the debugger'
  ],
  attaching: ['디버거를 연결합니다', 'Attaching the debugger'],
  running: ['디버거가 이미 연결되어 있습니다', 'The debugger is already attached'],
  notDebugMode: ['debug 모드로 실행한 앱만 디버깅할 수 있습니다', 'Only an app in debug mode can be debugged'],
  noSession: ['실행 중인 앱이 없습니다. F5를 눌러 시작하세요', 'No app is running. Press F5 to start'],
  notPaused: ['앱이 일시 정지된 상태가 아닙니다', 'The app is not paused'],
  notRunning: ['디버거가 연결된 실행 중인 앱이 없습니다', 'No running app has a debugger attached'],
  stopped: ['앱을 중지했습니다', 'Stopped the app'],
  restarted: ['앱을 다시 시작했습니다', 'Restarted the app']
}

async function main(): Promise<void> {
  const suggestPopup = document.getElementById('suggest') as HTMLDivElement
  const toast = document.getElementById('toast') as HTMLDivElement

  const isMac = navigator.platform.toLowerCase().includes('mac')
  let toastTimer: number | undefined

  let suggestItems: CompletionItem[] = []
  let suggestIndex = 0
  let suggestOpen = false
  let suggestMode: 'complete' | 'wrap' | 'actions' = 'complete'
  let codeActions: Awaited<ReturnType<typeof language.codeActions>> = []
  let suggestTimer: number | undefined
  let suggestSeq = 0

  function kindBadge(kind: CompletionItem['kind']): string {
    switch (kind) {
      case 'class':
        return 'cls'
      case 'widget':
        return 'wid'
      case 'function':
        return 'fn'
      case 'member':
        return 'mem'
      case 'snippet':
        return 'snp'
      case 'import':
        return 'imp'
      case 'keyword':
        return 'kw'
      default:
        return 'var'
    }
  }

  function closeSuggest(): void {
    suggestOpen = false
    suggestItems = []
    suggestIndex = 0
    suggestPopup.classList.remove('open')
    suggestPopup.innerHTML = ''
  }

  function renderSuggest(): void {
    if (suggestItems.length === 0) {
      closeSuggest()
      return
    }
    suggestPopup.innerHTML = suggestItems
      .map(
        (item, idx) =>
          `<div class="suggest-item${idx === suggestIndex ? ' selected' : ''}" data-idx="${idx}" role="option" aria-selected="${idx === suggestIndex}">` +
          `<span class="suggest-badge" data-kind="${item.kind}">${kindBadge(item.kind)}</span>` +
          `<span class="suggest-label">${escapeHtml(item.label)}</span>` +
          (item.detail ? `<span class="suggest-detail">${escapeHtml(item.detail)}</span>` : '') +
          `</div>`
      )
      .join('')

    const coords = editor.caret()
    suggestPopup.classList.add('open')
    suggestOpen = true

    const popupRect = suggestPopup.getBoundingClientRect()
    const maxLeft = Math.max(8, window.innerWidth - popupRect.width - 12)
    const left = Math.max(8, Math.min(coords.left, maxLeft))
    let top = coords.top + 2
    if (top + popupRect.height > window.innerHeight - 10) {
      top = Math.max(8, coords.top - coords.height - popupRect.height - 4)
    }
    suggestPopup.style.left = `${left}px`
    suggestPopup.style.top = `${top}px`

    const selectedEl = suggestPopup.querySelector('.suggest-item.selected') as HTMLElement | null
    selectedEl?.scrollIntoView({ block: 'nearest' })
  }

  const sdkEdits = new WeakMap<
    CompletionItem,
    {
      base: string
      cursor: number
      edits: { start: number; end: number; text: string; primary: boolean }[]
    }
  >()
  function wrapWith(action: WrapAction): string {
    let start = editor.selectionStart
    let end = editor.selectionEnd
    if (start === end) {
      const lineStart = editor.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
      const lineEndIdx = editor.value.indexOf('\n', start)
      const lineEnd = lineEndIdx === -1 ? editor.value.length : lineEndIdx
      const rawLine = editor.value.slice(lineStart, lineEnd)
      const leadSpaces = rawLine.match(/^(\s*)/)?.[1].length ?? 0
      start = lineStart + leadSpaces
      end = lineEnd
    }
    const lineStart = editor.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    const indent = editor.value.slice(lineStart, start).match(/^(\s*)/)?.[1] ?? ''
    let expr = editor.value.slice(start, end).trim()
    const hadTrailingComma = expr.endsWith(',')
    if (hadTrailingComma) expr = expr.slice(0, -1).trimEnd()
    const wrapped = action.wrap(expr || 'const SizedBox.shrink()', indent) + (hadTrailingComma ? ',' : '')
    editor.replace(start, end, wrapped)
    editor.setSelectionRange(start, start + wrapped.length)
    return action.label
  }

  function acceptSuggestion(index: number): void {
    const item = suggestItems[index]
    if (!item || editor.readOnly) {
      closeSuggest()
      return
    }

    const sdk = sdkEdits.get(item)
    if (sdk) {
      closeSuggest()
      if (editor.value !== sdk.base || editor.selectionStart !== sdk.cursor) return
      const edits = [...sdk.edits].sort((a, b) => a.start - b.start)
      let next = '',
        from = 0,
        caret = 0
      for (const e of edits) {
        if (e.start < from || e.end < e.start) return
        next += sdk.base.slice(from, e.start) + e.text
        from = e.end
        if (e.primary) caret = next.length
      }
      next += sdk.base.slice(from)
      if (edits.length === 1) {
        const e = edits[0]
        editor.replace(e.start, e.end, e.text)
      } else editor.replaceAll(next)
      editor.setSelectionRange(caret, caret)
      return
    }
    if (suggestMode === 'actions') {
      const action = codeActions[index]
      closeSuggest()
      void action?.run().then((done) => done && showToast(done), (e) => showToast(String(e), 'warn'))
      return
    }
    if (suggestMode === 'wrap') {
      const action = WRAP_ACTIONS[index]
      closeSuggest()
      if (action) showToast(wrapWith(action))
      return
    }

    const cursor = editor.selectionStart
    const replaceStart = Math.max(0, cursor - item.replaceLength)

    // Preserve current line indentation for multi-line snippets
    let insert = item.insertText
    if (insert.includes('\n')) {
      const lineStart = editor.value.lastIndexOf('\n', Math.max(0, replaceStart - 1)) + 1
      const indentMatch = editor.value.slice(lineStart, replaceStart).match(/^(\s*)/)
      const indent = indentMatch ? indentMatch[1] : ''
      if (indent) {
        insert = insert
          .split('\n')
          .map((line, i) => (i === 0 ? line : indent + line))
          .join('\n')
      }
    }

    editor.replace(replaceStart, cursor, insert)
    closeSuggest()
  }

  async function triggerSuggest(force = false): Promise<void> {
    if (editor.readOnly) return
    if (!force && editor.value.length > MAX_AUTO_SUGGEST_CHARS) {
      closeSuggest()
      return
    }
    if (editor.cursors > 1 || editor.selectionStart !== editor.selectionEnd) {
      closeSuggest()
      return
    }
    const offset = editor.selectionStart
    const lineStart = editor.value.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
    const linePrefix = editor.value.slice(lineStart, offset)

    const isImportCtx = /^\s*(?:import|export|part)\s+['"][^'"]*$/.test(linePrefix)
    const isDotCtx = /[A-Za-z_]\w*\.[A-Za-z0-9_]*$/.test(linePrefix)
    const identMatch = linePrefix.match(/([A-Za-z_]\w*)$/)
    const hasPrefix = Boolean(identMatch && identMatch[1].length >= 2)

    if (!force && !isImportCtx && !isDotCtx && !hasPrefix) {
      closeSuggest()
      return
    }

    const seq = ++suggestSeq
    try {
      const res = (await orca.plugin.request('flutter.complete', {
        sourceText: editor.value,
        offset
      })) as CompleteResult
      if (language.bound) {
        const before = editor.value
        try {
          const result = await language.query('completion')
          if (before !== editor.value || editor.selectionStart !== offset) return
          const list = (result?.items ?? result ?? []) as any[]
          const candidates: CompletionItem[] = []
          for (const v of list.slice(0, 100)) {
            if (v.insertTextFormat === 2) continue
            const range =
              v.textEdit?.range ??
              v.textEdit?.replace ??
              result?.itemDefaults?.editRange?.replace ??
              result?.itemDefaults?.editRange
            const start = range
              ? textOffset(before, range.start)
              : offset - (identMatch?.[1].length ?? 0)
            const end = range ? textOffset(before, range.end) : offset
            const insert = v.textEdit?.newText ?? v.textEditText ?? v.insertText ?? v.label
            const item: CompletionItem = {
              label: v.label,
              insertText: insert,
              detail: v.detail ?? 'Dart',
              replaceLength: offset - start,
              kind: 'variable'
            }
            const edits = (v.additionalTextEdits ?? []).map((e: any) => ({
              start: textOffset(before, e.range.start),
              end: textOffset(before, e.range.end),
              text: e.newText,
              primary: false
            }))
            sdkEdits.set(item, {
              base: before,
              cursor: offset,
              edits: [...edits, { start, end, text: insert, primary: true }]
            })
            candidates.push(item)
          }
          const seen = new Set<string>()
          res.items = [...candidates, ...res.items].filter(
            (v) => !seen.has(v.label) && !!seen.add(v.label)
          )
        } catch {
          /* Local completions remain available during SDK startup. */
        }
      }
      if (seq !== suggestSeq) return
      suggestMode = 'complete'
      suggestItems = res.items ?? []
      suggestIndex = 0
      renderSuggest()
    } catch {
      if (seq === suggestSeq) closeSuggest()
    }
  }

  /** The SDK's fixes and refactorings, or the built-in wrappers while no file is bound. */
  async function showActions(): Promise<void> {
    const seq = ++suggestSeq
    window.clearTimeout(suggestTimer)
    codeActions = []
    if (language.bound) {
      const { value, selectionStart } = editor
      try {
        codeActions = await language.codeActions()
        // The SDK knows no Expanded or BlocBuilder; offer ours where it offers to wrap at all.
        if (codeActions.some((a) => a.title.startsWith('Wrap with ')))
          for (const wrap of WRAP_ACTIONS)
            if (!codeActions.some((a) => a.title === wrap.label))
              codeActions.push({ title: wrap.label, kind: 'refactor', run: async () => wrapWith(wrap) })
      } catch {
        /* The wrappers below still work while the SDK starts. */
      }
      if (seq !== suggestSeq || value !== editor.value || selectionStart !== editor.selectionStart) return
      const problem = language.problem()
      if (problem) {
        if (!codeActions.length)
          codeActions = WRAP_ACTIONS.map((a) => ({
            title: a.label,
            kind: 'refactor',
            run: async () => wrapWith(a)
          }))
        codeActions.push({
          title: orca.locale?.startsWith('ko') ? 'AI에 수정 요청' : 'Ask AI to fix this',
          kind: 'ai',
          run: async () => {
            review.fix(problem)
            return ''
          }
        })
      }
    }
    suggestMode = codeActions.length ? 'actions' : 'wrap'
    suggestItems = codeActions.length
      ? codeActions.map((a) => ({
          label: a.title,
          insertText: '',
          kind: a.kind === 'quickfix' ? 'function' : 'snippet',
          detail: a.kind,
          replaceLength: 0
        }))
      : WRAP_ACTIONS.map((a) => ({
          label: a.label,
          insertText: a.label,
          kind: 'snippet',
          detail: a.detail,
          replaceLength: 0
        }))
    suggestIndex = 0
    renderSuggest()
  }

  function scheduleSuggest(delayMs = 85): void {
    if (suggestTimer !== undefined) window.clearTimeout(suggestTimer)
    suggestTimer = window.setTimeout(() => {
      void triggerSuggest(false)
    }, delayMs)
  }

  suggestPopup.addEventListener('mousedown', (e) => {
    const el = (e.target as HTMLElement | null)?.closest('.suggest-item') as HTMLElement | null
    if (!el) return
    e.preventDefault()
    const idx = Number.parseInt(el.dataset.idx ?? '0', 10)
    acceptSuggestion(idx)
  })

  function showToast(message: string, tone: 'neutral' | 'warn' = 'neutral'): void {
    toast.textContent = message
    toast.dataset.tone = tone
    toast.classList.add('visible')
    if (toastTimer !== undefined) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('visible')
    }, 2400)
  }

  const wrap = await applyTypography()
  const session = await startDartDocumentSession()
  const editor = new CodeSurface(
    document.getElementById('code') as HTMLDivElement,
    session.value,
    session.readOnly
  )
  editor.setWrap(wrap)
  orca.on('editor.typography.changed', (typo) => {
    applyTypographyValues(typo)
    editor.setWrap(typo.wordWrap === 'on')
    editor.remeasure()
  })

  const language = languageEditor(editor, showToast)
  const review = reviewUI(document.getElementById('review')!, editor, verifier(editor, language))

  session.onReplace((next) => {
    editor.setValue(next)
    language.changed()
  })

  editor.on('input', ({ typed }) => {
    session.change(editor.value)
    if (editor.composing || !typed) return
    scheduleSuggest(editor.value[editor.selectionStart - 1] === '.' ? 25 : 120)
  })
  const dismissSuggest = () => {
    if (suggestOpen) closeSuggest()
  }
  editor.on('scroll', dismissSuggest)
  editor.on('blur', dismissSuggest)
  editor.view.contentDOM.addEventListener('mousedown', dismissSuggest)

  async function jumpTo(target: {
    importUri?: string
    symbol?: string
    prefix?: string
  }): Promise<void> {
    if (language.bound) {
      try {
        await language.navigate('definition')
        return
      } catch (error) {
        showToast(String(error), 'warn')
        return
      }
    }
    const payload: {
      sourceText: string
      open: boolean
      importUri?: string
      symbol?: string
      prefix?: string
    } = {
      sourceText: editor.value,
      open: true
    }
    if (target.importUri) payload.importUri = target.importUri
    if (target.symbol) payload.symbol = target.symbol
    if (target.prefix) payload.prefix = target.prefix

    try {
      const res = (await orca.plugin.request(
        'flutter.resolveDefinition',
        payload
      )) as ResolveDefinitionResult

      if (res.found && res.path) {
        showToast(`${res.path}${res.line ? `:${res.line}` : ''}`)
      } else {
        showToast(res.reason, 'warn')
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      showToast(`Jump failed: ${msg}`, 'warn')
    }
  }

  let inlineSeq = 0
  /** Asks for a suggestion at the cursor. Only this key sends code, and only while the setting is on. */
  async function inlineSuggestion(): Promise<void> {
    const ko = orca.locale?.startsWith('ko')
    if (editor.readOnly || editor.cursors > 1 || editor.selectionStart !== editor.selectionEnd) return
    const seq = ++inlineSeq
    const { value, selectionStart: at } = editor
    closeSuggest()
    editor.showGhost(null)
    showToast(ko ? 'AI 제안을 만들고 있습니다' : 'Asking for a suggestion')
    const { off, text } = await review.inline(value.slice(0, at), value.slice(at))
    if (seq !== inlineSeq) return
    if (off) {
      showToast(
        ko
          ? 'Orca 설정의 Flutter DevKit에서 인라인 AI 제안을 켜면 사용할 수 있습니다'
          : 'Turn on inline AI suggestions in the Flutter DevKit settings first',
        'warn'
      )
      return
    }
    if (editor.value !== value || editor.selectionStart !== at || editor.selectionEnd !== at) return
    if (!text) {
      showToast(ko ? '제안할 내용이 없습니다' : 'No suggestion')
      return
    }
    closeSuggest()
    editor.showGhost(text)
    showToast(ko ? 'Tab으로 넣고 Esc로 취소합니다' : 'Tab to insert, Esc to dismiss')
  }

  editor.on('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'Backslash') {
      e.preventDefault()
      void inlineSuggestion().catch((error) => showToast(String(error), 'warn'))
      return
    }
    if (editor.ghost && !suggestOpen && (e.key === 'Tab' || e.key === 'Escape') && !e.shiftKey) {
      e.preventDefault()
      if (e.key === 'Tab') editor.acceptGhost()
      else editor.showGhost(null)
      return
    }
    if ((isMac ? e.metaKey : e.ctrlKey) && e.key === '.') {
      e.preventDefault()
      if (!editor.readOnly) void showActions()
      return
    }

    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault()
      void triggerSuggest(true)
      return
    }

    if (suggestOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        suggestIndex = (suggestIndex + 1) % suggestItems.length
        renderSuggest()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length
        renderSuggest()
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        acceptSuggestion(suggestIndex)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeSuggest()
        return
      }
    }

    const debug = debugKey(e)
    if (debug) {
      e.preventDefault()
      if (e.repeat && !['next', 'stepIn', 'stepOut'].includes(debug)) return
      const done =
        debug === 'breakpoint'
          ? language.toggleBreakpoint(editor.value.slice(0, editor.selectionStart).split('\n').length)
          : language.debug(debug).then((result) => {
              const text = DEBUG_RESULTS[result]
              if (text) showToast(text[orca.locale?.startsWith('ko') ? 0 : 1])
            })
      done.catch((error) => showToast(String(error), 'warn'))
      return
    }

    if (e.key === 'F12') {
      e.preventDefault()
      if(language.bound){void language.navigate('definition').catch(e=>showToast(String(e),'warn'));return}
      const target = extractTargetAtOffset(editor.value, editor.selectionStart)
      if (target) {
        void jumpTo(target)
      } else {
        showToast('Place cursor on a class name or import path', 'warn')
      }
      return
    }
  })

  editor.onNavigate = (offset) => {
    const target = extractTargetAtOffset(editor.value, offset)
    if (target) void jumpTo(target)
  }
}

void main()
