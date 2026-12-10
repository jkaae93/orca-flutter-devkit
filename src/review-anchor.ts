import type { Attachment } from './review-types'

/** Prefer matching context. A unique surviving selection can move independently of its neighbours. */
export function locateSelection(
  source: string,
  anchor: Attachment
): number | null {
  if (!anchor.text) return null
  const full = anchor.prefix + anchor.text + anchor.suffix
  const match = source.indexOf(full)
  if (match >= 0 && source.indexOf(full, match + 1) < 0)
    return match + anchor.prefix.length
  const start = source.indexOf(anchor.text)
  return start >= 0 && source.indexOf(anchor.text, start + 1) < 0 ? start : null
}
