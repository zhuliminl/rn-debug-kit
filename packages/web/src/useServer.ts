import { useCallback, useEffect, useReducer, useRef } from 'react'
import type {
  AppSession,
  BodyPart,
  BodyPayload,
  CapturedLog,
  CapturedRequest,
  MockWorkspace,
  MocksState,
  ServerToUiMessage,
  UiToServerMessage,
} from '@rn-debug-kit/protocol'
import { requestKey } from './format'

export interface LoadedBody {
  status: 'loading' | 'done' | 'error'
  body?: BodyPayload
  error?: string
}

export interface ServerState {
  connected: boolean
  serverVersion?: string
  sessions: Record<string, AppSession>
  /** Insertion-ordered, keyed by requestKey. */
  requests: Map<string, CapturedRequest>
  logs: CapturedLog[]
  /** Full bodies loaded on demand, keyed by `${requestKey}/${part}`. */
  bodies: Record<string, LoadedBody>
  mocks?: MocksState
  /**
   * Answers to this tab's mock saves, in arrival order. Kept as a log (not a
   * single "last error" field) so that an answer and a broadcast arriving in the
   * same batch can't hide each other.
   */
  mockEvents: MockSaveEvent[]
}

export type MockSaveEvent =
  | { seq: number; type: 'saved'; saveId: string; version: number }
  | { seq: number; type: 'error'; saveId: string; error: string; conflict?: boolean; current?: MocksState }

const MAX_LOGS = 5000
const MAX_REQUESTS = 2000

type Action =
  | { type: 'connected'; value: boolean }
  | { type: 'messages'; messages: ServerToUiMessage[] }
  | { type: 'bodyLoading'; key: string }

const initial: ServerState = { connected: false, sessions: {}, requests: new Map(), logs: [], bodies: {}, mockEvents: [] }
let eventSeq = 0

function pushMockEvent(state: ServerState, event: Omit<MockSaveEvent, 'seq'>): ServerState {
  const next = [...state.mockEvents, { ...event, seq: ++eventSeq } as MockSaveEvent]
  return { ...state, mockEvents: next.length > 50 ? next.slice(-50) : next }
}

export function bodyKey(r: { clientId: string; id: string }, part: BodyPart): string {
  return `${requestKey(r)}/${part}`
}

function reduce(state: ServerState, action: Action): ServerState {
  switch (action.type) {
    case 'connected':
      return { ...state, connected: action.value }
    case 'bodyLoading':
      return { ...state, bodies: { ...state.bodies, [action.key]: { status: 'loading' } } }
    case 'messages':
      return action.messages.reduce(apply, state)
  }
}

function apply(state: ServerState, message: ServerToUiMessage): ServerState {
  switch (message.type) {
    case 'snapshot': {
      const { serverVersion, sessions, requests, logs } = message.payload
      return {
        ...state,
        serverVersion,
        sessions: Object.fromEntries(sessions.map((s) => [s.clientId, s])),
        requests: new Map(requests.map((r) => [requestKey(r), r])),
        logs,
        bodies: {},
      }
    }
    case 'session':
      return { ...state, sessions: { ...state.sessions, [message.payload.clientId]: message.payload } }
    case 'request': {
      const requests = new Map(state.requests)
      requests.set(requestKey(message.payload), message.payload)
      let bodies = state.bodies
      while (requests.size > MAX_REQUESTS) {
        const oldest = requests.keys().next().value as string
        requests.delete(oldest)
        if (`${oldest}/request` in bodies || `${oldest}/response` in bodies) {
          bodies = { ...bodies }
          delete bodies[`${oldest}/request`]
          delete bodies[`${oldest}/response`]
        }
      }
      return { ...state, requests, bodies }
    }
    case 'log': {
      const logs = state.logs.length >= MAX_LOGS ? state.logs.slice(-MAX_LOGS + 1) : state.logs.slice()
      logs.push(message.payload)
      return { ...state, logs }
    }
    case 'body': {
      const key = bodyKey(message.payload, message.payload.part)
      return { ...state, bodies: { ...state.bodies, [key]: { status: 'done', body: message.payload.body } } }
    }
    case 'bodyError': {
      const key = bodyKey(message.payload, message.payload.part)
      return { ...state, bodies: { ...state.bodies, [key]: { status: 'error', error: message.payload.error } } }
    }
    case 'cleared':
      return message.payload.kind === 'requests' ? { ...state, requests: new Map(), bodies: {} } : { ...state, logs: [] }
    case 'mocks':
      return { ...state, mocks: message.payload }
    case 'mocksSaved':
      return pushMockEvent(state, { type: 'saved', ...message.payload })
    case 'mocksError': {
      const withEvent = pushMockEvent(state, { type: 'error', ...message.payload })
      return message.payload.current ? { ...withEvent, mocks: message.payload.current } : withEvent
    }
  }
}

/**
 * Connects to the dev server's UI socket, reconnecting while the server restarts.
 * Incoming messages are applied in batches so log bursts don't re-render the
 * page hundreds of times.
 */
export function useServer() {
  const [state, dispatch] = useReducer(reduce, initial)
  const socketRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let pending: ServerToUiMessage[] = []
    let timer: ReturnType<typeof setTimeout> | undefined

    const flush = () => {
      timer = undefined
      const batch = pending
      pending = []
      if (batch.length) dispatch({ type: 'messages', messages: batch })
    }

    const open = () => {
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
      const ws = new WebSocket(`${protocol}://${location.host}/ui`)
      socketRef.current = ws
      ws.onopen = () => dispatch({ type: 'connected', value: true })
      ws.onmessage = (event) => {
        try {
          pending.push(JSON.parse(event.data))
        } catch {
          return
        }
        // A timer rather than requestAnimationFrame: rAF stops in background tabs, and
        // the queue would grow without bound. Hidden tabs get throttled timers instead.
        if (timer === undefined) timer = setTimeout(flush, 50)
      }
      ws.onclose = () => {
        if (socketRef.current === ws) socketRef.current = null
        dispatch({ type: 'connected', value: false })
        if (!stopped) retry = setTimeout(open, 1000)
      }
    }
    open()

    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(timer)
      socketRef.current?.close()
    }
  }, [])

  /** Returns false when the server is unreachable and nothing was sent. */
  const send = useCallback((message: UiToServerMessage): boolean => {
    const ws = socketRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(message))
    return true
  }, [])

  const loadBody = useCallback(
    (r: CapturedRequest, part: BodyPart) => {
      dispatch({ type: 'bodyLoading', key: bodyKey(r, part) })
      send({ type: 'getBody', payload: { clientId: r.clientId, id: r.id, part } })
    },
    [send],
  )

  const clear = useCallback((kind: 'requests' | 'logs') => {
    send({ type: 'clear', payload: { kind } })
  }, [send])

  const saveMocks = useCallback(
    (saveId: string, baseVersion: number, workspace: MockWorkspace) => send({ type: 'saveMocks', payload: { saveId, baseVersion, workspace } }),
    [send],
  )

  return { state, loadBody, clear, saveMocks }
}
