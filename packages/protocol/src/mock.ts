/**
 * Mock workspace model, shared by the server (storage, serving responses),
 * the web UI (editing) and the SDK (matching requests against compiled rules).
 *
 * An endpoint describes which requests to intercept and holds one or more
 * canned responses. At most one response per endpoint is in effect, chosen
 * either directly on the endpoint ("list mode") or by the applied scenario.
 */
import type { Headers, MockRule, PathMatch, QueryMatch } from './index'

export const MOCK_SCHEMA = 1

export interface MockResponse {
  id: string
  name: string
  status: number
  /** Milliseconds to wait before responding. */
  delayMs: number
  headers: Headers
  body: string
}

export interface MockEndpoint {
  id: string
  /** Optional label; the UI falls back to "METHOD path". */
  name?: string
  /** Upper-case HTTP method, or '*' for any. */
  method: string
  path: PathMatch
  query: QueryMatch
  responses: MockResponse[]
  /** Response used in list mode; null means this endpoint is off in list mode. */
  activeResponseId: string | null
}

export interface MockBinding {
  endpointId: string
  responseId: string
  enabled: boolean
}

/** A named set of endpoint → response choices, applied as a whole. */
export interface MockScenario {
  id: string
  name: string
  description?: string
  bindings: MockBinding[]
}

export interface MockWorkspace {
  schema: typeof MOCK_SCHEMA
  /** Master switch. Off means no request is mocked, whatever else is configured. */
  enabled: boolean
  /** When set, only this scenario's enabled bindings are in effect ("scenario mode"). */
  appliedScenarioId: string | null
  endpoints: MockEndpoint[]
  scenarios: MockScenario[]
}

export function emptyWorkspace(): MockWorkspace {
  return { schema: MOCK_SCHEMA, enabled: true, appliedScenarioId: null, endpoints: [], scenarios: [] }
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** The response currently in effect for an endpoint, if any. */
export function effectiveResponse(workspace: MockWorkspace, endpointId: string): MockResponse | undefined {
  if (!workspace.enabled) return undefined
  const endpoint = workspace.endpoints.find((e) => e.id === endpointId)
  if (!endpoint) return undefined
  let responseId: string | null | undefined
  if (workspace.appliedScenarioId) {
    const scenario = workspace.scenarios.find((s) => s.id === workspace.appliedScenarioId)
    const binding = scenario?.bindings.find((b) => b.endpointId === endpointId)
    responseId = binding?.enabled ? binding.responseId : null
  } else {
    responseId = endpoint.activeResponseId
  }
  return responseId ? endpoint.responses.find((r) => r.id === responseId) : undefined
}

/** Rules for every endpoint that currently has a response, most specific first. */
export function compileRules(workspace: MockWorkspace): MockRule[] {
  if (!workspace.enabled) return []
  return workspace.endpoints
    .filter((e) => effectiveResponse(workspace, e.id))
    .map((e) => ({ id: e.id, method: e.method, path: e.path, query: e.query }))
    .map((rule, index) => ({ rule, index, score: specificity(rule) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((x) => x.rule)
}

function specificity(rule: MockRule): number {
  const path = rule.path.kind === 'exact' ? 300 : rule.path.kind === 'glob' ? 200 - wildcardCount(rule.path.value) : 100
  const query = rule.query.mode === 'exact' ? 30 : rule.query.mode === 'contains' ? 20 : 0
  return path + query + (rule.method === '*' ? 0 : 1)
}

function wildcardCount(glob: string): number {
  return (glob.match(/\*/g) ?? []).length
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export interface ParsedUrl {
  pathname: string
  query: Record<string, string>
}

/** Splits a URL (absolute or path-only) into pathname and decoded query. Never throws. */
export function parseUrl(url: string): ParsedUrl {
  const withoutHash = url.split('#')[0]
  const afterOrigin = withoutHash.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?]*/i, '')
  const q = afterOrigin.indexOf('?')
  const pathname = (q >= 0 ? afterOrigin.slice(0, q) : afterOrigin) || '/'
  const query: Record<string, string> = {}
  if (q >= 0) {
    for (const pair of afterOrigin.slice(q + 1).split('&')) {
      if (!pair) continue
      const eq = pair.indexOf('=')
      const key = safeDecode(eq >= 0 ? pair.slice(0, eq) : pair)
      query[key] = safeDecode(eq >= 0 ? pair.slice(eq + 1) : '')
    }
  }
  return { pathname, query }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value
  }
}

const regexCache = new Map<string, RegExp | null>()

function compiled(source: string, flags = ''): RegExp | null {
  const key = `${flags}/${source}`
  if (!regexCache.has(key)) {
    let re: RegExp | null
    try {
      re = new RegExp(source, flags)
    } catch {
      re = null
    }
    if (regexCache.size > 500) regexCache.clear()
    regexCache.set(key, re)
  }
  return regexCache.get(key) ?? null
}

/** `*` matches within one path segment, `**` across segments. */
export function globToRegExpSource(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*'
        i++
      } else {
        out += '[^/]*'
      }
    } else {
      out += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return `^${out}$`
}

export function pathMatches(match: PathMatch, pathname: string): boolean {
  switch (match.kind) {
    case 'exact':
      return pathname === match.value
    case 'glob':
      return testRegExp(compiled(globToRegExpSource(match.value)), pathname)
    case 'regex':
      return testRegExp(compiled(match.value, match.flags), pathname)
  }
}

function testRegExp(re: RegExp | null, value: string): boolean {
  if (!re) return false
  // Cached expressions are shared; a stateful flag left over from a hand-edited
  // file must not make the next identical request miss.
  re.lastIndex = 0
  return re.test(value)
}

/** Regex flags allowed in rules. Stateful flags (g, y) would make matching depend on earlier requests. */
export const ALLOWED_REGEX_FLAGS = /^[imsu]*$/

/** HTTP header name token, as Node's http module requires. */
export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** Characters Node accepts in a header value. */
export const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/

export function queryMatches(match: QueryMatch, query: Record<string, string>): boolean {
  if (match.mode === 'ignore') return true
  const expected = Object.entries(match.params)
  const containsAll = expected.every(([k, v]) => k in query && query[k] === v)
  if (match.mode === 'contains') return containsAll
  return containsAll && Object.keys(query).length === expected.length
}

export function ruleMatches(rule: MockRule, method: string, url: string): boolean {
  if (rule.method !== '*' && rule.method !== method.toUpperCase()) return false
  const parsed = parseUrl(url)
  return pathMatches(rule.path, parsed.pathname) && queryMatches(rule.query, parsed.query)
}

/** First matching rule; rules are expected in priority order (see {@link compileRules}). */
export function findRule(rules: MockRule[], method: string, url: string): MockRule | undefined {
  return rules.find((rule) => ruleMatches(rule, method, url))
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const METHOD = /^(\*|[A-Z]+)$/

/**
 * Returns human-readable problems; empty when the workspace is valid. Also used
 * to check files edited by hand, so it doesn't trust any field's type.
 */
export function validateWorkspace(input: unknown): string[] {
  const errors: string[] = []
  const ws = input as MockWorkspace
  if (!ws || typeof ws !== 'object') return ['workspace must be an object']
  if (ws.schema !== MOCK_SCHEMA) errors.push(`unsupported schema ${String(ws.schema)} (expected ${MOCK_SCHEMA})`)
  if (typeof ws.enabled !== 'boolean') errors.push('"enabled" must be true or false')
  if (!Array.isArray(ws.endpoints)) return [...errors, '"endpoints" must be a list']
  if (!Array.isArray(ws.scenarios)) return [...errors, '"scenarios" must be a list']

  const ids = new Set<string>()
  const unique = (id: unknown, what: string) => {
    if (typeof id !== 'string' || !id) errors.push(`${what} needs an id`)
    else if (ids.has(id)) errors.push(`duplicate id "${id}"`)
    else ids.add(id)
  }

  const endpoints = new Map<string, MockEndpoint>()
  ws.endpoints.forEach((e, i) => {
    const label = `endpoint ${i + 1}${e && typeof e.path?.value === 'string' ? ` (${e.path.value})` : ''}`
    if (!e || typeof e !== 'object') return errors.push(`${label} is not an object`)
    unique(e.id, label)
    endpoints.set(e.id, e)
    if (typeof e.method !== 'string' || !METHOD.test(e.method)) errors.push(`${label}: method must be an upper-case HTTP method or *`)
    errors.push(...pathProblems(e.path).map((p) => `${label}: ${p}`))
    errors.push(...queryProblems(e.query).map((p) => `${label}: ${p}`))
    if (!Array.isArray(e.responses)) return errors.push(`${label}: "responses" must be a list`)
    e.responses.forEach((r, j) => {
      const rl = `${label}, response ${j + 1}`
      if (!r || typeof r !== 'object') return errors.push(`${rl} is not an object`)
      unique(r.id, rl)
      if (typeof r.name !== 'string') errors.push(`${rl}: name must be text`)
      if (!Number.isInteger(r.status) || r.status < 200 || r.status > 599) errors.push(`${rl}: status must be 200–599`)
      if (!Number.isInteger(r.delayMs) || r.delayMs < 0 || r.delayMs > 60_000) errors.push(`${rl}: delay must be 0–60000 ms`)
      if (!isStringRecord(r.headers)) errors.push(`${rl}: headers must map names to text`)
      else errors.push(...headerProblems(r.headers).map((p) => `${rl}: ${p}`))
      if (typeof r.body !== 'string') errors.push(`${rl}: body must be text`)
    })
    if (e.activeResponseId !== null && !e.responses.some((r) => r && r.id === e.activeResponseId)) {
      errors.push(`${label}: active response "${String(e.activeResponseId)}" does not exist`)
    }
  })

  ws.scenarios.forEach((s, i) => {
    const label = `scenario ${i + 1}${s && typeof s.name === 'string' ? ` (${s.name})` : ''}`
    if (!s || typeof s !== 'object') return errors.push(`${label} is not an object`)
    unique(s.id, label)
    if (typeof s.name !== 'string' || !s.name.trim()) errors.push(`${label}: name is required`)
    if (!Array.isArray(s.bindings)) return errors.push(`${label}: "bindings" must be a list`)
    const seen = new Set<string>()
    for (const b of s.bindings) {
      const endpoint = b && endpoints.get(b.endpointId)
      if (!endpoint) {
        errors.push(`${label}: refers to a missing endpoint "${String(b?.endpointId)}"`)
        continue
      }
      if (seen.has(b.endpointId)) errors.push(`${label}: lists endpoint "${b.endpointId}" twice`)
      seen.add(b.endpointId)
      if (!Array.isArray(endpoint.responses) || !endpoint.responses.some((r) => r && r.id === b.responseId)) {
        errors.push(`${label}: refers to a missing response "${String(b.responseId)}"`)
      }
      if (typeof b.enabled !== 'boolean') errors.push(`${label}: binding "enabled" must be true or false`)
    }
  })

  if (ws.appliedScenarioId !== null && !ws.scenarios.some((s) => s && s.id === ws.appliedScenarioId)) {
    errors.push(`applied scenario "${String(ws.appliedScenarioId)}" does not exist`)
  }
  return errors
}

function pathProblems(path: PathMatch | undefined): string[] {
  if (!path || typeof path !== 'object' || typeof path.value !== 'string' || !path.value) return ['path is required']
  if (path.kind === 'exact' || path.kind === 'glob') return path.value.startsWith('/') ? [] : ['path must start with /']
  if (path.kind === 'regex') {
    if (path.flags !== undefined && (typeof path.flags !== 'string' || !ALLOWED_REGEX_FLAGS.test(path.flags))) {
      return ['regex flags may only be i, m, s and u']
    }
    try {
      new RegExp(path.value, path.flags)
      return []
    } catch (error) {
      return [`invalid regular expression: ${(error as Error).message}`]
    }
  }
  return ['path kind must be exact, glob or regex']
}

function headerProblems(headers: Record<string, string>): string[] {
  const problems: string[] = []
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name)) problems.push(`header name "${name}" is not a valid HTTP header name`)
    else if (!HEADER_VALUE.test(value)) problems.push(`header "${name}" has characters not allowed in a header value (such as a line break)`)
  }
  return problems
}

function queryProblems(query: QueryMatch | undefined): string[] {
  if (!query || typeof query !== 'object') return ['query match is required']
  if (query.mode === 'ignore') return []
  if (query.mode !== 'exact' && query.mode !== 'contains') return ['query mode must be ignore, exact or contains']
  return isStringRecord(query.params) ? [] : ['query params must map names to text']
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((v) => typeof v === 'string')
}
