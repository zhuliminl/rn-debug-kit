/**
 * Minimal stand-in for React Native's XMLHttpRequest. It follows the same event
 * order RN uses when a request completes: load/error/timeout/abort, then loadend.
 */
export class FakeXHR {
  static nextResponse: {
    status: number
    headers?: string
    body?: unknown
    fail?: 'error' | 'timeout' | 'abort'
  } = { status: 200, headers: '', body: '' }

  readyState = 0
  status = 0
  responseType = ''
  response: unknown = ''
  private listeners: Record<string, Array<(event: { type: string }) => void>> = {}
  private responseHeaders = ''
  sent: unknown

  openedMethod = ''
  openedUrl = ''
  requestHeaders: Array<[string, string]> = []

  /** React Native refuses open() unless the request is UNSENT; spec XHRs also allow it after DONE. */
  allowReopenAfterDone = false

  open(method: string, url: string) {
    if (this.readyState !== 0 && !(this.allowReopenAfterDone && this.readyState === 4)) throw new Error('Cannot open, already sending')
    this.openedMethod = method
    this.openedUrl = url
    this.requestHeaders = []
    this.readyState = 1
    this.status = 0
    this.responseHeaders = ''
    this.response = ''
  }
  setRequestHeader(name: string, value: string) {
    if (this.readyState !== 1) throw new Error('Request has not been opened')
    this.requestHeaders.push([name, value])
  }
  addEventListener(type: string, fn: (event: { type: string }) => void) {
    ;(this.listeners[type] ??= []).push(fn)
  }
  removeEventListener(type: string, fn: (event: { type: string }) => void) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn)
  }
  getAllResponseHeaders() {
    return this.responseHeaders
  }
  getResponseHeader(name: string) {
    const line = this.responseHeaders.split('\r\n').find((l) => l.toLowerCase().startsWith(name.toLowerCase() + ':'))
    return line ? line.slice(line.indexOf(':') + 1).trim() : null
  }
  get responseText() {
    if (this.responseType !== '' && this.responseType !== 'text') throw new Error('InvalidStateError')
    return this.response as string
  }
  send(data?: unknown) {
    if (this.readyState !== 1) throw new Error('Request has not been opened')
    this.sent = data
    const next = FakeXHR.nextResponse
    queueMicrotask(() => {
      this.readyState = 4
      if (next.fail) {
        this.emit(next.fail)
      } else {
        this.status = next.status
        this.responseHeaders = next.headers ?? ''
        this.response = next.body
        this.emit('load')
      }
      this.emit('loadend')
    })
  }
  /** Like EventTarget.dispatchEvent: listeners, then the on<type> handler. */
  dispatchEvent(event: { type: string }) {
    this.emit(event.type)
    ;(this as any)[`on${event.type}`]?.call(this, event)
    return true
  }
  private emit(type: string) {
    // No event argument: some XHR implementations don't pass one, and capture must cope.
    for (const fn of [...(this.listeners[type] ?? [])]) (fn as () => void)()
  }
}

export class FakeBlob {
  constructor(
    readonly text: string,
    readonly type: string,
  ) {}
  get size() {
    return this.text.length
  }
}

export class FakeFileReader {
  result: string | null = null
  error: unknown = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readAsText(blob: FakeBlob) {
    queueMicrotask(() => {
      this.result = blob.text
      this.onload?.()
    })
  }
}

export function freshXHRClass(): typeof FakeXHR {
  // A new subclass per test so prototype patches don't leak between tests.
  return class extends FakeXHR {}
}

export function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
