import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConsoleEntryPayload, NetworkRequestPayload, NetworkResponsePayload } from '@rn-debug-kit/protocol'
import { serialize } from '../src/serialize'
import { hostFromScriptURL, originFromScriptURL } from '../src/env'
import { BodyStore, textBody, utf8Length } from '../src/body'
import { installNetworkCapture, parseHeaders } from '../src/network'
import { installConsoleCapture } from '../src/console'
import { FakeBlob, FakeFileReader, FakeXHR, flush, freshXHRClass } from './fakes'

describe('serialize', () => {
  it('passes JSON values through', () => {
    expect(serialize({ a: 1, b: ['x', true, null] })).toEqual({ a: 1, b: ['x', true, null] })
  })

  it('tags values JSON cannot represent', () => {
    const fn = function named() {}
    expect(serialize([undefined, NaN, Infinity, -Infinity, 10n, fn, Symbol('s')])).toEqual([
      { $t: 'undefined' },
      { $t: 'number', v: 'NaN' },
      { $t: 'number', v: 'Infinity' },
      { $t: 'number', v: '-Infinity' },
      { $t: 'bigint', v: '10' },
      { $t: 'function', name: 'named' },
      { $t: 'symbol', v: 'Symbol(s)' },
    ])
    expect(serialize(new Date('2026-01-02T03:04:05.000Z'))).toEqual({ $t: 'date', v: '2026-01-02T03:04:05.000Z' })
    const error = serialize(new TypeError('boom')) as any
    expect(error).toMatchObject({ $t: 'error', name: 'TypeError', message: 'boom' })
    expect(typeof error.stack).toBe('string')
  })

  it('marks cycles but not repeated references', () => {
    const shared = { x: 1 }
    const cyclic: any = { shared, again: shared }
    cyclic.self = cyclic
    expect(serialize(cyclic)).toEqual({ shared: { x: 1 }, again: { x: 1 }, self: { $t: 'circular' } })
  })

  it('applies depth, entry and string limits', () => {
    const limits = { maxDepth: 2, maxEntries: 2, maxString: 3 }
    expect(serialize({ a: { b: { c: 1 } } }, limits)).toEqual({ a: { b: { $t: 'truncated', reason: 'depth' } } })
    expect(serialize([1, 2, 3], limits)).toEqual([1, 2, { $t: 'truncated', reason: 'length' }])
    expect(serialize('abcdef', limits)).toBe('abc… (3 more chars)')
  })

  it('stops after the node budget', () => {
    const wide = Array.from({ length: 50 }, (_, i) => ({ i }))
    const out = serialize(wide, { maxNodes: 10 }) as unknown[]
    expect(out.slice(-1)).toEqual([{ $t: 'truncated', reason: 'size' }])
    expect(JSON.stringify(out).length).toBeLessThan(600)
  })

  it('survives throwing getters and escapes a real $t key', () => {
    const obj = Object.defineProperty({ $t: 'fake' }, 'bad', {
      enumerable: true,
      get() {
        throw new Error('nope')
      },
    })
    expect(serialize(obj)).toEqual({ $$t: 'fake', bad: '[getter threw: nope]' })
  })

  it('serializes Map and Set as arrays', () => {
    expect(serialize(new Map([['k', 1]]))).toEqual([['k', 1]])
    expect(serialize(new Set([1, 2]))).toEqual([1, 2])
  })
})

describe('body sizes', () => {
  it('measures UTF-8 bytes, including surrogate pairs', () => {
    expect(utf8Length('abc')).toBe(3)
    expect(utf8Length('é')).toBe(2)
    expect(utf8Length('你好')).toBe(6)
    expect(utf8Length('😀')).toBe(4)
    expect(utf8Length('\ud800x')).toBe(4) // lone surrogate counts as 3, like TextEncoder's replacement char
    expect(utf8Length('😀')).toBe(new TextEncoder().encode('😀').length)
    expect(textBody('你好你好', 'text/plain', 2).body).toMatchObject({ data: '你好', size: 12, truncated: true })
  })
})

describe('host discovery', () => {
  it.each([
    ['http://192.168.1.5:8081/index.bundle?platform=ios', '192.168.1.5', 'http://192.168.1.5:8081'],
    ['http://localhost:8081/index.bundle', 'localhost', 'http://localhost:8081'],
    ['http://10.0.2.2:8081/index.bundle?platform=android', '10.0.2.2', 'http://10.0.2.2:8081'],
    ['https://Dev.Example.com/main.bundle', 'Dev.Example.com', 'https://dev.example.com'],
    ['http://[::1]:8081/index.bundle', '[::1]', 'http://[::1]:8081'],
  ])('reads %s', (url, host, origin) => {
    expect(hostFromScriptURL(url)).toBe(host)
    expect(originFromScriptURL(url)).toBe(origin)
  })

  it('returns undefined for embedded bundles', () => {
    expect(hostFromScriptURL('file:///data/app/main.jsbundle')).toBeUndefined()
    expect(hostFromScriptURL(undefined)).toBeUndefined()
  })
})

describe('network capture', () => {
  let uninstall = () => {}
  afterEach(() => uninstall())

  function setup(overrides: { inlineLimit?: number; ignore?: (url: string) => boolean } = {}) {
    const XHR = freshXHRClass()
    const requests: NetworkRequestPayload[] = []
    const responses: NetworkResponsePayload[] = []
    const bodies = new BodyStore()
    let n = 0
    let t = 1000
    uninstall = installNetworkCapture({
      XMLHttpRequest: XHR,
      FileReader: FakeFileReader,
      shouldIgnore: overrides.ignore ?? (() => false),
      onRequest: (p) => requests.push(p),
      onResponse: (p) => responses.push(p),
      bodies,
      inlineLimit: overrides.inlineLimit ?? 1000,
      nextId: () => String(++n),
      now: () => (t += 10),
    })
    return { XHR, requests, responses, bodies }
  }

  it('captures a text request and response', async () => {
    const { XHR, requests, responses } = setup()
    FakeXHR.nextResponse = { status: 201, headers: 'Content-Type: application/json\r\nX-A: 1\r\n', body: '{"ok":true}' }
    const xhr = new XHR()
    xhr.open('post', 'https://api.test/items?x=1')
    xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.send('{"name":"a"}')
    await flush()

    expect(requests).toEqual([
      {
        id: '1',
        method: 'POST',
        url: 'https://api.test/items?x=1',
        headers: { 'Content-Type': 'application/json' },
        body: { kind: 'json', data: '{"name":"a"}', size: 12, truncated: false, contentType: 'application/json' },
        startedAt: 1010,
      },
    ])
    expect(responses).toEqual([
      {
        id: '1',
        status: 201,
        headers: { 'content-type': 'application/json', 'x-a': '1' },
        body: { kind: 'json', data: '{"ok":true}', size: 11, truncated: false, contentType: 'application/json' },
        endedAt: 1020,
        error: undefined,
        timedOut: undefined,
      },
    ])
    expect(xhr.sent).toBe('{"name":"a"}')
  })

  it('reads blob responses the way RN fetch delivers them', async () => {
    const { XHR, responses } = setup()
    FakeXHR.nextResponse = { status: 200, headers: 'content-type: text/plain\r\n', body: new FakeBlob('hello', 'text/plain') }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/text')
    xhr.responseType = 'blob'
    xhr.send()
    await flush()
    expect(responses[0].body).toEqual({ kind: 'text', data: 'hello', size: 5, truncated: false, contentType: 'text/plain' })
  })

  it('omits binary blob bodies', async () => {
    const { XHR, responses } = setup()
    FakeXHR.nextResponse = { status: 200, headers: 'content-type: image/png\r\n', body: new FakeBlob('PNG...', 'image/png') }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/img.png')
    xhr.responseType = 'blob'
    xhr.send()
    await flush()
    expect(responses[0].body).toEqual({ kind: 'omitted', size: 6, truncated: false, contentType: 'image/png' })
  })

  it('truncates large bodies and keeps the full one for later', async () => {
    const { XHR, responses, bodies } = setup({ inlineLimit: 4 })
    FakeXHR.nextResponse = { status: 200, headers: 'content-type: text/plain\r\n', body: 'abcdefgh' }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/big')
    xhr.send()
    await flush()
    expect(responses[0].body).toMatchObject({ data: 'abcd', truncated: true, size: 8 })
    expect(bodies.get('1', 'response')).toMatchObject({ data: 'abcdefgh', truncated: false })
  })

  it.each([
    ['error', 'Network request failed', undefined],
    ['timeout', 'Timed out', true],
    ['abort', 'Aborted', undefined],
  ] as const)('reports %s as a failed response', async (fail, error, timedOut) => {
    const { XHR, responses } = setup()
    FakeXHR.nextResponse = { status: 0, fail }
    const xhr = new XHR()
    xhr.open('GET', 'https://api.test/fail')
    xhr.send()
    await flush()
    expect(responses[0]).toMatchObject({ status: 0, error, timedOut, headers: {}, body: undefined })
  })

  it('reports each send of a reused XHR exactly once (spec XHRs allow reuse)', async () => {
    const { XHR, responses } = setup()
    const xhr = new XHR()
    xhr.allowReopenAfterDone = true
    FakeXHR.nextResponse = { status: 200, headers: 'content-type: text/plain\r\n', body: 'first' }
    xhr.open('GET', 'https://api.test/1')
    xhr.send()
    await flush()
    FakeXHR.nextResponse = { status: 201, headers: 'content-type: text/plain\r\n', body: 'second' }
    xhr.open('GET', 'https://api.test/2')
    xhr.send()
    await flush()
    expect(responses.map((r) => [r.id, r.status, r.body?.data])).toEqual([
      ['1', 200, 'first'],
      ['2', 201, 'second'],
    ])
  })

  it('keeps every value of repeated FormData fields', async () => {
    const { XHR, requests } = setup()
    FakeXHR.nextResponse = { status: 200, body: '' }
    const xhr = new XHR()
    xhr.open('POST', 'https://api.test/upload')
    xhr.send({ _parts: [['tag', 'a'], ['tag', 'b'], ['tag', 'c'], ['one', '1']] })
    await flush()
    expect(JSON.parse(requests[0].body!.data!)).toEqual({ tag: ['a', 'b', 'c'], one: '1' })
  })

  it('records FormData fields and skips ignored URLs', async () => {
    const { XHR, requests } = setup({ ignore: (url) => url.includes('/skip') })
    FakeXHR.nextResponse = { status: 200, body: '' }
    const form = { _parts: [['name', 'a'], ['avatar', { uri: 'file:///a.png', name: 'a.png', type: 'image/png' }]] }
    const a = new XHR()
    a.open('POST', 'https://api.test/upload')
    a.send(form)
    const b = new XHR()
    b.open('GET', 'https://api.test/skip')
    b.send()
    await flush()
    expect(requests.map((r) => r.url)).toEqual(['https://api.test/upload'])
    expect(JSON.parse(requests[0].body!.data!)).toEqual({ name: 'a', avatar: '[file a.png, image/png]' })
    // It describes the fields; it isn't the multipart body, so it has no size.
    expect(requests[0].body).toMatchObject({ summary: 'form-data' })
    expect(requests[0].body).not.toHaveProperty('size')
  })

  it('restores the prototype on uninstall', () => {
    const XHR = freshXHRClass()
    const before = XHR.prototype.send
    const restore = installNetworkCapture({
      XMLHttpRequest: XHR,
      shouldIgnore: () => false,
      onRequest: () => {},
      onResponse: () => {},
      bodies: new BodyStore(),
      inlineLimit: 10,
      nextId: () => '1',
    })
    expect(XHR.prototype.send).not.toBe(before)
    restore()
    expect(XHR.prototype.send).toBe(before)
  })

  it('merges repeated response headers', () => {
    expect(parseHeaders('Set-Cookie: a=1\r\nset-cookie: b=2\r\nbad line\r\n')).toEqual({ 'set-cookie': 'a=1, b=2' })
  })
})

describe('console capture', () => {
  it('calls the original first, then emits a serialized entry', () => {
    const calls: unknown[][] = []
    const fake = { debug() {}, log: (...a: unknown[]) => calls.push(a), info() {}, warn() {}, error() {} } as unknown as Console
    const entries: ConsoleEntryPayload[] = []
    const restore = installConsoleCapture({ console: fake, onEntry: (e) => entries.push(e), nextId: () => 'id', now: () => 5 })
    fake.log('hi', { a: undefined })
    expect(calls).toEqual([['hi', { a: undefined }]])
    expect(entries).toEqual([{ id: 'id', level: 'log', source: 'console', args: ['hi', { a: { $t: 'undefined' } }], timestamp: 5 }])
    restore()
    fake.log('after')
    expect(entries).toHaveLength(1)
  })

  it('does not recurse when emitting logs', () => {
    const fake = { debug() {}, log() {}, info() {}, warn() {}, error() {} } as unknown as Console
    const entries: ConsoleEntryPayload[] = []
    const restore = installConsoleCapture({
      console: fake,
      onEntry: (e) => {
        entries.push(e)
        fake.warn('from inside onEntry')
      },
      nextId: () => 'id',
    })
    fake.log('outer')
    expect(entries.map((e) => e.level)).toEqual(['log'])
    restore()
  })

  it('reports uncaught errors and chains the previous handler', () => {
    const fake = { debug() {}, log() {}, info() {}, warn() {}, error() {} } as unknown as Console
    let handler: (e: unknown, fatal?: boolean) => void = () => {}
    const previous = vi.fn()
    handler = previous
    const errorUtils = { getGlobalHandler: () => handler, setGlobalHandler: (h: typeof handler) => (handler = h) }
    const entries: ConsoleEntryPayload[] = []
    const restore = installConsoleCapture({ console: fake, onEntry: (e) => entries.push(e), nextId: () => 'id', errorUtils })
    const error = new Error('crash')
    handler(error, true)
    expect(previous).toHaveBeenCalledWith(error, true)
    expect(entries[0]).toMatchObject({ level: 'error', source: 'exception', args: ['Uncaught (fatal)', { $t: 'error', message: 'crash' }] })
    restore()
    expect(handler).toBe(previous)
  })
})
