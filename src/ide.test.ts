import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { previewRename, applyRename } from './ide-workspace-edit'
import { pathFilter, previewReplace } from './replace'
import { testDeclarations, coverageReport, relatedTests } from './ide-discovery'
import { redact } from './redact'
import { inlineRequest, inlineText } from './inline'
import { issueKeys, issueUrl, pullRequest } from './team'
import { packageFile } from './ide-session'
import { initialProfile } from './ide-profile'
import { launchConfigs } from './launch-config'
import { scanVscode } from './vscode-import'
import { test, assert, mockHost, mountWorker } from 'orca/testing'
import {
  statSync,
  symlinkSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { LanguageWorkspace } from './ide-language'
import { registerIde } from './ide-worker'
import { agentProgress, planProgress } from './agent-progress'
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

test('imports Dart launch configurations and says what it cannot use', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-launch-')))
  try {
    for (const dir of ['.vscode', 'lib', 'app/lib', 'test']) mkdirSync(join(root, dir), { recursive: true })
    for (const file of ['pubspec.yaml', 'app/pubspec.yaml', 'lib/main.dart', 'app/lib/dev.dart', 'test/a_test.dart'])
      writeFileSync(join(root, file), '')
    assert.deepEqual(launchConfigs(root), [])
    writeFileSync(
      join(root, '.vscode/launch.json'),
      `{
  // comment with "quotes"
  "configurations": [
    {"name": "plain", "type": "dart", "request": "launch", "args": ["--dart-define=URL=http://a//b, }"]},
    {"name": "dev", "type": "dart", "request": "launch", "cwd": "app", "program": "lib/dev.dart",
     "flutterMode": "profile", "deviceId": "ios", "toolArgs": ["--flavor", "dev"], "env": {"A": "1"},}, /* x */
    {"name": "root program", "type": "dart", "request": "launch", "program": "\${workspaceFolder}/app/lib/dev.dart"},
    {"name": "input", "type": "dart", "request": "launch", "args": ["\${input:flavor}"]},
    {"name": "outside", "type": "dart", "request": "launch", "cwd": ".."},
    {"name": "test", "type": "dart", "request": "launch", "program": "test/a_test.dart"},
    {"name": "missing", "type": "dart", "request": "launch", "program": "lib/none.dart"},
    {"name": "attach", "type": "dart", "request": "attach"},
    {"name": "node", "type": "node", "request": "launch"},
  ],
}`
    )
    const [plain, dev, program, ...bad] = launchConfigs(root)
    assert.deepEqual(plain.profile?.args, ['--dart-define=URL=http://a//b, }'])
    assert.deepEqual([plain.profile?.folder, plain.profile?.entry, plain.profile?.mode], ['.', 'lib/main.dart', 'debug'])
    assert.deepEqual(dev, {
      name: 'dev',
      ignored: ['env'],
      profile: { folder: 'app', entry: 'lib/dev.dart', device: 'ios', flavor: 'dev', mode: 'profile', args: [], autoReload: false }
    })
    assert.deepEqual([program.profile?.folder, program.profile?.entry], ['app', 'lib/dev.dart'])
    assert.deepEqual(bad.map((c) => [c.name, !!c.error]), [['input', true], ['outside', true], ['test', true], ['missing', true]])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F5 starts the saved app, attaches with stored breakpoints and marks the paused line', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-debug-')))
  const bin = join(root, 'flutter')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const log=s=>console.log(JSON.stringify([s]))
if(!process.argv.includes('--start-paused'))process.exit(1)
log({event:'app.start',params:{appId:'x',deviceId:'emulator'}})
log({event:'app.debugPort',params:{appId:'x',wsUri:'ws://x'}})
log({event:'app.started',params:{appId:'x'}})
require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
  const q=JSON.parse(s)[0];log({id:q.id,result:{code:0}});if(q.method==='app.stop')process.exit(0)})
`
  )
  const path = join(root, 'app')
  mkdirSync(join(path, 'lib'), { recursive: true })
  writeFileSync(join(path, 'pubspec.yaml'), 'name: app')
  writeFileSync(join(path, 'lib/main.dart'), 'main() {}\n')
  // A debug adapter that pauses when a breakpoint was sent and after every step.
  writeFileSync(
    join(root, 'dart'),
    `#!/usr/bin/env node
let b=Buffer.alloc(0),line=0
const send=m=>{const s=JSON.stringify({seq:1,...m});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}
const stop=()=>send({type:'event',event:'stopped',body:{reason:'step',threadId:7}})
process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){
  const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return
  const n=+/Content-Length: (\\d+)/i.exec(b.slice(0,i))[1];if(b.length<i+4+n)return
  const m=JSON.parse(b.slice(i+4,i+4+n));b=b.slice(i+4+n)
  let body={}
  if(m.command==='setBreakpoints'&&m.arguments.source.path.endsWith('main.dart')){line=m.arguments.breakpoints[0].line;body={breakpoints:[{id:5,verified:false}]};setTimeout(()=>send({type:'event',event:'breakpoint',body:{reason:'changed',breakpoint:{id:5,line,verified:true}}}),20)}
  if(m.command==='stackTrace')body={stackFrames:[{id:1,name:'sdk',line:9,column:1,source:{path:'/usr'}},{id:2,name:'main',line,column:3,source:{path:${JSON.stringify(join(path, 'lib/main.dart'))}}}]}
  send({type:'response',request_seq:m.seq,success:true,command:m.command,body})
  if(m.command==='attach')send({type:'event',event:'initialized'})
  if(m.command==='configurationDone')send({type:'event',event:'stopped',body:{reason:'entry',threadId:7}})
  if(m.command==='continue')stop()
  if(m.command==='next'){line++;send({type:'event',event:'continued',body:{threadId:7}});stop()}
}})
`
  )
  for (const file of ['flutter', 'dart']) chmodSync(join(root, file), 0o755)
  const workspace = { id: 'w', path, name: 'w', kind: 'worktree' as const, hostId: 'local', branch: 'w' }
  const host = mockHost({
    settings: { flutterPath: bin, dartPath: join(root, 'dart') },
    results: { 'workspace.list': { workspaces: [workspace], truncated: false } }
  })
  let service!: ReturnType<typeof registerIde>
  const opened: string[][] = []
  const worker = await mountWorker(
    {
      default: (orca) => {
        service = registerIde(orca, () => {}, async (_bin, args) => {
          opened.push(args)
          return { code: 0, stdout: '{"ok":true}', stderr: '', timedOut: false }
        })
      },
      deactivate: () => service.dispose()
    },
    { host }
  )
  const ask = (action: string, extra: object = {}) =>
    worker.request('ide.request', { workspaceId: 'w', root: path, action, ...extra }) as Promise<any>
  const debug = (op: string) => ask('debug', { op })
  try {
    assert.equal(await debug('next'), 'noSession')
    assert.deepEqual(await ask('breakpoint', { file: 'lib/main.dart', line: 4 }), [{ line: 4, verified: false }])
    assert.equal(await debug('start'), 'starting')
    const run = () => service.selected('w')
    await until(() => run()?.debug.at?.line === 4)
    assert.equal(run()?.debug.state, 'paused')
    await until(() => opened.some((args) => args.includes(join(path, 'lib/main.dart'))))
    await until(() => run()?.verified.get(join(path, 'lib/main.dart'))?.[0] === 4)
    assert.equal(await debug('pause'), 'notRunning')
    assert.equal(await debug('next'), 'next')
    await until(() => run()?.debug.at?.line === 5)
    assert.equal(await debug('stop'), 'stopped')
    await until(() => run() === undefined)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('hides secrets but keeps ordinary error text', () => {
  const text = 'lib/a.dart:12:3 Expected: <1> token: 5 tokens left'
  assert.equal(redact('lib/a.dart:12:3 Expected: exactly one'), 'lib/a.dart:12:3 Expected: exactly one')
  assert.ok(!redact(text).includes('token: 5'))
  const hidden = redact(
    [
      '--dart-define=API_URL=https://internal.example',
      'Authorization: Bearer abcdefgh12345678',
      '{"accessToken": "s3cret-value"}',
      'mail kim@example.com',
      'eyJhbGciOi.eyJzdWIiOi.sig-part'
    ].join('\n')
  )
  for (const secret of ['internal.example', 'abcdefgh', 's3cret', 'kim@', 'eyJ'])
    assert.ok(!hidden.includes(secret), secret + '\n' + hidden)
  assert.ok(hidden.includes('--dart-define=API_URL='))
})

test('finds related tests, and runs them only for saved code', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-verify-')))
  const path = join(root, 'app')
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(path, file)), { recursive: true })
    writeFileSync(join(path, file), text)
  }
  write('pubspec.yaml', 'name: app\n')
  write('lib/src/a.dart', 'final a = 1;')
  write('lib/b.dart', 'final b = 1;')
  write('test/src/a_test.dart', '')
  write('test/uses_test.dart', "import 'package:app/src/a.dart';")
  write('test/relative_test.dart', "import '../lib/src/a.dart';")
  write('test/other_test.dart', "import 'package:app/c.dart';")
  write('integration_test/app_test.dart', "import 'package:app/src/a.dart';")
  const files = ['test/relative_test.dart', 'test/src/a_test.dart', 'test/uses_test.dart']
  assert.deepEqual(await relatedTests(path, join(path, 'lib/src/a.dart')), files)
  assert.deepEqual(await relatedTests(path, join(path, 'lib/b.dart')), [])
  assert.deepEqual(await relatedTests(path, join(path, 'test/uses_test.dart')), ['test/uses_test.dart'])
  writeFileSync(join(root, 'dart'), languageServer(`[{name:'test("adds")',range:{start:{line:2},end:{line:4}}}]`))
  // Fails the one test of every file it was given.
  writeFileSync(
    join(root, 'flutter'),
    `#!/usr/bin/env node
const out=m=>console.log(JSON.stringify(m));let id=0
for(const path of process.argv.filter(a=>a.endsWith('_test.dart'))){id++
  out({type:'suite',suite:{id,path}});out({type:'testStart',test:{id,name:'adds',suiteID:id,line:3}})
  out({type:'error',testID:id,error:'Expected: 2',stackTrace:''});out({type:'testDone',testID:id,result:'failure'})}
process.exit(1)
`
  )
  for (const file of ['dart', 'flutter']) chmodSync(join(root, file), 0o755)
  const { ask, stop } = await editorWorker(path, { dartPath: join(root, 'dart'), flutterPath: join(root, 'flutter') })
  try {
    await ask('bind', { file: 'lib/src/a.dart', text: 'final a = 2;', version: 1 })
    assert.deepEqual(await ask('verify'), { saved: false })
    write('lib/src/a.dart', 'final a = 2;')
    const started = await ask('verify')
    assert.deepEqual(started.files, files)
    let result: any
    await until(async () => (result = await ask('testResult', { id: started.id })).state !== 'running')
    assert.deepEqual([result.state, result.passed, result.failed], ['failed', 0, 3])
    assert.match(result.error, /adds\nExpected: 2/)

    // The same result shows beside the test in its own file.
    await ask('bind', { file: 'test/uses_test.dart', text: 'unsaved', version: 2 })
    const own = await ask('fileTests')
    assert.equal(own.saved, false)
    assert.deepEqual([own.tests[0].name, own.tests[0].line, own.tests[0].state], ['adds', 3, 'failed'])
  } finally {
    await stop()
    rmSync(root, { recursive: true, force: true })
  }
})

/** A language server that answers `initialize`, and every document symbol request with `symbols`. */
function languageServer(symbols = '[]') {
  return `#!/usr/bin/env node
let b=Buffer.alloc(0)
process.stdin.on('data',d=>{b=Buffer.concat([b,d]);for(;;){
  const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return
  const n=+/Content-Length: (\\d+)/i.exec(b.slice(0,i))[1];if(b.length<i+4+n)return
  const m=JSON.parse(b.slice(i+4,i+4+n));b=b.slice(i+4+n)
  if(m.id!=null){const s=JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method.endsWith('documentSymbol')?${symbols}:{capabilities:{}}})
    process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}
}})
`
}
/** Mounts the IDE worker with every request coming from one editor frame. */
async function editorWorker(path: string, settings: Record<string, string>) {
  const workspace = { id: 'w', path, name: 'w', kind: 'worktree' as const, hostId: 'local', branch: 'w' }
  const host = mockHost({
    settings,
    results: { 'workspace.list': { workspaces: [workspace], truncated: false } }
  })
  let service!: ReturnType<typeof registerIde>
  const worker = await mountWorker(
    {
      default: (orca) => {
        const handle = ((name: string, fn: (input: unknown, ctx: any) => unknown) =>
          orca.panels.handle(name as never, ((input: unknown, ctx: any) =>
            fn(input, { ...ctx, panel: { ...ctx.panel, id: 'frame', surface: 'editor' } })) as never)) as never
        service = registerIde(
          { ...orca, panels: { post: orca.panels.post.bind(orca.panels), handle } } as typeof orca,
          () => {}
        )
      },
      deactivate: () => service.dispose()
    },
    { host }
  )
  return {
    ask: (action: string, extra: object = {}) =>
      worker.request(
        'ide.request',
        { workspaceId: 'w', root: path, action, ...extra },
        { panel: 'dart-navigator' }
      ) as Promise<any>,
    stop: () => worker.deactivate()
  }
}

test('work status follows the code: results expire on edits and survive a commit', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-work-')))
  const path = join(root, 'app')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: path, stdio: 'pipe' })
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(path, file)), { recursive: true })
    writeFileSync(join(path, file), text)
  }
  write('pubspec.yaml', 'name: app\n')
  write('lib/a.dart', 'a')
  write('test/a_test.dart', '')
  write('lib/l10n/app_en.arb', '{"@@locale":"en","hi":"hi"}')
  write('lib/l10n/app_ko.arb', '{"@@locale":"ko"}')
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'one')
  git('checkout', '-qb', 'work')
  // Files containing "messy" need formatting; the ones containing "broken" have an error.
  writeFileSync(
    join(root, 'dart'),
    `#!/usr/bin/env node
const fs=require('node:fs'),a=process.argv.slice(2),read=f=>fs.readFileSync(f,'utf8')
if(a[0]==='format')for(const f of a.slice(a.indexOf('--')+1)){if(read(f).includes('messy'))console.log('Changed '+f)}
else if(read('lib/a.dart').includes('broken')){console.log('ERROR|X|Y|'+process.cwd()+'/lib/a.dart|1|1|1|Broken');process.exit(3)}
`
  )
  writeFileSync(
    join(root, 'flutter'),
    `#!/usr/bin/env node
const out=m=>console.log(JSON.stringify(m)),a=process.argv
out({type:'suite',suite:{id:1,path:process.cwd()+'/test/a_test.dart'}});out({type:'testStart',test:{id:1,name:'t',suiteID:1,line:1}})
out({type:'testDone',testID:1,result:'success'})
require('node:fs').writeFileSync(a[a.indexOf('--coverage-path')+1],'SF:lib/a.dart\\nDA:1,1\\nDA:2,0\\nend_of_record\\nSF:lib/z.dart\\nDA:1,1\\nDA:2,1\\n')
`
  )
  for (const file of ['dart', 'flutter']) chmodSync(join(root, file), 0o755)
  const { ask, stop } = await editorWorker(path, { dartPath: join(root, 'dart'), flutterPath: join(root, 'flutter') })
  const status = async () => {
    const s = await ask('work', { op: 'status' })
    return { ...s, by: Object.fromEntries(s.checks.map((c: any) => [c.id, c])) }
  }
  const check = async () => {
    await ask('work', { op: 'check' })
    await until(async () => !(await status()).running)
    return status()
  }
  try {
    let s = await status()
    assert.equal(s.files, 0)
    assert.deepEqual(s.checks.map((c: any) => [c.id, c.required, c.state]), [
      ['format', true, 'unchecked'], ['analysis', true, 'unchecked'], ['tests', true, 'unchecked'], ['l10n', false, 'failed']
    ])
    write('lib/a.dart', "broken messy\npart 'a.g.dart';")
    write('lib/new.dart', 'fine')
    s = await check()
    assert.deepEqual([s.by.format.state, s.by.format.count, s.by.format.extra], ['failed', 1, 2])
    assert.deepEqual(s.by.analysis.items, [{ file: 'lib/a.dart', line: 1, text: 'Broken' }])
    assert.deepEqual([s.by.tests.state, s.by.tests.extra], ['passed', 1])
    assert.deepEqual([s.by.coverage.count, s.by.coverage.extra, s.by.coverage.required], [75, 50, false])
    assert.deepEqual(s.by.generated.items, [{ file: 'lib/a.dart', text: 'a.g.dart' }])

    write('lib/a.dart', 'fine')
    s = await status()
    assert.deepEqual([s.by.format.state, s.by.tests.state], ['outdated', 'outdated'])
    assert.equal(s.by.generated, undefined)
    await ask('work', { op: 'goal', goal: '80' })
    s = await check()
    assert.deepEqual([s.by.format.state, s.by.analysis.state, s.by.coverage.state, s.by.coverage.required], ['passed', 'passed', 'failed', true])
    git('add', '-A')
    git('commit', '-qm', 'two')
    write('README.md', 'notes')
    s = await status()
    assert.equal(s.by.format.state, 'passed')
    await ask('work', { op: 'goal', goal: '' })
    assert.equal((await status()).by.coverage.required, false)
    await assert.rejects(() => ask('work', { op: 'goal', goal: 'many' }))
    write('lib/l10n/app_ko.arb', '{"@@locale":"ko","other":"x"}')
    assert.deepEqual([(await status()).by.l10n.required, (await status()).by.l10n.count > 0], [true, true])
  } finally {
    await stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('reads a pull request and names what CI says', async () => {
  const run = (code: number, stdout: string, stderr = '') => async (_bin: string, args: string[]) => {
    assert.deepEqual(args.slice(0, 2), ['pr', 'view'])
    return { code, stdout, stderr, timedOut: false }
  }
  assert.equal(await pullRequest('/r', run(1, '', 'no pull requests found for branch "x"')), null)
  await assert.rejects(() => pullRequest('/r', run(4, '', 'To get started with GitHub CLI, please run: gh auth login')), /auth login/)
  const pr = await pullRequest('/r', run(0, JSON.stringify({
    number: 3, title: 'T', url: 'https://x/3', state: 'OPEN', isDraft: true, reviewDecision: null,
    latestReviews: [{ author: { login: 'kim' }, state: 'APPROVED' }],
    statusCheckRollup: [
      { name: 'a', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'b', status: 'IN_PROGRESS', conclusion: '' },
      { name: 'c', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://x/c' },
      { context: 'd', state: 'SUCCESS' }
    ]
  })))
  assert.deepEqual(pr?.checks, { passed: 2, failed: 1, pending: 1, failures: [{ name: 'c', url: 'https://x/c' }] })
  assert.deepEqual(issueKeys('feat/tech-12-login'), ['TECH-12'])
  assert.throws(() => issueUrl('javascript:alert(1)'))
})

test('sends only the code around the cursor and drops what an answer repeats', () => {
  const sent = inlineRequest('a'.repeat(9000) + "\nconst token = 'abc123';\n  final x", '\n' + 'b'.repeat(9000))
  assert.ok(sent.length < 8400 && !sent.includes('abc123'))
  const text = (insert: string, before: string, after = '') => inlineText(JSON.stringify({ insert }), before, after)
  assert.equal(text(' = 1;', '  final x'), ' = 1;')
  assert.equal(text('  final x = 1;', '  final x'), ' = 1;')
  assert.equal(text('final x = 1;', '  final x'), ' = 1;')
  assert.equal(text('1);', 'f(', ');\n}'), '1')
  assert.equal(text('  \n', 'x'), '')
})

test('opens package addresses from the Inspector through the package configuration', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-uri-')))
  try {
    mkdirSync(join(root, 'app/.dart_tool'), { recursive: true })
    writeFileSync(join(root, 'app/.dart_tool/package_config.json'),
      JSON.stringify({ packages: [{ name: 'ui', rootUri: '../../ui', packageUri: 'lib/' }] }))
    assert.equal(packageFile(join(root, 'app'), 'package:ui/src/b.dart'), pathToFileURL(join(root, 'ui/lib/src/b.dart')).href)
    assert.equal(packageFile(join(root, 'app'), 'package:none/b.dart'), 'package:none/b.dart')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('previews a project-wide replacement and applies only the chosen files, with an undo', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-replace-')))
  const write = (name: string, text: string | Buffer) => {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  const read = (name: string) => readFileSync(join(root, name), 'utf8')
  const originals: Record<string, string> = {
    'lib/a.dart': 'final old = 1;\r\nfinal older = old;\r\n',
    'lib/한글 이름.dart': "// 이전 이름\nfinal t = '$old';",
    'lib/a.g.dart': 'old',
    'tool/run.sh': 'echo old\n',
    'build/out.txt': 'old',
    'notes.md': 'Old\n'
  }
  try {
    execFileSync('git', ['init', '-q'], { cwd: root })
    write('.gitignore', 'build/\n')
    for (const [name, text] of Object.entries(originals)) write(name, text)
    chmodSync(join(root, 'tool/run.sh'), 0o755)
    write('bin.dat', Buffer.from([0x6f, 0x6c, 0x64, 0]))
    write('latin.txt', Buffer.from([0x6f, 0x6c, 0x64, 0xe9]))
    write('big.txt', 'old'.repeat(400000))
    symlinkSync(join(root, 'notes.md'), join(root, 'link.md'))
    const never = () => false
    const found = await previewReplace(root, { find: 'old', replace: '$&new' }, never)
    assert.deepEqual(
      found.files.map((f) => [f.path, f.count, f.generated]),
      [
        ['lib/a.dart', 3, false],
        ['lib/a.g.dart', 1, true],
        ['lib/한글 이름.dart', 1, false],
        ['tool/run.sh', 1, false]
      ]
    )
    assert.deepEqual(found.large, ['big.txt'])
    // Without the pattern option nothing in the replacement is special.
    assert.deepEqual(found.files[0].places[1], {
      line: 2,
      before: 'final older = old;\r',
      after: 'final $&newer = $&new;\r'
    })
    assert.deepEqual([found.files[0].places.length, found.files[0].more], [2, 0])
    const joined = await previewReplace(root, { find: '1;\\r\\n', replace: '2; ', regex: true, paths: 'lib/a.dart' }, never)
    assert.deepEqual(joined.files[0].places, [
      { line: 1, before: 'final old = 1;\r\nfinal older = old;\r', after: 'final old = 2; final older = old;\r' }
    ])

    const whole = await previewReplace(root, { find: 'old', replace: 'x', word: true, ignoreCase: true, paths: 'lib/, *.md, !*.g.dart' }, never)
    // `$old` is one Dart name, so it is not the whole word `old`.
    assert.deepEqual(whole.files.map((f) => [f.path, f.count]), [['lib/a.dart', 2], ['notes.md', 1]])
    const korean = await previewReplace(root, { find: '이전', replace: '새', word: true }, never)
    assert.equal(korean.total, 1)

    const pattern = await previewReplace(root, { find: 'final (\\w+) = (?<v>.+?);', replace: 'var $1 = $<v>;\\n$$', regex: true, paths: 'lib/a.dart' }, never)
    assert.equal(pattern.snapshots[0].after, 'var old = 1;\n$\r\nvar older = old;\n$\r\n')
    await assert.rejects(previewReplace(root, { find: '(', replace: '', regex: true }, never), /Invalid pattern/)
    await assert.rejects(previewReplace(root, { find: '', replace: '' }, never), /Enter text/)
    write('slow.txt', 'a'.repeat(40) + '!')
    await assert.rejects(
      previewReplace(root, { find: '(a+)+$', replace: '', regex: true, paths: 'slow.txt' }, never),
      /too long/
    )
    await assert.rejects(previewReplace(root, { find: 'o', replace: 'O', regex: false, paths: 'many.txt' }, never).then(async () => {
      write('many.txt', 'o'.repeat(5001))
      return previewReplace(root, { find: 'o', replace: 'O', paths: 'many.txt' }, never)
    }), /More than 5000/)

    const unsaved = await previewReplace(root, { find: 'old', replace: 'new', paths: 'lib/' }, (uri) => uri.endsWith('/a.dart'))
    assert.deepEqual(unsaved.unsaved, ['lib/a.dart'])

    applyRename(root, found.snapshots, () => undefined)
    assert.equal(read('lib/a.dart'), 'final $&new = 1;\r\nfinal $&newer = $&new;\r\n')
    assert.equal(read('lib/한글 이름.dart'), "// 이전 이름\nfinal t = '$$&new';")
    assert.equal(statSync(join(root, 'tool/run.sh')).mode & 0o777, 0o755)
    applyRename(root, found.snapshots.map((s) => ({ ...s, before: s.after, after: s.before })), () => undefined)
    for (const [name, text] of Object.entries(originals)) assert.equal(read(name), text)

    // Removing everything keeps an empty file.
    const empty = await previewReplace(root, { find: 'old', replace: '', paths: 'lib/a.g.dart' }, never)
    applyRename(root, empty.snapshots, () => undefined)
    assert.equal(read('lib/a.g.dart'), '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const only = pathFilter('src/*.ts, !src/x?.ts')
  assert.deepEqual(['src/a.ts', 'src/b/a.ts', 'src/x1.ts', 'a.ts'].map(only), [true, false, false, false])
})

test('replaces in the project through the worker and refuses an old preview', async () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'orca-replace-worker-')))
  writeFileSync(join(path, 'a.dart'), 'old')
  writeFileSync(join(path, 'b.dart'), 'old')
  const workspace = { id: 'w', path, name: 'w', kind: 'worktree' as const, hostId: 'local', branch: 'w' }
  let service!: ReturnType<typeof registerIde>
  const worker = await mountWorker(
    {
      default: (orca) => {
        service = registerIde(orca, () => {})
      },
      deactivate: () => service.dispose()
    },
    { host: mockHost({ results: { 'workspace.list': { workspaces: [workspace], truncated: false } } }) }
  )
  const ask = (action: string, extra: object) =>
    worker.request('ide.request', { workspaceId: 'w', root: path, action, ...extra }) as Promise<any>
  const text = (name: string) => readFileSync(join(path, name), 'utf8')
  try {
    const first = await ask('previewReplace', { find: 'old', replace: 'one' })
    assert.equal(first.snapshots, undefined)
    const second = await ask('previewReplace', { find: 'old', replace: 'two' })
    await assert.rejects(ask('applyReplace', { id: first.id, files: ['a.dart'] }), /Preview again/)
    await assert.rejects(ask('applyReplace', { id: second.id, files: ['../x'] }), /Select a file/)
    const done = await ask('applyReplace', { id: second.id, files: ['a.dart'] })
    assert.deepEqual([done.files, text('a.dart'), text('b.dart')], [['a.dart'], 'two', 'old'])
    await assert.rejects(ask('applyReplace', { id: second.id, files: ['b.dart'] }), /Preview again/)
    await ask('applyReplace', { id: done.id, files: done.files })
    assert.equal(text('a.dart'), 'old')
    const third = await ask('previewReplace', { find: 'old', replace: 'three' })
    writeFileSync(join(path, 'b.dart'), 'edited')
    await assert.rejects(ask('applyReplace', { id: third.id, files: ['a.dart', 'b.dart'] }), /changed/)
    assert.equal(text('a.dart'), 'old')
  } finally {
    await worker.deactivate()
    rmSync(path, { recursive: true, force: true })
  }
})

test('agent progress shows this project only, puts what is stuck first and counts what is known', async () => {
  const now = Date.parse('2026-01-10T00:00:00Z'),
    hour = 3600000
  const agent = (id: string, status: string, ago: number, extra = {}) => ({
    orcaSessionId: id, state: status, stateStartedAt: now - ago * hour, activity: { listed: true, status, title: id }, ...extra
  })
  const task = (id: string, status: string, completed_at: string | null = null) => ({ id, status, completed_at, display_name: id })
  const worker = (runId: string, id: string) => ({ runId, projection: { workspace: { id } } })
  const answers: Record<string, unknown> = {
    'worktree ps': {
      worktrees: [
        { worktreeId: 'w', identity: { key: 'k' }, repoId: 'r', path: '/p', agents: [
          agent('old', 'done', 48), agent('fresh', 'done', 1),
          agent('left', 'done', 30, { children: [{ kind: 'command', state: 'working', membership: 'live' }] }),
          agent('busy', 'working', 2, {
            toolName: 'Bash', toolInput: 'curl -H "token: abcdef123"',
            children: [
              { kind: 'command', state: 'working', membership: 'live' }, { kind: 'agent', state: 'working', membership: 'live' },
              { kind: 'agent', state: 'done', membership: 'live' }
            ]
          })
        ] },
        { worktreeId: 'w2', repoId: 'r', path: '/p2', displayName: 'side', agents: [agent('asks', 'blocked', 3)] },
        { worktreeId: 'x', repoId: 'other', path: '/x', agents: [agent('foreign', 'working', 1)] }
      ]
    },
    'orchestration worker-list': { workers: [worker('done', 'w'), worker('live', 'w2'), worker('past', 'w'), worker('foreign', 'x')] },
    'orchestration run-list': { runs: ['done', 'live', 'past', 'foreign'].map((id) => ({ id, objective: id, legacy: 0 })) },
    'task-list done': { tasks: [task('t', 'completed', '2026-01-09T20:00:00Z')] },
    'task-list past': { tasks: [task('t', 'completed', '2026-01-01T00:00:00Z')] },
    'task-list live': { tasks: [task('a', 'completed', '2026-01-01T00:00:00Z'), task('b', 'blocked'), task('c', 'blocked'), task('d', 'dispatched')] },
    'gate-list live': { gates: [{ task_id: 'b', question: 'Which one?' }] }
  }
  const asked: string[] = []
  const run = async (_: string, args: string[]) => {
    const at = args.indexOf('--run')
    const key = at > 0 ? args[1] + ' ' + args[at + 1] : args.slice(0, 2).join(' ')
    asked.push(key)
    return { code: 0, stderr: '', timedOut: false, stdout: JSON.stringify({ result: answers[key] ?? { gates: [] } }) }
  }
  const { agents, runs } = await agentProgress('/moved', 'identity:k', run, now)
  assert.deepEqual(agents.map((a) => [a.id, a.state, a.workspace]), [['asks', 'waiting', 'side'], ['busy', 'working', ''], ['left', 'background', ''], ['fresh', 'done', '']])
  assert.deepEqual([agents[1].commands, agents[1].helpers], [1, 1])
  assert.ok(!agents[1].detail.includes('abcdef123'))
  assert.deepEqual(runs.map((r) => [r.id, r.done, r.total, r.running]), [['live', 1, 4, 1], ['done', 1, 1, 0]])
  assert.deepEqual(runs[0].stuck, [{ text: 'Which one?', state: 'decision' }, { text: 'c', state: 'blocked' }])
  assert.ok(!asked.includes('task-list foreign'))
  await assert.rejects(
    agentProgress('/p', 'w', async () => ({ code: 1, stdout: '', stderr: 'Orca is not running', timedOut: false })),
    /not running/
  )
})

test('checklists are counted outside code blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-plan-'))
  writeFileSync(join(root, 'plan.md'), '- [x] a\n  * [ ] b\n1. [X] c\n- [link](x)\n```md\n- [ ] sample\n```\n> - [ ] d\n')
  writeFileSync(join(root, 'none.md'), 'text')
  assert.deepEqual(planProgress(root, ['plan.md', 'none.md', 'gone.md', 'a.dart']), [{ file: 'plan.md', done: 2, total: 4 }])
  rmSync(root, { recursive: true })
})

test('imports only the chosen VS Code settings and configurations', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-vscode-')))
  const sdk = realpathSync(mkdtempSync(join(tmpdir(), 'orca-sdk-')))
  const put = (path: string, text = '') => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const settings = (value: object) => put(join(root, '.vscode/settings.json'), JSON.stringify(value))
  try {
    assert.deepEqual(scanVscode(root, {}, []).files, [])
    put(join(root, 'pubspec.yaml'), 'name: app')
    put(join(root, 'lib/main.dart'))
    put(join(root, 'lib/dev.dart'))
    put(join(sdk, 'bin/flutter'))
    put(join(sdk, 'bin/dart'))
    put(join(root, 'tool/sdk/bin/flutter'))

    // Inside the project: only its own configurations use the SDK, even without launch.json.
    settings({ 'dart.flutterSdkPath': 'tool/sdk', 'dart.flutterRunAdditionalArgs': ['--flavor', 'dev', '--wasm'] })
    const local = scanVscode(root, {}, [])
    assert.deepEqual(local.settings, [])
    assert.deepEqual(
      local.configs.map((c) => [c.name, c.profile.sdk, c.profile.flavor, c.profile.args]),
      [['VS Code', 'tool/sdk', 'dev', ['--wasm']]]
    )
    // The project's FVM SDK is found without being named.
    symlinkSync(join(root, 'tool/sdk'), join(mkdirSync(join(root, '.fvm')) ?? join(root, '.fvm'), 'flutter_sdk'))
    settings({ 'dart.flutterSdkPath': '.fvm/flutter_sdk' })
    assert.deepEqual([scanVscode(root, {}, []).settings, scanVscode(root, {}, []).configs], [[], []])

    settings({
      'editor.formatOnSave': true,
      '[dart]': { 'editor.formatOnSave': false },
      'dart.lineLength': 120,
      'dart.flutterSdkPath': sdk,
      'dart.sdkPath': '/nowhere',
      'dart.flutterHotReloadOnSave': 'all',
      'dart.previewLsp': true,
      'files.exclude': {}
    })
    put(
      join(root, '.vscode/launch.json'),
      `{ // comment
        "configurations": [
          { "name": "Dev", "type": "dart", "request": "launch", "program": "lib/dev.dart", "env": {} },
          { "name": "App", "type": "dart", "request": "launch" },
          { "name": "Gone", "type": "dart", "request": "launch", "program": "lib/gone.dart" },
        ]
      }`
    )
    const found = scanVscode(root, { formatLineLength: 100 }, [])
    assert.deepEqual(
      found.settings.map((s) => [s.key, s.from, s.to, s.untouched]),
      [
        ['formatOnSave', true, false, true],
        ['formatLineLength', 100, 120, false],
        ['flutterPath', 'flutter', join(sdk, 'bin/flutter'), true],
        ['dartPath', 'dart', join(sdk, 'bin/dart'), true]
      ]
    )
    assert.deepEqual(
      found.configs.map((c) => [c.name, c.profile.entry, c.profile.sdk, c.profile.autoReload, c.ignored]),
      [['Dev', 'lib/dev.dart', sdk, true, ['env']], ['App', 'lib/main.dart', sdk, true, []]]
    )
    assert.deepEqual(
      found.skipped.map((s) => s.name + ':' + s.reason),
      ['dart.sdkPath:missing', 'Gone:Missing entry point lib/gone.dart', 'dart.previewLsp:unsupported']
    )

    const workspaces = [{ id: 'w', path: root, name: 'w', hostId: 'local', kind: 'folder' as const, branch: null }]
    const host = mockHost({ results: { 'workspace.list': { workspaces, truncated: false } } })
    let service!: ReturnType<typeof registerIde>
    let orca: any
    const worker = await mountWorker(
      { default: (api) => { orca = api; service = registerIde(api, () => {}) }, deactivate: () => service.dispose() },
      { host }
    )
    const ask = (action: string, extra: object = {}) =>
      worker.request('ide.request', { workspaceId: 'w', root, action, ...extra }) as Promise<any>
    try {
      const mine = { ...found.configs[0].profile, flavor: 'mine' }
      await ask('saveProfile', { name: 'Mine', profile: mine })
      await ask('saveProfile', { name: 'App', profile: mine })
      const scan = await ask('vscode')
      assert.deepEqual([scan.offer, scan.hasMain, scan.configs.map((c: any) => c.replaces)], [true, false, [false, true]])
      const choice = { id: scan.id, settings: ['formatOnSave'], configs: ['Dev'], main: 'Dev' }
      // A file that changed since the review imports nothing.
      settings({ 'dart.lineLength': 90 })
      assert.equal(await ask('vscodeImport', choice), false)
      assert.equal((await ask('profiles')).length, 2)
      settings({ '[dart]': { 'editor.formatOnSave': false }, 'dart.lineLength': 120 })
      const again = await ask('vscode')
      assert.equal(await ask('vscodeImport', { ...choice, id: again.id }), true)
      const saved = await ask('profiles')
      assert.deepEqual(saved.map((p: any) => p.name), ['Mine', 'App', 'Dev'])
      assert.equal(saved[1].value.flavor, 'mine')
      assert.equal((await ask('profile')).entry, 'lib/dev.dart')
      const now = await orca.settings.get()
      assert.equal(now.formatOnSave, false)
      assert.notEqual(now.formatLineLength, 120)
      // Asked once; what is left can still be imported from Settings.
      const after = await ask('vscode')
      assert.deepEqual(
        [after.offer, after.hasMain, after.configs.map((c: any) => c.name), after.settings.map((s: any) => s.key)],
        [false, true, ['App'], ['formatLineLength']]
      )
    } finally {
      await worker.deactivate()
    }
    put(join(root, '.vscode/settings.json'), '{ broken')
    const broken = scanVscode(root, {}, [])
    assert.ok(broken.files[0].error)
    assert.equal(broken.configs.length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(sdk, { recursive: true, force: true })
  }
})
