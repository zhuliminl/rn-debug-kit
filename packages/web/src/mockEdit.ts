import type {
  BodyPayload,
  CapturedRequest,
  Headers,
  MockEndpoint,
  MockResponse,
  MockScenario,
  MockWorkspace,
} from '@rn-debug-kit/protocol'
import { parseUrl, ruleMatches } from '@rn-debug-kit/protocol'

export function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`
}

export function endpointLabel(e: MockEndpoint): string {
  return e.name?.trim() || `${e.method} ${e.path.value}`
}

export function newResponse(name = 'OK', status = 200, body = '{}', headers: Headers = {}): MockResponse {
  return { id: newId('res'), name, status, delayMs: 0, headers, body }
}

export function newEndpoint(): MockEndpoint {
  const response = newResponse()
  return { id: newId('ep'), method: 'GET', path: { kind: 'exact', value: '/api/example' }, query: { mode: 'ignore' }, responses: [response], activeResponseId: null }
}

export function newScenario(name: string): MockScenario {
  return { id: newId('sc'), name, bindings: [] }
}

/** "Name: value" per line. */
export function headersToText(headers: Headers): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')
}

export function textToHeaders(text: string): Headers {
  const headers: Headers = {}
  for (const line of text.split('\n')) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const name = line.slice(0, i).trim()
    if (name) headers[name] = line.slice(i + 1).trim()
  }
  return headers
}

/** "key=value" per line. */
export function paramsToText(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

export function textToParams(text: string): Record<string, string> {
  const params: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const i = trimmed.indexOf('=')
    params[i >= 0 ? trimmed.slice(0, i).trim() : trimmed] = i >= 0 ? trimmed.slice(i + 1).trim() : ''
  }
  return params
}

export function jsonProblem(body: string, headers: Headers): string | undefined {
  const contentType = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1]
  const first = body.trimStart()[0]
  const wantsJson = contentType ? /json/i.test(contentType) : first === '{' || first === '['
  if (!wantsJson || !body.trim()) return undefined
  try {
    JSON.parse(body)
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

export function formatJson(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

export interface MockFromCapture {
  workspace: MockWorkspace
  endpointId: string
  /** False when a scenario is running, so the new response isn't in effect yet. */
  active: boolean
}

/**
 * Adds the captured response as a mock. Reuses an endpoint with the same method
 * and exact path whose query rule matches the request, otherwise creates one. In list mode the new response becomes
 * active; while a scenario runs it is only added, so the scenario isn't disturbed.
 */
export function mockFromCapture(workspace: MockWorkspace, captured: CapturedRequest, body: BodyPayload | undefined): MockFromCapture {
  const res = captured.response
  const { pathname } = parseUrl(captured.request.url)
  const contentType = res?.headers['content-type']
  const response = newResponse(`${res?.status ?? 200} captured ${new Date().toLocaleTimeString()}`, res?.status || 200, body?.data ?? '', contentType ? { 'Content-Type': contentType } : {})
  const listMode = !workspace.appliedScenarioId

  // Reuse an endpoint only if it would actually serve this request (method, exact
  // path and its query rule), so e.g. a `page=1` endpoint never gets page 2's data.
  const existing = workspace.endpoints.find(
    (e) => e.method === captured.request.method && e.path.kind === 'exact' && e.path.value === pathname && ruleMatches(e, captured.request.method, captured.request.url),
  )
  let endpoints: MockEndpoint[]
  let endpointId: string
  if (existing) {
    endpointId = existing.id
    endpoints = workspace.endpoints.map((e) =>
      e.id === existing.id ? { ...e, responses: [...e.responses, response], activeResponseId: listMode ? response.id : e.activeResponseId } : e,
    )
  } else {
    const endpoint: MockEndpoint = {
      id: newId('ep'),
      method: captured.request.method,
      path: { kind: 'exact', value: pathname },
      query: { mode: 'ignore' },
      responses: [response],
      activeResponseId: listMode ? response.id : null,
    }
    endpointId = endpoint.id
    endpoints = [...workspace.endpoints, endpoint]
  }
  return { workspace: { ...workspace, enabled: listMode ? true : workspace.enabled, endpoints }, endpointId, active: listMode }
}

/** Removes an endpoint and every scenario binding that points at it. */
export function deleteEndpoint(workspace: MockWorkspace, endpointId: string): MockWorkspace {
  return {
    ...workspace,
    endpoints: workspace.endpoints.filter((e) => e.id !== endpointId),
    scenarios: workspace.scenarios.map((s) => ({ ...s, bindings: s.bindings.filter((b) => b.endpointId !== endpointId) })),
  }
}

/**
 * Removes a response. Bindings that used it fall back to the endpoint's first
 * remaining response (or are dropped if none is left); list mode turns the endpoint off.
 */
export function deleteResponse(workspace: MockWorkspace, endpointId: string, responseId: string): MockWorkspace {
  const endpoint = workspace.endpoints.find((e) => e.id === endpointId)
  if (!endpoint) return workspace
  const responses = endpoint.responses.filter((r) => r.id !== responseId)
  const fallback = responses[0]?.id
  return {
    ...workspace,
    endpoints: workspace.endpoints.map((e) =>
      e.id === endpointId ? { ...e, responses, activeResponseId: e.activeResponseId === responseId ? null : e.activeResponseId } : e,
    ),
    scenarios: workspace.scenarios.map((s) => ({
      ...s,
      bindings: s.bindings.flatMap((b) =>
        b.endpointId !== endpointId || b.responseId !== responseId ? [b] : fallback ? [{ ...b, responseId: fallback }] : [],
      ),
    })),
  }
}

export function deleteScenario(workspace: MockWorkspace, scenarioId: string): MockWorkspace {
  return {
    ...workspace,
    scenarios: workspace.scenarios.filter((s) => s.id !== scenarioId),
    appliedScenarioId: workspace.appliedScenarioId === scenarioId ? null : workspace.appliedScenarioId,
  }
}

export function updateEndpoint(workspace: MockWorkspace, endpointId: string, change: (e: MockEndpoint) => MockEndpoint): MockWorkspace {
  return { ...workspace, endpoints: workspace.endpoints.map((e) => (e.id === endpointId ? change(e) : e)) }
}

export function updateScenario(workspace: MockWorkspace, scenarioId: string, change: (s: MockScenario) => MockScenario): MockWorkspace {
  return { ...workspace, scenarios: workspace.scenarios.map((s) => (s.id === scenarioId ? change(s) : s)) }
}
