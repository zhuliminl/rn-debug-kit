import type {
  AppSession,
  CapturedLog,
  CapturedRequest,
  ConsoleEntryPayload,
  HelloPayload,
  NetworkRequestPayload,
  NetworkResponsePayload,
} from '@rn-debug-kit/protocol'

export interface StoreLimits {
  maxRequests: number
  maxLogs: number
  maxSessions: number
}

export const DEFAULT_LIMITS: StoreLimits = { maxRequests: 2000, maxLogs: 5000, maxSessions: 50 }

/** In-memory capture store. Oldest items are dropped when a buffer is full; nothing is persisted. */
export class Store {
  private readonly sessions = new Map<string, AppSession>()
  private readonly requests = new Map<string, CapturedRequest>()
  private logs: CapturedLog[] = []

  constructor(private readonly limits: StoreLimits = DEFAULT_LIMITS) {}

  connect(clientId: string, hello: HelloPayload, at = Date.now()): AppSession {
    const session: AppSession = { clientId, hello, connectedAt: at }
    this.sessions.delete(clientId)
    this.sessions.set(clientId, session)
    while (this.sessions.size > this.limits.maxSessions) {
      const oldest = [...this.sessions.values()].find((s) => s.disconnectedAt !== undefined)
      if (!oldest) break
      this.sessions.delete(oldest.clientId)
    }
    return session
  }

  disconnect(clientId: string, at = Date.now()): AppSession | undefined {
    const session = this.sessions.get(clientId)
    if (session) session.disconnectedAt = at
    return session
  }

  addRequest(clientId: string, request: NetworkRequestPayload): CapturedRequest {
    const key = keyOf(clientId, request.id)
    const existing = this.requests.get(key)
    const captured: CapturedRequest = { clientId, id: request.id, request, response: existing?.response }
    this.requests.delete(key)
    this.requests.set(key, captured)
    while (this.requests.size > this.limits.maxRequests) {
      this.requests.delete(this.requests.keys().next().value as string)
    }
    return captured
  }

  /** Returns undefined when the request was never seen or already evicted. */
  addResponse(clientId: string, response: NetworkResponsePayload): CapturedRequest | undefined {
    const captured = this.requests.get(keyOf(clientId, response.id))
    if (!captured) return undefined
    captured.response = response
    return captured
  }

  getRequest(clientId: string, id: string): CapturedRequest | undefined {
    return this.requests.get(keyOf(clientId, id))
  }

  addLog(clientId: string, entry: ConsoleEntryPayload): CapturedLog {
    const log: CapturedLog = { ...entry, clientId }
    this.logs.push(log)
    if (this.logs.length > this.limits.maxLogs) this.logs.splice(0, this.logs.length - this.limits.maxLogs)
    return log
  }

  clear(kind: 'requests' | 'logs'): void {
    if (kind === 'requests') this.requests.clear()
    else this.logs = []
  }

  listSessions(): AppSession[] {
    return [...this.sessions.values()]
  }

  listRequests(): CapturedRequest[] {
    return [...this.requests.values()]
  }

  listLogs(): CapturedLog[] {
    return [...this.logs]
  }
}

function keyOf(clientId: string, id: string): string {
  return `${clientId}\u0000${id}`
}
