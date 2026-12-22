import type {} from 'orca/frame'
import { locateSelection } from '../src/review-anchor'
import type { Review } from '../src/review-types'
import type { CodeSurface, CommentMark } from './surface'
import { redact } from '../src/redact'
import type { Verification, verifier } from './verify'

type Scope = { workspaceId: string; root: string }
type Batch = {
  id: string
  serial: string
  state: string
  gap: number
  rows: { seq: number; text: string }[]
}
export function reviewUI(
  host: HTMLElement,
  editor?: CodeSurface,
  verify?: ReturnType<typeof verifier>
) {
  const ko = orca.locale?.startsWith('ko')
  const t = (en: string, kr: string) => (ko ? kr : en)
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    parent: HTMLElement,
    label = ''
  ) => {
    const node = document.createElement(tag)
    node.textContent = label
    parent.append(node)
    return node
  }
  let scope: Scope
  let pendingSubmission: { payload: string; id: string } | undefined
  let disposed = false
  let snapshot: Review['code'] = null
  let base = ''
  let parentId: string | undefined
  async function hash(text: string) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(text)
    )
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
  }
  let stream = ''
  let after = 0
  let rows: Batch['rows'] = []
  let current: Review | undefined
  let sending = false
  let historySignature = ''
  const picked = new Map<number, string>()
  const call = async <T>(name: string, input: object = {}): Promise<T> =>
    (await orca.plugin.request('review.' + name, {
      ...scope,
      ...input
    } as never)) as T
  const status = make('output', host)
  status.setAttribute('role', 'status')
  const error = (e: unknown) => {
    status.textContent = e instanceof Error ? e.message : String(e)
  }
  const button = (parent: HTMLElement, label: string, fn: () => unknown) => {
    const b = make('button', parent, label)
    b.onclick = () => {
      void Promise.resolve().then(fn).catch(error)
    }
    return b
  }
  const header = make('header', host)
  const title = make('strong', header)
  function view(historyOnly: boolean) {
    host.dataset.view = historyOnly ? 'history' : 'question'
    title.textContent = historyOnly ? t('Question history', '질문 기록') : t('Ask about code', '코드 질문')
    host.hidden = false
  }
  const close =
    editor &&
    button(header, t('Close', '닫기'), () => {
      host.hidden = true
      editor.focus()
    })
  const composer = make('section', host)
  composer.className = 'review-composer'
  const workspace = make('small', composer)
  workspace.hidden = true
  const path = make('input', composer)
  path.placeholder = t(
    'Confirm relative Dart file path',
    '현재 Dart 파일의 상대 경로를 입력하세요'
  )
  path.setAttribute('aria-label', path.placeholder)
  path.hidden = !editor
  document.addEventListener('dart-bound',e=>{path.value=(e as CustomEvent<string>).detail;path.hidden = !!path.value;markers()})
  const code = make('pre', composer)
  const question = make('textarea', composer)
  question.placeholder = t('What would you like to know about this code?', '이 코드에서 궁금한 점을 입력하세요')
  question.setAttribute('aria-label', t('Question', '질문'))
  composer.append(path)
  const actions = make('div', composer)
  actions.className = 'review-actions'
  const attachments = make('details', composer)
  const attachmentLabel = make('summary', attachments)
  function attachmentCount() {
    const count = logs.value.trim() ? logs.value.trim().split(/\r?\n/).length : 0
    attachmentLabel.textContent = count ? t('Attached logs','첨부 로그') + ' (' + count + ')' : t('Attach logs', '로그 첨부')
  }
  const logSection = make('details', attachments)
  logSection.open = !editor
  make('summary', logSection, t('Select from Android device', 'Android 기기에서 로그 선택'))
  const device = make('select', logSection)
  device.setAttribute('aria-label', 'Android')
  const app = make('select', logSection)
  app.setAttribute('aria-label', t('App', '앱'))
  const controls = make('div', logSection)
  const filter = make('input', logSection)
  filter.placeholder = t(
    'Filter device logs (tag, PID, text)',
    '기기 로그 필터 (태그, PID, 텍스트)'
  )
  const severity = make('select', logSection)
  severity.setAttribute('aria-label', t('Log priority', '로그 레벨'))
  const list = make('select', logSection)
  list.multiple = true
  list.size = 7
  list.setAttribute('aria-label', 'Logcat')
  const logs = make('textarea', attachments)
  logs.oninput = attachmentCount
  attachmentCount()
  logs.placeholder = t(
    'Attached logs · edit before sending',
    '첨부 로그 · 전송 전 편집'
  )
  const options = make('details',composer)
  make('summary',options,t('Agent options','에이전트 설정'))
  const target = make('select', options)
  target.setAttribute('aria-label', t('Agent', '에이전트'))
  const choice = (el: HTMLSelectElement, value: string, label: string) => {
    const op = make('option', el, label)
    op.value = value
  }
  choice(
    target,
    'codex-readonly',
    t('Codex · new read-only request', 'Codex · 새 읽기 전용 요청')
  )
  for (const level of ['All', 'V', 'D', 'I', 'W', 'E', 'F'])
    choice(
      severity,
      level,
      level === 'All' ? t('All priorities', '모든 레벨') : level
    )
  severity.onchange = () => {
    pageOffset = 0
    render()
  }
  let pageOffset = 0
  button(logSection, t('Older', '이전 로그'), () => {
    pageOffset += 160
    render()
  })
  button(logSection, t('Newer', '다음 로그'), () => {
    pageOffset = Math.max(0, pageOffset - 160)
    render()
  })
  const answerBox = make('pre', composer)
  const references = make('div', composer)
  const verification = make('div', composer)
  verification.className = 'review-verification'
  verification.setAttribute('role', 'status')
  const recordActions = make('div',composer)
  recordActions.hidden = true
  const records = make('section',host)
  records.className='review-records'
  const resolvedLabel = make('label', records)
  const showResolved = make('input', resolvedLabel)
  showResolved.type = 'checkbox'
  resolvedLabel.append(t('Show resolved', '해결된 댓글 보기'))
  showResolved.onchange = () => {
    historySignature = ''
  }
  const history = make('div', records)
  const emptyHistory = make('small',records,t('No questions yet','아직 질문 기록이 없습니다'))
  let paused = false
  let pins: Review[] = []

  let serial = ''
  function render() {
    if (paused) return
    list.replaceChildren()
    const matching = rows.filter(
      (row) =>
        row.text.toLowerCase().includes(filter.value.toLowerCase()) &&
        (severity.value === 'All' ||
          /^\S+\s+\S+\s+\d+\s+\d+\s+([VDIWEF])\s/.exec(row.text)?.[1] ===
            severity.value)
    )
    pageOffset = Math.min(pageOffset, Math.max(0, matching.length - 1))
    const end = matching.length - pageOffset
    for (const row of matching.slice(Math.max(0, end - 160), end)) {
      choice(list, String(row.seq), row.text)
      list.lastElementChild!.setAttribute('title', row.text)
      list.options[list.length - 1].selected = picked.has(row.seq)
    }
  }
  filter.oninput = () => {
    pageOffset = 0
    render()
  }
  list.onchange = () => {
    for (const op of Array.from(list.options)) {
      if (op.selected) picked.set(Number(op.value), op.text)
      else picked.delete(Number(op.value))
    }
  }
  function batch(b: Batch | null) {
    if (!b) return
    if (b.id !== stream) {
      rows = []
      pageOffset = 0
      picked.clear()
      after = 0
      stream = b.id
    }
    serial = b.serial
    if (b.gap > 0)
      status.textContent =
        t('Skipped rows', '버퍼에서 유실된 행') + ' · ' + b.gap
    const fresh = b.rows.filter((row) => row.seq > after)
    rows = rows.concat(fresh).slice(-5000)
    after = fresh.at(-1)?.seq ?? after
    device.title = b.state
    streamStatus.textContent = b.serial + ' · ' + b.state
    if (fresh.length) render()
  }
  async function loadApps() {
    app.replaceChildren()
    if (!device.value) return
    const apps = await call<{ uid: string; name: string }[]>('apps', {
      serial: device.value
    })
    for (const a of apps) choice(app, a.uid, a.name)
    choice(app, '', t('Entire device', '기기 전체'))
  }
  device.onchange = () => {
    void loadApps().catch(error)
  }
  const streamStatus = make('small', controls)
  button(controls, t('Devices', '기기 조회'), async () => {
    const ids = await call<string[]>('devices')
    device.replaceChildren()
    for (const id of ids) choice(device, id, id)
    await loadApps()
    if (!ids.length)
      status.textContent = t(
        'No connected Android device',
        '연결된 Android 기기가 없습니다'
      )
  })
  button(controls, t('Start device log', '기기 로그 시작'), async () => {
    if (!device.value) throw Error(t('Select a device', '기기를 선택하세요'))
    batch(
      await call('logs', {
        action: 'start',
        serial: device.value,
        uid: app.value,
        after,
        streamId: stream
      })
    )
  })
  button(controls, t('Stop', '중지'), async () =>
    batch(await call('logs', { action: 'stop', after, streamId: stream }))
  )
  const pause = button(controls, t('Pause view', '표시 일시정지'), () => {
    paused = !paused
    pause.textContent = paused
      ? t('Resume view', '표시 재개')
      : t('Pause view', '표시 일시정지')
    render()
  })
  button(controls, t('Attach selected', '선택 행 첨부'), () => {
    if (picked.size > 200)
      throw Error(t('Select up to 200 rows', '최대 200행을 선택하세요'))
    if (!picked.size) return
    logs.value +=
      (logs.value ? '\n' : '') +
      '[' +
      serial +
      ']\n' +
      [...picked]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .join('\n')
    picked.clear()
    attachmentCount()
    render()
  })
  button(
    controls,
    t('Share attached logs with editor', '첨부 로그를 에디터로 공유'),
    async () => {
      await call('attachment', { text: logs.value })
      status.textContent = t(
        'Available in this workspace',
        '이 워크스페이스에서 가져올 수 있습니다'
      )
    }
  )
  const importLogs = button(attachments, t('Import shared logs', 'Flutter 패널의 공유 로그 가져오기'), async () => {
    logs.value = await call<string>('attachment')
    attachmentCount()
    if (!logs.value) status.textContent=t('No shared logs in this workspace','워크스페이스에 공유된 로그가 없습니다')
  })
  attachments.insertBefore(importLogs,logSection)
  button(controls, t('Recent error', '최근 오류'), () => {
    let index = rows.length - 1
    while (index >= 0 && !/\s[EF]\s+[^:]+:/.test(rows[index].text)) index--
    if (index < 0)
      throw Error(t('No error in buffer', '버퍼에 오류가 없습니다'))
    const row = rows[index]
    const header = /^\S+\s+\S+\s+(\d+)\s+(\d+)/
    const pid = header.exec(row.text)
    let first = index
    while (
      pid &&
      first > 0 &&
      index - first < 49 &&
      header
        .exec(rows[first - 1].text)
        ?.slice(1)
        .join('/') === pid.slice(1).join('/')
    )
      first--
    logs.value +=
      '\n[' +
      serial +
      ']\n' +
      rows
        .slice(first, index + 1)
        .map((r) => r.text)
        .join('\n')
    attachmentCount()
  })
  async function targets() {
    const choices = await call<{ id: string; title: string }[]>('chats')
    while (target.options.length > 1) target.remove(1)
    for (const chat of choices) choice(target, chat.id, 'Orca · ' + chat.title)
  }
  button(options, t('Refresh chats', '채팅 조회'), targets)
  async function send(suggest: boolean) {
    if (sending || current?.state === 'waiting') return
    if (snapshot && !path.value.trim()) throw Error(path.placeholder)
    if (!question.value.trim() || (!snapshot && !logs.value.trim()))
      throw Error(t('Add a question and evidence', '질문과 첨부가 필요합니다'))
    if (!scope) throw Error('WORKSPACE_UNAVAILABLE')
    if (suggest && (!snapshot || target.value !== 'codex-readonly'))
      throw Error(
        t(
          'Select code and read-only Codex',
          '코드와 읽기 전용 Codex를 선택하세요'
        )
      )
    sending = true
    try {
      const item: Review = {
        parentId,
        id: crypto.randomUUID(),
        question: question.value,
        code: snapshot
          ? {
              ...snapshot,
              path: path.value.trim(),
              bufferHash: snapshot.bufferHash || (await hash(base))
            }
          : null,
        logs: logs.value,
        target: target.value,
        answer: '',
        state: 'waiting',
        resolved: false
      }
      const payload = JSON.stringify([
        item.question,
        item.code,
        item.logs,
        item.parentId,
        item.target,
        suggest
      ])
      if (pendingSubmission?.payload === payload) item.id = pendingSubmission.id
      pendingSubmission = { payload, id: item.id }
      await call('ask', { item, suggest })
      pendingSubmission = undefined
      current = item
      actions.hidden = true
      question.readOnly = true
      references.replaceChildren()
      answerBox.textContent = t('Waiting for reply…', '응답 대기 중…')
      status.textContent = ''
    } finally {
      sending = false
    }
  }
  button(actions, t('Ask', '질문'), () => send(false))
  if (editor) button(actions, t('Suggest edit', '수정 제안'), () => send(true))
  function display(r: Review) {
    current = r
    actions.hidden = true
    question.readOnly = true
    recordActions.hidden = r.state === 'waiting'
    showVerification()
    if (applySuggestion) applySuggestion.hidden = r.replacement === undefined
    answerBox.textContent =
      r.state === 'chat'
        ? t(
            'Sent. View the reply in the selected Orca chat.',
            '전송했습니다. 선택한 Orca 채팅에서 답변을 확인하세요.'
          )
        : r.answer || r.state
    references.replaceChildren()
    for (const ref of new Set(
      r.answer.match(/\[(?:CODE|L[1-9]\d*)\]/g) ?? []
    )) {
      if (ref === '[CODE]' && r.code)
        button(references, ref, () => {
          code.textContent = r.code!.text
          const c = r.anchor ?? r.code!
          const start =
            editor && path.value === c.path
              ? locateSelection(editor.value, c)
              : null
          if (editor && start !== null) {
            editor.focus()
            editor.setSelectionRange(start, start + c.text.length)
          } else code.scrollIntoView({ block: 'nearest' })
        })
      const line = Number(ref.slice(2, -1))
      const lines = r.logs.split('\n')
      if (line >= 1 && line <= lines.length)
        button(references, ref, () => {
          logs.value = r.logs
          const start = lines
            .slice(0, line - 1)
            .reduce((n, l) => n + l.length + 1, 0)
          attachments.open = true
          attachmentCount()
          logs.focus()
          logs.setSelectionRange(start, start + lines[line - 1].length)
        })
    }
    if (r.replacement !== undefined)
      answerBox.textContent += '\n\n− ' + r.code?.text + '\n+ ' + r.replacement
  }
  button(recordActions, t('Follow up', '후속 질문'), () => {
    if (!current) return
    actions.hidden = false
    question.readOnly = false
    parentId = current.id
    target.value = current.target
    if (current.code) {
      snapshot = { ...current.code }
      path.value = current.code.path
    }
    logs.value = current.logs
    attachmentCount()
    question.value = ''
    question.focus()
  })
  button(recordActions, t('Pin', '댓글 고정'), async () => {
    if (!current || current.state === 'waiting') return
    await call('save', { action: 'pin', item: current })
    status.textContent = t('Pinned', '고정했습니다')
  })
  const applySuggestion = editor &&
    button(recordActions, t('Apply suggestion', '제안 적용'), async () => {
      if (!current?.code || current.replacement === undefined) return
      const c = current.code
      const replacement = current.replacement
      const before = editor.value
      const digest = await hash(before)
      if (
        editor.readOnly ||
        editor.value !== before ||
        digest !== c.bufferHash ||
        path.value !== c.path ||
        editor.value.slice(c.start, c.start + c.text.length) !== c.text
      )
        throw Error(
          t(
            'Selection changed. Request another suggestion.',
            '코드가 변경되었습니다. 제안을 다시 요청하세요.'
          )
        )
      const id = current.id
      const apply = () => {
        if (editor.value !== before) throw Error(t('Document changed', '코드가 변경되었습니다'))
        editor.replace(c.start, c.start + c.text.length, replacement)
      }
      if (!verify) return apply()
      verifiedId = id
      await verify(apply, (result) => {
        verified = result
        if (current?.id === id) showVerification()
      })
    })
  let verifiedId = ''
  let verified: Verification | undefined
  function showVerification() {
    verification.replaceChildren()
    if (!verified || current?.id !== verifiedId) return
    if (verified.stale)
      make(
        'strong',
        verification,
        t('The code changed after this check', '이 결과를 확인한 뒤 코드가 바뀌었습니다')
      )
    make('small', verification, t('Analysis: ', '분석: ') + verified.analysis)
    make('small', verification, t('Tests: ', '테스트: ') + verified.tests)
    const { failure } = verified
    if (failure && !verified.stale)
      button(verification, t('Ask to fix this', '이 문제의 수정 요청'), () => {
        const c = current?.code
        if (!c || current?.replacement === undefined) return
        fix({ from: c.start, to: c.start + current.replacement.length, text: failure })
      })
  }
  const openPin = new WeakMap<Review, () => void>()
  function markers() {
    if (!editor) return
    const marks: CommentMark[] = []
    for (const r of pins) {
      const c = r.anchor ?? r.code
      if (!c || c.path !== path.value || r.resolved) continue
      const pos = locateSelection(editor.value, c)
      if (pos === null) continue
      let open = openPin.get(r)
      if (!open) {
        open = () => {
          view(false)
          question.value = r.question
          display(r)
          code.textContent = r.code?.text ?? ''
          logs.value = r.logs
          attachmentCount()
        }
        openPin.set(r, open)
      }
      marks.push({ line: editor.value.slice(0, pos).split('\n').length, title: r.question, open })
    }
    editor.setComments(marks)
  }
  path.oninput = markers
  editor?.on('input', () => requestAnimationFrame(markers))
  function capture() {
    if (!editor || editor.selectionEnd <= editor.selectionStart) return
    if(sending)return
    view(false)
    current = undefined
    actions.hidden = false
    question.readOnly = false
    answerBox.textContent = ''
    status.textContent = ''
    references.replaceChildren()
    showVerification()
    recordActions.hidden = true
    question.value = ''
    logs.value = ''
    attachmentCount()
    attachments.open = false
    logSection.open = false
    options.open = false
    base = editor.value
    const start = editor.selectionStart,
      end = editor.selectionEnd
    parentId = undefined
    snapshot = {
      bufferHash: '',
      path: path.value,
      text: base.slice(start, end),
      start,
      prefix: base.slice(Math.max(0, start - 128), start),
      suffix: base.slice(end, end + 128)
    }
    code.textContent = snapshot.text
    {
      const point = editor.caret()
      host.style.left =
        Math.max(
          4,
          Math.min(point.left, innerWidth - Math.min(460, innerWidth - 12) - 6)
        ) + 'px'
      host.style.top =
        Math.max(
          6,
          Math.min(point.top + 6, innerHeight - Math.min(420, innerHeight - 16))
        ) + 'px'
    }
    host.hidden = false
    question.focus()
  }
  /** Opens a question about broken code. Nothing is sent until the person presses a button. */
  function fix(problem: { from: number; to: number; text: string }) {
    if (!editor || sending) return
    editor.setSelectionRange(problem.from, problem.to)
    capture()
    question.value = t('Fix this problem.', '이 문제를 수정해 주세요.')
    logs.value = redact(problem.text)
    attachments.open = true
    attachmentCount()
  }
  if (editor) {
    const trigger = document.createElement('button')
    trigger.className = 'review-trigger'
    trigger.textContent = t('Ask about selection', '선택 영역 질문')
    trigger.hidden = true
    const tools = document.getElementById('language-tools')
    if (tools) button(tools,t('Question history','질문 기록'),()=>{
      host.style.removeProperty('left')
      host.style.removeProperty('top')
      view(true)
      close?.focus()
    })
    host.before(trigger)
    trigger.onmousedown = (e) => e.preventDefault()
    trigger.onclick = capture
    const syncTrigger = () => {
      trigger.hidden = !editor.focused || editor.selectionStart === editor.selectionEnd
      if (!trigger.hidden) {
        const point = editor.caret()
        trigger.style.left =
          Math.max(4, Math.min(point.left, innerWidth - 150)) + 'px'
        trigger.style.top =
          Math.max(4, Math.min(point.top, innerHeight - 30)) + 'px'
        trigger.style.right = 'auto'
      }
    }
    editor.on('selectionchange', syncTrigger)
    editor.on('focus', syncTrigger)
    editor.on('blur', () => { trigger.hidden = true })
    editor.on('keydown', (e) => {
      if (
        !e.isComposing &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k'
      ) {
        e.preventDefault()
        capture()
      }
    })
  }
  question.onkeydown = (e) => {
    if (e.isComposing) return
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      void send(false).catch(error)
    }
    if (e.key === 'Escape') close?.click()
  }
  async function poll() {
    try {
      if (!scope || (host.hidden && !pins.length)) return
      if(!host.hidden && host.dataset.view==='question' && attachments.open && logSection.open)batch(await call('logs', { action: 'read', after, streamId: stream }))
      type Summary = Pick<
        Review,
        'id' | 'question' | 'state' | 'resolved' | 'pinned' | 'rev'
      > & { path: string | null }
      const reviews = await call<Summary[]>('list')
      async function load(id: string) {
        const item = await call<Review | null>('get', { id })
        if (!item) throw Error('COMMENT_REMOVED')

        return item
      }
      const latest = reviews.find((r) => r.id === current?.id)
      if (
        latest &&
        (latest.state !== current?.state ||
          (latest.rev ?? 0) !== (current?.rev ?? 0))
      )
        { const updated = await load(latest.id); if(current?.id === updated.id) display(updated) }
      const signature = JSON.stringify([path.value, reviews])
      if (signature === historySignature) {
        markers()
        return
      }
      historySignature = signature
      pins = []
      for (const r of reviews.filter(
        (r) => r.pinned && !r.resolved && r.path === path.value
      ))
        pins.push(await load(r.id))
      markers()
      history.replaceChildren()
      for (const summary of reviews.filter(
        (r) => r.state !== 'waiting' && (!r.resolved || showResolved.checked)
      )) {
        const r = summary
        const line = make('div', history)
        button(
          line,
          (r.pinned ? '📌 ' : '') + (r.resolved ? '✓ ' : '') + r.question,
          async () => {
            const r = await load(summary.id)
            view(false)
            question.value = r.question
            display(r)
            logs.value = r.logs
            attachmentCount()
            code.textContent = r.code?.text ?? ''
            const c = r.anchor ?? r.code
            if (editor && c && path.value === c.path) {
              const start = locateSelection(editor.value, c)
              if (start === null)
                status.textContent = t(
                  'Select the new location and reattach',
                  '새 위치를 선택하고 댓글 위치를 재지정하세요'
                )
              else editor.setSelectionRange(start, start + c.text.length)
            }
          }
        )
        button(
          line,
          r.resolved ? t('Reopen', '재열기') : t('Resolve', '해결'),
          async () =>
            call('save', {
              action: 'pin',
              item: { ...(await load(r.id)), resolved: !r.resolved }
            })
        )
        if (editor && r.path)
          button(line, t('Reattach', '위치 재지정'), async () => {
            if (!snapshot || !path.value.trim())
              throw Error(t('Select code first', '먼저 코드를 선택하세요'))
            await call('save', {
              action: 'pin',
              item: {
                ...(await load(r.id)),
                anchor: { ...snapshot, path: path.value.trim() }
              }
            })
          })
        button(line, t('Delete', '삭제'), () =>
          call('save', { action: 'delete', item: { id: r.id, rev: r.rev } })
        )
      }
      emptyHistory.hidden = history.childElementCount > 0
    } catch (e) {
      error(e)
    } finally {
      if (!disposed) setTimeout(poll, 1200)
    }
  }
  window.addEventListener(
    'pagehide',
    () => {
      disposed = true
    },
    { once: true }
  )
  void call<Scope>('context')
    .then((s) => {
      scope = s
      workspace.textContent = s.root
      void poll()
    })
    .catch(error)
  return {
    fix,
    inline: (before: string, after: string) =>
      call<{ off: boolean; text: string }>('inline', { before, after })
  }
}
