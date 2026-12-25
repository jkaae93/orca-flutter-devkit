// Orca frames cannot import bare packages, so the editor loads this file bundled as
// editor/vendor/codemirror.js. Rebuild it with `npm ci && npm run build` in this folder.
export { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
export { defaultKeymap, history, historyKeymap, indentLess, indentMore, isolateHistory } from '@codemirror/commands'
export {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  codeFolding,
  foldEffect,
  foldGutter,
  foldKeymap,
  foldService,
  indentUnit,
  syntaxHighlighting,
  syntaxTree
} from '@codemirror/language'
export { dart } from '@codemirror/legacy-modes/mode/clike'
export { setDiagnostics } from '@codemirror/lint'
export { selectNextOccurrence, selectSelectionMatches } from '@codemirror/search'
export {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  RangeSet,
  StateEffect,
  StateField,
  Transaction
} from '@codemirror/state'
export {
  Decoration,
  EditorView,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  drawSelection,
  dropCursor,
  gutter,
  gutterLineClass,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
  rectangularSelection
} from '@codemirror/view'
export { tags } from '@lezer/highlight'
