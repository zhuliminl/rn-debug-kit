import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, createMessage, encode, type ServerToUiMessage } from '@rn-debug-kit/protocol'
import { isAllowedUiOrigin, isLoopback, startServer, type RunningServer } from '../src/server'
import { Store } from '../src/store'
import { connect, type Connection } from '../../client/src/index'
import { FakeXHR, freshXHRClass } from '../../client/test/fakes'

let server: RunningServer | undefined
let connection: Connection | undefined
const sockets: WebSocket[] = []

afterEach(async () => {
  connection?.disconnect()
  connection = undefined
  for (const s of sockets.splice(0)) s.terminate()
  await server?.close()
  server = undefined
})

async function start(options: Partial<Parameters<typeof startServer>[0]> = {}) {
  server = await startServer({ port: 0, host: '127.0.0.1', ...options })
  return server
}

const inboxes = new WeakMap<WebSocket, ReturnType<typeof uiInbox>>()

function open(path: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${server!.port}${path}`)
  sockets.push(ws)
  // The server writes the snapshot right after the upgrade; listen before 'open' fires.
  if (path === '/ui') inboxes.set(ws, uiInbox(ws))
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

/** Collects UI messages and lets a test wait for one that matches. */
function uiInbox(ws: WebSocket) {
  const messages: ServerToUiMessage[] = []
  const waiters: Array<() => void> = []
  ws.on('message', (raw) => {
    messages.push(JSON.parse(raw.toString()))
    waiters.splice(0).forEach((w) => w())
  })
  return {
    messages,
    async waitFor<T extends ServerToUiMessage['type']>(type: T, match: (m: Extract<ServerToUiMessage, { type: T }>) => boolean = () => true) {
      const deadline = Date.now() + 3000
      for (;;) {
        const found = messages.find((m) => m.type === type && match(m as any))
        if (found) return found as Extract<ServerToUiMessage, { type: T }>
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}; got ${messages.map((m) => m.type).join(',')}`)
        await new Promise<void>((resolve) => {
          waiters.push(resolve)
          setTimeout(resolve, 50)
        })
      }
    },
  }
}

function inboxOf(ws: WebSocket) {
  return inboxes.get(ws)!
}

/**
 * Waits for the whole handshake answer: hello.ack and, when accepted, the
 * mock.rules that follows it. Returns the ack. Both frames can arrive in one
 * read, so a one-shot listener would drop the second.
 */
function handshake(ws: WebSocket): Promise<any> {
  return new Promise((resolve) => {
    let ack: any
    const onMessage = (raw: unknown) => {
      const message = JSON.parse(String(raw))
      if (message.type === 'hello.ack') ack = message
      if (message.type === 'mock.rules' || (message.type === 'hello.ack' && !message.payload.accepted)) {
        ws.off('message', onMessage)
        resolve(ack)
      }
    }
    ws.on('message', onMessage)
  })
}

function nextMessage(ws: WebSocket): Promise<any> {
  return new Promise((resolve) => ws.once('message', (raw) => resolve(JSON.parse(raw.toString()))))
}

const hello = { protocol: PROTOCOL_VERSION, sdkVersion: '0.0.0', platform: 'ios' as const, appName: 'Test', instanceId: 'inst-1234' }

describe('server', () => {
  it('accepts an app, stores its traffic and streams it to the UI', async () => {
    await start()
    const ui = inboxOf(await open('/ui'))
    await ui.waitFor('snapshot')

    const app = await open('/app')
    const answered = handshake(app)
    app.send(encode(createMessage('hello', hello)))
    const ack = await answered
    expect(ack).toMatchObject({ type: 'hello.ack', payload: { accepted: true, clientId: 'inst-1234' } })

    app.send(encode(createMessage('network.request', { id: 'r1', method: 'GET', url: 'https://x/a', headers: {}, startedAt: 1 })))
    app.send(encode(createMessage('network.response', { id: 'r1', status: 200, headers: {}, endedAt: 2 })))
    app.send(encode(createMessage('console.entry', { id: 'l1', level: 'info', source: 'console', args: ['hi'], timestamp: 3 })))

    await ui.waitFor('session', (m) => m.payload.clientId === 'inst-1234')
    await ui.waitFor('request', (m) => m.payload.response?.status === 200)
    await ui.waitFor('log', (m) => m.payload.args[0] === 'hi')

    // A UI that connects later gets the same state in its snapshot.
    const late = inboxOf(await open('/ui'))
    const snapshot = await late.waitFor('snapshot')
    expect(snapshot.payload.sessions.map((s) => s.clientId)).toEqual(['inst-1234'])
    expect(snapshot.payload.requests[0]).toMatchObject({ id: 'r1', response: { status: 200 } })
    expect(snapshot.payload.logs[0]).toMatchObject({ id: 'l1', clientId: 'inst-1234' })

    app.close()
    await ui.waitFor('session', (m) => m.payload.disconnectedAt !== undefined)
  })

  it('refuses an incompatible protocol with a readable reason', async () => {
    await start()
    const app = await open('/app')
    app.send(encode(createMessage('hello', { ...hello, protocol: 999 })))
    const ack = await nextMessage(app)
    expect(ack.payload.accepted).toBe(false)
    expect(ack.payload.reason).toMatch(/protocol v999 is not supported/)
  })

  it('refuses frames from an unknown protocol version during the handshake', async () => {
    await start()
    const app = await open('/app')
    app.send(JSON.stringify({ v: 2, type: 'hello', payload: hello }))
    const ack = await nextMessage(app)
    expect(ack.payload).toMatchObject({ accepted: false, reason: 'unsupported protocol version 2' })
  })

  it('relays a body request to the app and the answer back', async () => {
    await start()
    const ui = inboxOf(await open('/ui'))
    await ui.waitFor('snapshot')
    const app = await open('/app')
    const answered = handshake(app)
    app.send(encode(createMessage('hello', hello)))
    await answered

    const asked = nextMessage(app)
    sockets[0].send(JSON.stringify({ type: 'getBody', payload: { clientId: 'inst-1234', id: 'r1', part: 'response' } }))
    expect(await asked).toMatchObject({ type: 'network.getBody', payload: { id: 'r1', part: 'response' } })

    app.send(encode(createMessage('network.body', { id: 'r1', part: 'response', body: { kind: 'text', data: 'full', truncated: false } })))
    const body = await ui.waitFor('body')
    expect(body.payload).toMatchObject({ clientId: 'inst-1234', id: 'r1', body: { data: 'full' } })
  })

  it('reports a body error when the app does not answer or is gone', async () => {
    await start({ bodyTimeoutMs: 50 })
    const uiSocket = await open('/ui')
    const ui = inboxOf(uiSocket)
    await ui.waitFor('snapshot')

    uiSocket.send(JSON.stringify({ type: 'getBody', payload: { clientId: 'missing', id: 'r1', part: 'request' } }))
    expect((await ui.waitFor('bodyError')).payload.error).toBe('app is not connected')

    const app = await open('/app')
    const answered = handshake(app)
    app.send(encode(createMessage('hello', hello)))
    await answered
    uiSocket.send(JSON.stringify({ type: 'getBody', payload: { clientId: 'inst-1234', id: 'r2', part: 'request' } }))
    expect((await ui.waitFor('bodyError', (m) => m.payload.id === 'r2')).payload.error).toBe('app did not answer')
  })

  it('clears requests or logs on request from the UI', async () => {
    const running = await start()
    running.store.addLog('c', { id: '1', level: 'log', source: 'console', args: [], timestamp: 1 })
    const uiSocket = await open('/ui')
    const ui = inboxOf(uiSocket)
    await ui.waitFor('snapshot')
    uiSocket.send(JSON.stringify({ type: 'clear', payload: { kind: 'logs' } }))
    await ui.waitFor('cleared')
    expect(running.store.listLogs()).toEqual([])
  })

  it('serves a hint when the UI is not built', async () => {
    const running = await start({ webRoot: '/nonexistent' })
    const res = await fetch(`http://127.0.0.1:${running.port}/`)
    expect(res.status).toBe(503)
  })
})

describe('store', () => {
  it('drops the oldest requests and logs beyond the limits', () => {
    const store = new Store({ maxRequests: 2, maxLogs: 2, maxSessions: 5 })
    for (const id of ['a', 'b', 'c']) {
      store.addRequest('c1', { id, method: 'GET', url: id, headers: {}, startedAt: 0 })
      store.addLog('c1', { id, level: 'log', source: 'console', args: [], timestamp: 0 })
    }
    expect(store.listRequests().map((r) => r.id)).toEqual(['b', 'c'])
    expect(store.listLogs().map((l) => l.id)).toEqual(['b', 'c'])
    expect(store.addResponse('c1', { id: 'a', status: 200, headers: {}, endedAt: 0 })).toBeUndefined()
  })
})

describe('isAllowedUiOrigin', () => {
  it.each([
    [undefined, true],
    ['http://localhost:9393', true],
    ['http://localhost:5173', true],
    ['http://127.0.0.1:9393', true],
    ['http://[::1]:9393', true],
    ['https://evil.example', false],
    ['http://localhost.evil.example', false],
    ['http://127.0.0.1.evil.example', false],
    ['null', false],
  ])('%s → %s', (origin, expected) => {
    expect(isAllowedUiOrigin(origin)).toBe(expected)
  })

  it('refuses a UI socket opened by another site', async () => {
    await start()
    const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/ui`, { origin: 'https://evil.example' })
    sockets.push(ws)
    const outcome = await new Promise<string>((resolve) => {
      ws.once('open', () => resolve('open'))
      ws.once('error', () => resolve('refused'))
    })
    expect(outcome).toBe('refused')
  })
})

describe('isLoopback', () => {
  it.each([
    ['127.0.0.1', true],
    ['::1', true],
    ['::ffff:127.0.0.1', true],
    ['192.168.1.2', false],
    ['::ffff:10.0.0.1', false],
    [undefined, false],
  ])('%s → %s', (address, expected) => {
    expect(isLoopback(address)).toBe(expected)
  })
})

describe('SDK end to end', () => {
  it('captures XHR traffic and console logs from the SDK and serves full bodies on demand', async () => {
    await start()
    const ui = inboxOf(await open('/ui'))
    await ui.waitFor('snapshot')

    const XHR = freshXHRClass()
    const fakeConsole = { debug() {}, log() {}, info() {}, warn() {}, error() {} } as unknown as Console
    connection = connect(
      { appName: 'E2E', inlineBodyLimit: 4 },
      {
        env: { platform: 'android', scriptURL: `http://127.0.0.1:8081/index.bundle`, rnVersion: '0.76.0' },
        createSocket: (url) => new WebSocket(url) as any,
        XMLHttpRequest: XHR,
        console: fakeConsole,
        errorUtils: null,
      },
    )
    expect(connection.url).toBe('ws://127.0.0.1:9393/app')
    connection.disconnect()

    // Point the SDK at the test server's random port.
    connection = connect(
      { appName: 'E2E', port: server!.port, inlineBodyLimit: 4 },
      {
        env: { platform: 'android', scriptURL: `http://127.0.0.1:8081/index.bundle`, rnVersion: '0.76.0' },
        createSocket: (url) => new WebSocket(url) as any,
        XMLHttpRequest: XHR,
        console: fakeConsole,
        errorUtils: null,
      },
    )

    // Sent before the handshake completes: must be queued, not lost.
    fakeConsole.warn('careful', { n: 1 })
    FakeXHR.nextResponse = { status: 200, headers: 'content-type: text/plain\r\n', body: 'abcdefgh' }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/data')
    xhr.send()
    // Metro traffic is ignored.
    const metro = new XHR()
    metro.open('GET', 'http://127.0.0.1:8081/symbolicate')
    metro.send()
    // Same host, different port: not Metro, so it is captured.
    const lookalike = new XHR()
    lookalike.open('GET', 'http://127.0.0.1:80810/api')
    lookalike.send()

    const session = await ui.waitFor('session')
    expect(session.payload.hello).toMatchObject({ appName: 'E2E', platform: 'android', rnVersion: '0.76.0' })
    const log = await ui.waitFor('log')
    expect(log.payload).toMatchObject({ level: 'warn', args: ['careful', { n: 1 }] })
    const done = await ui.waitFor('request', (m) => m.payload.response !== undefined)
    expect(done.payload.request.url).toBe('https://api.test/data')
    expect(done.payload.response?.body).toMatchObject({ data: 'abcd', truncated: true })

    sockets[0].send(JSON.stringify({ type: 'getBody', payload: { clientId: done.payload.clientId, id: done.payload.id, part: 'response' } }))
    const body = await ui.waitFor('body')
    expect(body.payload.body).toMatchObject({ data: 'abcdefgh', truncated: false })

    expect(server!.store.listRequests().map((r) => r.request.url)).toEqual(['https://api.test/data', 'http://127.0.0.1:80810/api'])
  })
})
