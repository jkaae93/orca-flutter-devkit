// Dart Tooling Daemon routes Editor.navigateToCode requests from DevTools.
export function connectInspector(
  endpoint: string,
  reveal: (uri: string, line: number, column: number) => Promise<void>,
  state: (value: boolean) => void
) {
  const url = new URL(endpoint)
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    return
  const ws = new WebSocket(url)
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'registerService',
        params: { service: 'Editor', method: 'navigateToCode' }
      })
    )
  ws.onclose = () => state(false)
  ws.onerror = () => state(false)
  ws.onmessage = async (e) => {
    let msg
    try {
      msg = JSON.parse(String(e.data))
    } catch {
      return
    }
    if (msg.id === 1 && !msg.method) {
      state(!msg.error)
      return
    }
    if (msg.method !== 'Editor.navigateToCode' || msg.id == null) return
    let reply
    try {
      if (!String(msg.params?.uri).startsWith('file:'))
        throw Error('A local file URI is required')
      await reveal(
        msg.params.uri,
        Math.max(0, (msg.params.line ?? 1) - 1),
        Math.max(0, (msg.params.column ?? 1) - 1)
      )
      reply = { result: { type: 'Success' } }
    } catch (e) {
      reply = { error: { code: 144, message: String(e) } }
    }
    if (ws.readyState === 1)
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }))
  }
  return ws
}
