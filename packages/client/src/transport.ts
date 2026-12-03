import {
  PROTOCOL_VERSION,
  createMessage,
  decode,
  encode,
  type AnyEnvelope,
  type AppToServerMessages,
  type HelloPayload,
  type MessageMap,
} from '@rn-debug-kit/protocol'

/** The subset of the WebSocket API the transport uses (RN global, browser, or the `ws` package). */
export interface SocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
}

export type SocketFactory = (url: string) => SocketLike

export interface TransportOptions {
  url: string
  hello: HelloPayload
  createSocket: SocketFactory
  onMessage: (message: AnyEnvelope) => void
  /** Called once when the server refuses the connection; the transport stops retrying. */
  onRejected?: (reason: string) => void
  /**
   * Called once after `unreachableAfter` failed attempts in a row (the server
   * isn't running, or runs on another port). Re-armed after a successful connection.
   */
  onUnreachable?: (attempts: number) => void
  unreachableAfter?: number
  warn?: (...args: unknown[]) => void
  /** Messages kept while disconnected; the oldest are dropped beyond this. */
  maxQueue?: number
  minBackoffMs?: number
  maxBackoffMs?: number
}

type OutgoingType = Exclude<keyof AppToServerMessages, 'hello'>

const OPEN = 1

/**
 * Keeps one WebSocket to the dev server alive: handshake, exponential-backoff
 * reconnects, and a bounded queue so events raised while offline are delivered later.
 */
export class Transport {
  private socket: SocketLike | null = null
  private ready = false
  private stopped = true
  private attempts = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private queue: string[] = []
  private reportedUnreachable = false
  private readonly maxQueue: number
  private readonly minBackoff: number
  private readonly maxBackoff: number

  constructor(private readonly options: TransportOptions) {
    this.maxQueue = options.maxQueue ?? 1000
    this.minBackoff = options.minBackoffMs ?? 500
    this.maxBackoff = options.maxBackoffMs ?? 10_000
  }

  get connected(): boolean {
    return this.ready
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    this.ready = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onopen = socket.onclose = socket.onmessage = null
      // Some implementations emit an error when closing a socket that is still connecting.
      socket.onerror = () => {}
      try {
        socket.close()
      } catch {
        // already closed
      }
    }
  }

  send<T extends OutgoingType>(type: T, payload: AppToServerMessages[T]): void {
    const frame = encode(createMessage(type, payload as MessageMap[T]) as AnyEnvelope)
    if (this.ready && this.socket && this.socket.readyState === OPEN) {
      this.socket.send(frame)
      return
    }
    this.queue.push(frame)
    if (this.queue.length > this.maxQueue) this.queue.splice(0, this.queue.length - this.maxQueue)
  }

  private open(): void {
    let socket: SocketLike
    try {
      socket = this.options.createSocket(this.options.url)
    } catch (error) {
      this.options.warn?.('[rn-debug-kit] could not open socket', error)
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    socket.onopen = () => {
      socket.send(encode(createMessage('hello', this.options.hello)))
    }
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      const result = decode(event.data)
      if (!result.ok) {
        this.options.warn?.('[rn-debug-kit] ignored message:', result.error)
        return
      }
      const message = result.message
      if (message.type === 'hello.ack') {
        if (!message.payload.accepted) {
          const reason = message.payload.reason ?? 'refused by server'
          this.stop()
          this.options.onRejected?.(reason)
          return
        }
        this.ready = true
        this.attempts = 0
        this.reportedUnreachable = false
        this.flush()
        return
      }
      this.options.onMessage(message)
    }
    socket.onerror = () => {
      // onclose follows and handles reconnecting.
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      this.ready = false
      this.scheduleReconnect()
    }
  }

  private flush(): void {
    const socket = this.socket
    if (!socket) return
    const pending = this.queue
    this.queue = []
    for (const frame of pending) socket.send(frame)
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return
    const delay = Math.min(this.maxBackoff, this.minBackoff * 2 ** this.attempts)
    this.attempts += 1
    if (!this.reportedUnreachable && this.attempts >= (this.options.unreachableAfter ?? 3)) {
      this.reportedUnreachable = true
      try {
        this.options.onUnreachable?.(this.attempts)
      } catch {
        // Diagnostics must not break reconnecting.
      }
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.stopped) this.open()
    }, delay)
  }
}

export { PROTOCOL_VERSION }
