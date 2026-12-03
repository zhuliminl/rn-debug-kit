import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '@rn-debug-kit/protocol'
import { Transport, type SocketLike } from '../src/transport'
import { connect } from '../src/index'

/** A socket that never connects: it closes right away, like a refused connection. */
function refusingSocket(): SocketLike {
  const socket: SocketLike = { readyState: 3, send() {}, close() {}, onopen: null, onclose: null, onerror: null, onmessage: null }
  setTimeout(() => socket.onclose?.({}), 0)
  return socket
}

const hello = { protocol: PROTOCOL_VERSION, sdkVersion: 'x', platform: 'ios' as const, appName: 'T' }

describe('unreachable server', () => {
  afterEach(() => vi.useRealTimers())

  it('reports once after the configured number of failed attempts', async () => {
    vi.useFakeTimers()
    const onUnreachable = vi.fn()
    const transport = new Transport({ url: 'ws://h:1/app', hello, createSocket: refusingSocket, onMessage: () => {}, onUnreachable, unreachableAfter: 3, minBackoffMs: 10, maxBackoffMs: 10 })
    transport.start()
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(20)
    expect(onUnreachable).toHaveBeenCalledTimes(1)
    expect(onUnreachable).toHaveBeenCalledWith(3)
    transport.stop()
  })

  it('tells the developer which URL and port to check, without a LogBox warning', async () => {
    vi.useFakeTimers()
    const logs: string[] = []
    const warns: string[] = []
    const fake = { debug() {}, log: (m: string) => logs.push(m), info() {}, warn: (m: string) => warns.push(m), error() {} } as unknown as Console
    const connection = connect(
      { port: 8089, network: false, console: false, mocks: false },
      { env: { platform: 'android', scriptURL: 'http://localhost:8088/index.bundle?platform=android' }, createSocket: refusingSocket, console: fake },
    )
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(500)
    connection.disconnect()
    expect(connection.url).toBe('ws://localhost:8089/app')
    expect(warns).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain("Can't reach the debug server at ws://localhost:8089/app")
    expect(logs[0]).toContain('--port 8089')
    expect(logs[0]).toContain('http://localhost:8088/index.bundle')
  })
})

describe('Metro on a custom port', () => {
  it('connects to the Metro host and ignores only that Metro port', async () => {
    const { freshXHRClass, FakeXHR, flush } = await import('./fakes')
    const XHR = freshXHRClass()
    const sent: string[] = []
    const socket = (): SocketLike => {
      const s: SocketLike = {
        readyState: 1,
        send: (frame: string) => {
          const m = JSON.parse(frame)
          if (m.type === 'hello') queueMicrotask(() => s.onmessage?.({ data: JSON.stringify({ v: 1, type: 'hello.ack', payload: { protocol: PROTOCOL_VERSION, serverVersion: 'x', accepted: true } }) }))
          if (m.type === 'network.request') sent.push(m.payload.url)
        },
        close() {},
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
      }
      queueMicrotask(() => s.onopen?.({}))
      return s
    }
    const fake = { debug() {}, log() {}, info() {}, warn() {}, error() {} } as unknown as Console
    const connection = connect(
      { mocks: false, console: false },
      { env: { platform: 'android', scriptURL: 'http://localhost:8088/index.bundle?platform=android' }, createSocket: socket, XMLHttpRequest: XHR, console: fake },
    )
    expect(connection.url).toBe('ws://localhost:9393/app')
    await flush()
    FakeXHR.nextResponse = { status: 200, body: '' }
    for (const url of ['http://localhost:8088/symbolicate', 'http://localhost:8081/api/other-metro', 'https://api.test/x']) {
      const xhr = new XHR()
      xhr.open('GET', url)
      xhr.send()
    }
    await flush()
    connection.disconnect()
    expect(sent).toEqual(['http://localhost:8081/api/other-metro', 'https://api.test/x'])
  })
})
