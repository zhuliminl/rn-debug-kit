import { describe, expect, it } from 'vitest'
import type { CapturedRequest } from '@rn-debug-kit/protocol'
import { formatDuration, formatSize, prettyBody, splitUrl, statusLabel, toCurl } from '../src/format'

function captured(overrides: Partial<CapturedRequest['request']> = {}, response?: CapturedRequest['response']): CapturedRequest {
  return {
    clientId: 'c',
    id: '1',
    request: { id: '1', method: 'GET', url: 'https://api.test/a?b=1', headers: {}, startedAt: 0, ...overrides },
    response,
  }
}

describe('toCurl', () => {
  it('quotes headers, body and URL', () => {
    const r = captured({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { kind: 'json', data: `{"name":"O'Brien"}`, truncated: false },
    })
    expect(toCurl(r)).toBe(
      `curl -X POST -H 'Content-Type: application/json' --data-raw '{"name":"O'\\''Brien"}' 'https://api.test/a?b=1'`,
    )
  })

  it('quotes a method that is not a plain token', () => {
    expect(toCurl(captured({ method: 'GET;rm -rf ~' }))).toBe(`curl -X 'GET;rm -rf ~' 'https://api.test/a?b=1'`)
  })

  it('marks a truncated body', () => {
    const r = captured({ method: 'PUT', body: { kind: 'text', data: 'abc', truncated: true, size: 10 } })
    expect(toCurl(r)).toContain(`--data-raw 'abc…[truncated]'`)
  })
})

describe('format helpers', () => {
  it('splits URLs', () => {
    expect(splitUrl('https://api.test:8443/a/b?c=1')).toEqual({ origin: 'https://api.test:8443', path: '/a/b?c=1' })
    expect(splitUrl('https://api.test')).toEqual({ origin: 'https://api.test', path: '/' })
  })

  it('labels statuses', () => {
    expect(statusLabel(captured())).toBe('…')
    expect(statusLabel(captured({}, { id: '1', status: 0, headers: {}, endedAt: 1, error: 'Aborted' }))).toBe('aborted')
    expect(statusLabel(captured({}, { id: '1', status: 0, headers: {}, endedAt: 1, error: 'Timed out', timedOut: true }))).toBe('timeout')
    expect(statusLabel(captured({}, { id: '1', status: 404, headers: {}, endedAt: 1 }))).toBe('404')
  })

  it('pretty-prints complete JSON only', () => {
    expect(prettyBody({ kind: 'json', data: '{"a":1}', truncated: false })).toBe('{\n  "a": 1\n}')
    expect(prettyBody({ kind: 'json', data: '{"a":', truncated: true })).toBe('{"a":')
  })

  it('formats sizes and durations', () => {
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(2048)).toBe('2.0 KB')
    expect(formatDuration(250)).toBe('250 ms')
    expect(formatDuration(1500)).toBe('1.50 s')
  })
})
