import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import {
  PROTOCOL_VERSION,
  compileRules,
  createMessage,
  effectiveResponse,
  decode,
  encode,
  isCompatible,
  type AnyEnvelope,
  type BodyPart,
  type ServerToUiMessage,
  type UiToServerMessage,
} from '@rn-debug-kit/protocol'
import { MockStore } from './mockStore'
import { Store, type StoreLimits } from './store'

export const SERVER_VERSION = '0.1.0'

export interface ServerOptions {
  port: number
  /** Interface for the device channel. Default '0.0.0.0' so phones on the LAN can connect. */
  host?: string
  /** Directory with the built web UI. */
  webRoot?: string
  limits?: StoreLimits
  /** How long the server waits for the app to answer a body request. */
  bodyTimeoutMs?: number
  /** How long a new app socket may stay silent before sending hello. */
  helloTimeoutMs?: number
  /** Where mocks are stored. Default `.rn-debug/mocks.json` in the current directory. */
  mocksFile?: string
}

export interface RunningServer {
  port: number
  store: Store
  mocks: MockStore
  close(): Promise<void>
}

interface PendingBody {
  clientId: string
  id: string
  part: BodyPart
  timer: NodeJS.Timeout
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const store = new Store(options.limits)
  const appSockets = new Map<string, WebSocket>()
  const uiSockets = new Set<WebSocket>()
  const pendingBodies = new Map<string, PendingBody>()
  const bodyTimeout = options.bodyTimeoutMs ?? 10_000
  const helloTimeout = options.helloTimeoutMs ?? 5_000
  const mocks = new MockStore(options.mocksFile ?? path.resolve(process.cwd(), '.rn-debug', 'mocks.json'))

  const server = http.createServer((req, res) => {
    // Mocked requests come from devices on the network, so this route is open to them.
    const pathname = (req.url ?? '').split('?')[0]
    if (pathname.startsWith(MOCK_PREFIX)) {
      serveMock(pathname.slice(MOCK_PREFIX.length), req, res)
      return
    }
    // The UI exposes everything the apps send; only serve it to this machine.
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('rn-debug-kit UI is only available on localhost\n')
      return
    }
    serveStatic(options.webRoot, req, res)
  })

  const appWss = new WebSocketServer({ noServer: true })
  const uiWss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url ?? '').split('?')[0]
    if (pathname === '/app') {
      appWss.handleUpgrade(req, socket, head, (ws) => onApp(ws))
    } else if (pathname === '/ui' && isLoopback(req.socket.remoteAddress) && isAllowedUiOrigin(req.headers.origin)) {
      uiWss.handleUpgrade(req, socket, head, (ws) => onUi(ws))
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
    }
  })

  function broadcast(message: ServerToUiMessage) {
    const frame = JSON.stringify(message)
    for (const ui of uiSockets) if (ui.readyState === WebSocket.OPEN) ui.send(frame)
  }

  function sendToApp(ws: WebSocket, message: AnyEnvelope) {
    if (ws.readyState === WebSocket.OPEN) ws.send(encode(message))
  }

  function onApp(ws: WebSocket) {
    let clientId: string | null = null
    const helloTimer = setTimeout(() => ws.close(1008, 'expected hello'), helloTimeout)

    ws.on('message', (raw) => {
      const result = decode(raw.toString())
      if (!result.ok) {
        // A frame from a newer SDK may carry a version or type we don't know; say so once in the handshake.
        if (!clientId) {
          clearTimeout(helloTimer)
          sendToApp(ws, createMessage('hello.ack', { protocol: PROTOCOL_VERSION, serverVersion: SERVER_VERSION, accepted: false, reason: result.error }))
          ws.close(1002, 'protocol error')
        }
        return
      }
      const message = result.message
      if (!clientId) {
        if (message.type !== 'hello') return
        clearTimeout(helloTimer)
        const hello = message.payload
        if (!isCompatible(hello.protocol)) {
          const reason = `protocol v${hello.protocol} is not supported by server ${SERVER_VERSION} (speaks v${PROTOCOL_VERSION}); install matching versions of rn-debug-kit and @rn-debug-kit/client`
          sendToApp(ws, createMessage('hello.ack', { protocol: PROTOCOL_VERSION, serverVersion: SERVER_VERSION, accepted: false, reason }))
          ws.close(1002, 'incompatible protocol')
          return
        }
        clientId = sanitizeId(hello.instanceId) ?? randomBytes(6).toString('hex')
        const previous = appSockets.get(clientId)
        if (previous && previous !== ws) previous.close(1000, 'replaced by reconnect')
        appSockets.set(clientId, ws)
        sendToApp(ws, createMessage('hello.ack', { protocol: PROTOCOL_VERSION, serverVersion: SERVER_VERSION, accepted: true, clientId }))
        sendToApp(ws, rulesMessage())
        broadcast({ type: 'session', payload: store.connect(clientId, hello) })
        return
      }
      handleAppMessage(clientId, message)
    })

    ws.on('close', () => {
      clearTimeout(helloTimer)
      if (!clientId || appSockets.get(clientId) !== ws) return
      appSockets.delete(clientId)
      const session = store.disconnect(clientId)
      if (session) broadcast({ type: 'session', payload: session })
      for (const [key, pending] of pendingBodies) {
        if (pending.clientId === clientId) failBody(key, 'app disconnected')
      }
    })
    ws.on('error', () => ws.terminate())
  }

  function handleAppMessage(clientId: string, message: AnyEnvelope) {
    switch (message.type) {
      case 'network.request':
        broadcast({ type: 'request', payload: store.addRequest(clientId, message.payload) })
        break
      case 'network.response': {
        const captured = store.addResponse(clientId, message.payload)
        if (captured) broadcast({ type: 'request', payload: captured })
        break
      }
      case 'network.body': {
        const { id, part, body } = message.payload
        const key = bodyKey(clientId, id, part)
        const pending = pendingBodies.get(key)
        if (pending) {
          clearTimeout(pending.timer)
          pendingBodies.delete(key)
        }
        broadcast({ type: 'body', payload: { clientId, id, part, body } })
        break
      }
      case 'console.entry':
        broadcast({ type: 'log', payload: store.addLog(clientId, message.payload) })
        break
      default:
        break
    }
  }

  function rulesMessage(): AnyEnvelope {
    const { version, workspace } = mocks.current
    return createMessage('mock.rules', { revision: version, enabled: workspace.enabled, rules: compileRules(workspace) })
  }

  function pushRules() {
    const message = rulesMessage()
    for (const app of appSockets.values()) sendToApp(app, message)
  }

  function serveMock(rawId: string, req: http.IncomingMessage, res: http.ServerResponse) {
    // Drain the forwarded request body; the canned response doesn't depend on it.
    req.resume()
    let id: string
    try {
      id = decodeURIComponent(rawId)
    } catch {
      id = rawId
    }
    const response = effectiveResponse(mocks.current.workspace, id)
    if (!response) {
      // The rule was switched off after the app diverted this request.
      res.writeHead(503, { 'content-type': 'application/json', 'x-rn-debug-kit': 'mock-inactive' })
      res.end(JSON.stringify({ error: 'This mock is no longer active. Retry the request.' }))
      return
    }
    const headers: Record<string, string> = { 'x-rn-debug-kit': 'mock', ...response.headers }
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
      headers['content-type'] = looksLikeJson(response.body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'
    }
    const send = () => {
      if (res.destroyed) return
      try {
        res.writeHead(response.status, headers)
      } catch (error) {
        // Saved workspaces are validated, but a bad mock must only fail its own request.
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'x-rn-debug-kit': 'mock-error' })
        res.end(`rn-debug-kit could not send this mock: ${(error as Error).message}\n`)
        return
      }
      res.end(req.method === 'HEAD' ? undefined : response.body)
    }
    if (response.delayMs > 0) setTimeout(send, response.delayMs)
    else send()
  }

  function failBody(key: string, error: string) {
    const pending = pendingBodies.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingBodies.delete(key)
    broadcast({ type: 'bodyError', payload: { clientId: pending.clientId, id: pending.id, part: pending.part, error } })
  }

  function onUi(ws: WebSocket) {
    uiSockets.add(ws)
    const snapshot: ServerToUiMessage = {
      type: 'snapshot',
      payload: { serverVersion: SERVER_VERSION, sessions: store.listSessions(), requests: store.listRequests(), logs: store.listLogs() },
    }
    ws.send(JSON.stringify(snapshot))
    ws.send(JSON.stringify({ type: 'mocks', payload: mocks.current } satisfies ServerToUiMessage))

    ws.on('message', (raw) => {
      let message: UiToServerMessage
      try {
        message = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (message?.type === 'saveMocks') {
        const { saveId, baseVersion, workspace } = message.payload ?? ({} as any)
        const id = typeof saveId === 'string' ? saveId : ''
        const result = mocks.save(baseVersion, workspace)
        if (result.ok) {
          ws.send(JSON.stringify({ type: 'mocksSaved', payload: { saveId: id, version: result.state.version } } satisfies ServerToUiMessage))
          broadcast({ type: 'mocks', payload: result.state })
          pushRules()
        } else {
          const payload = { saveId: id, error: result.error, conflict: result.conflict, current: result.conflict ? mocks.current : undefined }
          ws.send(JSON.stringify({ type: 'mocksError', payload } satisfies ServerToUiMessage))
        }
        return
      }
      if (message?.type === 'clear' && (message.payload?.kind === 'requests' || message.payload?.kind === 'logs')) {
        store.clear(message.payload.kind)
        broadcast({ type: 'cleared', payload: { kind: message.payload.kind } })
      } else if (message?.type === 'getBody') {
        const { clientId, id, part } = message.payload ?? ({} as any)
        if (typeof clientId !== 'string' || typeof id !== 'string' || (part !== 'request' && part !== 'response')) return
        const key = bodyKey(clientId, id, part)
        const app = appSockets.get(clientId)
        if (!app) {
          ws.send(JSON.stringify({ type: 'bodyError', payload: { clientId, id, part, error: 'app is not connected' } } satisfies ServerToUiMessage))
          return
        }
        if (!pendingBodies.has(key)) {
          pendingBodies.set(key, { clientId, id, part, timer: setTimeout(() => failBody(key, 'app did not answer'), bodyTimeout) })
          sendToApp(app, createMessage('network.getBody', { id, part }))
        }
      }
    })
    ws.on('close', () => uiSockets.delete(ws))
    ws.on('error', () => ws.terminate())
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    port: (server.address() as AddressInfo).port,
    store,
    mocks,
    async close() {
      for (const pending of pendingBodies.values()) clearTimeout(pending.timer)
      pendingBodies.clear()
      for (const ws of [...appSockets.values(), ...uiSockets]) ws.terminate()
      appWss.close()
      uiWss.close()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
    },
  }
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

/**
 * Browsers let any web page open a WebSocket to localhost, so a loopback peer
 * address alone doesn't prove the connection comes from our UI. Browsers always
 * send Origin; accept only pages served from this machine. Non-browser clients
 * (no Origin) already run locally and could read the data anyway.
 */
export function isAllowedUiOrigin(origin: string | undefined): boolean {
  if (origin === undefined) return true
  const match = /^https?:\/\/(\[[^\]]+\]|[^/:]+)(:\d+)?$/i.exec(origin)
  if (!match) return false
  const host = match[1].toLowerCase()
  return host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)
}

export const MOCK_PREFIX = '/__mock/'

function looksLikeJson(text: string): boolean {
  const first = text.trimStart()[0]
  return first === '{' || first === '['
}

function sanitizeId(id: string | undefined): string | undefined {
  if (typeof id !== 'string') return undefined
  return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : undefined
}

function bodyKey(clientId: string, id: string, part: BodyPart): string {
  return `${clientId}\u0000${id}\u0000${part}`
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

function serveStatic(webRoot: string | undefined, req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  if (!webRoot || !existsSync(path.join(webRoot, 'index.html'))) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('The rn-debug-kit web UI is not built. Run `pnpm build` in the repository, or use the published package.\n')
    return
  }
  let pathname: string
  try {
    pathname = decodeURIComponent((req.url ?? '/').split('?')[0])
  } catch {
    res.writeHead(400).end()
    return
  }
  const root = path.resolve(webRoot)
  let file = path.resolve(root, '.' + pathname)
  if (!file.startsWith(root + path.sep) && file !== root) {
    res.writeHead(403).end()
    return
  }
  // Single-page app: unknown paths get index.html.
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(root, 'index.html')
  const isAsset = file.includes(`${path.sep}assets${path.sep}`)
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  if (req.method === 'HEAD') res.end()
  else createReadStream(file).pipe(res)
}
