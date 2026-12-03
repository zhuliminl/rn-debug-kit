import type { BodyPayload, Headers, NetworkRequestPayload, NetworkResponsePayload } from '@rn-debug-kit/protocol'
import { BodyStore, isTextualContentType, omittedBody, textBody } from './body'

export interface NetworkCaptureOptions {
  /** XMLHttpRequest constructor to patch; defaults to the global one. */
  XMLHttpRequest?: { prototype: any }
  /** FileReader constructor used to read blob responses (fetch uses blobs in RN). */
  FileReader?: new () => any
  shouldIgnore: (url: string) => boolean
  onRequest: (payload: NetworkRequestPayload) => void
  onResponse: (payload: NetworkResponsePayload) => void
  bodies: BodyStore
  inlineLimit: number
  nextId: () => string
  now?: () => number
  /** Record traffic. When false the patch only serves mocks. Default true. */
  capture?: boolean
  mocks?: MockRouter
}

/** Decides which requests are diverted to a mock. */
export interface MockRouter {
  /** URL to send the request to instead, or undefined to leave it alone. */
  route(method: string, url: string): { ruleId: string; url: string } | undefined
  /**
   * True until the first rule set arrives (shortly after the app starts) or the
   * wait times out. Requests opened meanwhile are held so the app's first calls
   * can be mocked too.
   */
  holding(): boolean
  /** Queues a held request's send; returns false if holding already ended (send now). */
  defer(send: () => void): boolean
}

interface ResponseSnapshot {
  responseType: string
  response: unknown
  responseText: unknown
  contentType: string | undefined
}

interface XhrState {
  method: string
  url: string
  /** Remaining open() arguments (async, user, password), passed on when the real open() runs. */
  openRest: unknown[]
  headers: Headers
  /** setRequestHeader calls in order, replayed when a held request is released. */
  headerCalls: Array<[string, string]>
  mockRuleId?: string
  aborted?: boolean
  /** open() was recorded but not yet performed; see installNetworkCapture. */
  held?: boolean
  /** send() was called on a held request and is waiting for release. */
  sendPending?: boolean
  id?: string
  error?: string
  timedOut?: boolean
}

const STATE = '__rnDebugKit'
const PATCHED = '__rnDebugKitPatched'

/**
 * Captures every XMLHttpRequest by patching the prototype. fetch and axios run
 * on XHR in React Native, so they are covered too. We deliberately don't use
 * React Native's XHRInterceptor: it holds a single set of callbacks that other
 * debugging tools also claim.
 *
 * Returns a function that restores the original methods.
 */
export function installNetworkCapture(options: NetworkCaptureOptions): () => void {
  const XHR = options.XMLHttpRequest ?? (globalThis as any).XMLHttpRequest
  if (!XHR?.prototype) return () => {}
  const proto = XHR.prototype
  if (proto[PATCHED]) return () => {}

  const now = options.now ?? Date.now
  const original = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send, abort: proto.abort }
  const capture = options.capture !== false
  const mocks = options.mocks

  // React Native's XHR refuses a second open(), so where a request goes is
  // decided once, when open() is called. If the mock rules haven't arrived yet
  // (right after start-up), open/setRequestHeader/send are only recorded and
  // performed together once the rules arrive or the short wait ends.
  proto.open = function (this: any, method: string, url: string | { toString(): string }, ...rest: unknown[]) {
    const state: XhrState = { method: String(method).toUpperCase(), url: String(url), openRest: rest, headers: {}, headerCalls: [] }
    this[STATE] = state
    if (mocks && safeCall(() => mocks.holding())) {
      state.held = true
      return
    }
    return openTowardsTarget(this, state)
  }

  proto.setRequestHeader = function (this: any, name: string, value: string) {
    const state: XhrState | undefined = this[STATE]
    if (state) {
      state.headers[name] = String(value)
      state.headerCalls.push([name, String(value)])
      if (state.held) return
    }
    return original.setRequestHeader.apply(this, arguments as any)
  }

  proto.abort = function (this: any) {
    const state: XhrState | undefined = this[STATE]
    if (state) state.aborted = true
    if (state?.held) {
      // Nothing reached the network. If the caller already sent, it waits for an
      // abort event (fetch rejects on it), so report the abort without sending.
      if (state.sendPending) {
        state.sendPending = false
        notifyAborted(this)
      }
      return
    }
    return original.abort?.apply(this, arguments as any)
  }

  function notifyAborted(xhr: any) {
    safeCall(() => original.abort?.call(xhr))
    // React Native's XHR fires readystatechange, abort and loadend from setReadyState(DONE).
    if (typeof xhr.setReadyState === 'function' && safeCall(() => (xhr.setReadyState(4), true))) return
    for (const type of ['abort', 'loadend']) {
      try {
        xhr.dispatchEvent(typeof Event === 'function' ? new Event(type) : { type })
      } catch {
        safeCall(() => xhr[`on${type}`]?.call(xhr, { type }))
      }
    }
  }

  proto.send = function (this: any, data?: unknown) {
    const xhr = this
    const state: XhrState | undefined = xhr[STATE]
    if (!state || state.id) return original.send.apply(xhr, arguments as any)
    const args = arguments
    const go = () => {
      state.sendPending = false
      if (state.aborted) return
      if (state.held) {
        state.held = false
        openTowardsTarget(xhr, state)
        for (const [name, value] of state.headerCalls) original.setRequestHeader.call(xhr, name, value)
      }
      if (capture && (state.mockRuleId || !safeIgnore(options, state.url))) {
        try {
          track(xhr, state, data)
        } catch {
          // Capture must never break the request.
        }
      }
      original.send.apply(xhr, args as any)
    }
    if (state.held && mocks && safeCall(() => mocks.defer(go))) {
      state.sendPending = true
      return
    }
    return go()
  }

  /** Calls the real open() with the mock URL when a rule matches, else the requested URL. */
  function openTowardsTarget(xhr: any, state: XhrState) {
    const target = mocks ? safeCall(() => mocks.route(state.method, state.url)) : undefined
    if (target) state.mockRuleId = target.ruleId
    return original.open.call(xhr, state.method, target ? target.url : state.url, ...state.openRest)
  }

  function track(xhr: any, state: XhrState, data: unknown) {
    const id = options.nextId()
    state.id = id
    const requestContentType = headerValue(state.headers, 'content-type')
    options.onRequest({
      id,
      method: state.method,
      url: state.url,
      headers: { ...state.headers },
      body: data == null ? undefined : requestBody(id, data, requestContentType),
      startedAt: now(),
      mockRuleId: state.mockRuleId,
    })

    // An XHR instance may be opened and sent again. These listeners belong to this
    // send only and are removed when it ends, and everything about the response is
    // read synchronously at loadend, before the instance can be reused.
    // One handler per event type, so nothing depends on the event object an XHR
    // implementation passes; each is guarded so capture can never throw into the app.
    const handlers: Record<string, () => void> = {
      error: () => {
        state.error = 'Network request failed'
      },
      timeout: () => {
        state.timedOut = true
        state.error = 'Timed out'
      },
      abort: () => {
        state.error = 'Aborted'
      },
      loadend: () => finish(),
    }
    const listeners = Object.entries(handlers).map(([type, handler]) => {
      const listener = () => {
        try {
          handler()
        } catch {
          // Capture must never break the request.
        }
      }
      xhr.addEventListener(type, listener)
      return [type, listener] as const
    })

    const finish = () => {
      listeners.forEach(([type, listener]) => safeCall(() => xhr.removeEventListener(type, listener)))
      const endedAt = now()
      const status = Number(xhr.status) || 0
      const failed = status === 0
      const snapshot: ResponseSnapshot = {
        responseType: xhr.responseType || '',
        response: safeCall(() => xhr.response),
        responseText: safeCall(() => xhr.responseText),
        contentType: headerFromXhr(xhr, 'content-type'),
      }
      const headers = failed ? {} : parseHeaders(safeCall(() => xhr.getAllResponseHeaders()) ?? '')
      const bodyPromise = failed ? Promise.resolve(undefined) : readResponseBody(snapshot, id).catch(() => undefined)
      bodyPromise.then((body) => {
        options.onResponse({
          id,
          status,
          headers,
          body,
          endedAt,
          error: failed ? state.error ?? 'Network request failed' : undefined,
          timedOut: state.timedOut || undefined,
        })
      })
    }
  }

  function requestBody(id: string, data: unknown, contentType: string | undefined): BodyPayload {
    if (typeof data === 'string') return keep(id, 'request', textBody(data, contentType, options.inlineLimit))
    // React Native's FormData keeps its fields in _parts.
    const parts = (data as any)?._parts
    if (Array.isArray(parts)) {
      // Repeated names (multi-file uploads, multi-selects) become arrays so no value is lost.
      const fields: Record<string, unknown> = {}
      const repeated = new Set<string>()
      for (const [key, raw] of parts as Array<[string, unknown]>) {
        const value = describeFormValue(raw)
        if (!(key in fields)) fields[key] = value
        else if (repeated.has(key)) (fields[key] as unknown[]).push(value)
        else {
          fields[key] = [fields[key], value]
          repeated.add(key)
        }
      }
      const result = textBody(JSON.stringify(fields, null, 2), 'application/json', options.inlineLimit)
      // A description of the fields, not the multipart bytes that were sent.
      for (const body of [result.body, result.full]) {
        if (!body) continue
        body.summary = 'form-data'
        delete body.size
      }
      return keep(id, 'request', result)
    }
    if (data instanceof URLSearchParamsCtor()) {
      return keep(id, 'request', textBody(String(data), 'application/x-www-form-urlencoded', options.inlineLimit))
    }
    const size = (data as any)?.size ?? (data as any)?.byteLength
    return omittedBody(contentType, typeof size === 'number' ? size : undefined)
  }

  async function readResponseBody(xhr: ResponseSnapshot, id: string): Promise<BodyPayload | undefined> {
    const contentType = xhr.contentType
    const type = xhr.responseType
    if (type === '' || type === 'text') {
      const text = xhr.responseText
      return typeof text === 'string' ? keep(id, 'response', textBody(text, contentType, options.inlineLimit)) : undefined
    }
    if (type === 'json') {
      const text = safeCall(() => JSON.stringify(xhr.response))
      return typeof text === 'string' ? keep(id, 'response', textBody(text, 'application/json', options.inlineLimit)) : undefined
    }
    if (type === 'blob') {
      const blob = xhr.response as any
      if (!blob) return undefined
      if (!isTextualContentType(contentType || blob.type) || !options.FileReader) {
        return omittedBody(contentType || blob.type, blob.size)
      }
      const text = await readBlobAsText(options.FileReader, blob)
      return keep(id, 'response', textBody(text, contentType || blob.type, options.inlineLimit))
    }
    const raw = xhr.response as any
    const size = raw?.byteLength ?? raw?.size
    return omittedBody(contentType, typeof size === 'number' ? size : undefined)
  }

  function keep(id: string, part: 'request' | 'response', result: { body: BodyPayload; full?: BodyPayload }): BodyPayload {
    if (result.full) options.bodies.put(id, part, result.full)
    return result.body
  }

  proto[PATCHED] = true
  return () => {
    proto.open = original.open
    proto.setRequestHeader = original.setRequestHeader
    proto.send = original.send
    proto.abort = original.abort
    delete proto[PATCHED]
  }
}

function safeIgnore(options: NetworkCaptureOptions, url: string): boolean {
  try {
    return options.shouldIgnore(url)
  } catch {
    return false
  }
}

function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

function readBlobAsText(FileReader: new () => any, blob: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

function describeFormValue(value: unknown): unknown {
  if (value && typeof value === 'object' && 'uri' in (value as any)) {
    const file = value as { uri: string; name?: string; type?: string }
    return `[file ${file.name ?? file.uri}${file.type ? `, ${file.type}` : ''}]`
  }
  return value
}

function URLSearchParamsCtor(): any {
  return typeof URLSearchParams === 'function' ? URLSearchParams : class Never {}
}

export function parseHeaders(raw: string): Headers {
  const headers: Headers = {}
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const name = line.slice(0, index).trim().toLowerCase()
    const value = line.slice(index + 1).trim()
    headers[name] = name in headers ? `${headers[name]}, ${value}` : value
  }
  return headers
}

function headerValue(headers: Headers, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
  return key ? headers[key] : undefined
}

function headerFromXhr(xhr: any, name: string): string | undefined {
  const value = safeCall(() => xhr.getResponseHeader(name))
  return typeof value === 'string' && value ? value : undefined
}
