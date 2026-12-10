import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  indexWorkspaceDartSymbols,
  readWorkspaceDependencies,
  scanWorkspaceArbFiles
} from './dart-index'
import type {
  AnalyzeIssue,
  AnalyzeSeverity,
  ArbFileSummary,
  DartSymbol,
  FlutterDevice,
  PubDependency
} from './protocol'

export interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface CliRunner {
  run(
    command: string,
    args: string[],
    options?: { cwd?: string; stdin?: string; timeoutMs?: number }
  ): Promise<CommandResult>
  inspectProject(workspacePath: string): { isFlutterProject: boolean; packageName: string | null }
  indexSymbols?(workspacePath: string): DartSymbol[]
  readDependencies?(workspacePath: string): PubDependency[]
  scanArbFiles?(workspacePath: string): ArbFileSummary[]
}

export function spawnCli(
  command: string,
  args: string[],
  options: { cwd?: string; stdin?: string; timeoutMs?: number } = {}
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
        }, options.timeoutMs)
      : undefined

    const finish = (result: CommandResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      finish({ code, stdout, stderr, timedOut })
    })

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin)
    }
    child.stdin.end()
  })
}

export function inspectPubspec(workspacePath: string): {
  isFlutterProject: boolean
  packageName: string | null
} {
  const pubspecPath = join(workspacePath, 'pubspec.yaml')
  if (!existsSync(pubspecPath)) {
    return { isFlutterProject: false, packageName: null }
  }
  try {
    const content = readFileSync(pubspecPath, 'utf8')
    const nameMatch = content.match(/^\s*name:\s*([^\s#]+)/m)
    const isFlutter =
      /(^|\n)\s*flutter\s*:/m.test(content) || /\bsdk:\s*flutter\b/m.test(content)
    return {
      isFlutterProject: isFlutter,
      packageName: nameMatch ? nameMatch[1].replace(/^['"]|['"]$/g, '') : null
    }
  } catch {
    return { isFlutterProject: false, packageName: null }
  }
}

export const defaultCliRunner: CliRunner = {
  run: spawnCli,
  inspectProject: inspectPubspec,
  indexSymbols: indexWorkspaceDartSymbols,
  readDependencies: readWorkspaceDependencies,
  scanArbFiles: scanWorkspaceArbFiles
}

export function parseFlutterDevices(stdout: string): FlutterDevice[] {
  const start = stdout.indexOf('[')
  const end = stdout.lastIndexOf(']')
  if (start === -1 || end === -1 || end < start) {
    return []
  }
  const raw = JSON.parse(stdout.slice(start, end + 1)) as unknown
  if (!Array.isArray(raw)) return []
  const devices: FlutterDevice[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.id !== 'string' || typeof rec.name !== 'string') continue
    devices.push({
      id: rec.id,
      name: rec.name,
      targetPlatform: typeof rec.targetPlatform === 'string' ? rec.targetPlatform : 'unknown',
      emulator: Boolean(rec.emulator),
      sdk: typeof rec.sdk === 'string' ? rec.sdk : ''
    })
  }
  return devices
}

function normalizeSeverity(raw: string): AnalyzeSeverity {
  const lower = raw.trim().toLowerCase()
  if (lower === 'error') return 'error'
  if (lower === 'warning') return 'warning'
  return 'info'
}

export function parseAnalyzeOutput(output: string, workspacePath: string | null): AnalyzeIssue[] {
  const issues: AnalyzeIssue[] = []
  const lines = output.split(/\r?\n/)

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line) continue

    // Format 1: `dart analyze --format=machine`
    // SEVERITY|TYPE|ERROR_CODE|FILE_PATH|LINE|COLUMN|LENGTH|MESSAGE
    const parts = line.split('|')
    if (parts.length >= 8 && /^(ERROR|WARNING|INFO)$/i.test(parts[0])) {
      const severity = normalizeSeverity(parts[0])
      const code = parts[2].trim().toLowerCase()
      const rawFile = parts[3].trim()
      const file = workspacePath ? relative(workspacePath, rawFile) || rawFile : rawFile
      const lineNum = Number.parseInt(parts[4], 10) || 1
      const colNum = Number.parseInt(parts[5], 10) || 1
      const message = parts.slice(7).join('|').trim()
      issues.push({
        id: `${file}:${lineNum}:${colNum}:${code}:${index}`,
        severity,
        code,
        message,
        file,
        line: lineNum,
        column: colNum
      })
      continue
    }

    // Format 2: `flutter analyze` human-readable output
    // `   info • Unused import • lib/main.dart:3:8 • unused_import`
    const bulletMatch = line.match(
      /^(error|warning|info)\s+[•-]\s+(.+?)\s+[•-]\s+(.+?):(\d+):(\d+)\s+[•-]\s+(\S+)$/i
    )
    if (bulletMatch) {
      const [, sev, message, rawFile, lineStr, colStr, code] = bulletMatch
      const file = workspacePath ? relative(workspacePath, rawFile) || rawFile : rawFile
      const lineNum = Number.parseInt(lineStr, 10) || 1
      const colNum = Number.parseInt(colStr, 10) || 1
      issues.push({
        id: `${file}:${lineNum}:${colNum}:${code}:${index}`,
        severity: normalizeSeverity(sev),
        code: code.toLowerCase(),
        message: message.trim(),
        file,
        line: lineNum,
        column: colNum
      })
    }
  }

  return issues
}

export function buildFlutterRunCommand(
  flutterPath: string,
  deviceId: string | null,
  extraArgs: string
): string {
  const parts = [shellQuoteIfNeeded(flutterPath), 'run']
  if (deviceId) {
    parts.push('-d', shellQuoteIfNeeded(deviceId))
  }
  const trimmedExtra = extraArgs.trim()
  if (trimmedExtra) {
    parts.push(trimmedExtra)
  }
  return parts.join(' ')
}

export function shellQuoteIfNeeded(value: string): string {
  if (/^[a-zA-Z0-9_./:@=-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}
