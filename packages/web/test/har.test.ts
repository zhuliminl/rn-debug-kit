import { describe, expect, it } from 'vitest'
import type { CapturedRequest } from '@rn-debug-kit/protocol'
import { REDACTED, harFileName, queryPairs, toHar } from '../src/har'

const base: CapturedRequest = {
  clientId: 'c',
  id: '1',
  request: {
    id: '1',
    method: 'POST',
    url: 'https://api.test/v1/items?page=2&q=a%20b',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret', Cookie: 'sid=1' },
    body: { kind: 'json', data: '{"a":1}', size: 7, truncated: false },
    startedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  },
  response: {
    id: '1',
    status: 201,
    headers: { 'content-type': 'application/json', 'set-cookie': 'sid=2' },
    body: { kind: 'json', data: '{"ok":', size: 20, truncated: true },
    endedAt: Date.UTC(2026, 0, 2, 3, 4, 5) + 120,
  },
}

describe('toHar', () => {
  it('builds a HAR 1.2 entry and redacts credentials by default', () => {
    const har = toHar([base], { redact: true, creatorVersion: '0.1.0' })
    expect(har.log).toMatchObject({ version: '1.2', creator: { name: 'rn-debug-kit', version: '0.1.0' } })
    const e = har.log.entries[0]
    expect(e).toMatchObject({ startedDateTime: '2026-01-02T03:04:05.000Z', time: 120, timings: { wait: 120 } })
    expect(e.request).toMatchObject({
      method: 'POST',
      url: base.request.url,
      queryString: [
        { name: 'page', value: '2' },
        { name: 'q', value: 'a b' },
      ],
      postData: { mimeType: 'application/json', text: '{"a":1}' },
    })
    expect(e.request.headers).toEqual([
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Authorization', value: REDACTED },
      { name: 'Cookie', value: REDACTED },
    ])
    expect(e.response.headers).toContainEqual({ name: 'set-cookie', value: REDACTED })
    expect(e.response.content).toMatchObject({ size: 20, mimeType: 'application/json', text: '{"ok":', comment: expect.stringContaining('Truncated') })
  })

  it('keeps credentials when asked and prefers loaded full bodies', () => {
    const har = toHar([base], {
      redact: false,
      creatorVersion: '0.1.0',
      fullBody: (_r, part) => (part === 'response' ? { kind: 'json', data: '{"ok":true,"id":42}', size: 20, truncated: false } : undefined),
    })
    const e = har.log.entries[0]
    expect(e.request.headers).toContainEqual({ name: 'Authorization', value: 'Bearer secret' })
    // Size is measured from the full text (19 bytes), not taken from the payload.
    expect(e.response.content).toEqual({ size: 19, mimeType: 'application/json', text: '{"ok":true,"id":42}' })
  })

  it('exports pending, failed, mocked and binary requests without throwing', () => {
    const pending: CapturedRequest = { ...base, id: '2', response: undefined, request: { ...base.request, id: '2', body: undefined } }
    const failed: CapturedRequest = { ...base, id: '3', response: { id: '3', status: 0, headers: {}, endedAt: base.request.startedAt + 5, error: 'Timed out', timedOut: true } }
    const mocked: CapturedRequest = { ...base, id: '4', request: { ...base.request, mockRuleId: 'ep_1' } }
    const binary: CapturedRequest = { ...base, id: '5', response: { ...base.response!, body: { kind: 'omitted', size: 900, truncated: false, contentType: 'image/png' } } }
    const [p, f, m, b] = toHar([pending, failed, mocked, binary], { redact: true, creatorVersion: 'x' }).log.entries
    expect(p).toMatchObject({ time: 0, response: { status: 0 }, comment: expect.stringContaining('No response') })
    expect(p.request).not.toHaveProperty('postData')
    expect(f).toMatchObject({ response: { status: 0 }, comment: 'Timed out' })
    expect(m.comment).toContain('mock ep_1')
    expect(b.response.content).toEqual({ size: 900, mimeType: 'application/json', comment: 'Body not captured (binary).' })
  })

  it('keeps repeated query parameters in order, leaves the HTTP version unknown and records redirects', () => {
    const redirect: CapturedRequest = {
      ...base,
      request: { ...base.request, url: 'https://api.test/a?tag=x&tag=y&q=1+2#frag', body: undefined },
      response: { id: '1', status: 302, headers: { Location: 'https://api.test/b' }, endedAt: base.request.startedAt + 1 },
    }
    const e = toHar([redirect], { redact: true, creatorVersion: 'x' }).log.entries[0]
    expect(e.request.queryString).toEqual([
      { name: 'tag', value: 'x' },
      { name: 'tag', value: 'y' },
      { name: 'q', value: '1 2' },
    ])
    expect(e.request.httpVersion).toBe('')
    expect(e.response.httpVersion).toBe('')
    expect(e.response.redirectURL).toBe('https://api.test/b')
    expect(queryPairs('https://api.test/a')).toEqual([])
  })

  it('reports sizes in bytes', () => {
    const r: CapturedRequest = {
      ...base,
      request: { ...base.request, body: { kind: 'text', data: '你好', truncated: false } },
      response: { ...base.response!, body: { kind: 'text', data: 'héllo', truncated: false } },
    }
    const e = toHar([r], { redact: true, creatorVersion: 'x' }).log.entries[0]
    expect(e.request.bodySize).toBe(6)
    expect(e.response.content.size).toBe(6)
  })

  it('exports FormData summaries as multipart params, not as a raw body', () => {
    const upload: CapturedRequest = {
      ...base,
      request: {
        ...base.request,
        headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
        body: { kind: 'json', data: JSON.stringify({ tag: ['a', 'b'], avatar: '[file a.png, image/png]', n: 3 }), truncated: false, summary: 'form-data' },
      },
    }
    const e = toHar([upload], { redact: true, creatorVersion: 'x' }).log.entries[0]
    expect(e.request.bodySize).toBe(-1)
    expect(e.request.postData).toEqual({
      mimeType: 'multipart/form-data; boundary=x',
      params: [
        { name: 'tag', value: 'a' },
        { name: 'tag', value: 'b' },
        { name: 'avatar', value: '', fileName: 'a.png', contentType: 'image/png' },
        { name: 'n', value: '3' },
      ],
      comment: expect.stringContaining('not captured'),
    })
  })

  it('measures complete bodies itself instead of trusting a reported character count', () => {
    const r: CapturedRequest = { ...base, request: { ...base.request, body: { kind: 'text', data: '你好', size: 2, truncated: false } } }
    expect(toHar([r], { redact: true, creatorVersion: 'x' }).log.entries[0].request.bodySize).toBe(6)
  })

  it('names files with a timestamp', () => {
    expect(harFileName(new Date(2026, 10, 30, 9, 5, 7))).toBe('rn-debug-kit-20261130-090507.har')
  })
})
