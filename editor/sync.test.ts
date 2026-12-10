import { assert, mockEditorHost, test } from 'orca/testing'

test('syncs Dart text edits and outside replacements through orca.document.session', async () => {
  const host = mockEditorHost({ text: 'class A {}\n' })
  const session = await (await import('./sync.ts')).startDartDocumentSession()

  assert.equal(session.value, 'class A {}\n')
  session.change('class A {\n  final int x = 1;\n}\n')
  await session.flush()
  assert.equal(host.text, 'class A {\n  final int x = 1;\n}\n')

  let replaced = ''
  session.onReplace((next) => {
    replaced = next
  })
  host.replace('class B {}\n')
  await host.flush()
  assert.equal(replaced, 'class B {}\n')

  session.dispose()
  host.dispose()
})
