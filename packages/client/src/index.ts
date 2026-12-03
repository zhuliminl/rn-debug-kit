import { PROTOCOL_VERSION, type ConsoleEntryPayload, type LogLevel } from '@rn-debug-kit/protocol'
import { BodyStore, DEFAULT_INLINE_LIMIT } from './body'
import { LEVELS, installConsoleCapture, snapshotConsole, type ErrorUtilsLike } from './console'
import { hostFromScriptURL, originFromScriptURL, readRuntimeEnv, type RuntimeEnv } from './env'
import { MockRules } from './mocks'
import { installNetworkCapture } from './network'
import { serialize } from './serialize'
import { Transport, type SocketFactory } from './transport'

export const SDK_VERSION = '0.1.0'
export const DEFAULT_PORT = 9393
export { PROTOCOL_VERSION }
export { serialize }

export interface ConnectOptions {
  /** Dev machine host. Defaults to the host serving the Metro bundle, then 'localhost'. */
  host?: string
  /** Dev server port. Default 9393. */
  port?: number
  /** Label shown in the web UI to tell apps apart. */
  appName?: string
  /** Requests whose URL contains a string, or matches a RegExp, are not captured. */
  ignoreUrls?: Array<string | RegExp>
  /** Capture XMLHttpRequest / fetch traffic. Default true. */
  network?: boolean
  /** Capture console output and uncaught errors. Default true. */
  console?: boolean
  /** Bodies longer than this many characters are sent truncated; the full body loads on demand. Default 256 KB. */
  inlineBodyLimit?: number
  /** Serve matching requests from the mocks configured in the web UI. Default true. */
  mocks?: boolean
  /**
   * Requests sent right after start-up wait up to this long for the mock rules,
   * so the app's first calls can be mocked too. Only happens once. Default 1000; 0 disables.
   */
  mockStartupWaitMs?: number
}

/** Hooks for tests and non-React-Native hosts. Not part of the public API. */
export interface InternalOptions {
  env?: RuntimeEnv
  createSocket?: SocketFactory
  XMLHttpRequest?: { prototype: any }
  FileReader?: new () => any
  console?: Console
  errorUtils?: ErrorUtilsLike | null
}

export interface Connection {
  readonly url: string
  /** True once the server accepted the handshake. */
  readonly connected: boolean
  /** Stops capturing, restores patched globals and closes the socket. */
  disconnect(): void
}

let active: Connection | null = null
let activeLog: ((source: string, level: LogLevel, args: unknown[]) => void) | null = null

/**
 * Starts capturing and connects to the dev server. Call once, in dev builds only:
 *
 * ```js
 * if (__DEV__) require('@rn-debug-kit/client').connect()
 * ```
 *
 * Calling again while connected returns the existing connection.
 */
export function connect(options: ConnectOptions = {}, internal: InternalOptions = {}): Connection {
  if (active) return active

  const env = internal.env ?? readRuntimeEnv()
  const host = options.host ?? hostFromScriptURL(env.scriptURL) ?? 'localhost'
  const port = options.port ?? DEFAULT_PORT
  const url = `ws://${host}:${port}/app`
  const serverOrigin = originFromScriptURL(`http://${host}:${port}`)
  const metroOrigin = originFromScriptURL(env.scriptURL)
  const diagnostics = snapshotConsole(internal.console ?? console)

  let counter = 0
  const instanceId = randomId()
  const nextId = () => `${instanceId}-${++counter}`
  const bodies = new BodyStore()
  const mockRules =
    options.mocks === false ? undefined : new MockRules({ serverOrigin: `http://${host}:${port}`, startupWaitMs: options.mockStartupWaitMs ?? 1000 })

  const transport = new Transport({
    url,
    hello: {
      protocol: PROTOCOL_VERSION,
      sdkVersion: SDK_VERSION,
      platform: env.platform,
      appName: options.appName ?? 'React Native app',
      rnVersion: env.rnVersion,
      deviceName: env.deviceName,
      instanceId,
    },
    createSocket: internal.createSocket ?? ((u) => new (globalThis as any).WebSocket(u)),
    onMessage: (message) => {
      if (message.type === 'network.getBody') {
        const { id, part } = message.payload
        transport.send('network.body', { id, part, body: bodies.get(id, part) ?? { kind: 'omitted', truncated: false } })
      } else if (message.type === 'mock.rules') {
        mockRules?.update(message.payload.enabled, message.payload.rules)
      }
    },
    onUnreachable: () => {
      // console.log rather than warn: a warning would pop up LogBox in the app for a dev-tool hint.
      diagnostics.log(
        `[rn-debug-kit] Can't reach the debug server at ${url}. Start it with \`npx rn-debug-kit\`` +
          (port === DEFAULT_PORT
            ? ' (if you started it with --port, pass the same port to connect({ port })).'
            : ` --port ${port} (it must use the same port as connect()).`) +
          (options.host ? '' : ` The host comes from the Metro bundle URL${env.scriptURL ? ` (${env.scriptURL.split('?')[0]})` : ''}; pass connect({ host }) to override.`),
      )
    },
    onRejected: (reason) => {
      mockRules?.settle()
      diagnostics.warn(`[rn-debug-kit] server refused the connection: ${reason}`)
    },
    warn: diagnostics.warn,
  })

  const ignore = options.ignoreUrls ?? []
  const shouldIgnore = (requestUrl: string) => {
    const origin = originFromScriptURL(requestUrl)
    if (origin && (origin === serverOrigin || origin === metroOrigin)) return true
    return ignore.some((rule) => (typeof rule === 'string' ? requestUrl.includes(rule) : rule.test(requestUrl)))
  }

  const restores: Array<() => void> = []
  // Mocks are served from the same XHR patch, so it's installed if either feature is on.
  if (options.network !== false || mockRules) {
    restores.push(
      installNetworkCapture({
        capture: options.network !== false,
        mocks: mockRules,
        XMLHttpRequest: internal.XMLHttpRequest,
        FileReader: internal.FileReader ?? (globalThis as any).FileReader,
        shouldIgnore,
        onRequest: (payload) => transport.send('network.request', payload),
        onResponse: (payload) => transport.send('network.response', payload),
        bodies,
        inlineLimit: options.inlineBodyLimit ?? DEFAULT_INLINE_LIMIT,
        nextId,
      }),
    )
  }

  const sendEntry = (entry: ConsoleEntryPayload) => transport.send('console.entry', entry)
  if (options.console !== false) {
    const errorUtils = internal.errorUtils === null ? undefined : internal.errorUtils ?? (globalThis as any).ErrorUtils
    restores.push(installConsoleCapture({ console: internal.console, onEntry: sendEntry, nextId, errorUtils }))
  }

  activeLog = (source, level, args) =>
    sendEntry({ id: nextId(), level, source, args: args.map((a) => serialize(a)), timestamp: Date.now() })

  transport.start()

  const connection: Connection = {
    url,
    get connected() {
      return transport.connected
    },
    disconnect() {
      if (active !== connection) return
      active = null
      activeLog = null
      mockRules?.update(false, [])
      restores.reverse().forEach((restore) => restore())
      transport.stop()
      bodies.clear()
    },
  }
  active = connection
  return connection
}

/**
 * Sends a log entry with a custom source label, without printing it to the console.
 * Does nothing until {@link connect} has been called.
 */
export function log(source: string, level: LogLevel, ...args: unknown[]): void {
  if (!LEVELS.includes(level)) level = 'log'
  activeLog?.(source, level, args)
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}
