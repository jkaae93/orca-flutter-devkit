import { spawn } from 'node:child_process'

// LSP and DAP share byte framing, but use different message envelopes.
export class SdkPeer {
  readonly child
  private buffer = Buffer.alloc(0)
  private serial = 0
  private pending = new Map<
    number,
    {
      ok: (value: any) => void
      fail: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private stopped = false
  constructor(
    bin: string,
    args: string[],
    cwd: string,
    private readonly dap: boolean,
    private readonly event: (name: string, body: any) => void,
    private readonly closed: (reason: string) => void,
    /** Answers a request from the SDK; undefined leaves the default answer. */
    private readonly answer: (method: string, params: any) => unknown = () => undefined
  ) {
    this.child = spawn(bin, args, { cwd, stdio: 'pipe' })
    let stderr = ''
    this.child.stderr.on('data', (b) => {
      stderr = (stderr + b).slice(-500)
    })
    this.child.stdout.on('data', (b) => {
      try {
        this.buffer = Buffer.concat([this.buffer, b])
        while (true) {
          const end = this.buffer.indexOf('\r\n\r\n')
          if (end < 0) {
            if (this.buffer.length > 8192) throw Error('Invalid SDK header')
            break
          }
          const match = /^Content-Length:\s*(\d+)\s*$/im.exec(
            this.buffer.subarray(0, end).toString()
          )
          if (!match || Number(match[1]) > 32 * 1024 * 1024)
            throw Error('Invalid SDK frame')
          const size = Number(match[1]),
            start = end + 4
          if (this.buffer.length < start + size) break
          const m = JSON.parse(
            this.buffer.subarray(start, start + size).toString()
          )
          this.buffer = this.buffer.subarray(start + size)
          if (m.method && m.id !== undefined) {
            const result =
              this.answer(m.method, m.params) ??
              (m.method === 'workspace/configuration'
                ? m.params.items.map(() => null)
                : null)
            this.write({ jsonrpc: '2.0', id: m.id, result })
          } else if (m.method || m.type === 'event')
            this.event(m.method ?? m.event, m.params ?? m.body)
          else {
            const id = m.request_seq ?? m.id,
              p = this.pending.get(id)
            if (!p) continue
            this.pending.delete(id)
            clearTimeout(p.timer)
            if (m.error || m.success === false)
              p.fail(
                Error(m.error?.message ?? m.message ?? 'SDK request failed')
              )
            else p.ok(this.dap ? m.body : m.result)
          }
        }
      } catch (e) {
        this.finish(String(e))
        this.child.kill()
      }
    })
    this.child.stdin.on('error', (e) => this.finish(e.message))
    this.child.on('error', (e) => this.finish(e.message))
    this.child.on('close', () => this.finish(stderr || 'SDK disconnected'))
  }
  private finish(reason: string) {
    if (this.stopped) return
    this.stopped = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.fail(Error(reason))
    }
    this.pending.clear()
    this.closed(reason)
  }
  private write(m: unknown) {
    if (this.stopped) throw Error('SDK disconnected')
    const body = JSON.stringify(m)
    this.child.stdin.write(
      'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body
    )
  }
  notify(method: string, params: unknown) {
    this.write({ jsonrpc: '2.0', method, params })
  }
  request(method: string, params: unknown): Promise<any> {
    if (this.stopped) return Promise.reject(Error('SDK disconnected'))
    const id = ++this.serial
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        fail(Error(method + ' timed out'))
      }, 20000)
      this.pending.set(id, { ok, fail, timer })
      this.write(
        this.dap
          ? { type: 'request', seq: id, command: method, arguments: params }
          : { jsonrpc: '2.0', id, method, params }
      )
    })
  }
  stop() {
    this.child.kill()
    this.finish('SDK stopped')
  }
}
