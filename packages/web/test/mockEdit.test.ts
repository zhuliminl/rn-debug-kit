import { describe, expect, it } from 'vitest'
import { emptyWorkspace, validateWorkspace, type CapturedRequest, type MockWorkspace } from '@rn-debug-kit/protocol'
import { deleteEndpoint, deleteResponse, deleteScenario, headersToText, jsonProblem, mockFromCapture, newEndpoint, textToHeaders, textToParams } from '../src/mockEdit'

const captured: CapturedRequest = {
  clientId: 'c',
  id: '1',
  request: { id: '1', method: 'GET', url: 'https://api.test/v1/user?id=7', headers: {}, startedAt: 0 },
  response: { id: '1', status: 200, headers: { 'content-type': 'application/json' }, endedAt: 1, body: { kind: 'json', data: '{"id":7}', truncated: false } },
}

describe('mockFromCapture', () => {
  it('creates an active endpoint in list mode', () => {
    const { workspace, endpointId, active } = mockFromCapture({ ...emptyWorkspace(), enabled: false }, captured, captured.response!.body)
    expect(active).toBe(true)
    expect(workspace.enabled).toBe(true)
    const endpoint = workspace.endpoints.find((e) => e.id === endpointId)!
    expect(endpoint).toMatchObject({ method: 'GET', path: { kind: 'exact', value: '/v1/user' }, query: { mode: 'ignore' } })
    expect(endpoint.responses[0]).toMatchObject({ status: 200, body: '{"id":7}', headers: { 'Content-Type': 'application/json' } })
    expect(endpoint.activeResponseId).toBe(endpoint.responses[0].id)
    expect(validateWorkspace(workspace)).toEqual([])
  })

  it('adds to an existing endpoint and leaves a running scenario alone', () => {
    const first = mockFromCapture(emptyWorkspace(), captured, captured.response!.body).workspace
    const ws: MockWorkspace = { ...first, appliedScenarioId: 's', scenarios: [{ id: 's', name: 'S', bindings: [] }] }
    const before = ws.endpoints[0].activeResponseId
    const { workspace, active } = mockFromCapture(ws, captured, captured.response!.body)
    expect(active).toBe(false)
    expect(workspace.endpoints).toHaveLength(1)
    expect(workspace.endpoints[0].responses).toHaveLength(2)
    expect(workspace.endpoints[0].activeResponseId).toBe(before)
  })
})

describe('mockFromCapture with query rules', () => {
  it('does not reuse an endpoint whose query rule would not serve the request', () => {
    const page1: MockWorkspace = {
      ...emptyWorkspace(),
      endpoints: [
        {
          id: 'p1',
          method: 'GET',
          path: { kind: 'exact', value: '/v1/user' },
          query: { mode: 'exact', params: { id: '1' } },
          responses: [{ id: 'r1', name: 'one', status: 200, delayMs: 0, headers: {}, body: '{"id":1}' }],
          activeResponseId: 'r1',
        },
      ],
    }
    const { workspace, endpointId } = mockFromCapture(page1, captured, captured.response!.body)
    expect(endpointId).not.toBe('p1')
    expect(workspace.endpoints).toHaveLength(2)
    expect(workspace.endpoints[0].responses).toHaveLength(1)
    expect(workspace.endpoints[0].activeResponseId).toBe('r1')
  })
})

describe('deleting', () => {
  function sample(): MockWorkspace {
    const a = newEndpoint()
    a.responses.push({ ...a.responses[0], id: 'r2', name: 'second' })
    return {
      ...emptyWorkspace(),
      appliedScenarioId: 's',
      endpoints: [{ ...a, activeResponseId: a.responses[0].id }],
      scenarios: [{ id: 's', name: 'S', bindings: [{ endpointId: a.id, responseId: a.responses[0].id, enabled: true }] }],
    }
  }

  it('removes an endpoint and its bindings', () => {
    const ws = sample()
    const next = deleteEndpoint(ws, ws.endpoints[0].id)
    expect(next.endpoints).toEqual([])
    expect(next.scenarios[0].bindings).toEqual([])
    expect(validateWorkspace(next)).toEqual([])
  })

  it('moves bindings to another response and turns list mode off for a deleted response', () => {
    const ws = sample()
    const e = ws.endpoints[0]
    const next = deleteResponse(ws, e.id, e.responses[0].id)
    expect(next.endpoints[0].activeResponseId).toBeNull()
    expect(next.scenarios[0].bindings[0].responseId).toBe('r2')
    expect(validateWorkspace(next)).toEqual([])
  })

  it('stops a running scenario when deleting it', () => {
    const next = deleteScenario(sample(), 's')
    expect(next.appliedScenarioId).toBeNull()
    expect(validateWorkspace(next)).toEqual([])
  })
})

describe('text fields', () => {
  it('round-trips headers and parses params', () => {
    expect(textToHeaders('Content-Type: application/json\nX-A:  1 \nbroken\n: no-name')).toEqual({ 'Content-Type': 'application/json', 'X-A': '1' })
    expect(headersToText({ A: '1', B: '2' })).toBe('A: 1\nB: 2')
    expect(textToParams('page=1\n size = 20 \nflag\n')).toEqual({ page: '1', size: '20', flag: '' })
  })

  it('flags invalid JSON only where JSON is expected', () => {
    expect(jsonProblem('{"a":', {})).toBeTruthy()
    expect(jsonProblem('{"a":1}', {})).toBeUndefined()
    expect(jsonProblem('plain text', {})).toBeUndefined()
    expect(jsonProblem('oops', { 'content-type': 'application/json' })).toBeTruthy()
  })
})
