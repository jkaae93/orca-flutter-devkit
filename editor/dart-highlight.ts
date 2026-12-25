import {
  Decoration,
  HighlightStyle,
  StreamLanguage,
  ViewPlugin,
  dart,
  syntaxHighlighting,
  syntaxTree,
  tags,
  type EditorView,
  type ViewUpdate
} from './vendor/codemirror.js'

export const DART_KEYWORDS = new Set([
  'abstract', 'as', 'assert', 'async', 'await', 'base', 'break', 'case', 'catch', 'class',
  'const', 'continue', 'covariant', 'default', 'deferred', 'do', 'dynamic', 'else', 'enum',
  'export', 'extends', 'extension', 'external', 'factory', 'false', 'final', 'finally', 'for',
  'Function', 'get', 'hide', 'if', 'implements', 'import', 'in', 'interface', 'is', 'late',
  'library', 'mixin', 'new', 'null', 'on', 'operator', 'part', 'required', 'rethrow', 'return',
  'sealed', 'set', 'show', 'static', 'super', 'switch', 'sync', 'this', 'throw', 'true', 'try',
  'typedef', 'var', 'void', 'when', 'while', 'with', 'yield'
])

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

const tokenColors = HighlightStyle.define([
  { tag: [tags.keyword, tags.atom, tags.bool, tags.null, tags.standard(tags.variableName)], color: 'var(--syn-kw)' },
  { tag: tags.typeName, color: 'var(--syn-type)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--syn-str)' },
  { tag: tags.comment, color: 'var(--syn-comment)' },
  { tag: tags.number, color: 'var(--syn-num)' },
  { tag: tags.meta, color: 'var(--syn-ann)' }
])

// What the tokenizer does not tell apart: declared or called functions, prefixed types and Flutter colors.
const DETAIL =
  /(\bColor\(\s*0[xX][0-9a-fA-F]{8}\s*\)|\bColor\.from(?:ARGB|RGBO)\([^)]*\)|\bColors\.[a-zA-Z0-9]+(?:\.shade\d+|\[\d+\])?)|(\b[a-z_]\w*)(?=\s*\()/g
const functionMark = Decoration.mark({ class: 'tok-fn' })

function details(view: EditorView) {
  const found = []
  const tree = syntaxTree(view.state)
  for (const { from, to } of view.visibleRanges) {
    const start = view.state.doc.lineAt(from).from
    const text = view.state.sliceDoc(start, to)
    for (const match of text.matchAll(DETAIL)) {
      const at = start + match.index
      if (/string|comment|meta/i.test(tree.resolveInner(at, 1).name)) continue
      if (match[1]) {
        const css = parseFlutterColorCss(match[1])
        if (css)
          found.push(
            Decoration.mark({
              attributes: {
                style: `box-shadow:inset 0 -2px 0 ${css};background:color-mix(in srgb, ${css} 20%, transparent);border-radius:2px`
              }
            }).range(at, at + match[1].length)
          )
      } else if (!DART_KEYWORDS.has(match[2]))
        found.push(functionMark.range(at, at + match[2].length))
    }
  }
  return Decoration.set(found, true)
}

export const dartHighlighting = [
  StreamLanguage.define(dart),
  syntaxHighlighting(tokenColors),
  ViewPlugin.fromClass(
    class {
      decorations: unknown
      constructor(view: EditorView) {
        this.decorations = details(view)
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        )
          this.decorations = details(update.view)
      }
    },
    { decorations: (plugin: { decorations: unknown }) => plugin.decorations }
  )
]
