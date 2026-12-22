// The part of CodeMirror's API this editor uses. The bundle comes from tools/codemirror.
export type Extension = unknown
export type TransactionSpec = Record<string, unknown>
export interface Line {
  from: number
  to: number
  number: number
  text: string
}
export interface Text {
  length: number
  lines: number
  line(n: number): Line
  lineAt(pos: number): Line
  sliceString(from: number, to?: number): string
  toString(): string
}
export interface SelectionRange {
  from: number
  to: number
  head: number
  empty: boolean
}
export interface EditorSelection {
  main: SelectionRange
  ranges: readonly SelectionRange[]
}
export const EditorSelection: {
  cursor(pos: number): SelectionRange
  range(anchor: number, head: number): SelectionRange
  create(ranges: readonly SelectionRange[], main?: number): EditorSelection
}
export interface EditorState {
  doc: Text
  selection: EditorSelection
  readOnly: boolean
  field<T>(field: StateField<T>): T
  sliceDoc(from?: number, to?: number): string
  update(...specs: TransactionSpec[]): Transaction
  replaceSelection(text: string): TransactionSpec
  changeByRange(
    f: (range: SelectionRange) => { range: SelectionRange; changes?: unknown }
  ): TransactionSpec
}
export const EditorState: {
  create(config: { doc?: string; extensions?: Extension; selection?: { anchor: number; head?: number } }): EditorState
  readOnly: { of(value: boolean): Extension }
  tabSize: { of(value: number): Extension }
  allowMultipleSelections: { of(value: boolean): Extension }
  phrases: { of(value: Record<string, string>): Extension }
}
export interface Transaction {
  state: EditorState
  selection?: unknown
  docChanged: boolean
  changes: { mapPos(pos: number, assoc?: number): number }
  effects: readonly StateEffect<unknown>[]
  annotation<T>(type: AnnotationType<T>): T | undefined
  isUserEvent(event: string): boolean
}
export const Transaction: { addToHistory: AnnotationType<boolean> }
export interface AnnotationType<T> {
  of(value: T): unknown
}
export const Annotation: { define<T>(): AnnotationType<T> }
export interface StateEffect<T> {
  value: T
  is<U>(type: StateEffectType<U>): this is StateEffect<U>
}
export interface StateEffectType<T> {
  of(value: T): StateEffect<T>
}
export const StateEffect: { define<T>(): StateEffectType<T> }
export interface StateField<T> {
  readonly init: unknown
  readonly _type?: T
}
export const StateField: {
  define<T>(config: {
    create(state: EditorState): T
    update(value: T, tr: Transaction): T
    provide?(field: StateField<T>): Extension
  }): StateField<T>
}
export class Compartment {
  of(extension: Extension): Extension
  reconfigure(extension: Extension): StateEffect<unknown>
}
export const Prec: { highest(extension: Extension): Extension }
export interface RangeSet<T> {
  readonly size: number
  map(changes: unknown): RangeSet<T>
  between(from: number, to: number, f: (from: number, to: number, value: T) => void): void
}
export const RangeSet: {
  empty: RangeSet<never>
  of<T>(ranges: readonly unknown[], sort?: boolean): RangeSet<T>
}
export interface ViewUpdate {
  view: EditorView
  state: EditorState
  startState: EditorState
  transactions: readonly Transaction[]
  docChanged: boolean
  selectionSet: boolean
  viewportChanged: boolean
}
export type Command = (target: {
  state: EditorState
  dispatch(tr: Transaction): void
}) => boolean
export interface KeyBinding {
  key?: string
  mac?: string
  run?: Command
  shift?: Command
  preventDefault?: boolean
}
export interface Tooltip {
  pos: number
  end?: number
  above?: boolean
  create(view: EditorView): { dom: HTMLElement }
}
export class EditorView {
  constructor(config: { state: EditorState; parent: HTMLElement })
  readonly state: EditorState
  readonly visibleRanges: readonly { from: number; to: number }[]
  readonly contentDOM: HTMLElement
  readonly scrollDOM: HTMLElement
  readonly composing: boolean
  readonly hasFocus: boolean
  dispatch(...specs: (TransactionSpec | Transaction)[]): void
  focus(): void
  requestMeasure(): void
  coordsAtPos(pos: number): { left: number; right: number; top: number; bottom: number } | null
  posAtCoords(coords: { x: number; y: number }): number | null
  static lineWrapping: Extension
  static updateListener: { of(listener: (update: ViewUpdate) => void): Extension }
  static clickAddsSelectionRange: { of(test: (event: MouseEvent) => boolean): Extension }
  static decorations: {
    from(field: StateField<RangeSet<unknown>>): Extension
    from<T>(field: StateField<T>, get: (value: T) => RangeSet<unknown>): Extension
  }
  static domEventHandlers(
    handlers: Record<string, (event: any, view: EditorView) => boolean | void>
  ): Extension
  static scrollIntoView(pos: number, options?: { y?: 'center' | 'nearest' }): StateEffect<unknown>
}
export const Decoration: {
  none: RangeSet<unknown>
  mark(spec: { class?: string; attributes?: Record<string, string> }): {
    range(from: number, to: number): unknown
  }
  line(spec: { class?: string; attributes?: Record<string, string> }): {
    range(from: number): unknown
  }
  widget(spec: { widget: WidgetType; side?: number }): {
    range(from: number): unknown
  }
  set(ranges: readonly unknown[], sort?: boolean): RangeSet<unknown>
}
export class WidgetType {
  eq(other: WidgetType): boolean
  toDOM(): HTMLElement
}
export class GutterMarker {
  elementClass: string
  eq(other: GutterMarker): boolean
  toDOM?(view: EditorView): Node
  range(from: number): unknown
}
export const ViewPlugin: {
  fromClass(cls: new (view: EditorView) => object, spec?: object): Extension
}
export const gutterLineClass: { from(field: StateField<RangeSet<GutterMarker>>): Extension }
export const keymap: { of(bindings: readonly KeyBinding[]): Extension }
export const indentUnit: { of(unit: string): Extension }
export const tags: Record<string, any>
export const dart: unknown
export const StreamLanguage: { define(parser: unknown): Extension }
export const HighlightStyle: { define(specs: readonly object[]): unknown }
export function syntaxHighlighting(style: unknown): Extension
export function syntaxTree(state: EditorState): {
  resolveInner(pos: number, side?: -1 | 0 | 1): { name: string }
}
export function setDiagnostics(
  state: EditorState,
  diagnostics: readonly { from: number; to: number; severity: string; message: string }[]
): TransactionSpec
export function gutter(config: object): Extension
export function lineNumbers(config?: object): Extension
export function hoverTooltip(
  source: (view: EditorView, pos: number) => Promise<Tooltip | null> | Tooltip | null
): Extension
export function rectangularSelection(options?: {
  eventFilter?(event: MouseEvent): boolean
}): Extension
export function bracketMatching(): Extension
export function codeFolding(): Extension
export const foldEffect: StateEffectType<{ from: number; to: number }>
export function foldGutter(config?: {
  markerDOM?(open: boolean): HTMLElement
  domEventHandlers?: Record<string, (view: EditorView, line: { from: number }, event: Event) => boolean>
  foldingChanged?(update: ViewUpdate): boolean
}): Extension
export const foldKeymap: readonly KeyBinding[]
export const foldService: {
  of(
    find: (state: EditorState, lineStart: number, lineEnd: number) => { from: number; to: number } | null
  ): Extension
}
export function closeBrackets(): Extension
export function drawSelection(): Extension
export function dropCursor(): Extension
export function highlightActiveLine(): Extension
export function highlightActiveLineGutter(): Extension
export function highlightSpecialChars(): Extension
export function history(): Extension
export const isolateHistory: AnnotationType<'before' | 'after' | 'full'>
export const closeBracketsKeymap: readonly KeyBinding[]
export const defaultKeymap: readonly KeyBinding[]
export const historyKeymap: readonly KeyBinding[]
export const indentLess: Command
export const indentMore: Command
export const selectNextOccurrence: Command
export const selectSelectionMatches: Command
