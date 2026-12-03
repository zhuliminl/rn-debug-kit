import { useEffect, useMemo, useState } from 'react'
import { effectiveResponse, type MockEndpoint, type MockScenario, type MockWorkspace, type MocksState, type PathMatch, type QueryMatch } from '@rn-debug-kit/protocol'
import {
  deleteEndpoint,
  deleteResponse,
  deleteScenario,
  endpointLabel,
  formatJson,
  headersToText,
  jsonProblem,
  newEndpoint,
  newResponse,
  newScenario,
  paramsToText,
  textToHeaders,
  textToParams,
  updateEndpoint,
  updateScenario,
} from './mockEdit'
import type { SaveStatus } from './useMockDraft'

export type MockSelection = { kind: 'endpoint'; id: string } | { kind: 'scenario'; id: string } | null

interface Props {
  mocks: MocksState | undefined
  draft: MockWorkspace | undefined
  status: SaveStatus
  update: (next: MockWorkspace, options?: { immediate?: boolean }) => void
  selection: MockSelection
  onSelect: (selection: MockSelection) => void
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', '*']

export function MocksPanel({ mocks, draft, status, update, selection, onSelect }: Props) {
  if (!mocks || !draft) return <div className="empty muted">Loading mocks…</div>

  const scenario = draft.appliedScenarioId ? draft.scenarios.find((s) => s.id === draft.appliedScenarioId) : undefined
  const selectedEndpoint = selection?.kind === 'endpoint' ? draft.endpoints.find((e) => e.id === selection.id) : undefined
  const selectedScenario = selection?.kind === 'scenario' ? draft.scenarios.find((s) => s.id === selection.id) : undefined

  const addEndpoint = () => {
    const endpoint = newEndpoint()
    update({ ...draft, endpoints: [...draft.endpoints, endpoint] }, { immediate: true })
    onSelect({ kind: 'endpoint', id: endpoint.id })
  }
  const addScenario = () => {
    const created = newScenario(`Scenario ${draft.scenarios.length + 1}`)
    update({ ...draft, scenarios: [...draft.scenarios, created] }, { immediate: true })
    onSelect({ kind: 'scenario', id: created.id })
  }
  const applyScenario = (id: string | null) => update({ ...draft, appliedScenarioId: id, enabled: true }, { immediate: true })

  return (
    <div className="panel">
      <div className="toolbar">
        <span className="panel-title">Mocks</span>
        <label className={`switch ${draft.enabled ? 'on' : ''}`} title="Master switch: off means no request is mocked">
          <input type="checkbox" checked={draft.enabled} onChange={() => update({ ...draft, enabled: !draft.enabled }, { immediate: true })} />
          <span className="switch-track" />
          {draft.enabled ? 'On' : 'Off'}
        </label>
        <span className="muted">
          {!draft.enabled ? 'No requests are mocked' : scenario ? (
            <>
              Running scenario <strong className="text">{scenario.name}</strong>{' '}
              <button className="link" onClick={() => applyScenario(null)}>
                Stop
              </button>
            </>
          ) : (
            'List mode: each endpoint uses the response chosen on it'
          )}
        </span>
        <span className="spacer" />
        <SaveIndicator status={status} file={mocks.file} />
      </div>
      {mocks.loadError && <div className="banner error">{mocks.loadError}. Changes can't be saved until the file is fixed and the server restarted.</div>}
      <div className="mocks">
        <aside className="mock-sidebar">
          <div className="side-head">
            <span>Scenarios</span>
            <button className="icon" onClick={addScenario} title="New scenario" aria-label="New scenario">
              +
            </button>
          </div>
          {draft.scenarios.length === 0 && <p className="muted side-empty">Group endpoint responses into a scenario to switch them together.</p>}
          {draft.scenarios.map((s) => {
            const running = draft.enabled && draft.appliedScenarioId === s.id
            return (
              <div key={s.id} className={`side-item ${selection?.kind === 'scenario' && selection.id === s.id ? 'selected' : ''}`} onClick={() => onSelect({ kind: 'scenario', id: s.id })}>
                <span className="side-label">{s.name || 'Untitled'}</span>
                <span className="muted small">{s.bindings.filter((b) => b.enabled).length}</span>
                <button
                  className={running ? 'running' : ''}
                  onClick={(e) => {
                    e.stopPropagation()
                    applyScenario(running ? null : s.id)
                  }}
                  title={running ? 'Stop this scenario (back to list mode)' : 'Apply: only this scenario’s endpoints are mocked'}
                >
                  {running ? 'Running' : 'Apply'}
                </button>
              </div>
            )
          })}
          <div className="side-head">
            <span>Endpoints</span>
            <button className="icon" onClick={addEndpoint} title="New endpoint" aria-label="New endpoint">
              +
            </button>
          </div>
          {draft.endpoints.length === 0 && (
            <p className="muted side-empty">
              Add one here, or open a request in Network and choose <em>Mock this response</em>.
            </p>
          )}
          {draft.endpoints.map((e) => {
            const effective = effectiveResponse(draft, e.id)
            return (
              <div key={e.id} className={`side-item ${selection?.kind === 'endpoint' && selection.id === e.id ? 'selected' : ''}`} onClick={() => onSelect({ kind: 'endpoint', id: e.id })}>
                <span className="method">{e.method}</span>
                <span className="side-label" title={endpointLabel(e)}>
                  {e.name?.trim() || e.path.value}
                </span>
                {effective ? <span className="chip on" title="In effect">{effective.name}</span> : <span className="chip">off</span>}
              </div>
            )
          })}
        </aside>
        <section className="mock-editor">
          {selectedEndpoint ? (
            <EndpointEditor key={selectedEndpoint.id} workspace={draft} endpoint={selectedEndpoint} update={update} onDeleted={() => onSelect(null)} />
          ) : selectedScenario ? (
            <ScenarioEditor key={selectedScenario.id} workspace={draft} scenario={selectedScenario} update={update} applyScenario={applyScenario} onDeleted={() => onSelect(null)} onOpenEndpoint={(id) => onSelect({ kind: 'endpoint', id })} />
          ) : (
            <div className="empty">
              <p>Select an endpoint or scenario.</p>
              <p className="muted">
                Mocks are saved to <code>{mocks.file}</code>. Commit it to share them with your team.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function SaveIndicator({ status, file }: { status: SaveStatus; file: string }) {
  if (status.kind === 'saving') return <span className="muted small">Saving…</span>
  if (status.kind === 'offline') return <span className="tone-client-error small" title="Changes are kept here and saved when the server is back">Server offline — not saved yet</span>
  if (status.kind === 'error') return <span className="tone-failed small save-error" title={status.message}>Not saved: {status.message}</span>
  return (
    <span className="muted small" title={file}>
      Saved
    </span>
  )
}

function EndpointEditor({
  workspace,
  endpoint,
  update,
  onDeleted,
}: {
  workspace: MockWorkspace
  endpoint: MockEndpoint
  update: Props['update']
  onDeleted: () => void
}) {
  const [responseId, setResponseId] = useState(endpoint.activeResponseId ?? endpoint.responses[0]?.id)
  const response = endpoint.responses.find((r) => r.id === responseId) ?? endpoint.responses[0]
  const change = (fn: (e: MockEndpoint) => MockEndpoint, immediate = false) => update(updateEndpoint(workspace, endpoint.id, fn), { immediate })
  const listMode = !workspace.appliedScenarioId
  const usedBy = workspace.scenarios.filter((s) => s.bindings.some((b) => b.endpointId === endpoint.id))

  // Text fields keep their own text so partial input (e.g. "X-A") isn't rewritten while typing.
  const [paramsText, setParamsText] = useState(endpoint.query.mode === 'ignore' ? '' : paramsToText(endpoint.query.params))
  const [headersText, setHeadersText] = useState(response ? headersToText(response.headers) : '')
  useEffect(() => setHeadersText(response ? headersToText(response.headers) : ''), [response?.id])

  const setPath = (path: PathMatch) => change((e) => ({ ...e, path }))
  const setQuery = (query: QueryMatch) => change((e) => ({ ...e, query }))
  const changeResponse = (fn: (r: NonNullable<typeof response>) => NonNullable<typeof response>, immediate = false) =>
    change((e) => ({ ...e, responses: e.responses.map((r) => (r.id === response?.id ? fn(r) : r)) }), immediate)

  const addResponse = () => {
    const created = newResponse(`Response ${endpoint.responses.length + 1}`)
    change((e) => ({ ...e, responses: [...e.responses, created] }), true)
    setResponseId(created.id)
  }
  const problem = response ? jsonProblem(response.body, response.headers) : undefined

  return (
    <div className="editor">
      <div className="editor-row">
        <select value={endpoint.method} onChange={(e) => change((x) => ({ ...x, method: e.target.value }))} aria-label="Method">
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m === '*' ? 'Any method' : m}
            </option>
          ))}
        </select>
        <select value={endpoint.path.kind} onChange={(e) => setPath({ ...endpoint.path, kind: e.target.value as PathMatch['kind'] } as PathMatch)} aria-label="Path match">
          <option value="exact">Exact path</option>
          <option value="glob">Path pattern</option>
          <option value="regex">Regex</option>
        </select>
        <input
          className="grow mono"
          value={endpoint.path.value}
          onChange={(e) => setPath({ ...endpoint.path, value: e.target.value } as PathMatch)}
          placeholder={endpoint.path.kind === 'glob' ? '/users/*/posts' : endpoint.path.kind === 'regex' ? '^/v\\d+/items$' : '/api/user'}
          aria-label="Path"
        />
        <button
          className="danger"
          onClick={() => {
            if (window.confirm(`Delete ${endpointLabel(endpoint)}${usedBy.length ? ` and remove it from ${usedBy.length} scenario(s)` : ''}?`)) {
              update(deleteEndpoint(workspace, endpoint.id), { immediate: true })
              onDeleted()
            }
          }}
        >
          Delete
        </button>
      </div>
      <p className="hint muted">
        Matches the path of any host. {endpoint.path.kind === 'glob' && <>Use <code>*</code> within a segment, <code>**</code> across segments.</>}
      </p>
      <div className="editor-row">
        <label className="field-label">Query</label>
        <select
          value={endpoint.query.mode}
          onChange={(e) => {
            const mode = e.target.value as QueryMatch['mode']
            setQuery(mode === 'ignore' ? { mode } : { mode, params: textToParams(paramsText) })
          }}
          aria-label="Query match"
        >
          <option value="ignore">Ignore query</option>
          <option value="contains">Contains these</option>
          <option value="exact">Exactly these</option>
        </select>
        <input className="grow" value={endpoint.name ?? ''} onChange={(e) => change((x) => ({ ...x, name: e.target.value || undefined }))} placeholder="Label (optional)" aria-label="Label" />
      </div>
      {endpoint.query.mode !== 'ignore' && (
        <textarea
          className="mono small-area"
          rows={3}
          value={paramsText}
          placeholder={'page=1\nsize=20'}
          onChange={(e) => {
            setParamsText(e.target.value)
            const params = textToParams(e.target.value)
            setQuery({ mode: endpoint.query.mode as 'exact' | 'contains', params })
          }}
          aria-label="Query parameters, one key=value per line"
        />
      )}

      <div className="responses-head">
        <h3>Responses</h3>
        <div className="response-tabs">
          {endpoint.responses.map((r) => (
            <button key={r.id} className={r.id === response?.id ? 'active' : ''} onClick={() => setResponseId(r.id)}>
              {listMode && endpoint.activeResponseId === r.id && <span className="dot" title="Active in list mode" />}
              {r.name || 'Untitled'}
            </button>
          ))}
          <button className="icon" onClick={addResponse} title="Add response" aria-label="Add response">
            +
          </button>
        </div>
      </div>

      {response ? (
        <div className="response-editor">
          <div className="editor-row">
            <input className="grow" value={response.name} onChange={(e) => changeResponse((r) => ({ ...r, name: e.target.value }))} placeholder="Name" aria-label="Response name" />
            <label className="field-label">Status</label>
            <input
              className="num"
              type="number"
              min={100}
              max={599}
              value={response.status}
              onChange={(e) => changeResponse((r) => ({ ...r, status: Number(e.target.value) }))}
              aria-label="Status"
            />
            <label className="field-label">Delay ms</label>
            <input
              className="num"
              type="number"
              min={0}
              max={60000}
              step={100}
              value={response.delayMs}
              onChange={(e) => changeResponse((r) => ({ ...r, delayMs: Math.max(0, Math.round(Number(e.target.value) || 0)) }))}
              aria-label="Delay in milliseconds"
            />
          </div>
          <div className="editor-row">
            {listMode ? (
              endpoint.activeResponseId === response.id ? (
                <button className="running" onClick={() => change((e) => ({ ...e, activeResponseId: null }), true)} title="Stop mocking this endpoint">
                  Mocking with this response · Stop
                </button>
              ) : (
                <button className="primary" onClick={() => update({ ...updateEndpoint(workspace, endpoint.id, (e) => ({ ...e, activeResponseId: response.id })), enabled: true }, { immediate: true })}>
                  Use this response
                </button>
              )
            ) : (
              <span className="muted small">A scenario is running; choose responses in the scenario, or stop it to use list mode.</span>
            )}
            <span className="spacer" />
            <button
              className="danger"
              disabled={endpoint.responses.length <= 1}
              title={endpoint.responses.length <= 1 ? 'An endpoint needs at least one response' : ''}
              onClick={() => update(deleteResponse(workspace, endpoint.id, response.id), { immediate: true })}
            >
              Delete response
            </button>
          </div>
          <label className="field-label block">Headers</label>
          <textarea
            className="mono small-area"
            rows={2}
            value={headersText}
            placeholder="Content-Type: application/json"
            onChange={(e) => {
              setHeadersText(e.target.value)
              changeResponse((r) => ({ ...r, headers: textToHeaders(e.target.value) }))
            }}
            aria-label="Headers, one Name: value per line"
          />
          <div className="body-head">
            <label className="field-label">Body</label>
            {problem && <span className="tone-failed small">Invalid JSON: {problem}</span>}
            <span className="spacer" />
            <button onClick={() => changeResponse((r) => ({ ...r, body: formatJson(r.body) }))} disabled={!!problem}>
              Format JSON
            </button>
          </div>
          <textarea className="mono body-area" value={response.body} onChange={(e) => changeResponse((r) => ({ ...r, body: e.target.value }))} spellCheck={false} aria-label="Body" />
        </div>
      ) : (
        <p className="muted">No responses.</p>
      )}
      {usedBy.length > 0 && <p className="hint muted">Used in: {usedBy.map((s) => s.name).join(', ')}</p>}
    </div>
  )
}

function ScenarioEditor({
  workspace,
  scenario,
  update,
  applyScenario,
  onDeleted,
  onOpenEndpoint,
}: {
  workspace: MockWorkspace
  scenario: MockScenario
  update: Props['update']
  applyScenario: (id: string | null) => void
  onDeleted: () => void
  onOpenEndpoint: (id: string) => void
}) {
  const running = workspace.enabled && workspace.appliedScenarioId === scenario.id
  const change = (fn: (s: MockScenario) => MockScenario, immediate = false) => update(updateScenario(workspace, scenario.id, fn), { immediate })
  const unbound = useMemo(() => workspace.endpoints.filter((e) => !scenario.bindings.some((b) => b.endpointId === e.id) && e.responses.length), [workspace.endpoints, scenario.bindings])

  return (
    <div className="editor">
      <div className="editor-row">
        <input className="grow title-input" value={scenario.name} onChange={(e) => change((s) => ({ ...s, name: e.target.value }))} placeholder="Scenario name" aria-label="Scenario name" />
        <button className={running ? 'running' : 'primary'} onClick={() => applyScenario(running ? null : scenario.id)}>
          {running ? 'Running · Stop' : 'Apply scenario'}
        </button>
        <button
          className="danger"
          onClick={() => {
            if (window.confirm(`Delete scenario "${scenario.name}"? Its endpoints are kept.`)) {
              update(deleteScenario(workspace, scenario.id), { immediate: true })
              onDeleted()
            }
          }}
        >
          Delete
        </button>
      </div>
      <input
        className="description"
        value={scenario.description ?? ''}
        onChange={(e) => change((s) => ({ ...s, description: e.target.value || undefined }))}
        placeholder="Description (optional)"
        aria-label="Description"
      />
      <p className="hint muted">While a scenario runs, only its checked endpoints are mocked; everything else goes to the real server.</p>
      {scenario.bindings.length === 0 ? (
        <p className="muted">No endpoints yet. Add one below.</p>
      ) : (
        <table className="bindings">
          <thead>
            <tr>
              <th className="c-check">On</th>
              <th>Endpoint</th>
              <th>Response</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {scenario.bindings.map((b) => {
              const endpoint = workspace.endpoints.find((e) => e.id === b.endpointId)
              if (!endpoint) return null
              const setBinding = (patch: Partial<typeof b>) => change((s) => ({ ...s, bindings: s.bindings.map((x) => (x.endpointId === b.endpointId ? { ...x, ...patch } : x)) }), true)
              return (
                <tr key={b.endpointId}>
                  <td className="c-check">
                    <input type="checkbox" checked={b.enabled} onChange={() => setBinding({ enabled: !b.enabled })} aria-label="Enabled" />
                  </td>
                  <td>
                    <button className="link" onClick={() => onOpenEndpoint(endpoint.id)}>
                      <span className="method">{endpoint.method}</span> {endpoint.name?.trim() || endpoint.path.value}
                    </button>
                  </td>
                  <td>
                    <select value={b.responseId} onChange={(e) => setBinding({ responseId: e.target.value })} aria-label="Response">
                      {endpoint.responses.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.status})
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button className="icon" onClick={() => change((s) => ({ ...s, bindings: s.bindings.filter((x) => x.endpointId !== b.endpointId) }), true)} aria-label="Remove from scenario" title="Remove from scenario">
                      ✕
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {unbound.length > 0 && (
        <div className="editor-row">
          <select
            value=""
            onChange={(e) => {
              const endpoint = workspace.endpoints.find((x) => x.id === e.target.value)
              if (!endpoint) return
              change((s) => ({ ...s, bindings: [...s.bindings, { endpointId: endpoint.id, responseId: endpoint.activeResponseId ?? endpoint.responses[0].id, enabled: true }] }), true)
            }}
            aria-label="Add endpoint to scenario"
          >
            <option value="">+ Add endpoint…</option>
            {unbound.map((e) => (
              <option key={e.id} value={e.id}>
                {endpointLabel(e)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  )
}
