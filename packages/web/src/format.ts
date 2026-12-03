import type { BodyPayload, CapturedRequest } from '@rn-debug-kit/protocol'

export function requestKey(r: { clientId: string; id: string }): string {
  return `${r.clientId}/${r.id}`
}

export function splitUrl(url: string): { origin: string; path: string } {
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)(.*)$/i.exec(url)
  return match ? { origin: match[1], path: match[2] || '/' } : { origin: '', path: url }
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`
}

export function formatSize(size: number | undefined): string {
  if (size === undefined) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

export function formatTime(timestamp: number): string {
  const d = new Date(timestamp)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

export type StatusTone = 'pending' | 'ok' | 'redirect' | 'client-error' | 'server-error' | 'failed'

export function statusTone(r: CapturedRequest): StatusTone {
  const res = r.response
  if (!res) return 'pending'
  if (res.error || res.status === 0) return 'failed'
  if (res.status >= 500) return 'server-error'
  if (res.status >= 400) return 'client-error'
  if (res.status >= 300) return 'redirect'
  return 'ok'
}

export function statusLabel(r: CapturedRequest): string {
  const res = r.response
  if (!res) return '…'
  if (res.timedOut) return 'timeout'
  if (res.status === 0) return res.error === 'Aborted' ? 'aborted' : 'failed'
  return String(res.status)
}

/** Pretty-prints JSON bodies; anything else (including truncated JSON) is returned as-is. */
export function prettyBody(body: BodyPayload): string {
  const data = body.data ?? ''
  if (body.kind !== 'json' || body.truncated) return data
  try {
    return JSON.stringify(JSON.parse(data), null, 2)
  } catch {
    return data
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Builds a cURL command for the request. `body` overrides the captured request
 * body (e.g. with a full body loaded on demand); a truncated body is marked.
 */
export function toCurl(r: CapturedRequest, body: BodyPayload | undefined = r.request.body): string {
  const parts = ['curl']
  const method = r.request.method
  // The method comes from the app; quote it unless it is a plain HTTP token.
  if (method !== 'GET') parts.push('-X', /^[A-Za-z]+$/.test(method) ? method : shellQuote(method))
  for (const [name, value] of Object.entries(r.request.headers)) parts.push('-H', shellQuote(`${name}: ${value}`))
  if (body && body.kind !== 'omitted' && body.data !== undefined) {
    parts.push('--data-raw', shellQuote(body.data + (body.truncated ? '…[truncated]' : '')))
  }
  parts.push(shellQuote(r.request.url))
  return parts.join(' ')
}

export function matchesFilter(r: CapturedRequest, filter: string): boolean {
  if (!filter) return true
  const needle = filter.toLowerCase()
  return (
    r.request.url.toLowerCase().includes(needle) ||
    r.request.method.toLowerCase() === needle ||
    statusLabel(r) === needle
  )
}
