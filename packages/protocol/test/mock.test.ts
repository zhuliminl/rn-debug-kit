import { describe, expect, it } from 'vitest'
import {
  compileRules,
  effectiveResponse,
  emptyWorkspace,
  findRule,
  globToRegExpSource,
  parseUrl,
  ruleMatches,
  validateWorkspace,
  type MockEndpoint,
  type MockWorkspace,
} from '@rn-debug-kit/protocol'

function endpoint(id: string, overrides: Partial<MockEndpoint> = {}): MockEndpoint {
  return {
    id,
    method: 'GET',
    path: { kind: 'exact', value: `/${id}` },
    query: { mode: 'ignore' },
    responses: [
      { id: `${id}-ok`, name: 'ok', status: 200, delayMs: 0, headers: {}, body: '{}' },
      { id: `${id}-err`, name: 'error', status: 500, delayMs: 0, headers: {}, body: '' },
    ],
    activeResponseId: `${id}-ok`,
    ...overrides,
  }
}

function workspace(overrides: Partial<MockWorkspace> = {}): MockWorkspace {
  return { ...emptyWorkspace(), endpoints: [endpoint('a'), endpoint('b', { activeResponseId: null })], ...overrides }
}

describe('parseUrl', () => {
  it('splits absolute and relative URLs', () => {
    expect(parseUrl('https://api.test:8443/v1/items?a=1&b=x%20y&c#frag')).toEqual({ pathname: '/v1/items', query: { a: '1', b: 'x y', c: '' } })
    expect(parseUrl('/v1/items?q=a+b')).toEqual({ pathname: '/v1/items', query: { q: 'a b' } })
    expect(parseUrl('https://api.test')).toEqual({ pathname: '/', query: {} })
    expect(parseUrl('https://api.test/x?bad=%E0%A4%A')).toEqual({ pathname: '/x', query: { bad: '%E0%A4%A' } })
  })
})

describe('matching', () => {
  it('matches globs within and across segments', () => {
    expect(globToRegExpSource('/users/*/posts')).toBe('^/users/[^/]*/posts$')
    const one = { id: 'r', method: 'GET', path: { kind: 'glob' as const, value: '/users/*' }, query: { mode: 'ignore' as const } }
    expect(ruleMatches(one, 'get', 'https://x/users/42')).toBe(true)
    expect(ruleMatches(one, 'GET', 'https://x/users/42/posts')).toBe(false)
    const deep = { ...one, path: { kind: 'glob' as const, value: '/users/**' } }
    expect(ruleMatches(deep, 'GET', 'https://x/users/42/posts')).toBe(true)
    expect(ruleMatches({ ...one, path: { kind: 'glob', value: '/a.b' } }, 'GET', '/aXb')).toBe(false)
  })

  it('matches regex, methods and query modes', () => {
    const rule = { id: 'r', method: '*', path: { kind: 'regex' as const, value: '^/v\\d+/items$' }, query: { mode: 'exact' as const, params: { page: '1' } } }
    expect(ruleMatches(rule, 'POST', '/v2/items?page=1')).toBe(true)
    expect(ruleMatches(rule, 'POST', '/v2/items?page=1&size=10')).toBe(false)
    expect(ruleMatches({ ...rule, query: { mode: 'contains', params: { page: '1' } } }, 'POST', '/v2/items?page=1&size=10')).toBe(true)
    expect(ruleMatches({ ...rule, method: 'GET' }, 'POST', '/v2/items?page=1')).toBe(false)
    expect(ruleMatches({ ...rule, path: { kind: 'regex', value: '(' } }, 'GET', '/v2/items?page=1')).toBe(false)
  })

  it('matches repeatedly even with a stateful flag from a hand-edited file', () => {
    const rule = { id: 'r', method: 'GET', path: { kind: 'regex' as const, value: '^/a$', flags: 'g' }, query: { mode: 'ignore' as const } }
    expect([1, 2, 3].map(() => ruleMatches(rule, 'GET', '/a'))).toEqual([true, true, true])
  })

  it('prefers the most specific rule', () => {
    const ws = workspace({
      endpoints: [
        endpoint('glob', { path: { kind: 'glob', value: '/items/*' } }),
        endpoint('exact', { path: { kind: 'exact', value: '/items/1' } }),
        endpoint('regex', { path: { kind: 'regex', value: '^/items/' } }),
      ],
    })
    const rules = compileRules(ws)
    expect(rules.map((r) => r.id)).toEqual(['exact', 'glob', 'regex'])
    expect(findRule(rules, 'GET', '/items/1')?.id).toBe('exact')
    expect(findRule(rules, 'GET', '/items/2')?.id).toBe('glob')
    expect(findRule(rules, 'GET', '/items/2/x')?.id).toBe('regex')
  })
})

describe('effective responses', () => {
  it('uses the endpoint choice in list mode', () => {
    const ws = workspace()
    expect(effectiveResponse(ws, 'a')?.id).toBe('a-ok')
    expect(effectiveResponse(ws, 'b')).toBeUndefined()
    expect(compileRules(ws).map((r) => r.id)).toEqual(['a'])
  })

  it('uses only the applied scenario in scenario mode', () => {
    const ws = workspace({
      appliedScenarioId: 's',
      scenarios: [
        {
          id: 's',
          name: 'errors',
          bindings: [
            { endpointId: 'b', responseId: 'b-err', enabled: true },
            { endpointId: 'a', responseId: 'a-err', enabled: false },
          ],
        },
      ],
    })
    expect(effectiveResponse(ws, 'a')).toBeUndefined()
    expect(effectiveResponse(ws, 'b')?.id).toBe('b-err')
    expect(compileRules(ws).map((r) => r.id)).toEqual(['b'])
  })

  it('turns everything off with the master switch', () => {
    const ws = workspace({ enabled: false })
    expect(effectiveResponse(ws, 'a')).toBeUndefined()
    expect(compileRules(ws)).toEqual([])
  })
})

describe('validateWorkspace', () => {
  it('accepts a valid workspace', () => {
    expect(validateWorkspace(workspace())).toEqual([])
    expect(validateWorkspace(emptyWorkspace())).toEqual([])
  })

  it('reports broken references, duplicates and bad fields', () => {
    const bad = workspace({
      appliedScenarioId: 'nope',
      endpoints: [
        endpoint('a', { method: 'get', path: { kind: 'exact', value: 'no-slash' }, activeResponseId: 'missing' }),
        endpoint('a', { path: { kind: 'regex', value: '(' } }),
      ],
      scenarios: [{ id: 's', name: '', bindings: [{ endpointId: 'zzz', responseId: 'x', enabled: true }] }],
    })
    bad.endpoints[0].responses[0].status = 99
    const errors = validateWorkspace(bad)
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('method must be'),
        expect.stringContaining('path must start with /'),
        expect.stringContaining('status must be 200–599'),
        expect.stringContaining('active response "missing" does not exist'),
        expect.stringContaining('duplicate id "a"'),
        expect.stringContaining('invalid regular expression'),
        expect.stringContaining('name is required'),
        expect.stringContaining('missing endpoint "zzz"'),
        expect.stringContaining('applied scenario "nope" does not exist'),
      ]),
    )
  })

  it('rejects headers Node would refuse, 1xx statuses and stateful regex flags', () => {
    const ws = workspace()
    ws.endpoints[0].responses[0].headers = { 'Bad Name': 'x', 'X-Ok': 'line\nbreak' }
    ws.endpoints[0].responses[1].status = 103
    ws.endpoints[1].path = { kind: 'regex', value: '^/b$', flags: 'g' }
    const errors = validateWorkspace(ws)
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"Bad Name" is not a valid HTTP header name'),
        expect.stringContaining('header "X-Ok" has characters not allowed'),
        expect.stringContaining('status must be 200–599'),
        expect.stringContaining('regex flags may only be i, m, s and u'),
      ]),
    )
    ws.endpoints[0].responses[0].headers = { 'Content-Type': 'application/json', 'X-Tab': 'a\tb' }
    ws.endpoints[0].responses[1].status = 204
    ws.endpoints[1].path = { kind: 'regex', value: '^/b$', flags: 'i' }
    expect(validateWorkspace(ws)).toEqual([])
  })

  it('rejects non-objects without throwing', () => {
    expect(validateWorkspace(null)).toEqual(['workspace must be an object'])
    expect(validateWorkspace({ schema: 1, enabled: true, endpoints: 'x', scenarios: [] })).toContain('"endpoints" must be a list')
  })
})
