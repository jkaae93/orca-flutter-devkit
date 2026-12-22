/** Hides values that look like secrets before text is offered to an AI. The person can still edit it. */
export function redact(text: string) {
  return text
    .replace(/(--dart-define(?:=|\s+)["']?[\w.-]+=)(?:"[^"]*"|'[^']*'|[^\s"']+)/g, '$1[hidden]')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [hidden]')
    .replace(
      /((?:api[-_]?key|access[-_]?key|token|secret|passw(?:or)?d|authorization|cookie|session[-_]?id)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|(?!\s|(?:Bearer|Basic)\s)[^\s,;)}\]]+)/gi,
      '$1[hidden]'
    )
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[hidden]')
    .replace(/\b(?:AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|gh[a-z]_\w{20,}|sk-[\w-]{20,}|xox[a-z]-[\w-]{10,})/g, '[hidden]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '[email]')
}
