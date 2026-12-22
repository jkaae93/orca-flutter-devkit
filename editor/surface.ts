import type {} from 'orca/frame'
import {
  Annotation,
  Compartment,
  Decoration,
  EditorSelection,
  EditorState,
  EditorView,
  GutterMarker,
  Prec,
  RangeSet,
  StateEffect,
  StateField,
  Transaction,
  WidgetType,
  bracketMatching,
  closeBrackets,
  closeBracketsKeymap,
  codeFolding,
  defaultKeymap,
  drawSelection,
  dropCursor,
  foldEffect,
  foldGutter,
  foldKeymap,
  foldService,
  gutter,
  gutterLineClass,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  history,
  historyKeymap,
  hoverTooltip,
  indentLess,
  indentUnit,
  isolateHistory,
  keymap,
  lineNumbers,
  rectangularSelection,
  selectNextOccurrence,
  selectSelectionMatches,
  setDiagnostics,
  type Command,
  type Text,
  type ViewUpdate
} from './vendor/codemirror.js'
import { dartHighlighting } from './dart-highlight'
import { changedSpan, foldSpan, newline, tab, type FoldRange } from './surface-commands'

export type SurfaceDiagnostic = {
  from: number
  to: number
  severity: 'error' | 'warning' | 'info' | 'hint'
  message: string
}
/** Names the bracket that ends at `character`; both count from 0. */
export type ClosingLabel = { line: number; character: number; label: string }
export type TestMark = { line: number; state: string; title: string }
export type CommentMark = { line: number; title: string; open: () => void }
type Events = {
  /** `typed` is false for edits made by a command, such as an applied fix. */
  input: { typed: boolean }
  selectionchange: undefined
  keydown: KeyboardEvent
  scroll: undefined
  focus: undefined
  blur: undefined
  compositionstart: undefined
  compositionend: undefined
}

const fromOutside = Annotation.define<boolean>()
const isMac = navigator.platform.toLowerCase().includes('mac')
const isNavKey = (event: MouseEvent) => (isMac ? event.metaKey : event.ctrlKey)

class BreakpointMark extends GutterMarker {
  elementClass: string
  constructor(verified: boolean) {
    super()
    this.elementClass = verified ? 'bp-on' : 'bp-pending'
  }
  eq(other: GutterMarker) {
    return other.elementClass === this.elementClass
  }
}
class CommentMarker extends GutterMarker {
  constructor(readonly mark: CommentMark) {
    super()
  }
  // Marks are rebuilt on every poll; an equal one keeps its DOM, so `open` must stay equivalent.
  eq(other: GutterMarker) {
    return other instanceof CommentMarker && other.mark.open === this.mark.open
  }
  toDOM() {
    const button = document.createElement('button')
    button.textContent = '●'
    button.title = this.mark.title
    button.className = 'comment-mark'
    button.onclick = this.mark.open
    return button
  }
}
class TestMarker extends GutterMarker {
  constructor(readonly mark: TestMark) {
    super()
  }
  eq(other: GutterMarker) {
    return (
      other instanceof TestMarker &&
      other.mark.state === this.mark.state &&
      other.mark.title === this.mark.title
    )
  }
  toDOM() {
    const button = document.createElement('button')
    button.textContent = { running: '…', passed: '✓', failed: '✕' }[this.mark.state] ?? '▷'
    button.title = this.mark.title
    button.className = 'test-mark'
    button.dataset.state = this.mark.state
    // Keep the focus in the code.
    button.onmousedown = (event) => event.preventDefault()
    return button
  }
}
function markField() {
  const set = StateEffect.define<RangeSet<GutterMarker>>()
  const field = StateField.define<RangeSet<GutterMarker>>({
    create: () => RangeSet.empty,
    update(value, tr) {
      let next = tr.docChanged ? value.map(tr.changes) : value
      for (const effect of tr.effects) if (effect.is(set)) next = effect.value
      return next
    }
  })
  return { set, field }
}

type Closing = { at: number; label: string }[]
const setClosing = StateEffect.define<Closing>()
/** Draws labels after the line with CSS, so they are never part of the text, selection or cursor. */
function drawClosing(doc: Text, all: Closing) {
  const labels = all.filter(({ at }) => at <= doc.length && /[)\]]/.test(doc.sliceString(at - 1, at)))
  const lines = new Map<number, string[]>()
  for (const { at, label } of labels) {
    const from = doc.lineAt(at).from
    lines.set(from, [...(lines.get(from) ?? []), label])
  }
  const marks = [...lines].map(([from, names]) =>
    Decoration.line({ attributes: { 'data-closing': names.join(', ') } }).range(from)
  )
  return { labels, marks: Decoration.set(marks, true) }
}
const closingLabels = StateField.define<ReturnType<typeof drawClosing>>({
  create: () => ({ labels: [], marks: Decoration.none }),
  update(value, tr) {
    let labels: Closing | undefined
    // Follow edits until the analyzer answers for the new text.
    if (tr.docChanged)
      labels = value.labels.map((l) => ({ ...l, at: tr.changes.mapPos(l.at, -1) }))
    for (const effect of tr.effects) if (effect.is(setClosing)) labels = effect.value
    return labels ? drawClosing(tr.state.doc, labels) : value
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.marks)
})

class GhostText extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  eq(other: GhostText) {
    return other.text === this.text
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-ghost'
    span.textContent = this.text
    return span
  }
}
/** Suggested text drawn at the cursor. It is not part of the document until it is accepted. */
type Ghost = { at: number; text: string } | null
const setGhost = StateEffect.define<Ghost>()
const ghostField = StateField.define<Ghost>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setGhost)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) =>
      ghost
        ? Decoration.set([
            Decoration.widget({ widget: new GhostText(ghost.text), side: 1 }).range(ghost.at)
          ])
        : Decoration.none
    )
})
const setPaused = StateEffect.define<number | null>()
const pausedLine = StateField.define<RangeSet<unknown>>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value
    for (const effect of tr.effects)
      if (effect.is(setPaused))
        next =
          effect.value === null
            ? Decoration.none
            : Decoration.set([Decoration.line({ class: 'cm-paused' }).range(effect.value)])
    return next
  },
  provide: (field) => EditorView.decorations.from(field)
})

type Folds = Map<number, { from: number; to: number }>
const setFolds = StateEffect.define<Folds>()
/** What can be folded, by the end of its first line. The widest range wins a line, as in VS Code. */
function foldMap(spans: Iterable<{ from: number; to: number }>) {
  const folds: Folds = new Map()
  for (const span of spans)
    if (span.from < span.to && span.to > (folds.get(span.from)?.to ?? 0)) folds.set(span.from, span)
  return folds
}
const foldable = StateField.define<Folds>({
  create: () => new Map(),
  update(value, tr) {
    let next = value
    if (tr.docChanged)
      next = foldMap(
        [...value.values()].map(({ from, to }) => ({
          from: tr.state.doc.lineAt(tr.changes.mapPos(from, -1)).to,
          to: tr.changes.mapPos(to, 1)
        }))
      )
    for (const effect of tr.effects) if (effect.is(setFolds)) next = effect.value
    return next
  }
})
/** Folds the innermost block around the cursor when its own line starts none. */
const foldAround: Command = (view) => {
  const { head } = view.state.selection.main
  let inner: { from: number; to: number } | undefined
  for (const span of view.state.field(foldable).values())
    if (span.from < head && head <= view.state.doc.lineAt(span.to).to && span.from > (inner?.from ?? -1))
      inner = span
  if (!inner) return false
  view.dispatch(view.state.update({ effects: foldEffect.of(inner) }))
  return true
}
const korean = orca.locale?.startsWith('ko')
const folding = [
  foldable,
  foldService.of((state, _start, end) => state.field(foldable).get(end) ?? null),
  codeFolding(),
  foldGutter({
    markerDOM: (open) => {
      const mark = document.createElement('span')
      mark.className = open ? 'fold-open' : 'fold-closed'
      mark.textContent = open ? '⌄' : '›'
      mark.title = open ? (korean ? '접기' : 'Fold') : korean ? '펼치기' : 'Unfold'
      return mark
    },
    // Keep the focus in the code, so typing goes on after a click on an arrow.
    domEventHandlers: {
      mousedown: (_view, _line, event) => {
        event.preventDefault()
        return true
      }
    },
    foldingChanged: (update) =>
      update.startState.field(foldable) !== update.state.field(foldable)
  }),
  EditorState.phrases.of(korean ? { 'folded code': '접힌 코드', unfold: '펼치기' } : {})
]

/** The code editor behind the language tools and the review UI. Offsets are UTF-16, lines end in \n. */
export class CodeSurface {
  readonly view: EditorView
  /** Plain text to show for the code at an offset, or nothing. */
  hover?: (offset: number) => Promise<string>
  /** Double click on a line number; lines count from 1. */
  onLineDoubleClick?: (line: number) => void
  /** Click on the mark of a test; lines count from 1. */
  onTestClick?: (line: number) => void
  /** Cmd/Ctrl+click on code. */
  onNavigate?: (offset: number) => void
  private readonly listeners = new Map<string, ((event: any) => void)[]>()
  private readonly wrapping = new Compartment()
  private readonly locked = new Compartment()
  private readonly breakpoints = markField()
  private readonly comments = markField()
  private readonly tests = markField()
  private cached?: { doc: unknown; text: string }

  constructor(parent: HTMLElement, text: string, readOnly: boolean) {
    const link = StateEffect.define<{ from: number; to: number } | null>()
    const links = StateField.define<RangeSet<unknown>>({
      create: () => Decoration.none,
      update(value, tr) {
        let next = tr.docChanged ? Decoration.none : value
        for (const effect of tr.effects)
          if (effect.is(link))
            next = effect.value
              ? Decoration.set([
                  Decoration.mark({ class: 'nav-link' }).range(effect.value.from, effect.value.to)
                ])
              : Decoration.none
        return next
      },
      provide: (field) => EditorView.decorations.from(field)
    })
    const showLink = (event: MouseEvent, view: EditorView) => {
      const at = isNavKey(event) ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : null
      const word = at === null ? null : this.wordAt(at)
      let shown = false
      view.state.field(links).between(0, view.state.doc.length, (from, to) => {
        shown = from === word?.from && to === word?.to
      })
      if (word ? !shown : view.state.field(links).size) view.dispatch({ effects: link.of(word) })
    }
    const lineClick = {
      dblclick: (view: EditorView, line: { from: number }) => {
        this.onLineDoubleClick?.(view.state.doc.lineAt(line.from).number)
        return true
      }
    }
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event) => {
                this.emit('keydown', event)
                return event.defaultPrevented
              },
              mousedown: (event, view) => {
                if (event.button !== 0 || !isNavKey(event)) return false
                const at = view.posAtCoords({ x: event.clientX, y: event.clientY })
                if (at === null) return false
                event.preventDefault()
                view.focus()
                this.setSelectionRange(at, at)
                this.onNavigate?.(at)
                return true
              },
              mousemove: (event, view) => {
                showLink(event, view)
              },
              keyup: (event, view) => {
                if (view.state.field(links).size && !isNavKey(event))
                  view.dispatch({ effects: link.of(null) })
              },
              scroll: () => this.emit('scroll', undefined),
              focus: () => this.emit('focus', undefined),
              blur: () => this.emit('blur', undefined),
              compositionstart: () => this.emit('compositionstart', undefined),
              compositionend: () => this.emit('compositionend', undefined)
            })
          ),
          this.comments.field,
          this.breakpoints.field,
          gutterLineClass.from(this.breakpoints.field),
          gutter({
            class: 'cm-comments',
            markers: (view: EditorView) => view.state.field(this.comments.field),
            domEventHandlers: lineClick
          }),
          this.tests.field,
          gutter({
            class: 'cm-tests',
            markers: (view: EditorView) => view.state.field(this.tests.field),
            domEventHandlers: {
              click: (view: EditorView, line: { from: number }, event: Event) => {
                if (!(event.target as HTMLElement).closest('.test-mark')) return false
                this.onTestClick?.(view.state.doc.lineAt(line.from).number)
                return true
              }
            }
          }),
          lineNumbers({ domEventHandlers: lineClick }),
          folding,
          links,
          closingLabels,
          pausedLine,
          ghostField,
          highlightSpecialChars(),
          history(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          EditorState.tabSize.of(2),
          indentUnit.of('  '),
          // As in VS Code: Alt+click adds a cursor, Shift+Alt+drag selects a column.
          EditorView.clickAddsSelectionRange.of((event) => event.altKey && !event.shiftKey),
          rectangularSelection({ eventFilter: (event) => event.altKey && event.shiftKey }),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          dartHighlighting,
          hoverTooltip(async (_view, pos) => {
            const text = await this.hover?.(pos)
            if (!text) return null
            return {
              pos,
              above: true,
              create: () => {
                const dom = document.createElement('div')
                dom.className = 'code-hover'
                dom.textContent = text
                return { dom }
              }
            }
          }),
          keymap.of([
            { key: 'Enter', run: newline },
            { key: 'Tab', run: tab, shift: indentLess },
            { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
            { key: 'Mod-Shift-l', run: selectSelectionMatches },
            // Orca takes the Mac default, Cmd+Option+[ and ], before the editor sees it.
            ...foldKeymap.map((binding) => ({ ...binding, mac: undefined })),
            { key: 'Ctrl-Shift-[', run: foldAround },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap
          ]),
          this.wrapping.of([]),
          this.locked.of(EditorState.readOnly.of(readOnly)),
          EditorView.updateListener.of((update) => this.updated(update))
        ]
      })
    })
  }

  private updated(update: ViewUpdate) {
    const edits = update.transactions.filter((tr) => tr.docChanged && !tr.annotation(fromOutside))
    if (edits.length)
      this.emit('input', {
        typed: edits.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete'))
      })
    if (update.selectionSet || update.docChanged) this.emit('selectionchange', undefined)
    // Typing must never change hidden text, so a cursor inside a new fold moves out to its first line.
    const { head } = update.state.selection.main
    for (const tr of update.transactions)
      for (const effect of tr.effects)
        if (effect.is(foldEffect) && effect.value.from < head && head < effect.value.to)
          return this.view.dispatch({ selection: { anchor: effect.value.from } })
  }
  private emit<K extends keyof Events>(type: K, event: Events[K]) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
      if (event instanceof Event && event.defaultPrevented) return
    }
  }
  /** Listeners run in order; a `keydown` listener that prevents the default ends the chain. */
  on<K extends keyof Events>(type: K, listener: (event: Events[K]) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  get value() {
    const doc = this.view.state.doc
    if (this.cached?.doc !== doc) this.cached = { doc, text: doc.toString() }
    return this.cached.text
  }
  get selectionStart() {
    return this.view.state.selection.main.from
  }
  get selectionEnd() {
    return this.view.state.selection.main.to
  }
  get cursors() {
    return this.view.state.selection.ranges.length
  }
  get readOnly() {
    return this.view.state.readOnly
  }
  get focused() {
    return this.view.hasFocus
  }
  get composing() {
    return this.view.composing
  }
  get scrollTop() {
    return this.view.scrollDOM.scrollTop
  }
  focus() {
    this.view.focus()
  }
  setWrap(on: boolean) {
    this.view.dispatch({ effects: this.wrapping.reconfigure(on ? EditorView.lineWrapping : []) })
  }
  /** After a font change: CodeMirror caches line heights. */
  remeasure() {
    this.view.requestMeasure()
  }
  setSelectionRange(start: number, end: number) {
    const max = this.view.state.doc.length
    this.view.dispatch({
      selection: { anchor: Math.min(start, max), head: Math.min(end, max) },
      scrollIntoView: true
    })
  }
  /** Selects a range and shows it: at `scrollTop` when a view is being restored, else centered. */
  reveal(start: number, end: number, scrollTop?: number | null) {
    const max = this.view.state.doc.length
    const anchor = Math.min(start, max)
    this.view.dispatch({
      selection: { anchor, head: Math.min(end, max) },
      effects: scrollTop == null ? EditorView.scrollIntoView(anchor, { y: 'center' }) : []
    })
    this.view.focus()
    if (scrollTop != null) this.view.scrollDOM.scrollTop = scrollTop
  }
  /** One undo step of its own. The cursor ends up after the new text. */
  replace(start: number, end: number, text: string) {
    if (this.readOnly) throw Error('Read-only document')
    this.view.focus()
    this.view.dispatch({
      changes: { from: start, to: end, insert: text },
      selection: { anchor: start + text.replace(/\r\n?/g, '\n').length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true
    })
  }
  /** Selects every place `word` stands alone, starting from the one nearest the cursor. */
  selectWord(word: string) {
    const at = this.selectionStart
    const ranges = [...this.value.matchAll(new RegExp('(?<![\\w$])' + word + '(?![\\w$])', 'g'))].map(
      (match) => EditorSelection.range(match.index, match.index + word.length)
    )
    if (!ranges.length) return
    const main = ranges.reduce(
      (best, range, i) => (Math.abs(range.from - at) < Math.abs(ranges[best].from - at) ? i : best),
      0
    )
    this.view.dispatch({ selection: EditorSelection.create(ranges, main), scrollIntoView: true })
    this.view.focus()
  }
  /** Turns the document into `text` in one undo step, editing only the span that differs. */
  replaceAll(text: string) {
    const { from, to, insert } = changedSpan(this.value, text)
    this.replace(from, to, insert)
  }
  /** Content that came from Orca: no `input` event, and not undone by Cmd/Ctrl+Z. */
  setValue(text: string) {
    const next = text.replace(/\r\n?/g, '\n')
    if (next === this.value) return
    this.view.dispatch({
      changes: changedSpan(this.value, next),
      annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)]
    })
  }
  private wordAt(offset: number) {
    const line = this.view.state.doc.lineAt(offset)
    const at = offset - line.from
    const uri = /^\s*(?:import|export|part)\s+(['"][^'"]+['"])/.exec(line.text)
    if (uri) {
      const from = line.text.indexOf(uri[1])
      if (at >= from && at <= from + uri[1].length)
        return { from: line.from + from, to: line.from + from + uri[1].length }
    }
    for (const word of line.text.matchAll(/[A-Za-z_]\w*/g))
      if (at >= word.index && at < word.index + word[0].length)
        return { from: line.from + word.index, to: line.from + word.index + word[0].length }
    return null
  }
  /** Where a popup for the cursor goes; `height` is the cursor line's height. */
  caret() {
    const at = this.view.coordsAtPos(this.view.state.selection.main.head)
    if (at) return { left: at.left, top: at.bottom, height: at.bottom - at.top }
    const box = this.view.scrollDOM.getBoundingClientRect()
    return { left: box.left, top: box.top, height: 0 }
  }
  setDiagnostics(items: SurfaceDiagnostic[]) {
    const max = this.view.state.doc.length
    this.view.dispatch(
      setDiagnostics(
        this.view.state,
        items.map((item) => ({
          ...item,
          from: Math.min(item.from, max),
          to: Math.min(Math.max(item.from, item.to), max)
        }))
      )
    )
  }
  setFolds(ranges: FoldRange[]) {
    const doc = this.view.state.doc
    const spans = ranges.flatMap((range) => foldSpan(doc, range) ?? [])
    this.view.dispatch({ effects: setFolds.of(foldMap(spans)) })
  }
  setClosingLabels(items: ClosingLabel[]) {
    const doc = this.view.state.doc
    const labels = items
      .filter((item) => item.line < doc.lines)
      .map((item) => ({ at: doc.line(item.line + 1).from + item.character, label: item.label }))
      .sort((a, b) => a.at - b.at)
    this.view.dispatch({ effects: setClosing.of(labels) })
  }
  private lineStart(line: number) {
    return this.view.state.doc.line(line).from
  }
  get ghost() {
    return this.view.state.field(ghostField)
  }
  showGhost(text: string | null) {
    const at = this.view.state.selection.main.head
    this.view.dispatch({ effects: setGhost.of(text ? { at, text } : null) })
  }
  acceptGhost() {
    const { ghost } = this
    if (ghost) this.replace(ghost.at, ghost.at, ghost.text)
  }
  /** Marks the line where the debugged app is paused; lines count from 1. */
  setPausedLine(line: number | null) {
    const on = line !== null && line >= 1 && line <= this.view.state.doc.lines
    this.view.dispatch({ effects: setPaused.of(on ? this.lineStart(line) : null) })
  }
  setBreakpoints(marks: { line: number; verified: boolean }[]) {
    const lines = new Map(marks.map((mark) => [mark.line, mark.verified]))
    this.view.dispatch({
      effects: this.breakpoints.set.of(
        RangeSet.of(
          [...lines]
            .filter(([line]) => line >= 1 && line <= this.view.state.doc.lines)
            .map(([line, verified]) => new BreakpointMark(verified).range(this.lineStart(line))),
          true
        )
      )
    })
  }
  setTests(marks: TestMark[]) {
    this.view.dispatch({
      effects: this.tests.set.of(
        RangeSet.of(
          marks
            .filter((mark) => mark.line <= this.view.state.doc.lines)
            .map((mark) => new TestMarker(mark).range(this.lineStart(mark.line))),
          true
        )
      )
    })
  }
  /** Whole lines of the innermost block around an offset, or its line when nothing folds there. */
  blockAround(offset: number) {
    const { doc } = this.view.state
    const at = doc.lineAt(offset)
    let from = at.from,
      to = at.to,
      start = -1
    for (const span of this.view.state.field(foldable).values()) {
      const first = doc.lineAt(span.from)
      if (first.from <= offset && offset <= doc.lineAt(span.to).to && first.from > start) {
        start = first.from
        from = first.from
        to = doc.lineAt(span.to).to
      }
    }
    return { from, to }
  }
  setComments(marks: CommentMark[]) {
    this.view.dispatch({
      effects: this.comments.set.of(
        RangeSet.of(
          marks.map((mark) => new CommentMarker(mark).range(this.lineStart(mark.line))),
          true
        )
      )
    })
  }
}
