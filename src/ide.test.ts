import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { previewRename, applyRename } from './ide-workspace-edit'
import { testDeclarations, coverageReport } from './ide-discovery'
import { initialProfile } from './ide-profile'
import { test, assert, mockHost, mountWorker } from 'orca/testing'
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanguageWorkspace } from './ide-language'
import { registerIde } from './ide-worker'
import { SdkPeer } from './sdk-peer'

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw Error('Expected event did not arrive')
}

test('SDK framing preserves UTF-8 across chunks and rejects outstanding requests on exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-peer-')),
    file = join(dir, 'sdk.cjs')
  writeFileSync(
    file,
    `process.stdin.once('data',()=>{
    const body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,result:'한글😀'}))
    process.stdout.write('Content-Length: '+body.length+'\\r\\n\\r\\n')
    process.stdout.write(body.subarray(0,body.length-4))
    setTimeout(()=>process.stdout.write(body.subarray(body.length-4)),15)
    process.stdin.once('data',()=>process.exit(1))
  })`
  )
  const peer = new SdkPeer(
    process.execPath,
    [file],
    dir,
    false,
    () => {},
    () => {}
  )
  try {
    assert.equal(await peer.request('first', {}), '한글😀')
    await assert.rejects(() => peer.request('second', {}))
  } finally {
    peer.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('saved contents reload only the selected worktree app and duplicate starts share a run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-runs-')),
    bin = join(root, 'fake-flutter')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs=require('node:fs'),log=s=>console.log(JSON.stringify([s]))
log({event:'app.start',params:{appId:'fixture',deviceId:'emulator'}})
log({event:'app.started',params:{appId:'fixture'}})
require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
  const q=JSON.parse(s)[0];fs.appendFileSync('requests',q.method+'\\n')
  log({id:q.id,result:{code:0}})
  if(q.method==='app.stop')process.exit(0)
})
`
  )
  chmodSync(bin, 0o755)
  const workspaces = ['a', 'b'].map((id) => {
    const path = join(root, id)
    mkdirSync(path)
    writeFileSync(join(path, 'pubspec.yaml'), 'name: app')
    writeFileSync(join(path, 'main.dart'), 'old')
    writeFileSync(join(path, 'requests'), '')
    return {
      id,
      path,
      name: id,
      kind: 'worktree' as const,
      hostId: 'local',
      branch: id
    }
  })
  const host = mockHost({
    settings: { flutterPath: bin },
    results: { 'workspace.list': { workspaces, truncated: false } }
  })
  let service!: ReturnType<typeof registerIde>
  const worker = await mountWorker(
    {
      default: (orca) => {
        service = registerIde(orca, () => {})
      },
      deactivate: () => service.dispose()
    },
    { host }
  )
  const profile = {
    folder: '.',
    device: 'emulator',
    entry: 'main.dart',
    mode: 'debug',
    args: [],
    autoReload: true,
    flavor: ''
  }
  const ask = (idx: number, action: string, extra: object = {}) =>
    worker.request('ide.request', {
      workspaceId: workspaces[idx].id,
      root: workspaces[idx].path,
      action,
      ...extra
    })
  try {
    const [a, a2] = await Promise.all([
      ask(0, 'start', { profile }),
      ask(0, 'start', { profile })
    ])
    assert.equal(a, a2)
    const b = await ask(1, 'start', { profile })
    assert.notEqual(a, b)
    await until(
      () =>
        service.selected('a')?.state === 'running' &&
        service.selected('b')?.state === 'running'
    )
    service.afterSave('a', 'main.dart', 'new')
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(readFileSync(join(workspaces[0].path, 'requests'), 'utf8'), '')
    writeFileSync(join(workspaces[0].path, 'main.dart'), 'new')
    await until(() =>
      readFileSync(join(workspaces[0].path, 'requests'), 'utf8').includes(
        'app.restart'
      )
    )
    assert.equal(readFileSync(join(workspaces[1].path, 'requests'), 'utf8'), '')
    await assert.rejects(() => ask(1, 'stop', { id: a }))
    await ask(0, 'stop', { id: a })
    assert.equal(service.selected('b')?.state, 'running')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('migrates quoted run arguments and entry point without shell expansion', () => {
  const p = initialProfile(
    '--flavor dev -t lib/dev.dart --dart-define="TITLE=Driver App" --profile',
    'emulator'
  )
  assert.equal(p.flavor, 'dev')
  assert.equal(p.entry, 'lib/dev.dart')
  assert.equal(p.mode, 'profile')
  assert.deepEqual(p.args, ['--dart-define=TITLE=Driver App'])
})

test('renames saved files as one patch and rejects a stale preview or unsaved buffer', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-rename-')))
  try {
    const files = ['a.dart', 'b with space.dart'].map((name) =>
      join(root, name)
    )
    for (const file of files) writeFileSync(file, 'var old = 1;')
    const edit = {
      changes: Object.fromEntries(
        files.map((file) => [
          pathToFileURL(file).href,
          [
            {
              range: {
                start: { line: 0, character: 4 },
                end: { line: 0, character: 7 }
              },
              newText: 'updated'
            }
          ]
        ])
      )
    }
    const preview = previewRename(root, edit, () => undefined)
    assert.throws(
      () => applyRename(root, preview, () => ({ text: 'dirty' })),
      /changed/
    )
    writeFileSync(files[1], 'another edit')
    assert.throws(() => applyRename(root, preview, () => undefined), /changed/)
    assert.equal(readFileSync(files[0], 'utf8'), 'var old = 1;')
    writeFileSync(files[1], 'var old = 1;')
    applyRename(root, preview, () => undefined)
    for (const file of files)
      assert.equal(readFileSync(file, 'utf8'), 'var updated = 1;')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('discovers nested Dart test groups and combines LCOV records for repeated source files', () => {
  const range = { start: { line: 4 }, end: { line: 8 } }
  const node = {
    name: 'group("outer")',
    range,
    children: [
      {
        name: 'group("inner")',
        range,
        children: [{ name: 'testWidgets("renders")', range }]
      }
    ]
  }
  assert.deepEqual(testDeclarations([node]), [
    { name: 'outer inner renders', line: 5, end: 9 }
  ])
  assert.deepEqual(
    coverageReport(
      'SF:lib/a.dart\r\nDA:2,0\r\nDA:3,0\r\nend_of_record\nSF:lib/a.dart\nDA:2,1'
    ),
    [{ file: 'lib/a.dart', total: 2, missed: [3] }]
  )
})

test('binds a Navigator by itself only to a file the plugin just opened and no other file matches', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-autobind-')))
  const dart = join(root, 'dart')
  // A language server that only answers `initialize`.
  writeFileSync(
    dart,
    `#!/usr/bin/env node
let b=Buffer.alloc(0)
process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){
  const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return
  const n=+/Content-Length: (\\d+)/i.exec(b.slice(0,i))[1];if(b.length<i+4+n)return
  const m=JSON.parse(b.slice(i+4,i+4+n));b=b.slice(i+4+n)
  if(m.id!=null){const s=JSON.stringify({jsonrpc:'2.0',id:m.id,result:{capabilities:{}}})
    process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}
}})
`
  )
  chmodSync(dart, 0o755)
  const path = join(root, 'app')
  mkdirSync(path)
  writeFileSync(join(path, 'pubspec.yaml'), 'name: app')
  const texts = { 'one.dart': 'class One {}', 'twin_a.dart': 'class T {}', 'twin_b.dart': 'class T {}' }
  for (const [name, text] of Object.entries(texts)) writeFileSync(join(path, name), text)
  const workspace = { id: 'w', path, name: 'w', kind: 'worktree' as const, hostId: 'local', branch: 'w' }
  const host = mockHost({
    settings: { dartPath: dart },
    results: { 'workspace.list': { workspaces: [workspace], truncated: false } }
  })
  let opens = true
  let service!: ReturnType<typeof registerIde>
  const worker = await mountWorker(
    {
      default: (orca) => {
        // The test kit calls every handler as a panel; these requests come from an editor.
        const handle = ((name: string, fn: (input: unknown, ctx: any) => unknown) =>
          orca.panels.handle(name as never, ((input: unknown, ctx: any) =>
            fn(input, {
              ...ctx,
              panel: { ...ctx.panel, id: (input as any).frame, surface: 'editor' }
            })) as never)) as never
        const editorOrca = {
          ...orca,
          panels: { post: orca.panels.post.bind(orca.panels), handle }
        } as typeof orca
        service = registerIde(editorOrca, () => {}, async () => ({
          code: opens ? 0 : 1,
          stdout: '{"ok":true}',
          stderr: opens ? '' : 'refused',
          timedOut: false
        }))
      },
      deactivate: () => service.dispose()
    },
    { host }
  )
  const ask = (action: string, extra: object = {}, frame = 'frame-1') =>
    worker.request(
      'ide.request',
      { workspaceId: 'w', root: path, action, frame, ...extra },
      { panel: 'dart-navigator' }
    )
  const autoBind = (text: string) => ask('autoBind', { text, version: 1 }) as Promise<any>
  try {
    // Opened by the user in Orca: the same text is not enough.
    assert.equal(await autoBind(texts['one.dart']), null)

    // Two files with this text: the person has to choose.
    await ask('reveal', { file: 'twin_a.dart' })
    assert.equal(await autoBind(texts['twin_a.dart']), null)

    // Another file's editor, and one with unsaved edits, while one.dart is being opened.
    await ask('reveal', { file: 'one.dart', line: 3, character: 2 })
    assert.equal(worker.posts.at(-1)?.event, 'ide.opened')
    assert.equal(await autoBind(texts['twin_b.dart']), null)
    assert.equal(await autoBind(texts['one.dart'] + '\n'), null)
    assert.deepEqual(service.activeFiles('w'), [])

    const bound = await autoBind(texts['one.dart'])
    assert.equal(bound.file, 'one.dart')
    assert.equal(bound.uri, pathToFileURL(join(path, 'one.dart')).href)
    assert.equal(bound.location.line, 3)
    assert.deepEqual(service.activeFiles('w'), ['one.dart'])

    // Orca reloads a tab's page under the same id, and may replace the frame after a close.
    assert.equal((await autoBind(texts['one.dart'])).file, 'one.dart')
    await ask('close')
    assert.equal(await autoBind(texts['one.dart'] + 'x'), null)
    assert.equal((await autoBind(texts['one.dart'])).file, 'one.dart')
    writeFileSync(join(path, 'one.dart'), 'class Two {}')
    await ask('close')
    assert.equal(await autoBind(texts['one.dart']), null)
    writeFileSync(join(path, 'one.dart'), texts['one.dart'])
    assert.equal((await autoBind(texts['one.dart'])).file, 'one.dart')

    // Orca can replace a frame without the old one saying goodbye. Only a silent one gives way.
    const second = () => ask('autoBind', { text: texts['one.dart'], version: 1 }, 'frame-2') as Promise<any>
    const refused = second()
    await until(() => worker.posts.at(-1)?.event === 'ide.ping')
    await ask('alive')
    assert.equal(await refused, null)
    assert.equal((await second()).file, 'one.dart')
    await assert.rejects(() => ask('sync', { text: 'x', version: 2 }), /Bind a Dart file/)
    await ask('close', {}, 'frame-2')
    assert.equal((await autoBind(texts['one.dart'])).file, 'one.dart')

    // An open that Orca refused leaves nothing to bind.
    rmSync(join(path, 'one.dart'))
    await ask('close')
    writeFileSync(join(path, 'one.dart'), texts['one.dart'])
    opens = false
    await assert.rejects(() => ask('reveal', { file: 'one.dart' }))
    assert.equal(await autoBind(texts['one.dart']), null)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('keeps closing labels only for the text the analyzer last saw', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-closing-')))
  const dart = join(root, 'dart')
  // Labels every document except one that says "wait", and only when asked to at startup.
  writeFileSync(
    dart,
    `#!/usr/bin/env node
let b=Buffer.alloc(0),on=false
const tx=m=>{const s=JSON.stringify({jsonrpc:'2.0',...m});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}
process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){
  const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return
  const n=+/Content-Length: (\\d+)/i.exec(b.slice(0,i))[1];if(b.length<i+4+n)return
  const m=JSON.parse(b.slice(i+4,i+4+n));b=b.slice(i+4+n)
  if(m.method==='initialize')on=m.params.initializationOptions?.closingLabels===true
  if(m.id!=null)tx({id:m.id,result:{capabilities:{}}})
  const text=m.params?.contentChanges?.[0].text??m.params?.textDocument?.text
  if(on&&text&&text!=='wait')tx({method:'dart/textDocument/publishClosingLabels',params:{uri:m.params.textDocument.uri,labels:[{label:text,range:{start:{line:0,character:0},end:{line:1,character:1}}}]}})
}})
`
  )
  chmodSync(dart, 0o755)
  const lang = new LanguageWorkspace(root, dart, () => {})
  const uri = pathToFileURL(join(root, 'a.dart')).href
  // A request goes through the same pipe, so its answer means earlier messages were handled.
  const label = async () => {
    await lang.symbols(uri)
    return lang.closingLabels.get(uri)?.[0].label
  }
  try {
    await lang.sync(uri, 'one', 'Column', 1)
    assert.equal(await label(), 'Column')
    await lang.sync(uri, 'one', 'wait', 2)
    assert.equal(await label(), undefined)
    await lang.sync(uri, 'one', 'Row', 3)
    assert.equal(await label(), 'Row')
    lang.close(uri, 'one')
    assert.equal(lang.closingLabels.has(uri), false)
  } finally {
    lang.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('runs a refactoring command and hands its edit to the editor without applying it', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-command-')))
  const dart = join(root, 'dart')
  // Asks the client to apply an edit named after the command, then answers the command.
  writeFileSync(
    dart,
    `#!/usr/bin/env node
let b=Buffer.alloc(0)
const tx=m=>{const s=JSON.stringify({jsonrpc:'2.0',...m});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}
process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){
  const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return
  const n=+/Content-Length: (\\d+)/i.exec(b.slice(0,i))[1];if(b.length<i+4+n)return
  const m=JSON.parse(b.slice(i+4,i+4+n));b=b.slice(i+4+n)
  if(m.method==='workspace/executeCommand'){
    if(m.params.arguments[0])tx({id:900+m.id,method:'workspace/applyEdit',params:{edit:{changes:{[m.params.arguments[0]]:[]}}}})
    setTimeout(()=>tx({id:m.id,result:null}),20)
  }else if(m.method&&m.id!=null)tx({id:m.id,result:{capabilities:{}}})
}})
`
  )
  chmodSync(dart, 0o755)
  const lang = new LanguageWorkspace(root, dart, () => {})
  const uri = pathToFileURL(join(root, 'a.dart')).href
  const run = (arg: string | null, version = 1) =>
    lang.command(uri, 'one', version, 'refactor.perform', [arg])
  try {
    await lang.sync(uri, 'one', 'a', 1)
    // Two at once must not swap edits, and one without an edit must not get an earlier one.
    const [a, b, none] = await Promise.all([run('a'), run('b'), run(null)])
    assert.deepEqual(a, { changes: { a: [] } })
    assert.deepEqual(b, { changes: { b: [] } })
    assert.equal(none, null)
    const stale = run('c')
    await lang.sync(uri, 'one', 'changed', 2)
    await assert.rejects(() => stale, /Document changed/)
    assert.deepEqual(await run('d', 2), { changes: { d: [] } })
  } finally {
    lang.stop()
    rmSync(root, { recursive: true, force: true })
  }
})
