import type { OrcaWorkerApi } from 'orca/worker'
import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, relative, isAbsolute, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { ReviewStore } from './review-store'
import { Logcat } from './logcat'
import { spawnCli } from './flutter-cli'
import { inlineInstruction, inlineRequest, inlineSchema, inlineText } from './inline'

import type { Scope, Review } from './review-types'
const streams = new Map<string, Logcat>()
export function stopReviews() {
  for (const stream of streams.values()) stream.stop()
  streams.clear()
}
function adbBinary() {
  return (
    [
      process.env.ANDROID_HOME,
      process.env.ANDROID_SDK_ROOT,
      join(homedir(), 'Library/Android/sdk'),
      join(homedir(), 'Android/Sdk')
    ]
      .filter(Boolean)
      .map((root) =>
        join(
          root!,
          'platform-tools',
          process.platform === 'win32' ? 'adb.exe' : 'adb'
        )
      )
      .find(existsSync) ?? 'adb'
  )
}
/** Puts stdin, as UTF-8, on the system clipboard. */
export function clipboardCommand(platform: string) {
  if (platform === 'darwin') return ['/usr/bin/env', 'LC_CTYPE=UTF-8', '/usr/bin/pbcopy']
  if (platform === 'win32')
    return [
      'powershell.exe',
      '-NoProfile',
      '-Command',
      '[Console]::InputEncoding = New-Object Text.UTF8Encoding $false; Set-Clipboard -Value ([Console]::In.ReadToEnd())'
    ]
  return [
    'sh',
    '-c',
    'if [ -n "$WAYLAND_DISPLAY" ]; then wl-copy; else xclip -selection clipboard; fi >/dev/null 2>&1'
  ]
}
export function registerReviews(
  orca: OrcaWorkerApi,
  execute: typeof spawnCli = spawnCli
) {
  orca.events.on('workspace.removed', ({ workspaceId, path }) => {
    if (!workspaceId) return
    const key = createHash('sha256')
      .update(workspaceId + '\0' + path)
      .digest('hex')
    streams.get(key)?.stop()
    streams.delete(key)
  })
  async function run(bin: string, args: string[], cwd: string) {
    const res = await execute(bin, args, { cwd, timeoutMs: 10000 })
    if (res.code !== 0)
      throw new Error(
        bin + ': ' + (res.stderr.trim().slice(-300) || 'command failed')
      )
    return res.stdout
  }
  const store = new ReviewStore(orca.storage)
  const sharedLogs = new Map<string, string>()
  const items = new Map<string, Map<string, Review>>()
  async function verify(scope: Scope) {
    const { workspaces } = await orca.host.call('workspace.list', {})
    const ws = workspaces.find(
      (w) =>
        w.id === scope.workspaceId &&
        w.path === scope.root &&
        (!w.hostId || w.hostId === 'local')
    )
    if (!ws) throw new Error('WORKSPACE_UNAVAILABLE')
    return createHash('sha256')
      .update(ws.id + '\0' + realpathSync(ws.path))
      .digest('hex')
  }
  async function chats(root: string) {
    const json = JSON.parse(
      await run(
        'orca',
        [
          'agent',
          'list',
          '--environment',
          'local',
          '--worktree',
          'path:' + root,
          '--json'
        ],
        root
      )
    )
    return (
      json.result.agents as {
        kind: string
        orcaSessionId: string
        title: string
      }[]
    )
      .filter((a) => a.kind === 'chat' && a.orcaSessionId)
      .map((a) => ({ id: a.orcaSessionId, title: a.title || a.orcaSessionId }))
  }
  orca.panels.handle('review.context', async () => {
    const ctx = await orca.host.call('workspace.readContext')
    const ws = (await orca.host.call('workspace.list', {})).workspaces.find(
      (w) => w.id === ctx?.workspaceId && (!w.hostId || w.hostId === 'local')
    )
    if (!ws) throw new Error('LOCAL_WORKSPACE_REQUIRED')
    return { workspaceId: ws.id, root: ws.path }
  })
  orca.panels.handle('review.attachment', async (raw) => {
    const req = raw as Scope & { text?: string }
    const key = await verify(req)
    if (typeof req.text === 'string') {
      if (Buffer.byteLength(req.text) > 24576) throw new Error('LIMIT_EXCEEDED')
      sharedLogs.set(key, req.text)
    }
    return sharedLogs.get(key) ?? ''
  })
  // Panels have no clipboard of their own. The text goes through stdin, so it is not in the process list.
  orca.panels.handle('review.copy', async (raw) => {
    const req = raw as Scope & { text: string }
    await verify(req)
    if (typeof req.text !== 'string' || Buffer.byteLength(req.text) > 1048576)
      throw new Error('LIMIT_EXCEEDED')
    const [bin, ...args] = clipboardCommand(process.platform)
    const res = await execute(bin, args, { cwd: req.root, stdin: req.text, timeoutMs: 10000 })
    if (res.code !== 0) throw new Error('CLIPBOARD_UNAVAILABLE')
    return true
  })
  orca.panels.handle('review.devices', async (raw) => {
    const scope = raw as Scope
    await verify(scope)
    return (await run(adbBinary(), ['devices'], scope.root))
      .split(/\r?\n/)
      .filter((s) => /\sdevice$/.test(s))
      .map((s) => s.split(/\s/)[0])
  })
  orca.panels.handle('review.apps', async (raw) => {
    const req = raw as Scope & { serial: string }
    await verify(req)
    if (!/^[\w.:\[\]-]+$/.test(req.serial)) throw new Error('INVALID_SERIAL')
    const lines = await run(
      adbBinary(),
      [
        '-s',
        req.serial,
        'shell',
        'cmd',
        'package',
        'list',
        'packages',
        '-U',
        '-3'
      ],
      req.root
    )
    return [...lines.matchAll(/^package:(\S+) uid:(\d+)/gm)].map((m) => ({
      name: m[1],
      uid: m[2]
    }))
  })
  orca.panels.handle('review.chats', async (raw) => {
    const scope = raw as Scope
    await verify(scope)
    return chats(scope.root)
  })
  orca.panels.handle('review.logs', async (raw) => {
    const req = raw as Scope & {
      action: string
      serial: string
      after: number
      uid?: string
      streamId: string
    }
    const key = await verify(req)
    let stream = streams.get(key)
    if (req.action === 'start') {
      if (!/^[\w.:\[\]-]+$/.test(req.serial)) throw new Error('INVALID_SERIAL')
      if (req.uid && !/^\d+$/.test(req.uid)) throw new Error('INVALID_UID')
      if (
        stream?.uid !== (req.uid || '') ||
        stream?.serial !== req.serial ||
        (stream.state !== 'collecting' && stream.state !== 'connecting')
      ) {
        stream?.stop()
        stream = new Logcat(req.serial, adbBinary(), req.uid || '')
        streams.set(key, stream)
        stream.start()
      }
    }
    if (req.action === 'stop' && stream?.id === req.streamId) stream.stop()
    return stream?.read(req.streamId === stream.id ? req.after : 0) ?? null
  })
  async function reviews(key: string) {
    const record = await store.read(key)
    const saved = record.threads
    const recovered: Review[] = Object.entries(record.receipts)
      .filter(
        ([id, r]) =>
          !items.get(key)?.has(id) &&
          !saved.some((s) => s.id === id) &&
          ['submitting', 'accepted'].includes(r.state)
      )
      .map(([id, r]) => ({
        id,
        target: r.chatId,
        question: id,
        answer: r.requestId
          ? 'Check original chat · ' + r.requestId
          : 'Delivery unknown · check original chat',
        code: null,
        logs: '',
        resolved: false,
        state: 'needsChat'
      }))
    return [
      ...new Map(
        [...recovered, ...saved, ...(items.get(key)?.values() ?? [])].map(
          (row) => [row.id, row]
        )
      ).values()
    ]
  }
  orca.panels.handle('review.list', async (raw) => {
    const all = await reviews(await verify(raw as Scope))
    return all.map(
      ({ id, question, state, resolved, pinned, anchor, code, rev }) => ({
        id,
        question: question.slice(0, 120),
        state,
        resolved,
        pinned: Boolean(pinned),
        rev: rev ?? 0,
        path: (anchor ?? code)?.path ?? null
      })
    )
  })
  orca.panels.handle('review.get', async (raw) => {
    const req = raw as Scope & { id: string }
    return (
      (await reviews(await verify(req))).find((r) => r.id === req.id) ?? null
    )
  })
  orca.panels.handle('review.save', async (raw) => {
    const req = raw as unknown as Scope & { item: Review; action: string }
    const key = await verify(req)
    let updated: Review | undefined
    await store.update(key, (record) => {
      const existing =
        record.threads.find((r) => r.id === req.item.id) ??
        items.get(key)?.get(req.item.id)
      if (!existing && req.action !== 'delete') throw Error('COMMENT_REMOVED')
      if ((existing?.rev ?? 0) !== (req.item.rev ?? 0)) throw Error('CONFLICT')
      record.threads = record.threads.filter((r) => r.id !== req.item.id)
      if (req.action === 'delete') {
        if (record.receipts[req.item.id])
          record.receipts[req.item.id].state = 'deleted'
      } else if (existing) {
        updated = {
          ...existing,
          anchor: req.item.anchor ?? existing.anchor,
          resolved: req.item.resolved,
          pinned: true,
          rev: (existing.rev ?? 0) + 1
        }
        record.threads.push(updated)
      }
    })
    if (updated) items.get(key)?.set(req.item.id, updated)
    else items.get(key)?.delete(req.item.id)
    return true
  })
  /** Asks a new read-only Codex session that sees only `input`, in an empty folder. */
  async function codex(input: string, schema?: object, quick = false) {
    const dir = await mkdtemp(join(tmpdir(), 'orca-flutter-'))
    try {
      const out = join(dir, 'reply')
      const schemaFile = join(dir, 'schema.json')
      if (schema) await writeFile(schemaFile, JSON.stringify(schema))
      const res = await execute(
        'codex',
        [
          'exec',
          '--ephemeral',
          '--ignore-user-config',
          '--ignore-rules',
          ...(quick ? ['-c', 'model_reasoning_effort="low"'] : []),
          ...(schema ? ['--output-schema', schemaFile] : []),
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '--output-last-message',
          out,
          '-'
        ],
        { cwd: dir, stdin: input, timeoutMs: quick ? 45000 : 180000 }
      )
      if (res.code !== 0) throw new Error('CODEX_FAILED')
      const result = (await readFile(out, 'utf8')).trim()
      if (Buffer.byteLength(result) > 65536) throw Error('ANSWER_TOO_LARGE')
      return result
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  orca.panels.handle('review.inline', async (raw) => {
    const req = raw as Scope & { before: string; after: string }
    await verify(req)
    if ((await orca.settings.get()).inlineSuggestions !== true) return { off: true, text: '' }
    if (typeof req.before !== 'string' || typeof req.after !== 'string') throw Error('INVALID_REQUEST')
    const answer = await codex(
      inlineInstruction + inlineRequest(req.before, req.after),
      inlineSchema,
      true
    )
    return { off: false, text: inlineText(answer, req.before, req.after) }
  })
  orca.panels.handle('review.ask', async (raw) => {
    const req = raw as unknown as Scope & { item: Review; suggest: boolean }
    const key = await verify(req)
    const item = req.item
    if (!items.has(key)) items.set(key, new Map())
    const threads = items.get(key)!
    if (
      !/^[a-zA-Z0-9-]{1,64}$/.test(item.id) ||
      Object.hasOwn(Object.prototype, item.id)
    )
      throw Error('INVALID_REQUEST_ID')
    if (item.code) {
      const inside = relative(
        realpathSync(req.root),
        realpathSync(join(req.root, item.code.path))
      )
      if (
        isAbsolute(item.code.path) ||
        inside.startsWith('..' + sep) ||
        inside === '..' ||
        !inside.endsWith('.dart')
      )
        throw new Error('INVALID_DOCUMENT_PATH')
    }
    const saved = (await store.read(key)).threads
    const previous = (id: string) =>
      threads.get(id) ??
      (Array.isArray(saved)
        ? (saved as unknown as Review[]).find((row) => row.id === id)
        : undefined)
    const history = []
    let parent = item.parentId ? previous(item.parentId) : undefined
    while (parent && history.length < 8) {
      history.unshift({ question: parent.question, answer: parent.answer })
      parent = parent.parentId ? previous(parent.parentId) : undefined
    }
    const body = JSON.stringify({
      history,
      question: item.question,
      code: item.code && { path: item.code.path, text: item.code.text },
      logs: item.logs
    })
    if (
      Buffer.byteLength(item.question) > 4096 ||
      !item.question.trim() ||
      (!item.code?.text && !item.logs.trim()) ||
      Buffer.byteLength(body) > 24576
    )
      throw new Error('INVALID_QUESTION_OR_ATTACHMENT_SIZE')
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          item.question,
          item.code,
          item.logs,
          item.target,
          item.parentId,
          req.suggest
        ])
      )
      .digest('hex')
    let duplicate = false
    await store.update(key, (record) => {
      const prior = record.receipts[item.id]
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw Error('CONFLICT')
        duplicate = true
      } else
        record.receipts[item.id] = {
          fingerprint,
          chatId: item.target,
          state: 'submitting',
          at: Date.now()
        }
    })
    if (duplicate) return item.id
    item.state = 'waiting'
    item.answer = ''
    threads.set(item.id, item)
    async function answer() {
      if (item.target !== 'codex-readonly') {
        if (!(await chats(req.root)).some((a) => a.id === item.target))
          throw new Error('CHAT_UNAVAILABLE')
        const marker = '[orca-review:' + item.id + ']'
        const sent = JSON.parse(
          await run(
            'orca',
            [
              'agent',
              'send',
              item.target,
              body +
                '\nCite the selected code as [CODE] and supplied log lines by their 1-based line number as [L1], [L2], etc. Start your reply with ' +
                marker,
              '--environment',
              'local',
              '--json'
            ],
            req.root
          )
        )
        const receipt = sent.result?.requestId
        if (typeof receipt === 'string') {
          item.receipt = receipt
          await store.update(key, (record) => {
            Object.assign(record.receipts[item.id], {
              state: 'accepted',
              requestId: receipt
            })
          })
          const result = await execute(
            'orca',
            [
              'agent',
              'wait',
              receipt,
              '--timeout',
              '120',
              '--environment',
              'local',
              '--json'
            ],
            { cwd: req.root, timeoutMs: 125000 }
          )
          if (result.code === 0) {
            const transcript = JSON.parse(
              await run(
                'orca',
                [
                  'agent',
                  'read',
                  item.target,
                  '--limit',
                  '30',
                  '--environment',
                  'local',
                  '--json'
                ],
                req.root
              )
            )
            const matches = transcript.result?.entries?.filter(
              (entry: { role: string; text: string }) =>
                entry.role === 'assistant' &&
                typeof entry.text === 'string' &&
                entry.text.trimStart().startsWith(marker)
            )
            if (matches?.length === 1) {
              item.answer = matches[0].text
                .trimStart()
                .slice(marker.length)
                .trim()
              item.state = 'answered'
              return
            }
          }
        }
        item.state = 'chat'
        return
      }
      const instruction = req.suggest
        ? 'Return JSON with string fields answer and replacement. replacement is the complete replacement for exactly the selected code.'
        : 'Answer the question using the supplied evidence.'
      const result = await codex(
        instruction +
          ' Cite supplied code as [CODE] and supplied log lines by their 1-based line number as [L1], [L2], etc.\n' +
          body,
        req.suggest
          ? {
              type: 'object',
              properties: {
                answer: { type: 'string' },
                replacement: { type: 'string' }
              },
              required: ['answer', 'replacement'],
              additionalProperties: false
            }
          : undefined
      )
      if (req.suggest) {
        const patch = JSON.parse(
          result.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, '')
        )
        if (
          typeof patch.answer !== 'string' ||
          typeof patch.replacement !== 'string'
        )
          throw new Error('INVALID_SUGGESTION')
        item.answer = patch.answer
        item.replacement = patch.replacement
      } else item.answer = result
      item.state = 'answered'
    }
    void answer()
      .catch((error) => {
        item.state = item.target === 'codex-readonly' ? 'failed' : 'needsChat'
        item.answer =
          item.state === 'failed'
            ? error.message
            : 'Delivery uncertain. Check the selected chat.'
      })
      .finally(async () => {
        await store.update(key, (record) => {
          const receipt = record.receipts[item.id]
          if (receipt && receipt.state !== 'deleted') receipt.state = item.state
        })
      })
      .catch(() => orca.log('Unable to persist review completion'))
    return item.id
  })
}
