import { assert, test } from 'orca/testing'
import { EditorState } from './vendor/codemirror.js'
import { changedSpan, newline, tab } from './surface-commands'

function press(command: typeof newline, text: string) {
  const at = text.indexOf('|')
  let state = EditorState.create({
    doc: text.replace('|', ''),
    selection: { anchor: at }
  })
  command({ state, dispatch: (tr) => (state = tr.state) })
  const { head } = state.selection.main
  return state.sliceDoc(0, head) + '|' + state.sliceDoc(head)
}

test('Enter keeps the indentation and opens a bracket pair', () => {
  assert.equal(press(newline, '  final a = 1;|'), '  final a = 1;\n  |')
  assert.equal(press(newline, '  child: Column(|'), '  child: Column(\n    |')
  assert.equal(press(newline, '  children: [|],'), '  children: [\n    |\n  ],')
})

test('Tab inserts two spaces at the cursor', () => {
  assert.equal(press(tab, 'a|b'), 'a  |b')
})

test('an outside replacement touches only the part that differs', () => {
  for (const [before, after] of [
    ['class A {}\n', 'class B {}\n'],
    ['aa', 'aaa'],
    ['aaa', 'aa'],
    ['', 'x'],
    ['same', 'same']
  ]) {
    const { from, to, insert } = changedSpan(before, after)
    assert.equal(before.slice(0, from) + insert + before.slice(to), after)
  }
  assert.deepEqual(changedSpan('class A {}\n', 'class B {}\n'), { from: 6, to: 7, insert: 'B' })
})
