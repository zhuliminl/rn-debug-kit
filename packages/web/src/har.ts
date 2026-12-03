import type { BodyPayload, CapturedRequest, Headers } from '@rn-debug-kit/protocol'

/** Header names whose values are replaced when exporting with redaction on. */
export const SENSITIVE_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-auth-token', 'x-csrf-token']
export const REDACTED = '[redacted]'

export interface HarOptions {
  redact: boolean
  creatorVersion: string
  /** Full bodies loaded on demand, by request key and part; used instead of truncated inline bodies. */
  fullBody?: (r: CapturedRequest, part: 'request' | 'response') => BodyPayload | undefined
}

interface HarHeader {
  name: string
  value: string
}

/**
 * Builds a HAR 1.2 log (readable by Chrome DevTools, Charles, Proxyman…).
 * Truncated bodies are exported as captured and say so in a comment.
 */
export function toHar(requests: CapturedRequest[], options: HarOptions) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'rn-debug-kit', version: options.creatorVersion },
      pages: [],
      entries: requests.map((r) => entry(r, options)),
    },
  }
}

function entry(r: CapturedRequest, options: HarOptions) {
  const res = r.response
  const requestBody = pickBody(r.request.body, options.fullBody?.(r, 'request'))
  const responseBody = pickBody(res?.body, options.fullBody?.(r, 'response'))
  const time = res ? Math.max(0, res.endedAt - r.request.startedAt) : 0
  const comments: string[] = []
  if (!res) comments.push('No response was received before export.')
  else if (res.error) comments.push(res.error)
  if (r.request.mockRuleId) comments.push(`Served by rn-debug-kit mock ${r.request.mockRuleId}.`)

  // HAR sizes are bytes. Complete text bodies are measured here; captured sizes are bytes too.
  const requestSize = bodySize(requestBody)
  const responseSize = bodySize(responseBody)
  const requestMime = headerValue(r.request.headers, 'content-type') ?? requestBody?.contentType ?? ''
  const responseMime = (res && headerValue(res.headers, 'content-type')) ?? responseBody?.contentType ?? ''

  return {
    startedDateTime: new Date(r.request.startedAt).toISOString(),
    time,
    request: {
      method: r.request.method,
      url: r.request.url,
      // The protocol version isn't captured; an empty string means unknown.
      httpVersion: '',
      cookies: [],
      headers: headers(r.request.headers, options.redact),
      queryString: queryPairs(r.request.url),
      headersSize: -1,
      bodySize: requestSize,
      ...(requestBody && requestBody.kind !== 'omitted' && requestBody.data !== undefined
        ? { postData: requestBody.summary === 'form-data' ? formParams(requestBody.data, requestMime) : { mimeType: requestMime, text: requestBody.data, ...truncationComment(requestBody) } }
        : {}),
    },
    response: {
      status: res?.status ?? 0,
      statusText: '',
      httpVersion: '',
      cookies: [],
      headers: headers(res?.headers ?? {}, options.redact),
      content: {
        size: responseSize,
        mimeType: responseMime,
        ...(responseBody && responseBody.kind !== 'omitted' && responseBody.data !== undefined ? { text: responseBody.data } : {}),
        ...(responseBody?.kind === 'omitted' ? { comment: 'Body not captured (binary).' } : truncationComment(responseBody)),
      },
      redirectURL: (res && headerValue(res.headers, 'location')) ?? '',
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
    ...(comments.length ? { comment: comments.join(' ') } : {}),
  }
}

function bodySize(body: BodyPayload | undefined): number {
  if (!body) return 0
  // A form-data summary isn't the body that was sent; its size is unknown.
  if (body.summary) return -1
  // Measure complete text ourselves rather than trust the reported size, which
  // SDK builds before 0.1.0 filled with a character count.
  if (body.data !== undefined && !body.truncated && body.kind !== 'omitted') return byteLength(body.data)
  return typeof body.size === 'number' ? body.size : -1
}

/**
 * HAR's multipart form: one param per field (repeated names stay repeated),
 * files with their name and type. The multipart bytes themselves weren't captured.
 */
function formParams(summary: string | undefined, mimeType: string) {
  let fields: Record<string, unknown> = {}
  try {
    fields = JSON.parse(summary ?? '{}')
  } catch {
    fields = {}
  }
  const params: Array<{ name: string; value: string; fileName?: string; contentType?: string }> = []
  for (const [name, raw] of Object.entries(fields)) {
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      const file = typeof value === 'string' ? /^\[file (.+?)(?:, ([^,\]]+))?\]$/.exec(value) : null
      if (file) params.push({ name, value: '', fileName: file[1], ...(file[2] ? { contentType: file[2] } : {}) })
      else params.push({ name, value: typeof value === 'string' ? value : JSON.stringify(value) })
    }
  }
  return {
    mimeType: mimeType || 'multipart/form-data',
    params,
    comment: 'Fields reconstructed from FormData; the multipart body itself was not captured.',
  }
}

/** UTF-8 byte length. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Query parameters in their original order, repeated names included. */
export function queryPairs(url: string): Array<{ name: string; value: string }> {
  const q = url.split('#')[0].indexOf('?')
  if (q < 0) return []
  return url
    .split('#')[0]
    .slice(q + 1)
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf('=')
      return { name: decode(eq >= 0 ? pair.slice(0, eq) : pair), value: decode(eq >= 0 ? pair.slice(eq + 1) : '') }
    })
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value
  }
}

function pickBody(inline: BodyPayload | undefined, full: BodyPayload | undefined): BodyPayload | undefined {
  return full && full.kind !== 'omitted' ? full : inline
}

function truncationComment(body: BodyPayload | undefined): { comment?: string } {
  if (!body?.truncated) return {}
  return { comment: `Truncated: only the first ${body.data?.length ?? 0} characters of a ${body.size ?? '?'}-byte body were captured.` }
}

function headers(source: Headers, redact: boolean): HarHeader[] {
  return Object.entries(source).map(([name, value]) => ({
    name,
    value: redact && SENSITIVE_HEADERS.includes(name.toLowerCase()) ? REDACTED : value,
  }))
}

function headerValue(source: Headers, name: string): string | undefined {
  const key = Object.keys(source).find((k) => k.toLowerCase() === name)
  return key ? source[key] : undefined
}

export function harFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `rn-debug-kit-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.har`
}

/** Triggers a browser download of `content`. */
export function download(fileName: string, content: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
