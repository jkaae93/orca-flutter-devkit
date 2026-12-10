import { languageEditor } from './language'
import {replaceText,offset as textOffset} from './ide-client'
import { reviewUI } from './review-ui'
import type {} from 'orca/frame'
import type { CompleteResult, CompletionItem, ResolveDefinitionResult } from '../src/protocol'
import { startDartDocumentSession } from './sync'

const DART_KEYWORDS = new Set([
  'abstract', 'as', 'assert', 'async', 'await', 'base', 'break', 'case', 'catch', 'class',
  'const', 'continue', 'covariant', 'default', 'deferred', 'do', 'dynamic', 'else', 'enum',
  'export', 'extends', 'extension', 'external', 'factory', 'false', 'final', 'finally', 'for',
  'Function', 'get', 'hide', 'if', 'implements', 'import', 'in', 'interface', 'is', 'late',
  'library', 'mixin', 'new', 'null', 'on', 'operator', 'part', 'required', 'rethrow', 'return',
  'sealed', 'set', 'show', 'static', 'super', 'switch', 'sync', 'this', 'throw', 'true', 'try',
  'typedef', 'var', 'void', 'when', 'while', 'with', 'yield'
])

const AUTO_CLOSE_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  "'": "'",
  '"': '"'
}

const MATERIAL_COLORS: Record<string, string> = {
  red: '#f44336',
  pink: '#e91e63',
  purple: '#9c27b0',
  deepPurple: '#673ab7',
  indigo: '#3f51b5',
  blue: '#2196f3',
  lightBlue: '#03a9f4',
  cyan: '#00bcd4',
  teal: '#009688',
  green: '#4caf50',
  lightGreen: '#8bc34a',
  lime: '#cddc39',
  yellow: '#ffeb3b',
  amber: '#ffc107',
  orange: '#ff9800',
  deepOrange: '#ff5722',
  brown: '#795548',
  grey: '#9e9e9e',
  blueGrey: '#607d8b',
  black: '#000000',
  black87: 'rgba(0,0,0,0.87)',
  black54: 'rgba(0,0,0,0.54)',
  black45: 'rgba(0,0,0,0.45)',
  black38: 'rgba(0,0,0,0.38)',
  black26: 'rgba(0,0,0,0.26)',
  black12: 'rgba(0,0,0,0.12)',
  white: '#ffffff',
  white70: 'rgba(255,255,255,0.7)',
  white60: 'rgba(255,255,255,0.6)',
  white54: 'rgba(255,255,255,0.54)',
  white38: 'rgba(255,255,255,0.38)',
  white24: 'rgba(255,255,255,0.24)',
  white12: 'rgba(255,255,255,0.12)',
  transparent: 'rgba(0,0,0,0)'
}

function parseFlutterColorCss(expr: string): string | null {
  const hexMatch = expr.match(/^Color\(\s*0[xX]([0-9a-fA-F]{8})\s*\)$/)
  if (hexMatch) {
    const hex = hexMatch[1]
    const a = Number.parseInt(hex.slice(0, 2), 16) / 255
    const r = Number.parseInt(hex.slice(2, 4), 16)
    const g = Number.parseInt(hex.slice(4, 6), 16)
    const b = Number.parseInt(hex.slice(6, 8), 16)
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`
  }
  const argbMatch = expr.match(/^Color\.fromARGB\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/)
  if (argbMatch) {
    const a = (Number.parseInt(argbMatch[1], 10) / 255).toFixed(2)
    return `rgba(${argbMatch[2]}, ${argbMatch[3]}, ${argbMatch[4]}, ${a})`
  }
  const rgboMatch = expr.match(/^Color\.fromRGBO\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/)
  if (rgboMatch) {
    return `rgba(${rgboMatch[1]}, ${rgboMatch[2]}, ${rgboMatch[3]}, ${rgboMatch[4]})`
  }
  const matMatch = expr.match(/^Colors\.([a-zA-Z0-9]+)(?:\.(?:shade\d+)|\[\d+\])?$/)
  if (matMatch && matMatch[1] in MATERIAL_COLORS) {
    return MATERIAL_COLORS[matMatch[1]]
  }
  return null
}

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

function highlightDartLine(line: string): string {
  const directiveMatch = line.match(/^(\s*)(import|export|part)(\s+)(['"])([^'"]+)(['"])(.*)$/)
  if (directiveMatch && !/^\s*part\s+of\b/.test(line)) {
    const [, indent, kw, space, q1, uri, q2, tail] = directiveMatch
    return (
      escapeHtml(indent) +
      `<span class="tok-kw">${kw}</span>` +
      escapeHtml(space) +
      `<span class="tok-str nav-link" data-import="${escapeHtml(uri)}">${escapeHtml(q1 + uri + q2)}</span>` +
      highlightDartFragment(tail)
    )
  }
  return highlightDartFragment(line)
}

function highlightDartFragment(text: string): string {
  const tokenRegex =
    /(\/\/.*$)|(\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(@[A-Za-z_]\w*)|(\bColor\(\s*0[xX][0-9a-fA-F]{8}\s*\)|\bColor\.fromARGB\([^)]*\)|\bColor\.fromRGBO\([^)]*\)|\bColors\.[a-zA-Z0-9]+(?:\.shade\d+|\[\d+\])?)|(\b[A-Za-z_]\w*\.[A-Z]\w*\b)|(\b[a-z_]\w*(?=\s*\())|(\b[A-Za-z_]\w*\b)|(\b\d+(?:\.\d+)?\b)/gm

  let result = ''
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      result += escapeHtml(text.slice(lastIndex, match.index))
    }
    const [
      full,
      lineComment,
      blockComment,
      str,
      annotation,
      colorExpr,
      prefixedType,
      fnCall,
      ident,
      num
    ] = match
    if (lineComment || blockComment) {
      result += `<span class="tok-comment">${escapeHtml(full)}</span>`
    } else if (str) {
      result += `<span class="tok-str">${escapeHtml(full)}</span>`
    } else if (annotation) {
      result += `<span class="tok-ann">${escapeHtml(full)}</span>`
    } else if (colorExpr) {
      const cssColor = parseFlutterColorCss(colorExpr)
      if (cssColor) {
        result += `<span class="tok-color" style="box-shadow:inset 0 -2px 0 ${cssColor};background:color-mix(in srgb, ${cssColor} 20%, transparent);border-radius:2px;">${escapeHtml(colorExpr)}</span>`
      } else {
        result += escapeHtml(colorExpr)
      }
    } else if (prefixedType) {
      const dotIdx = prefixedType.indexOf('.')
      const prefix = prefixedType.slice(0, dotIdx)
      const sym = prefixedType.slice(dotIdx + 1)
      result +=
        escapeHtml(prefix) +
        '.' +
        `<span class="tok-type nav-link" data-symbol="${escapeHtml(sym)}" data-prefix="${escapeHtml(prefix)}">${escapeHtml(sym)}</span>`
    } else if (fnCall) {
      if (DART_KEYWORDS.has(fnCall)) {
        result += `<span class="tok-kw">${escapeHtml(fnCall)}</span>`
      } else {
        result += `<span class="tok-fn nav-link" data-symbol="${escapeHtml(fnCall)}">${escapeHtml(fnCall)}</span>`
      }
    } else if (ident) {
      if (DART_KEYWORDS.has(ident)) {
        result += `<span class="tok-kw">${escapeHtml(ident)}</span>`
      } else if (/^[A-Z_][A-Za-z0-9_]*$/.test(ident) && /[a-z]/.test(ident)) {
        result += `<span class="tok-type nav-link" data-symbol="${escapeHtml(ident)}">${escapeHtml(ident)}</span>`
      } else {
        result += escapeHtml(ident)
      }
    } else if (num) {
      result += `<span class="tok-num">${escapeHtml(full)}</span>`
    }
    lastIndex = match.index + full.length
  }

  if (lastIndex < text.length) {
    result += escapeHtml(text.slice(lastIndex))
  }
  return result
}

const MAX_HIGHLIGHT_CHARS = 150_000
const MAX_AUTO_SUGGEST_CHARS = 200_000

function renderHighlighted(source: string): string {
  if (source.length > MAX_HIGHLIGHT_CHARS) {
    return escapeHtml(source) + '\n'
  }
  const lines = source.split('\n')
  return lines.map(highlightDartLine).join('\n') + '\n'
}

function renderLineNumbers(source: string, activeLine: number): string {
  const count = source.split('\n').length
  let out = ''
  for (let i = 1; i <= count; i++) {
    out += i === activeLine ? `<div class="ln-active">${i}</div>` : `<div>${i}</div>`
  }
  return out
}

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

let computedLineHeightPx = 20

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

  if (typeof typo.lineHeight === 'number' && Number.isFinite(typo.lineHeight) && typo.lineHeight > 0) {
    computedLineHeightPx =
      typo.lineHeight > 4
        ? Math.max(typo.lineHeight, fontSize + 2)
        : Math.round(fontSize * Math.max(1.2, typo.lineHeight))
  } else {
    computedLineHeightPx = Math.round(fontSize * 1.55)
  }
  root.style.setProperty('--code-line-height', `${computedLineHeightPx}px`)
  root.style.setProperty('--code-ligatures', typo.fontLigatures === false ? 'none' : 'normal')
  root.style.setProperty('--code-wrap', typo.wordWrap === 'on' ? 'pre-wrap' : 'pre')
}

async function applyTypography(): Promise<void> {
  try {
    const typo = await orca.host.call('editor.readTypography')
    applyTypographyValues(typo)
  } catch {
    // Fallback to defaults
  }
}

async function main(): Promise<void> {
  const editorWrap = document.getElementById('editor-wrap') as HTMLDivElement
  const gutter = document.getElementById('gutter') as HTMLDivElement
  const activeLineEl = document.getElementById('active-line') as HTMLDivElement
  const caretMirror = document.getElementById('caret-mirror') as HTMLDivElement
  const highlight = document.getElementById('highlight') as HTMLPreElement
  const textarea = document.getElementById('code') as HTMLTextAreaElement
  const suggestPopup = document.getElementById('suggest') as HTMLDivElement
  const toast = document.getElementById('toast') as HTMLDivElement

  const isMac = navigator.platform.toLowerCase().includes('mac')
  let toastTimer: number | undefined
  let activeLine = 1

  let suggestItems: CompletionItem[] = []
  let suggestIndex = 0
  let suggestOpen = false
  let suggestMode: 'complete' | 'wrap' = 'complete'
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

  function getCaretViewportCoords(): { left: number; top: number } {
    const stageRect = textarea.getBoundingClientRect()
    caretMirror.style.width = `${textarea.clientWidth}px`
    const before = textarea.value.slice(0, textarea.selectionStart)
    caretMirror.textContent = before
    const marker = document.createElement('span')
    marker.textContent = '\u200b'
    caretMirror.appendChild(marker)
    const markerLeft = marker.offsetLeft - textarea.scrollLeft
    const markerTop = marker.offsetTop - textarea.scrollTop
    // Immediately release mirror DOM text so we never retain a duplicate copy of the file
    caretMirror.textContent = ''
    return {
      left: stageRect.left + markerLeft,
      top: stageRect.top + markerTop + computedLineHeightPx
    }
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

    const coords = getCaretViewportCoords()
    suggestPopup.classList.add('open')
    suggestOpen = true

    const popupRect = suggestPopup.getBoundingClientRect()
    const maxLeft = Math.max(8, window.innerWidth - popupRect.width - 12)
    const left = Math.max(8, Math.min(coords.left, maxLeft))
    let top = coords.top + 2
    if (top + popupRect.height > window.innerHeight - 10) {
      top = Math.max(8, coords.top - computedLineHeightPx - popupRect.height - 4)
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
  function acceptSuggestion(index: number): void {
    const item = suggestItems[index]
    if (!item || textarea.readOnly) {
      closeSuggest()
      return
    }

    const sdk = sdkEdits.get(item)
    if (sdk) {
      closeSuggest()
      if (textarea.value !== sdk.base || textarea.selectionStart !== sdk.cursor) return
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
        replaceText(textarea, e.start, e.end, e.text)
      } else replaceText(textarea, 0, textarea.value.length, next)
      textarea.setSelectionRange(caret, caret)
      return
    }
    if (suggestMode === 'wrap') {
      const action = WRAP_ACTIONS[index]
      if (!action) {
        closeSuggest()
        return
      }
      let start = textarea.selectionStart
      let end = textarea.selectionEnd
      if (start === end) {
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
        const lineEndIdx = textarea.value.indexOf('\n', start)
        const lineEnd = lineEndIdx === -1 ? textarea.value.length : lineEndIdx
        const rawLine = textarea.value.slice(lineStart, lineEnd)
        const leadSpaces = rawLine.match(/^(\s*)/)?.[1].length ?? 0
        start = lineStart + leadSpaces
        end = lineEnd
      }
      const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
      const indent = textarea.value.slice(lineStart, start).match(/^(\s*)/)?.[1] ?? ''
      let expr = textarea.value.slice(start, end).trim()
      const hadTrailingComma = expr.endsWith(',')
      if (hadTrailingComma) expr = expr.slice(0, -1).trimEnd()
      const wrapped = action.wrap(expr || 'const SizedBox.shrink()', indent) + (hadTrailingComma ? ',' : '')
      const next = textarea.value.slice(0, start) + wrapped + textarea.value.slice(end)
      replaceText(textarea,start,end,wrapped)
      textarea.setSelectionRange(start, start + wrapped.length)
      closeSuggest()
      paint(next)
      updateActiveLine()
      session.change(next)
      showToast(action.label)
      return
    }

    const cursor = textarea.selectionStart
    const replaceStart = Math.max(0, cursor - item.replaceLength)

    // Preserve current line indentation for multi-line snippets
    let insert = item.insertText
    if (insert.includes('\n')) {
      const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, replaceStart - 1)) + 1
      const indentMatch = textarea.value.slice(lineStart, replaceStart).match(/^(\s*)/)
      const indent = indentMatch ? indentMatch[1] : ''
      if (indent) {
        insert = insert
          .split('\n')
          .map((line, i) => (i === 0 ? line : indent + line))
          .join('\n')
      }
    }

    const next = textarea.value.slice(0, replaceStart) + insert + textarea.value.slice(cursor)
    const nextCursor = replaceStart + insert.length
    replaceText(textarea,replaceStart,cursor,insert)
    textarea.setSelectionRange(nextCursor, nextCursor)
    closeSuggest()
    paint(next)
    updateActiveLine()
    session.change(next)
  }

  async function triggerSuggest(force = false): Promise<void> {
    if (textarea.readOnly) return
    if (!force && textarea.value.length > MAX_AUTO_SUGGEST_CHARS) {
      closeSuggest()
      return
    }
    if (textarea.selectionStart !== textarea.selectionEnd) {
      closeSuggest()
      return
    }
    const offset = textarea.selectionStart
    const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
    const linePrefix = textarea.value.slice(lineStart, offset)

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
        sourceText: textarea.value,
        offset
      })) as CompleteResult
      if (language.bound) {
        const before = textarea.value
        try {
          const result = await language.query('completion')
          if (before !== textarea.value || textarea.selectionStart !== offset) return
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

  await applyTypography()
  orca.on('editor.typography.changed', (typo) => {
    applyTypographyValues(typo)
    updateActiveLine()
  })

  const session = await startDartDocumentSession()

  function currentLineNumber(): number {
    const before = textarea.value.slice(0, textarea.selectionStart)
    let line = 1
    for (let i = 0; i < before.length; i++) {
      if (before.charCodeAt(i) === 10) line++
    }
    return line
  }

  let lastGutterLineCount = 0
  let lastGutterActiveLine = 0
  let paintRafId: number | undefined

  function updateGutter(text: string): void {
    let lineCount = 1
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) lineCount++
    }
    if (lineCount === lastGutterLineCount && activeLine === lastGutterActiveLine) {
      return
    }
    lastGutterLineCount = lineCount
    lastGutterActiveLine = activeLine
    gutter.innerHTML = renderLineNumbers(text, activeLine)
  }

  function updateActiveLine(): void {
    const nextLine = currentLineNumber()
    if (nextLine !== activeLine) {
      activeLine = nextLine
      updateGutter(textarea.value)
    }
    const topPx = 10 + (activeLine - 1) * computedLineHeightPx - textarea.scrollTop
    activeLineEl.style.display = 'block'
    activeLineEl.style.top = `${topPx}px`
  }

  function paint(text: string): void {
    highlight.innerHTML = renderHighlighted(text)
    updateGutter(text)
  }

  function schedulePaint(): void {
    if (paintRafId !== undefined) return
    paintRafId = window.requestAnimationFrame(() => {
      paintRafId = undefined
      paint(textarea.value)
      updateActiveLine()
    })
  }

  function syncScroll(): void {
    highlight.scrollTop = textarea.scrollTop
    highlight.scrollLeft = textarea.scrollLeft
    gutter.scrollTop = textarea.scrollTop
    updateActiveLine()
  }

  const language=languageEditor(textarea,highlight)
  reviewUI(document.getElementById('review')!, textarea, getCaretViewportCoords)
  textarea.value = session.value
  textarea.readOnly = session.readOnly
  paint(session.value)
  updateActiveLine()

  session.onReplace((next) => {
    const selStart = textarea.selectionStart
    const selEnd = textarea.selectionEnd
    textarea.value = next
    language.changed()
    textarea.setSelectionRange(Math.min(selStart, next.length), Math.min(selEnd, next.length))
    paint(next)
    updateActiveLine()
  })

  textarea.addEventListener('input', (event) => {
    const next = textarea.value
    if ((event as InputEvent | undefined)?.isComposing) {session.change(next);schedulePaint();return}
    schedulePaint()
    session.change(next)
    const ch = next[textarea.selectionStart - 1]
    scheduleSuggest(ch === '.' ? 25 : 120)
  })

  textarea.addEventListener('scroll', () => {
    syncScroll()
    if (suggestOpen) closeSuggest()
  })
  textarea.addEventListener('click', () => {
    updateActiveLine()
    if (suggestOpen) closeSuggest()
  })
  textarea.addEventListener('blur', () => {
    if (suggestOpen) closeSuggest()
  })
  textarea.addEventListener('keyup', (e) => {
    if (
      e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'Enter' ||
      e.key === 'Tab' ||
      e.key === 'Escape'
    ) {
      return
    }
    updateActiveLine()
  })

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
      sourceText: textarea.value,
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

  function setNavMode(active: boolean): void {
    editorWrap.classList.toggle('nav-mode', active)
  }

  window.addEventListener('keydown', (e) => {
    if ((isMac && e.key === 'Meta') || (!isMac && e.key === 'Control')) {
      setNavMode(true)
    }
  })
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Meta' || e.key === 'Control') {
      setNavMode(false)
    }
  })
  window.addEventListener('blur', () => setNavMode(false))

  textarea.addEventListener('keydown', (e) => {
    if(e.isComposing || e.keyCode===229)return
    if ((isMac ? e.metaKey : e.ctrlKey) && e.key === '.') {
      e.preventDefault()
      if (textarea.readOnly) return
      suggestMode = 'wrap'
      suggestItems = WRAP_ACTIONS.map((a) => ({
        label: a.label,
        insertText: a.label,
        kind: 'snippet',
        detail: a.detail,
        replaceLength: 0
      }))
      suggestIndex = 0
      renderSuggest()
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

    if (e.key === 'F12') {
      e.preventDefault()
      if(language.bound){void language.navigate('definition').catch(e=>showToast(String(e),'warn'));return}
      const target = extractTargetAtOffset(textarea.value, textarea.selectionStart)
      if (target) {
        void jumpTo(target)
      } else {
        showToast('Place cursor on a class name or import path', 'warn')
      }
      return
    }

    if (textarea.readOnly) return

    if (e.key === 'Tab') {
      e.preventDefault()
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      if (e.shiftKey) {
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
        if (textarea.value.slice(lineStart, lineStart + 2) === '  ') {
          const next = textarea.value.slice(0, lineStart) + textarea.value.slice(lineStart + 2)
          replaceText(textarea,lineStart,lineStart+2,'')
          textarea.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2))
          paint(next)
          session.change(next)
        }
      } else {
        const next = textarea.value.slice(0, start) + '  ' + textarea.value.slice(end)
        replaceText(textarea,start,end,'  ')
        textarea.setSelectionRange(start + 2, start + 2)
        paint(next)
        session.change(next)
      }
      return
    }

    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      if (start === end) {
        const lineStart = textarea.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
        const currentLine = textarea.value.slice(lineStart, start)
        const indentMatch = currentLine.match(/^(\s*)/)
        let indent = indentMatch ? indentMatch[1] : ''
        if (/[{(\[]\s*$/.test(currentLine)) {
          indent += '  '
        }
        if (indent.length > 0) {
          e.preventDefault()
          const next = textarea.value.slice(0, start) + '\n' + indent + textarea.value.slice(end)
          replaceText(textarea,start,end,'\n'+indent)
          const caret = start + 1 + indent.length
          textarea.setSelectionRange(caret, caret)
          paint(next)
          updateActiveLine()
          session.change(next)
        }
      }
      return
    }

    const closing = AUTO_CLOSE_PAIRS[e.key]
    if (closing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      if (start === end) {
        e.preventDefault()
        const next = textarea.value.slice(0, start) + e.key + closing + textarea.value.slice(end)
        replaceText(textarea,start,end,e.key+closing)
        textarea.setSelectionRange(start + 1, start + 1)
        paint(next)
        session.change(next)
      }
    }
  })

  highlight.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement | null)?.closest('.nav-link') as HTMLElement | null
    if (!el) return
    e.preventDefault()
    setNavMode(false)
    if(language.bound){const range=document.createRange();range.selectNodeContents(highlight);range.setEndBefore(el);const pos=range.toString().length+1;textarea.setSelectionRange(pos,pos)}
    const importUri = el.dataset.import
    const symbol = el.dataset.symbol
    const prefix = el.dataset.prefix
    if (importUri || symbol) {
      void jumpTo({ importUri, symbol, prefix })
    }
  })
}

void main()
