import { assert, test } from 'orca/testing'
import { EditorState } from './vendor/codemirror.js'
import { changedSpan, foldSpan, newline, placeholderName, tab } from './surface-commands'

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

test('folding hides a block up to its own closing bracket', () => {
  // Ranges as the Dart 3.11 analysis server reports them.
  const fold = (doc: string, startLine: number, endLine: number, endCharacter: number) => {
    const state = EditorState.create({ doc })
    const span = foldSpan(state.doc, { startLine, endLine, endCharacter })
    return span && state.sliceDoc(0, span.from) + '…' + state.sliceDoc(span.to)
  }
  assert.equal(fold('class A {\n  int a;\n}', 0, 2, 1), 'class A {…}')
  assert.equal(fold('  return Column(\n    a: 1,\n  );', 0, 2, 2), '  return Column(…);')
  assert.equal(fold('  f(<W>[\n    Text(\n      a,\n    )]);', 0, 3, 5), '  f(<W>[…]);')
  assert.equal(fold('/// a\n/// b\nint c;', 0, 1, 5), '/// a…\nint c;')
  assert.equal(
    fold('if (a) {\n  if (b) {\n    c();\n  }\n}', 0, 3, 3),
    'if (a) {…\n}'
  )
  assert.equal(fold('f() { g(); }', 0, 0, 12), null)
  assert.equal(fold('f() {\n}', 0, 5, 1), null)
})

test('finds the name a refactoring made up so it can be typed over everywhere', () => {
  const base = 'return Column(children: [Text(a)]);'
  assert.equal(
    placeholderName(base, ['NewWidget()', 'class NewWidget extends StatelessWidget { Column( }']),
    'NewWidget'
  )
  assert.equal(placeholderName(base, ['var column = Column(', 'column']), 'column')
  assert.equal(placeholderName(base, ['Center(child: ', ')']), null)
})
