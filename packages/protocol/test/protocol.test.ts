import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, createMessage, decode, encode, isCompatible } from '@rn-debug-kit/protocol'

describe('protocol', () => {
  it('round-trips a message through encode/decode', () => {
    const message = createMessage('hello', {
      protocol: PROTOCOL_VERSION,
      sdkVersion: '0.0.0',
      platform: 'ios',
      appName: 'Example',
    })
    const result = decode(encode(message))
    expect(result).toEqual({ ok: true, message })
  })

  it('accepts every message type with its required fields', () => {
    const samples = [
      createMessage('hello.ack', { protocol: 1, serverVersion: '0.0.0', accepted: true, clientId: 'c1' }),
      createMessage('network.request', { id: '1', method: 'GET', url: 'https://x/y', headers: {}, startedAt: 1 }),
      createMessage('network.response', { id: '1', status: 200, headers: {}, endedAt: 2 }),
      createMessage('network.getBody', { id: '1', part: 'response' }),
      createMessage('network.body', { id: '1', part: 'request', body: { kind: 'text', data: 'a', truncated: false } }),
      createMessage('console.entry', { id: '1', level: 'warn', source: 'console', args: ['x', { $t: 'undefined' }], timestamp: 3 }),
      createMessage('mock.rules', {
        revision: 1,
        enabled: true,
        rules: [{ id: 'r1', method: 'GET', path: { kind: 'glob', value: '/api/*' }, query: { mode: 'ignore' } }],
      }),
    ]
    for (const sample of samples) {
      expect(decode(encode(sample))).toEqual({ ok: true, message: sample })
    }
  })

  it.each([
    ['not json', 'invalid JSON'],
    ['[]', 'frame is not an object'],
    [JSON.stringify({ v: 99, type: 'hello', payload: {} }), 'unsupported protocol version 99'],
    [JSON.stringify({ v: 1, type: 'nope', payload: {} }), 'unknown message type nope'],
    [JSON.stringify({ v: 1, type: 'toString', payload: {} }), 'unknown message type toString'],
    [JSON.stringify({ v: 1, type: 'hello', payload: null }), 'hello: payload is not an object'],
    [JSON.stringify({ v: 1, type: 'hello', payload: { protocol: 1 } }), 'hello: field "sdkVersion" must be string'],
    [
      JSON.stringify({ v: 1, type: 'network.getBody', payload: { id: '1', part: 'trailer' } }),
      'network.getBody: field "part" must be request or response',
    ],
    [
      JSON.stringify({ v: 1, type: 'console.entry', payload: { id: '1', level: 'fatal', source: 's', args: [], timestamp: 1 } }),
      'console.entry: unknown log level fatal',
    ],
  ])('rejects %s', (raw, error) => {
    expect(decode(raw)).toEqual({ ok: false, error })
  })

  it('reports compatibility by exact protocol version', () => {
    expect(isCompatible(PROTOCOL_VERSION)).toBe(true)
    expect(isCompatible(PROTOCOL_VERSION + 1)).toBe(false)
    expect(isCompatible('1')).toBe(false)
  })
})
