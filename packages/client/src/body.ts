import type { BodyKind, BodyPart, BodyPayload } from '@rn-debug-kit/protocol'

export const DEFAULT_INLINE_LIMIT = 256 * 1024

const TEXTUAL = /json|text|xml|javascript|x-www-form-urlencoded|graphql/i

export function isTextualContentType(contentType: string | undefined): boolean {
  // Unknown content types are usually JSON APIs that forgot the header; try as text.
  return !contentType || TEXTUAL.test(contentType)
}

export function textBody(text: string, contentType: string | undefined, inlineLimit: number): { body: BodyPayload; full?: BodyPayload } {
  const kind: BodyKind = contentType && /json/i.test(contentType) ? 'json' : looksLikeJson(text) ? 'json' : 'text'
  const size = utf8Length(text)
  const full: BodyPayload = { kind, data: text, size, truncated: false, contentType }
  if (text.length <= inlineLimit) return { body: full }
  return { body: { kind, data: text.slice(0, inlineLimit), size, truncated: true, contentType }, full }
}

/** Size of a string encoded as UTF-8, without allocating (TextEncoder isn't available in every RN engine). */
export function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

export function omittedBody(contentType: string | undefined, size?: number): BodyPayload {
  return { kind: 'omitted', size, truncated: false, contentType }
}

function looksLikeJson(text: string): boolean {
  const first = text.trimStart()[0]
  if (first !== '{' && first !== '[') return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** Full bodies of truncated payloads, kept so the web UI can ask for them later. Oldest evicted first. */
export class BodyStore {
  private readonly entries = new Map<string, BodyPayload>()

  constructor(private readonly capacity = 50) {}

  put(id: string, part: BodyPart, body: BodyPayload): void {
    const key = `${part}:${id}`
    this.entries.delete(key)
    this.entries.set(key, body)
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string
      this.entries.delete(oldest)
    }
  }

  get(id: string, part: BodyPart): BodyPayload | undefined {
    return this.entries.get(`${part}:${id}`)
  }

  clear(): void {
    this.entries.clear()
  }
}
