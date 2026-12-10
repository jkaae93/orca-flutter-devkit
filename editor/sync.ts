import type {} from 'orca/frame'

export function startDartDocumentSession() {
  if (!orca.document) {
    throw new Error('orca.document is only available in custom editors')
  }
  return orca.document.session<string>({
    decode: (content) => (content.kind === 'text' ? content.text : ''),
    encode: (text) => ({ kind: 'text', text }),
    debounceMs: 200
  })
}
