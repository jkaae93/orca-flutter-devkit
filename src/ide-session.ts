import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { coverageReport } from './ide-discovery'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { connectInspector } from './ide-dtd'
import { SdkPeer } from './sdk-peer'

export type Breakpoint = { line: number; condition?: string }
export type Profile = {
  sdk?: string
  folder: string
  entry: string
  device: string
  flavor: string
  mode: string
  args: string[]
  autoReload: boolean
}
/** The file a `package:` address names, from the nearest package configuration. */
export function packageFile(cwd: string, uri: string) {
  const match = /^package:([^/]+)\/(.+)$/.exec(uri)
  if (!match) return uri
  for (let dir = cwd; ; dir = dirname(dir)) {
    const config = join(dir, '.dart_tool', 'package_config.json')
    if (existsSync(config)) {
      const found = JSON.parse(readFileSync(config, 'utf8')).packages?.find(
        (p: { name: string }) => p.name === match[1]
      )
      if (!found) return uri
      const slash = (s: string) => (s.endsWith('/') ? s : s + '/')
      const base = new URL(slash(found.rootUri), pathToFileURL(config))
      return new URL(match[2], new URL(slash(found.packageUri ?? 'lib/'), base)).href
    }
    if (dir === dirname(dir)) return uri
  }
}
export class AppRun {
  readonly id = randomUUID()
  state = 'starting'
  logs: string[] = []
  deviceId = ''
  appId = ''
  exceptions = 'None'
  inspector = ''
  vm = ''
  sourceNavigation = false
  /** Why the Inspector's last request to open a source failed. */
  sourceProblem = ''
  readonly verified = new Map<string, number[]>()
  private dtd?: WebSocket
  error = ''
  private child: ChildProcessWithoutNullStreams
  private seq = 0
  private pending = new Map<number, (result: any) => void>()
  private dirty = false
  readonly debug: {
    peer?: SdkPeer
    state: string
    thread: number
    epoch: number
    /** Where the app is paused: the innermost frame in this workspace. Lines count from 1. */
    at?: { path: string; line: number }
  } = { state: 'off', thread: 0, epoch: 0 }
  /** Attach the debugger as soon as the app has a VM service. */
  autoDebug = false
  constructor(
    readonly cwd: string,
    readonly bin: string,
    readonly profile: Profile,
    private reveal?: (uri: string, line: number, column: number) => Promise<void>,
    private changed: () => void = () => {},
    private owns: (path: string) => boolean = () => true,
    /** The app waits at its first line, so breakpoints in the first frame work. */
    waits = false
  ) {
    this.autoDebug = waits
    const p = profile
    this.child = spawn(
      bin,
      [
        'run',
        '--machine',
        ...(p.mode === 'release' ? [] : ['--devtools']),
        '--' + p.mode,
        ...(waits ? ['--start-paused'] : []),
        '-t',
        p.entry,
        ...(p.device ? ['-d', p.device] : []),
        ...(p.flavor ? ['--flavor', p.flavor] : []),
        ...p.args
      ],
      { cwd }
    )
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      let messages
      try {
        messages = JSON.parse(line)
      } catch {
        this.log(line)
        return
      }
      if (!Array.isArray(messages)) return
      for (const m of messages) {
        if (m.id != null) {
          this.pending.get(m.id)?.(m)
          continue
        }
        const v = m.params ?? {}
        if (v.appId && this.appId && this.appId !== v.appId) continue
        if (m.event === 'app.start') {
          this.appId = v.appId
          this.deviceId = v.deviceId ?? p.device
        }
        if (m.event === 'app.started' && this.state === 'starting')
          this.state = 'running'
        if (m.event === 'app.log') this.log(v.log)
        if (m.event === 'app.progress' && v.message) this.log(v.message)
        if (m.event === 'app.devTools') this.inspector = v.uri
        if (m.event === 'app.debugPort') this.vm = v.wsUri
        if (m.event === 'app.dtd' && reveal) {
          this.dtd?.close()
          this.dtd = connectInspector(
            v.uri,
            reveal,
            (uri) => packageFile(this.cwd, uri),
            (ready, problem = '') => {
              this.sourceNavigation = ready
              this.sourceProblem = problem
            }
          )
        }
        if (m.event === 'app.stop') this.end(this.state === 'starting')
        if (['app.start', 'app.debugPort', 'app.started', 'app.stop'].includes(
            m.event
          ))
          this.changed()
      }
    })
    createInterface({ input: this.child.stderr }).on('line', (line) =>
      this.log(line)
    )
    this.child.stdin.on('error', (e) => this.log(e.message))
    this.child.on('error', (e) => {
      this.error = e.message
      this.end(true)
    })
    this.child.on('close', (code) =>
      this.end(
        this.state !== 'stopping' && this.state !== 'stopped' && code !== 0
      )
    )
  }
  private log(s: string) {
    this.logs.push(
      String(s)
        .replace(/(?:ws|http)s?:\/\/\S+/g, '[service URL]')
        .slice(0, 2000)
    )
    if (this.logs.length > 200) this.logs.shift()
  }
  private end(failed: boolean) {
    this.state = failed || this.state === 'failed' ? 'failed' : 'stopped'
    this.vm = ''
    this.inspector = ''
    this.dtd?.close()
    this.debug.peer?.stop()
    for (const finish of [...this.pending.values()])
      finish({ error: 'App stopped' })
    this.changed()
  }
  private command(method: string, params: object) {
    const id = ++this.seq
    return new Promise<void>((ok, fail) => {
      const done = (m: any) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (m.error || m.result?.code)
          fail(Error(m.result?.message ?? String(m.error)))
        else ok()
      }
      const timer = setTimeout(
        () => done({ error: 'Flutter request timed out' }),
        30000
      )
      this.pending.set(id, done)
      this.child.stdin.write(
        JSON.stringify([
          { id, method, params: { appId: this.appId, ...params } }
        ]) + '\n'
      )
    })
  }
  async reload(full: boolean, save = false) {
    if (save && this.state === 'reloading') {
      this.dirty = true
      return
    }
    if (this.state !== 'running' || this.profile.mode !== 'debug')
      throw Error('Reload requires a running debug app')
    this.state = 'reloading'
    this.changed()
    try {
      await this.command('app.restart', {
        fullRestart: full,
        reason: save ? 'save' : 'manual'
      })
      this.error = ''
    } catch (e) {
      this.error = String(e)
      throw e
    } finally {
      if (this.state === 'reloading') this.state = 'running'
      if (full) this.debug.epoch++
      this.changed()
      if (this.dirty) {
        this.dirty = false
        if (this.state === 'running')
          void this.reload(false, true).catch(() => {})
      }
    }
  }
  async stop() {
    if (['stopped', 'failed'].includes(this.state)) return
    this.state = 'stopping'
    try {
      if (this.appId) await this.command('app.stop', {})
    } finally {
      this.child.kill()
    }
  }
  dispose() {
    this.dtd?.close()
    this.debug.peer?.stop()
    this.child.kill()
  }
  private breakpointFiles = new Map<number, string>()
  private async sendBreakpoints(peer: SdkPeer, path: string, breakpoints: Breakpoint[]) {
    this.verified.delete(path)
    const result = await peer.request('setBreakpoints', { source: { path }, breakpoints })
    for (const bp of result?.breakpoints ?? []) {
      if (bp.id != null) this.breakpointFiles.set(bp.id, path)
      if (bp.verified) this.verified.set(path, [...(this.verified.get(path) ?? []), bp.line])
    }
    return result
  }
  async setBreakpoints(path: string, breakpoints: Breakpoint[]) {
    return this.debug.peer && this.sendBreakpoints(this.debug.peer, path, breakpoints)
  }
  private moved(state: string) {
    this.debug.state = state
    this.debug.at = undefined
    this.debug.epoch++
    this.changed()
  }
  /** Shows the paused line, skipping frames of the SDK and of packages. */
  private async locate(peer: SdkPeer, threadId: number, epoch: number) {
    try {
      const { stackFrames = [] } = await peer.request('stackTrace', { threadId, levels: 30 })
      const frame = stackFrames.find((f: any) => f.source?.path && this.owns(f.source.path))
      if (!frame || epoch !== this.debug.epoch) return
      this.debug.at = { path: frame.source.path, line: frame.line }
      this.changed()
      await this.reveal?.(
        pathToFileURL(frame.source.path).href,
        frame.line - 1,
        Math.max(0, (frame.column ?? 1) - 1)
      )
    } catch (e) {
      this.log(String(e))
    }
  }
  async attach(breakpoints: Map<string, Breakpoint[]>) {
    if (!this.vm || this.debug.peer) throw Error('Debugger unavailable')
    this.moved('connecting')
    const dart = isAbsolute(this.bin) ? join(dirname(this.bin), 'dart') : 'dart'
    let configured = () => {}
    const ready = new Promise<void>((done) => {
      configured = done
    })
    const peer = new SdkPeer(
      dart,
      ['debug_adapter'],
      this.cwd,
      true,
      (ev, b) => {
        if (ev === 'initialized')
          void (async () => {
            for (const [path, lines] of breakpoints)
              await this.sendBreakpoints(peer, path, lines)
            await peer.request('setExceptionBreakpoints', {
              filters: this.exceptions === 'None' ? [] : [this.exceptions]
            })
            await peer.request('configurationDone', {})
            configured()
          })().catch((e) => {
            this.error = String(e)
            peer.stop()
          })
        // Dart names the breakpoint only by the id it answered with.
        const file = b?.breakpoint?.source?.path ?? this.breakpointFiles.get(b?.breakpoint?.id)
        if (ev === 'breakpoint' && file) {
          const bp = b.breakpoint,
            path = file,
            lines = (this.verified.get(path) ?? []).filter((n) => n !== bp.line)
          if (bp.verified && b.reason !== 'removed') lines.push(bp.line)
          this.verified.set(path, lines)
        }
        // An app started for debugging waits here until the breakpoints are set.
        if (ev === 'stopped' && b.reason === 'entry')
          void ready
            .then(() => peer.request('continue', { threadId: b.threadId }))
            .catch((e) => this.log(String(e)))
        else if (ev === 'stopped') {
          this.moved('paused')
          this.debug.thread = b.threadId
          void this.locate(peer, b.threadId, this.debug.epoch)
        }
        if (ev === 'continued') this.moved('running')
        if (ev === 'terminated') peer.stop()
      },
      () => {
        this.debug.peer = undefined
        this.verified.clear()
        this.moved('off')
      }
    )
    this.debug.peer = peer
    try {
      await peer.request('initialize', {
        adapterID: 'dart',
        clientID: 'orca',
        linesStartAt1: true,
        columnsStartAt1: true,
        pathFormat: 'path'
      })
      await peer.request('attach', {
        cwd: this.cwd,
        vmServiceUri: this.vm,
        deviceId: this.profile.device || undefined
      })
      if (this.debug.state === 'connecting') this.moved('running')
    } catch (e) {
      peer.stop()
      throw e
    }
  }
}
export class TestRun {
  readonly id = randomUUID()
  state = 'running'
  readonly cases = new Map<
    number,
    { name: string; file: string; line: number; state: string; error: string }
  >()
  coverage: ReturnType<typeof coverageReport> = []
  private suites = new Map<number, string>()
  output = ''
  private child
  constructor(
    readonly cwd: string,
    bin: string,
    readonly file: string,
    readonly name: string,
    coverage = false,
    files: string[] = file ? [file] : []
  ) {
    const reportDir = coverage
      ? mkdtempSync(join(tmpdir(), 'orca-coverage-'))
      : ''
    const reportPath = join(reportDir, 'lcov.info')
    const pattern = '^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
    this.child = spawn(
      bin,
      [
        'test',
        '--machine',
        ...(coverage ? ['--coverage', '--coverage-path', reportPath] : []),
        ...(name ? ['--name', pattern] : []),
        ...files
      ],
      { cwd }
    )
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        this.output = (this.output + '\n' + line).slice(-8000)
        return
      }
      if (m.type === 'suite') {
        const url = m.suite.path ?? m.suite.url ?? ''
        this.suites.set(
          m.suite.id,
          url.startsWith('file:') ? fileURLToPath(url) : url
        )
      }
      if (m.type === 'testStart')
        this.cases.set(m.test.id, {
          name: m.test.name,
          file: this.suites.get(m.test.suiteID) ?? file,
          line: m.test.root_line ?? m.test.line ?? 0,
          state: 'running',
          error: ''
        })
      const c = this.cases.get(m.testID)
      if (c && m.type === 'error') {
        c.error = (c.error + '\n' + m.error + '\n' + m.stackTrace).slice(-12000)
        c.state = 'failed'
      }
      if (c && m.type === 'testDone') {
        c.state = c.error
          ? 'failed'
          : m.skipped
            ? 'skipped'
            : m.result === 'success'
              ? 'passed'
              : 'failed'
        if (m.hidden && !c.error) this.cases.delete(m.testID)
      }
    })
    this.child.stderr.on('data', (b) => {
      this.output = (this.output + b).slice(-8000)
    })
    this.child.on('error', (e) => {
      this.output = e.message
      this.state = 'failed'
    })
    this.child.on('close', (code) => {
      if (reportDir) {
        try {
          this.coverage = coverageReport(readFileSync(reportPath, 'utf8'))
        } catch {
          this.output += '\nCoverage report unavailable'
        } finally {
          rmSync(reportDir, { recursive: true, force: true })
        }
      }
      if (this.state === 'running')
        this.state = code === 0 ? 'passed' : 'failed'
    })
  }
  stop() {
    if (this.state === 'running') {
      this.state = 'cancelled'
      this.child.kill()
    }
  }
}
