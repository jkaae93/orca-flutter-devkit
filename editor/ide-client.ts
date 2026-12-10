import type {} from 'orca/frame'
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  parent: HTMLElement,
  text = ''
) {
  const e = document.createElement(tag)
  e.textContent = text
  parent.append(e)
  return e
}
export function button(
  parent: HTMLElement,
  label: string,
  fn: () => unknown,
  error: (e: unknown) => void
) {
  const b = el('button', parent, label)
  b.onclick = () => void Promise.resolve().then(fn).catch(error)
  return b
}
export function client() {
  const scope = orca.plugin.request('review.context') as Promise<{
    workspaceId: string
    root: string
  }>
  return async (action: string, input: object = {}) =>
    orca.plugin.request('ide.request', {
      ...(await scope),
      action,
      ...input
    } as never) as Promise<any>
}
export type Pos = { line: number; character: number }
export function position(s: string, n: number): Pos {
  const lines = s.slice(0, n).split('\n')
  return { line: lines.length - 1, character: lines[lines.length - 1].length }
}
export function offset(s: string, p: Pos) {
  const lines = s.split('\n')
  if (p.line < 0 || p.line >= lines.length) return s.length
  return (
    lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) +
    Math.max(0, Math.min(p.character, lines[p.line].length))
  )
}
export function replaceText(
  editor: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string
) {
  if (editor.readOnly) throw Error('Read-only document')
  editor.focus()
  editor.setSelectionRange(start, end)
  if (!document.execCommand('insertText', false, text))
    throw Error('Edit refused')
}
