import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MockRule, NetworkRequestPayload } from '@rn-debug-kit/protocol'
import { BodyStore } from '../src/body'
import { MockRules } from '../src/mocks'
import { installNetworkCapture } from '../src/network'
import { FakeXHR, flush, freshXHRClass } from './fakes'

const rule: MockRule = { id: 'ep 1', method: 'GET', path: { kind: 'exact', value: '/user' }, query: { mode: 'ignore' } }

describe('MockRules', () => {
  afterEach(() => vi.useRealTimers())

  it('routes matching requests to the server', () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 0 })
    mocks.update(true, [rule])
    expect(mocks.route('GET', 'https://api.test/user?x=1')).toEqual({ ruleId: 'ep 1', url: 'http://localhost:9393/__mock/ep%201' })
    expect(mocks.route('POST', 'https://api.test/user')).toBeUndefined()
    mocks.update(false, [rule])
    expect(mocks.route('GET', 'https://api.test/user')).toBeUndefined()
  })

  it('holds requests until the first rules arrive, once', () => {
    const mocks = new MockRules({ serverOrigin: 'http://h:1', startupWaitMs: 1000 })
    const sent: string[] = []
    expect(mocks.defer(() => sent.push('a'))).toBe(true)
    expect(sent).toEqual([])
    mocks.update(true, [])
    expect(sent).toEqual(['a'])
    expect(mocks.defer(() => sent.push('b'))).toBe(false)
  })

  it('stops holding after the startup wait', () => {
    vi.useFakeTimers()
    const mocks = new MockRules({ serverOrigin: 'http://h:1', startupWaitMs: 1000 })
    const sent: string[] = []
    mocks.defer(() => sent.push('a'))
    vi.advanceTimersByTime(999)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual(['a'])
    expect(mocks.defer(() => sent.push('b'))).toBe(false)
  })
})

describe('mock routing in the XHR patch', () => {
  let uninstall = () => {}
  afterEach(() => uninstall())

  function setup(mocks: MockRules, capture = true) {
    const XHR = freshXHRClass()
    const requests: NetworkRequestPayload[] = []
    let n = 0
    uninstall = installNetworkCapture({
      XMLHttpRequest: XHR,
      shouldIgnore: (url) => url.startsWith('http://localhost:9393'),
      onRequest: (p) => requests.push(p),
      onResponse: () => {},
      bodies: new BodyStore(),
      inlineLimit: 1000,
      nextId: () => String(++n),
      capture,
      mocks,
    })
    return { XHR, requests }
  }

  it('reopens towards the mock, keeping method, headers and body, and records the original URL', async () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 0 })
    mocks.update(true, [{ ...rule, method: 'POST' }])
    const { XHR, requests } = setup(mocks)
    FakeXHR.nextResponse = { status: 200, body: '' }
    const xhr = new XHR()
    xhr.open('POST', 'https://api.test/user', true)
    xhr.setRequestHeader('Authorization', 'Bearer x')
    xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.send('{"a":1}')
    await flush()
    expect([xhr.openedMethod, xhr.openedUrl]).toEqual(['POST', 'http://localhost:9393/__mock/ep%201'])
    expect(xhr.requestHeaders).toEqual([
      ['Authorization', 'Bearer x'],
      ['Content-Type', 'application/json'],
    ])
    expect(xhr.sent).toBe('{"a":1}')
    expect(requests[0]).toMatchObject({ method: 'POST', url: 'https://api.test/user', mockRuleId: 'ep 1' })
  })

  it('leaves other requests alone', async () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 0 })
    mocks.update(true, [rule])
    const { XHR, requests } = setup(mocks)
    FakeXHR.nextResponse = { status: 200, body: '' }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/other')
    xhr.send()
    await flush()
    expect(xhr.openedUrl).toBe('https://api.test/other')
    expect(requests[0].mockRuleId).toBeUndefined()
  })

  it('sends held requests once rules arrive, and skips ones aborted meanwhile', async () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 5000 })
    const { XHR, requests } = setup(mocks)
    FakeXHR.nextResponse = { status: 200, body: '' }
    const early = new XHR()
    early.open('GET', 'https://api.test/user')
    early.send()
    const cancelled = new XHR()
    cancelled.open('GET', 'https://api.test/other')
    cancelled.send()
    cancelled.abort?.()
    expect(early.sent).toBeUndefined()
    // Nothing reached the real XHR yet, so it can still be opened exactly once (React Native allows no second open).
    expect(early.readyState).toBe(0)

    mocks.update(true, [rule])
    await flush()
    expect(early.openedUrl).toBe('http://localhost:9393/__mock/ep%201')
    expect(cancelled.sent).toBeUndefined()
    expect(requests.map((r) => r.url)).toEqual(['https://api.test/user'])
  })

  it('reports an abort of a held, already-sent request without sending it', async () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 5000 })
    const { XHR, requests } = setup(mocks)
    const xhr = new XHR()
    const events: string[] = []
    xhr.addEventListener('abort', () => events.push('abort'))
    xhr.addEventListener('loadend', () => events.push('loadend'))
    xhr.open('GET', 'https://api.test/user')
    xhr.send()
    xhr.abort?.()
    expect(events).toEqual(['abort', 'loadend'])
    mocks.update(true, [rule])
    await flush()
    expect(xhr.sent).toBeUndefined()
    expect(requests).toEqual([])
  })

  it("uses React Native's setReadyState to report the abort when available", () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 5000 })
    const { XHR } = setup(mocks)
    const states: number[] = []
    const xhr = new XHR() as any
    xhr.setReadyState = (s: number) => states.push(s)
    xhr.open('GET', 'https://api.test/user')
    xhr.send()
    xhr.abort()
    expect(states).toEqual([4])
  })

  it('still serves mocks when capture is off', async () => {
    const mocks = new MockRules({ serverOrigin: 'http://localhost:9393', startupWaitMs: 0 })
    mocks.update(true, [rule])
    const { XHR, requests } = setup(mocks, false)
    FakeXHR.nextResponse = { status: 200, body: '' }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/user')
    xhr.send()
    await flush()
    expect(xhr.openedUrl).toBe('http://localhost:9393/__mock/ep%201')
    expect(requests).toEqual([])
  })
})
