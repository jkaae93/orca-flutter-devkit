import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export class Logcat {
  readonly id = randomUUID()
  state = 'connecting'
  private child?: ChildProcess
  private retry?: ReturnType<typeof setTimeout>
  private attempts = 0
  private seq = 0
  private rows: { seq: number; text: string; bytes: number }[] = []
  private bytes = 0
  readonly serial: string
  readonly uid: string
  private readonly adb: string
  constructor(serial: string, adb = 'adb', uid = '') {
    this.serial = serial
    this.uid = uid
    this.adb = adb
  }

  start() {
    const child = spawn(
      this.adb,
      [
        '-s',
        this.serial,
        'logcat',
        '-T',
        '1',
        ...(this.uid ? ['--uid=' + this.uid] : []),
        '-b',
        'main',
        '-b',
        'system',
        '-b',
        'crash',
        '-v',
        'threadtime'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    this.child = child
    let tail = ''
    let stderr = ''
    let truncated = false
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return
      this.state = 'collecting'
      this.attempts = 0
      const parts = chunk.split('\n')
      for (let i = 0; i < parts.length; i++) {
        if (!truncated) {
          tail += parts[i]
          if (Buffer.byteLength(tail) > 16384) {
            tail = Buffer.from(tail).subarray(0, 16380).toString('utf8') + '…'
            truncated = true
          }
        }
        if (i < parts.length - 1) {
          this.append(tail.trimEnd())
          tail = ''
          truncated = false
        }
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-512)
    })
    child.on('error', (error) => {
      stderr = error.message
    })
    child.on('close', () => {
      if (this.child !== child) return
      if (tail) this.append(tail)
      this.state = stderr.trim() || 'disconnected'
      this.append('— ' + this.state + ' —')
      if (
        /unauthorized|ENOENT|permission/i.test(this.state) ||
        this.attempts >= 5
      )
        return
      this.retry = setTimeout(() => this.start(), 1000 * 2 ** this.attempts++)
    })
  }
  append(text: string) {
    const bytes = Buffer.byteLength(text)
    this.rows.push({ seq: ++this.seq, text, bytes })
    this.bytes += bytes
    while (this.rows.length > 5000 || this.bytes > 4 * 1024 * 1024)
      this.bytes -= this.rows.shift()!.bytes
  }
  read(after: number) {
    const rows = []
    let bytes = 0
    for (const row of this.rows) {
      if (row.seq <= after) continue
      rows.push({ seq: row.seq, text: row.text })
      bytes += row.bytes
      if (rows.length >= 500 || bytes >= 64000) break
    }
    return {
      id: this.id,
      serial: this.serial,
      state: this.state,
      rows,
      gap: Math.max(0, (this.rows[0]?.seq ?? 1) - after - 1)
    }
  }
  stop() {
    clearTimeout(this.retry)
    const child = this.child
    this.child = undefined
    child?.kill()
    this.state = 'stopped'
  }
}
