import { EditorSelection, indentMore, type Command, type Text } from './vendor/codemirror.js'

/** Enter: keep the line's indentation, one level deeper after an opening bracket. */
export const newline: Command = ({ state, dispatch }) => {
  if (state.readOnly) return false
  dispatch(
    state.update(
      state.changeByRange((range) => {
        const line = state.doc.lineAt(range.from)
        const before = line.text.slice(0, range.from - line.from)
        const base = /^\s*/.exec(before)![0]
        const opens = /[{(\[]\s*$/.test(before)
        const insert = '\n' + base + (opens ? '  ' : '')
        const closes = opens && /^[})\]]/.test(state.sliceDoc(range.to, range.to + 1))
        return {
          changes: { from: range.from, to: range.to, insert: insert + (closes ? '\n' + base : '') },
          range: EditorSelection.cursor(range.from + insert.length)
        }
      }),
      { scrollIntoView: true, userEvent: 'input' }
    )
  )
  return true
}

/** Tab: two spaces at the cursor, or indent the selected lines. */
export const tab: Command = (target) => {
  const { state, dispatch } = target
  if (state.readOnly) return true
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(target)
  dispatch(state.update(state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** The one span that differs, so the cursor and marks outside it stay where they are. */
export function changedSpan(before: string, after: string) {
  const limit = Math.min(before.length, after.length)
  let start = 0
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start++
  let end = 0
  while (
    end < limit - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  )
    end++
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end)
  }
}

export type FoldRange = { startLine: number; endLine: number; endCharacter: number }
/** What folding hides: from the end of the first line up to the bracket that closes the range. */
export function foldSpan(doc: Text, range: FoldRange) {
  if (range.startLine >= range.endLine || range.endLine >= doc.lines) return null
  const first = doc.line(range.startLine + 1)
  const last = doc.line(range.endLine + 1)
  const indent = (text: string) => /^\s*/.exec(text)![0].length
  let end = Math.min(range.endCharacter, last.text.length)
  // The analyzer ends a list or call before its bracket but a body after it. A deeper brace is not
  // the range's own: it closes the last statement of an if block, which ends before its brace.
  if (last.text[end - 1] === '}' && indent(last.text) === end - 1 && end - 1 <= indent(first.text)) end--
  return { from: first.to, to: last.from + end }
}

/** Identifiers that `edits` introduce in more than one place: a refactoring's placeholder name. */
export function placeholderName(base: string, inserted: readonly string[]) {
  const known = new Set(base.match(/[A-Za-z_]\w*/g))
  const seen = new Set<string>()
  for (const text of inserted)
    for (const word of new Set(text.match(/[A-Za-z_]\w*/g))) {
      if (known.has(word)) continue
      if (seen.has(word)) return word
      seen.add(word)
    }
  return null
}
