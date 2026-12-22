import { EditorSelection, indentMore, type Command } from './vendor/codemirror.js'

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
