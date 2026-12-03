import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { emptyWorkspace, type MockWorkspace, type ServerToUiMessage } from '@rn-debug-kit/protocol'
import { MockStore } from '../src/mockStore'
import { startServer, type RunningServer } from '../src/server'
import { connect, type Connection } from '../../client/src/index'
import { FakeXHR } from '../../client/test/fakes'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rdk-mocks-'))
  dirs.push(dir)
  return path.join(dir, '.rn-debug', 'mocks.json')
}

let server: RunningServer | undefined
let connection: Connection | undefined
const sockets: WebSocket[] = []

afterEach(async () => {
  connection?.disconnect()
  connection = undefined
  for (const s of sockets.splice(0)) s.terminate()
  await server?.close()
  server = undefined
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function sample(overrides: Partial<MockWorkspace> = {}): MockWorkspace {
  return {
    ...emptyWorkspace(),
    endpoints: [
      {
        id: 'user',
        method: 'GET',
        path: { kind: 'exact', value: '/user' },
        query: { mode: 'ignore' },
        responses: [
          { id: 'member', name: 'member', status: 200, delayMs: 0, headers: {}, body: '{"vip":true}' },
          { id: 'guest', name: 'guest', status: 200, delayMs: 0, headers: { 'X-Kind': 'guest' }, body: '{"vip":false}' },
          { id: 'down', name: 'down', status: 503, delayMs: 30, headers: { 'Content-Type': 'text/plain' }, body: 'maintenance' },
        ],
        activeResponseId: 'member',
      },
    ],
    scenarios: [
      { id: 'guests', name: 'Guests', bindings: [{ endpointId: 'user', responseId: 'guest', enabled: true }] },
      { id: 'outage', name: 'Outage', bindings: [{ endpointId: 'user', responseId: 'down', enabled: true }] },
    ],
    ...overrides,
  }
}

describe('MockStore', () => {
  it('starts empty without creating a file, then saves pretty JSON', () => {
    const file = tempFile()
    const store = new MockStore(file)
    expect(store.current.workspace).toEqual(emptyWorkspace())
    expect(existsSync(file)).toBe(false)

    const result = store.save(store.current.version, sample())
    expect(result.ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(sample(), null, 2) + '\n')
    expect(new MockStore(file).current.workspace).toEqual(sample())
  })

  it('refuses stale and invalid saves', () => {
    const store = new MockStore(tempFile())
    const base = store.current.version
    expect(store.save(base, sample()).ok).toBe(true)
    expect(store.save(base, sample())).toMatchObject({ ok: false, conflict: true })
    const invalid = sample({ appliedScenarioId: 'missing' })
    expect(store.save(store.current.version, invalid)).toMatchObject({ ok: false, error: expect.stringContaining('missing') })
  })

  it('never overwrites a file it cannot use', () => {
    const file = tempFile()
    const store0 = new MockStore(file)
    store0.save(store0.current.version, sample())
    writeFileSync(file, '{ not json')
    const store = new MockStore(file)
    expect(store.current.loadError).toMatch(/cannot read/)
    expect(store.save(store.current.version, sample()).ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')

    writeFileSync(file, JSON.stringify({ schema: 1, enabled: true, appliedScenarioId: null, endpoints: [{}], scenarios: [] }))
    expect(new MockStore(file).current.loadError).toMatch(/is invalid/)
  })
})

describe('mock serving', () => {
  async function startWith(workspace: MockWorkspace) {
    const file = tempFile()
    const store = new MockStore(file)
    store.save(store.current.version, workspace)
    server = await startServer({ port: 0, host: '127.0.0.1', mocksFile: file })
    return server
  }

  it('serves the effective response with its status, headers and delay', async () => {
    const running = await startWith(sample({ appliedScenarioId: 'outage' }))
    const started = Date.now()
    const res = await fetch(`http://127.0.0.1:${running.port}/__mock/user`, { method: 'POST', body: 'ignored' })
    expect(res.status).toBe(503)
    expect(res.headers.get('content-type')).toBe('text/plain')
    expect(res.headers.get('x-rn-debug-kit')).toBe('mock')
    expect(await res.text()).toBe('maintenance')
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })

  it('fails only the request, not the server, if a response cannot be sent', async () => {
    const running = await startWith(sample())
    // Bypass validation, as a hand-edited file loaded by an older version might.
    running.mocks.current.workspace.endpoints[0].responses[0].headers = { 'Bad Name': 'x' }
    const res = await fetch(`http://127.0.0.1:${running.port}/__mock/user`)
    expect(res.status).toBe(500)
    expect(res.headers.get('x-rn-debug-kit')).toBe('mock-error')
    const again = await fetch(`http://127.0.0.1:${running.port}/__mock/user`)
    expect(again.status).toBe(500)
  })

  it('defaults the content type and reports inactive mocks', async () => {
    const running = await startWith(sample())
    const res = await fetch(`http://127.0.0.1:${running.port}/__mock/user`)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await res.json()).toEqual({ vip: true })
    const missing = await fetch(`http://127.0.0.1:${running.port}/__mock/nope`)
    expect(missing.status).toBe(503)
    expect(missing.headers.get('x-rn-debug-kit')).toBe('mock-inactive')
  })
})

function openUi(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ui`)
  sockets.push(ws)
  const messages: ServerToUiMessage[] = []
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())))
  const waitFor = async <T extends ServerToUiMessage['type']>(type: T, match: (m: Extract<ServerToUiMessage, { type: T }>) => boolean = () => true) => {
    const deadline = Date.now() + 3000
    for (;;) {
      const found = [...messages].reverse().find((m) => m.type === type && match(m as any))
      if (found) return found as Extract<ServerToUiMessage, { type: T }>
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  return { ws, messages, waitFor, opened: new Promise<void>((resolve) => ws.once('open', () => resolve())) }
}

describe('mock editing from the UI', () => {
  it('saves, broadcasts and reports conflicts', async () => {
    const file = tempFile()
    server = await startServer({ port: 0, host: '127.0.0.1', mocksFile: file })
    const ui = openUi(server.port)
    await ui.opened
    const initial = await ui.waitFor('mocks')
    expect(initial.payload).toMatchObject({ file, workspace: emptyWorkspace() })

    ui.ws.send(JSON.stringify({ type: 'saveMocks', payload: { saveId: 's1', baseVersion: initial.payload.version, workspace: sample() } }))
    const ack = await ui.waitFor('mocksSaved')
    expect(ack.payload.saveId).toBe('s1')
    const saved = await ui.waitFor('mocks', (m) => m.payload.version === ack.payload.version)
    expect(saved.payload.workspace).toEqual(sample())
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(sample())

    // A second tab only gets the broadcast, not the acknowledgement.
    const other = openUi(server.port)
    await other.opened
    await other.waitFor('mocks')

    ui.ws.send(JSON.stringify({ type: 'saveMocks', payload: { saveId: 's2', baseVersion: initial.payload.version, workspace: emptyWorkspace() } }))
    const error = await ui.waitFor('mocksError')
    expect(error.payload).toMatchObject({ saveId: 's2', conflict: true, current: { version: ack.payload.version, workspace: sample() } })
    await new Promise((r) => setTimeout(r, 50))
    expect(other.messages.some((m) => m.type === 'mocksSaved' || m.type === 'mocksError')).toBe(false)
  })
})

describe('SDK end to end with mocks', () => {
  it('diverts matching requests and follows scenario switches immediately', async () => {
    const file = tempFile()
    const store = new MockStore(file)
    store.save(store.current.version, sample())
    server = await startServer({ port: 0, host: '127.0.0.1', mocksFile: file })
    const ui = openUi(server.port)
    await ui.opened
    let state = (await ui.waitFor('mocks')).payload

    // An XHR that really performs the request with fetch, so the mock server is exercised.
    class RealXHR extends FakeXHR {
      send(data?: unknown) {
        this.sent = data
        fetch(this.openedUrl, { method: this.openedMethod, headers: this.requestHeaders, body: data as any })
          .then(async (r) => {
            this.status = r.status
            ;(this as any).responseHeaders = [...r.headers].map(([k, v]) => `${k}: ${v}`).join('\r\n')
            this.response = await r.text()
            ;(this as any).emit('load')
          })
          .catch(() => (this as any).emit('error'))
          .finally(() => (this as any).emit('loadend'))
      }
    }
    const XHR = class extends RealXHR {}
    const fakeConsole = { debug() {}, log() {}, info() {}, warn() {}, error() {} } as unknown as Console
    connection = connect(
      { port: server.port, mockStartupWaitMs: 2000 },
      { env: { platform: 'ios', scriptURL: 'http://127.0.0.1:8081/index.bundle' }, createSocket: (u) => new WebSocket(u) as any, XMLHttpRequest: XHR, console: fakeConsole, errorUtils: null },
    )

    const get = () =>
      new Promise<{ status: number; body: string; url: string }>((resolve) => {
        const xhr = new XHR()
        xhr.open('GET', 'http://127.0.0.1:1/user?id=1')
        xhr.addEventListener('loadend', () => resolve({ status: xhr.status, body: String(xhr.response), url: xhr.openedUrl }))
        xhr.send()
      })

    // Sent immediately after connect(): held until the rules arrive, then mocked.
    expect(await get()).toMatchObject({ status: 200, body: '{"vip":true}' })

    const apply = async (scenarioId: string | null) => {
      ui.ws.send(JSON.stringify({ type: 'saveMocks', payload: { saveId: `apply-${scenarioId}`, baseVersion: state.version, workspace: { ...state.workspace, appliedScenarioId: scenarioId } } }))
      state = (await ui.waitFor('mocks', (m) => m.payload.version > state.version)).payload
      await new Promise((r) => setTimeout(r, 50)) // let the rules reach the app
    }
    await apply('guests')
    expect(await get()).toMatchObject({ status: 200, body: '{"vip":false}' })
    await apply('outage')
    expect(await get()).toMatchObject({ status: 503, body: 'maintenance' })

    // Capture keeps the original URL and marks the mock.
    const captured = await ui.waitFor('request', (m) => m.payload.response?.status === 503)
    expect(captured.payload.request).toMatchObject({ url: 'http://127.0.0.1:1/user?id=1', mockRuleId: 'user' })

    // Master switch off: the request goes to the real host (nothing listens on port 1).
    ui.ws.send(JSON.stringify({ type: 'saveMocks', payload: { saveId: 'off', baseVersion: state.version, workspace: { ...state.workspace, enabled: false } } }))
    state = (await ui.waitFor('mocks', (m) => m.payload.version > state.version)).payload
    await new Promise((r) => setTimeout(r, 50))
    const real = await get()
    expect(real.url).toBe('http://127.0.0.1:1/user?id=1')
    expect(real.status).toBe(0)
  })
})
