import { pathToFileURL, fileURLToPath } from 'node:url'
import { relative, sep } from 'node:path'
import { SdkPeer } from './sdk-peer'
import type { AnalyzeIssue } from './protocol'

export class LanguageWorkspace {
  private peer?: SdkPeer
  private ready?: Promise<void>
  private commandEdit: any = null
  private commands: Promise<unknown> = Promise.resolve()
  readonly docs = new Map<
    string,
    { owner: string; text: string; version: number }
  >()
  readonly diagnostics = new Map<string, any[]>()
  /** Names for the closing brackets of multi-line calls and lists, once known for the current text. */
  readonly closingLabels = new Map<string, any[]>()
  constructor(
    readonly root: string,
    private bin: string,
    private changed: () => void
  ) {}
  private async connect() {
    if (!this.peer) {
      const peer = new SdkPeer(
        this.bin,
        ['language-server', '--protocol=lsp'],
        this.root,
        false,
        (method, p) => {
          if (method === 'dart/textDocument/publishClosingLabels') {
            if (this.docs.has(p.uri)) this.closingLabels.set(p.uri, p.labels)
            return
          }
          if (method !== 'textDocument/publishDiagnostics') return
          const doc = this.docs.get(p.uri)
          if (!doc || (p.version != null && p.version !== doc.version)) return
          this.diagnostics.set(p.uri, p.diagnostics)
          this.changed()
        },
        () => {
          if (this.peer === peer) {
            this.peer = undefined
            this.ready = undefined
            this.diagnostics.clear()
            this.closingLabels.clear()
            this.changed()
          }
        },
        (method, params) => {
          if (method !== 'workspace/applyEdit') return
          // Never applied here: the editor that ran the command puts it in its buffer.
          this.commandEdit = params.edit
          return { applied: true }
        }
      )
      this.peer = peer
      this.ready = peer
        .request('initialize', {
          processId: process.pid,
          rootUri: pathToFileURL(this.root).href,
          initializationOptions: { closingLabels: true },
          capabilities: {
            general: { positionEncodings: ['utf-16'] },
            workspace: { applyEdit: true, workspaceEdit: { documentChanges: true } },
            textDocument: {
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
              publishDiagnostics: { versionSupport: true },
              codeAction: {
                codeActionLiteralSupport: {
                  codeActionKind: {
                    valueSet: ['quickfix', 'refactor', 'source']
                  }
                }
              },
              hover: { contentFormat: ['plaintext'] },
              completion: { completionItem: { snippetSupport: false } }
            }
          }
        })
        .then((result) => {
          const enc = result?.capabilities?.positionEncoding
          if (enc && enc !== 'utf-16')
            throw Error('Unsupported Dart position encoding: ' + enc)
          peer.notify('initialized', {})
          for (const [uri, d] of this.docs)
            peer.notify('textDocument/didOpen', {
              textDocument: {
                uri,
                languageId: 'dart',
                version: d.version,
                text: d.text
              }
            })
        })
        .catch((e) => {
          peer.stop()
          throw e
        })
    }
    const peer = this.peer
    await this.ready
    return peer!
  }
  async symbols(uri: string) {
    const peer = await this.connect()
    return peer.request('textDocument/documentSymbol', {
      textDocument: { uri }
    })
  }
  async ensureConnected() {
    await this.connect()
  }
  async sync(uri: string, owner: string, text: string, version: number) {
    const peer = await this.connect()
    const prior = this.docs.get(uri)
    if (prior && prior.owner !== owner)
      throw Error('This document is bound to another Navigator')
    if (
      prior &&
      (version < prior.version ||
        (version === prior.version && text !== prior.text))
    )
      throw Error('Document revision conflict')
    if (prior?.version === version) return
    this.docs.set(uri, { owner, text, version })
    this.diagnostics.delete(uri)
    this.closingLabels.delete(uri)
    if (prior)
      peer.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }]
      })
    else
      peer.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'dart', text, version }
      })
    this.changed()
  }
  close(uri: string, owner: string) {
    if (this.docs.get(uri)?.owner !== owner) return
    this.docs.delete(uri)
    this.diagnostics.delete(uri)
    this.closingLabels.delete(uri)
    this.peer?.notify('textDocument/didClose', { textDocument: { uri } })
    this.changed()
  }
  async query(
    uri: string,
    owner: string,
    version: number,
    method: string,
    params: any
  ) {
    const validate = () => {
      const doc = this.docs.get(uri)
      if (doc?.owner !== owner || doc.version !== version)
        throw Error('Document changed')
    }
    validate()
    const peer = await this.connect()
    const result = await peer.request('textDocument/' + method, {
      ...params,
      textDocument: { uri }
    })
    validate()
    return result
  }
  /** Runs a refactoring command and returns the edit it asks for, without applying it. */
  async command(uri: string, owner: string, version: number, command: string, args: unknown[]) {
    const current = () => {
      const doc = this.docs.get(uri)
      if (doc?.owner !== owner || doc.version !== version) throw Error('Document changed')
    }
    // One at a time: an edit names its document but not the command it came from.
    const task = this.commands.catch(() => {}).then(async () => {
      current()
      const peer = await this.connect()
      this.commandEdit = null
      await peer.request('workspace/executeCommand', { command, arguments: args })
      current()
      return this.commandEdit
    })
    this.commands = task
    return task
  }
  issues(): AnalyzeIssue[] {
    return [...this.diagnostics].flatMap(([uri, list]) =>
      list.map((d, i) => ({
        id: uri + '#' + i,
        severity:
          d.severity === 1
            ? ('error' as const)
            : d.severity === 2
              ? ('warning' as const)
              : ('info' as const),
        code: String(d.code ?? ''),
        message: d.message,
        file: relative(this.root, fileURLToPath(uri)).split(sep).join('/'),
        line: d.range.start.line + 1,
        column: d.range.start.character + 1
      }))
    )
  }
  stop() {
    this.peer?.stop()
  }
}
