import type { Profile } from './ide-session'

/** Preserve quoted argument boundaries without running a shell. */
export function initialProfile(raw: string, device: string): Profile {
  return profileFromArgs(splitArgs(raw), device)
}
function splitArgs(raw: string) {
  const args: string[] = []
  let token = '',
    quote = '',
    started = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (!quote && /\s/.test(c)) {
      if (started) args.push(token)
      token = ''
      started = false
      continue
    }
    started = true
    if (c === quote) {
      quote = ''
      continue
    }
    if (!quote && (c === '"' || c === "'")) {
      quote = c
      continue
    }
    if (
      c === '\\' &&
      quote !== "'" &&
      i + 1 < raw.length &&
      /[\s"'\\]/.test(raw[i + 1])
    )
      token += raw[++i]
    else token += c
  }
  if (quote) throw Error('Unclosed quote in extraRunArgs')
  if (started) args.push(token)
  return args
}
/** Moves the arguments that a profile has fields for into those fields. */
export function profileFromArgs(args: string[], device: string): Profile {
  const p: Profile = {
    folder: '.',
    entry: 'lib/main.dart',
    device,
    flavor: '',
    mode: 'debug',
    args: [],
    autoReload: false
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i],
      equal = arg.indexOf('='),
      key = equal < 0 ? arg : arg.slice(0, equal)
    if (['--flavor', '--device-id', '-d', '--target', '-t'].includes(key)) {
      const value = equal < 0 ? args[++i] : arg.slice(equal + 1)
      if (!value) throw Error('Missing value for ' + key)
      if (key === '--flavor') p.flavor = value
      else if (key === '--target' || key === '-t') p.entry = value
      else p.device = value
    } else if (['--profile', '--debug', '--release'].includes(arg))
      p.mode = arg.slice(2)
    else if (arg !== '--machine') p.args.push(arg)
  }
  return p
}
