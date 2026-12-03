/**
 * Wire protocol between the in-app SDK, the dev server and the web UI.
 *
 * Every frame is a JSON-encoded {@link Envelope}. Bump {@link PROTOCOL_VERSION}
 * on any breaking change to a payload shape; peers refuse mismatched majors
 * during the hello handshake instead of failing on individual messages.
 */

export const PROTOCOL_VERSION = 1

export type Platform = 'ios' | 'android' | 'web' | 'other'

// ---------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------

/** First message an app sends after the socket opens. */
export interface HelloPayload {
  protocol: number
  sdkVersion: string
  platform: Platform
  appName: string
  rnVersion?: string
  deviceName?: string
  /**
   * Random id the SDK picks once per JS runtime. The server reuses it as the
   * session id, so a reconnect continues the same session instead of starting a new one.
   */
  instanceId?: string
  /** Token issued by the server, when the server requires one. */
  sessionToken?: string
}

export interface HelloAckPayload {
  protocol: number
  serverVersion: string
  accepted: boolean
  /** Server-assigned id for this app connection; present when accepted. */
  clientId?: string
  /** Human-readable reason when not accepted. */
  reason?: string
}

// ---------------------------------------------------------------------------
// Network capture
// ---------------------------------------------------------------------------

export type BodyKind = 'text' | 'json' | 'base64' | 'omitted'

export interface BodyPayload {
  kind: BodyKind
  /** Encoded body; absent when kind is 'omitted'. */
  data?: string
  /** Original size in bytes (UTF-8 for text bodies), when known. `data` may be shorter when truncated. */
  size?: number
  /** True when data was cut to the SDK's inline size limit. */
  truncated: boolean
  contentType?: string
  /**
   * Set when `data` describes the body instead of being the bytes sent.
   * 'form-data': a JSON object of the FormData fields (repeated names become
   * arrays, files are described as "[file name, type]"); the multipart body
   * itself is not captured, so `size` is absent.
   */
  summary?: 'form-data'
}

export type Headers = Record<string, string>

export interface NetworkRequestPayload {
  id: string
  method: string
  /** The URL the app asked for, even when the request was redirected to a mock. */
  url: string
  headers: Headers
  body?: BodyPayload
  startedAt: number
  /** Set when a mock rule handled this request. */
  mockRuleId?: string
}

export interface NetworkResponsePayload {
  id: string
  status: number
  headers: Headers
  body?: BodyPayload
  endedAt: number
  /** Transport-level failure (no HTTP status received). */
  error?: string
  timedOut?: boolean
}

export type BodyPart = 'request' | 'response'

/** Server asks the app for a body that was not sent inline. */
export interface NetworkGetBodyPayload {
  id: string
  part: BodyPart
}

export interface NetworkBodyPayload {
  id: string
  part: BodyPart
  body: BodyPayload
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'log' | 'info' | 'warn' | 'error'

/**
 * A console argument after safe serialization. Plain JSON values pass through;
 * values JSON cannot represent are replaced with a tagged marker.
 */
export type SerializedValue =
  | null
  | boolean
  | number
  | string
  | SerializedValue[]
  | { [key: string]: SerializedValue }
  | SpecialValue

export type SpecialValue =
  | { $t: 'undefined' }
  | { $t: 'number'; v: 'NaN' | 'Infinity' | '-Infinity' }
  | { $t: 'bigint'; v: string }
  | { $t: 'symbol'; v: string }
  | { $t: 'function'; name: string }
  | { $t: 'date'; v: string }
  | { $t: 'error'; name: string; message: string; stack?: string }
  | { $t: 'circular' }
  | { $t: 'truncated'; reason: 'depth' | 'length' | 'size' }

export interface ConsoleEntryPayload {
  id: string
  level: LogLevel
  /** 'console' for patched console calls, 'exception' for uncaught errors, or a user label. */
  source: string
  args: SerializedValue[]
  timestamp: number
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

export type PathMatch =
  | { kind: 'exact'; value: string }
  /** `*` matches within one path segment, `**` across segments. */
  | { kind: 'glob'; value: string }
  | { kind: 'regex'; value: string; flags?: string }

export type QueryMatch =
  | { mode: 'ignore' }
  | { mode: 'exact'; params: Record<string, string> }
  | { mode: 'contains'; params: Record<string, string> }

/** A compiled rule the app uses to decide whether to divert a request. */
export interface MockRule {
  id: string
  /** Upper-case HTTP method, or '*' for any. */
  method: string
  path: PathMatch
  query: QueryMatch
}

/** Full replacement of the app's active rule set. */
export interface MockRulesPayload {
  /** Increases on every change so stale pushes can be ignored. */
  revision: number
  enabled: boolean
  rules: MockRule[]
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** Messages the app sends to the server. */
export interface AppToServerMessages {
  hello: HelloPayload
  'network.request': NetworkRequestPayload
  'network.response': NetworkResponsePayload
  'network.body': NetworkBodyPayload
  'console.entry': ConsoleEntryPayload
}

/** Messages the server sends to the app. */
export interface ServerToAppMessages {
  'hello.ack': HelloAckPayload
  'network.getBody': NetworkGetBodyPayload
  'mock.rules': MockRulesPayload
}

export type MessageMap = AppToServerMessages & ServerToAppMessages
export type MessageType = keyof MessageMap

export interface Envelope<T extends MessageType = MessageType> {
  v: number
  type: T
  payload: MessageMap[T]
}

export type AnyEnvelope = { [T in MessageType]: Envelope<T> }[MessageType]

export function createMessage<T extends MessageType>(type: T, payload: MessageMap[T]): Envelope<T> {
  return { v: PROTOCOL_VERSION, type, payload }
}

export function encode(message: AnyEnvelope): string {
  return JSON.stringify(message)
}

export type DecodeResult = { ok: true; message: AnyEnvelope } | { ok: false; error: string }

/**
 * Parses and structurally validates a frame. Only checks the fields a receiver
 * needs to route and handle the message safely; it is not a full schema check.
 */
export function decode(raw: string): DecodeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'invalid JSON' }
  }
  if (!isObject(parsed)) return { ok: false, error: 'frame is not an object' }
  if (parsed.v !== PROTOCOL_VERSION) {
    return { ok: false, error: `unsupported protocol version ${String(parsed.v)}` }
  }
  const type = parsed.type
  if (typeof type !== 'string' || !hasOwn(validators, type)) {
    return { ok: false, error: `unknown message type ${String(type)}` }
  }
  if (!isObject(parsed.payload)) return { ok: false, error: `${type}: payload is not an object` }
  const problem = validators[type as MessageType](parsed.payload)
  if (problem) return { ok: false, error: `${type}: ${problem}` }
  return { ok: true, message: parsed as unknown as AnyEnvelope }
}

/** True when a peer speaking `version` can talk to this build. */
export function isCompatible(version: unknown): boolean {
  return version === PROTOCOL_VERSION
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>
type Validator = (payload: Obj) => string | undefined

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key)
}

function requireFields(payload: Obj, fields: Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>) {
  for (const [name, kind] of Object.entries(fields)) {
    const value = payload[name]
    const ok =
      kind === 'array' ? Array.isArray(value) : kind === 'object' ? isObject(value) : typeof value === kind
    if (!ok) return `field "${name}" must be ${kind}`
  }
  return undefined
}

const LOG_LEVELS: readonly string[] = ['debug', 'log', 'info', 'warn', 'error']
const BODY_PARTS: readonly string[] = ['request', 'response']

const validators: Record<MessageType, Validator> = {
  hello: (p) => requireFields(p, { protocol: 'number', sdkVersion: 'string', platform: 'string', appName: 'string' }),
  'hello.ack': (p) => requireFields(p, { protocol: 'number', serverVersion: 'string', accepted: 'boolean' }),
  'network.request': (p) =>
    requireFields(p, { id: 'string', method: 'string', url: 'string', headers: 'object', startedAt: 'number' }),
  'network.response': (p) => requireFields(p, { id: 'string', status: 'number', headers: 'object', endedAt: 'number' }),
  'network.getBody': (p) =>
    requireFields(p, { id: 'string', part: 'string' }) ??
    (BODY_PARTS.includes(p.part as string) ? undefined : 'field "part" must be request or response'),
  'network.body': (p) =>
    requireFields(p, { id: 'string', part: 'string', body: 'object' }) ??
    (BODY_PARTS.includes(p.part as string) ? undefined : 'field "part" must be request or response'),
  'console.entry': (p) =>
    requireFields(p, { id: 'string', level: 'string', source: 'string', args: 'array', timestamp: 'number' }) ??
    (LOG_LEVELS.includes(p.level as string) ? undefined : `unknown log level ${String(p.level)}`),
  'mock.rules': (p) => requireFields(p, { revision: 'number', enabled: 'boolean', rules: 'array' }),
}

export * from './ui'
export * from './mock'
