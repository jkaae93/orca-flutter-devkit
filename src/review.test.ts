import { test, assert, mockHost, mountWorker } from 'orca/testing'
import { Logcat } from './logcat'
import { clipboardCommand, registerReviews } from './review'

test('keeps an ordered bounded device log with an explicit eviction gap', () => {
  const stream = new Logcat('test')
  for (let i = 0; i < 6000; i++) stream.append('같은 시각 ' + i)
  const batch = stream.read(0)
  assert.equal(batch.gap, 1000)
  assert.equal(batch.rows.length, 500)
  assert.equal(batch.rows[0].seq, 1001)
  assert.equal(stream.read(5999).rows[0].text, '같은 시각 5999')
  stream.stop()
  assert.equal(stream.read(6000).state, 'stopped')
})

test('shares edited evidence only with frames of the same local workspace', async () => {
  const root = process.cwd()
  const ws = (id: string) => ({
    id,
    path: root,
    hostId: 'local',
    kind: 'folder' as const,
    name: id,
    branch: null
  })
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [ws('a'), ws('b')], truncated: false }
    }
  })
  const worker = await mountWorker({ default: registerReviews }, { host })
  await worker.request('review.attachment', {
    workspaceId: 'a',
    root,
    text: 'redacted exception'
  })
  assert.equal(
    await worker.request('review.attachment', { workspaceId: 'a', root }),
    'redacted exception'
  )
  assert.equal(
    await worker.request('review.attachment', { workspaceId: 'b', root }),
    ''
  )
})

test('copies text through stdin, never as an argument', async () => {
  const root = process.cwd()
  const calls: any[] = []
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [{ id: 'a', path: root, hostId: 'local', kind: 'folder' as const, name: 'a', branch: null }],
        truncated: false
      }
    }
  })
  let code = 0
  const worker = await mountWorker(
    {
      default: (orca: any) =>
        registerReviews(orca, (async (bin: string, args: string[], options: any) => {
          calls.push({ command: [bin, ...args], stdin: options.stdin })
          return { code, stdout: '', stderr: '' }
        }) as any)
    },
    { host }
  )
  await worker.request('review.copy', { workspaceId: 'a', root, text: '오류 😀' })
  assert.deepEqual(calls, [{ command: clipboardCommand(process.platform), stdin: '오류 😀' }])
  code = 1
  await assert.rejects(worker.request('review.copy', { workspaceId: 'a', root, text: 'x' }), /CLIPBOARD_UNAVAILABLE/)
})

import { locateSelection } from './review-anchor'
test('reattaches an unsaved UTF-16 selection only at a unique location', () => {
  const anchor = {
    text: '버튼',
    prefix: '😀 ',
    suffix: ';',
    start: 3,
    path: 'lib/home.dart',
    bufferHash: ''
  }
  assert.equal(locateSelection('새 줄\n😀 버튼;', anchor), 7)
  assert.equal(locateSelection('기존 문맥이 바뀐 버튼', anchor), 10)
  assert.equal(locateSelection('😀 버튼; 😀 버튼;', anchor), null)
  assert.equal(locateSelection('삭제됨', anchor), null)
})

import { writeFile } from 'node:fs/promises'
import type { Review } from './review-types'

test('deduplicates proposal requests, rejects stale pins and restores pinned snapshots', async () => {
  const root = process.cwd()
  const scope = { workspaceId: 'a', root }
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'a',
            path: root,
            hostId: 'local',
            kind: 'folder',
            name: 'a',
            branch: null
          }
        ],
        truncated: false
      }
    }
  })
  let calls = 0
  const worker = await mountWorker(
    {
      default: (orca) =>
        registerReviews(orca, async (command, args, opts) => {
          assert.equal(command, 'codex')
          assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only')
          assert.ok(opts.stdin?.includes('redacted log'))
          calls++
          await writeFile(
            args[args.indexOf('--output-last-message') + 1],
            JSON.stringify({ answer: 'Check layout', replacement: 'Center()' })
          )
          return { code: 0, timedOut: false, stdout: '', stderr: '' }
        })
    },
    { host }
  )
  const item: Review = {
    id: 'request-1',
    question: 'Why?',
    target: 'codex-readonly',
    code: {
      path: 'templates/stateless_widget.dart',
      start: 0,
      prefix: '',
      suffix: '',
      bufferHash: 'test',
      text: 'Box()'
    },
    logs: 'redacted log',
    state: 'waiting',
    answer: '',
    resolved: false
  }
  const send = () =>
    worker.request('review.ask', { ...scope, item, suggest: true })
  await Promise.all([send(), send()])
  let reply: Review
  for (let i = 0; i < 100; i++) {
    reply = (await worker.request('review.get', {
      ...scope,
      id: item.id
    })) as Review
    if (reply?.state === 'answered') break
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(calls, 1)
  assert.equal(reply!.replacement, 'Center()')
  await worker.request('review.save', { ...scope, item: reply!, action: 'pin' })
  await assert.rejects(() =>
    worker.request('review.save', { ...scope, item: reply!, action: 'pin' })
  )
  const saved = (await worker.request('review.get', {
    ...scope,
    id: item.id
  })) as Review
  assert.equal(saved.logs, 'redacted log')
  assert.equal(saved.rev, 1)
  await worker.request('review.save', {
    ...scope,
    item: saved,
    action: 'delete'
  })
  assert.equal(
    await worker.request('review.get', { ...scope, id: item.id }),
    null
  )
})
