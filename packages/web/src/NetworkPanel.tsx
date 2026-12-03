import { useMemo, useState } from 'react'
import type { BodyPart, BodyPayload, CapturedRequest, Headers } from '@rn-debug-kit/protocol'
import {
  formatDuration,
  formatSize,
  formatTime,
  matchesFilter,
  prettyBody,
  requestKey,
  splitUrl,
  statusLabel,
  statusTone,
  toCurl,
} from './format'
import { byteLength, download, harFileName, toHar } from './har'
import { bodyKey, type LoadedBody } from './useServer'

interface Props {
  /** Shown in the toolbar when the panel shares the screen. */
  title?: string
  requests: CapturedRequest[]
  selectedKey: string | null
  onSelect: (key: string | null) => void
  bodies: Record<string, LoadedBody>
  appConnected: (clientId: string) => boolean
  onLoadBody: (r: CapturedRequest, part: BodyPart) => void
  onClear: () => void
  /** Creates a mock from a captured response; absent when mocks can't be edited. */
  onMockThis?: (r: CapturedRequest, body: BodyPayload | undefined) => void
  mockLabel: (ruleId: string) => string
  onOpenMock: (ruleId: string) => void
  /** Version written into exported HAR files. */
  version: string
}

export function NetworkPanel({ title, requests, selectedKey, onSelect, bodies, appConnected, onLoadBody, onClear, onMockThis, mockLabel, onOpenMock, version }: Props) {
  const [filter, setFilter] = useState('')
  const [redact, setRedact] = useState(true)
  const [exported, setExported] = useState(false)
  const setSelectedKey = onSelect
  const visible = useMemo(() => requests.filter((r) => matchesFilter(r, filter.trim())), [requests, filter])
  const selected = selectedKey ? requests.find((r) => requestKey(r) === selectedKey) : undefined

  return (
    <div className="panel">
      <div className="toolbar">
        {title && <span className="panel-title">{title}</span>}
        <input className="search" placeholder="Filter by URL, method or status" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="muted">
          {visible.length === requests.length ? `${requests.length} requests` : `${visible.length} of ${requests.length}`}
        </span>
        <span className="spacer" />
        {exported && <span className="muted small">Saved. URLs and bodies are exported as captured{redact ? '; auth headers redacted' : ''}.</span>}
        <label className="check" title="Replace Authorization, Cookie, Set-Cookie and API key header values with [redacted]. URLs (query tokens) and bodies are not changed.">
          <input type="checkbox" checked={redact} onChange={() => setRedact(!redact)} />
          Redact auth headers
        </label>
        <button
          disabled={!visible.length}
          title={visible.length === requests.length ? 'Download all requests as a HAR file' : 'Download the filtered requests as a HAR file'}
          onClick={() => {
            const har = toHar(visible, { redact, creatorVersion: version, fullBody: (r, part) => bodies[bodyKey(r, part)]?.body })
            download(harFileName(), JSON.stringify(har, null, 2))
            setExported(true)
            setTimeout(() => setExported(false), 6000)
          }}
        >
          Export HAR
        </button>
        <button onClick={onClear} disabled={!requests.length}>
          Clear
        </button>
      </div>
      <div className={`split ${selected ? 'with-detail' : ''}`}>
        <div className="table-wrap">
          {requests.length === 0 ? (
            <Empty />
          ) : (
            <table className="requests">
              <thead>
                <tr>
                  <th className="c-status">Status</th>
                  <th className="c-method">Method</th>
                  <th>URL</th>
                  <th className="c-time">Started</th>
                  <th className="c-num">Duration</th>
                  <th className="c-num">Size</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const key = requestKey(r)
                  const { origin, path } = splitUrl(r.request.url)
                  const res = r.response
                  return (
                    <tr key={key} className={key === selectedKey ? 'selected' : ''} onClick={() => setSelectedKey(key === selectedKey ? null : key)}>
                      <td className={`c-status tone-${statusTone(r)}`}>{statusLabel(r)}</td>
                      <td className="c-method">{r.request.method}</td>
                      <td className="c-url" title={r.request.mockRuleId ? `Mocked by ${mockLabel(r.request.mockRuleId)}\n${r.request.url}` : r.request.url}>
                        {r.request.mockRuleId && <span className="mock-badge">Mock</span>}
                        <span className="url-path">{path}</span>
                        <span className="url-origin">{origin}</span>
                      </td>
                      <td className="c-time">{formatTime(r.request.startedAt)}</td>
                      <td className="c-num">{res ? formatDuration(res.endedAt - r.request.startedAt) : ''}</td>
                      <td className="c-num">{formatSize(res?.body?.size)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        {selected && (
          <RequestDetail
            key={requestKey(selected)}
            request={selected}
            bodies={bodies}
            appConnected={appConnected(selected.clientId)}
            onLoadBody={onLoadBody}
            onClose={() => setSelectedKey(null)}
            onMockThis={onMockThis}
            mockLabel={mockLabel}
            onOpenMock={onOpenMock}
          />
        )}
      </div>
    </div>
  )
}

function Empty() {
  return (
    <div className="empty">
      <p>No requests yet.</p>
      <p className="muted">
        Add <code>if (__DEV__) require('@rn-debug-kit/client').connect()</code> to your app's <code>index.js</code>, reload it, and make a request.
      </p>
    </div>
  )
}

type Tab = 'headers' | 'request' | 'response'

function RequestDetail({
  request: r,
  bodies,
  appConnected,
  onLoadBody,
  onClose,
  onMockThis,
  mockLabel,
  onOpenMock,
}: {
  request: CapturedRequest
  bodies: Record<string, LoadedBody>
  appConnected: boolean
  onLoadBody: (r: CapturedRequest, part: BodyPart) => void
  onClose: () => void
  onMockThis?: Props['onMockThis']
  mockLabel: (ruleId: string) => string
  onOpenMock: (ruleId: string) => void
}) {
  const [tab, setTab] = useState<Tab>('response')
  const [copied, setCopied] = useState('')
  const fullRequestBody = bodies[bodyKey(r, 'request')]?.body
  const loadedResponse = bodies[bodyKey(r, 'response')]?.body
  const responseBody = loadedResponse && loadedResponse.kind !== 'omitted' ? loadedResponse : r.response?.body
  const mockBlocker = !r.response
    ? 'Wait for the response'
    : r.response.status === 0
      ? 'Failed requests have no response to mock'
      : responseBody?.kind === 'omitted'
        ? 'Binary bodies can’t be mocked yet'
        : responseBody?.truncated
          ? 'Load the full body first (Response tab)'
          : undefined
  const copy = (label: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(label)
      setTimeout(() => setCopied(''), 1200)
    })
  }

  return (
    <div className="detail">
      <div className="detail-head">
        <div className="detail-title" title={r.request.url}>
          <span className={`tone-${statusTone(r)}`}>{statusLabel(r)}</span> <strong>{r.request.method}</strong> {r.request.url}
        </div>
        {onMockThis && (
          <button className="primary" disabled={!!mockBlocker} title={mockBlocker ?? 'Save this response as a mock for the endpoint'} onClick={() => onMockThis(r, responseBody)}>
            Mock this response
          </button>
        )}
        <button onClick={() => copy('cURL', toCurl(r, fullRequestBody ?? r.request.body))}>{copied === 'cURL' ? 'Copied' : 'Copy cURL'}</button>
        <button onClick={() => copy('URL', r.request.url)}>{copied === 'URL' ? 'Copied' : 'Copy URL'}</button>
        <button className="icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {r.request.mockRuleId && (
        <div className="banner mock">
          Served by mock <button className="link" onClick={() => onOpenMock(r.request.mockRuleId!)}>{mockLabel(r.request.mockRuleId)}</button>
        </div>
      )}
      <div className="tabs">
        {(['headers', 'request', 'response'] as const).map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {t === 'headers' ? 'Headers' : t === 'request' ? 'Request' : 'Response'}
          </button>
        ))}
      </div>
      <div className="detail-body">
        {tab === 'headers' && (
          <>
            <Section title="General">
              <KeyValues
                rows={[
                  ['URL', r.request.url],
                  ['Method', r.request.method],
                  ['Status', r.response ? `${statusLabel(r)}${r.response.error ? ` (${r.response.error})` : ''}` : 'pending'],
                  ['Started', new Date(r.request.startedAt).toLocaleString()],
                  ['Duration', r.response ? formatDuration(r.response.endedAt - r.request.startedAt) : ''],
                ]}
              />
            </Section>
            <Section title="Request headers">
              <HeaderList headers={r.request.headers} />
            </Section>
            <Section title="Response headers">{r.response ? <HeaderList headers={r.response.headers} /> : <p className="muted">Waiting for response…</p>}</Section>
          </>
        )}
        {tab === 'request' && (
          <BodyView request={r} part="request" inline={r.request.body} loaded={bodies[bodyKey(r, 'request')]} appConnected={appConnected} onLoad={onLoadBody} emptyText="No request body." />
        )}
        {tab === 'response' &&
          (r.response ? (
            r.response.error ? (
              <p className="tone-failed">{r.response.error}</p>
            ) : (
              <BodyView request={r} part="response" inline={r.response.body} loaded={bodies[bodyKey(r, 'response')]} appConnected={appConnected} onLoad={onLoadBody} emptyText="Empty response body." />
            )
          ) : (
            <p className="muted">Waiting for response…</p>
          ))}
      </div>
    </div>
  )
}

function BodyView({
  request,
  part,
  inline,
  loaded,
  appConnected,
  onLoad,
  emptyText,
}: {
  request: CapturedRequest
  part: BodyPart
  inline: BodyPayload | undefined
  loaded: LoadedBody | undefined
  appConnected: boolean
  onLoad: (r: CapturedRequest, part: BodyPart) => void
  emptyText: string
}) {
  const body = loaded?.body && loaded.body.kind !== 'omitted' ? loaded.body : inline
  if (!body || (body.kind !== 'omitted' && !body.data)) return <p className="muted">{emptyText}</p>
  if (body.kind === 'omitted') {
    return (
      <p className="muted">
        Body not captured{body.contentType ? ` (${body.contentType}` : ''}
        {body.size !== undefined ? `${body.contentType ? ', ' : ' ('}${formatSize(body.size)}` : ''}
        {body.contentType || body.size !== undefined ? ')' : ''}.
      </p>
    )
  }
  return (
    <>
      {body.truncated && (
        <div className="notice">
          Showing the first {formatSize(byteLength(body.data ?? ''))} of {formatSize(body.size)}.{' '}
          {loaded?.status === 'loading' ? (
            <span className="muted">Loading…</span>
          ) : loaded?.body?.kind === 'omitted' ? (
            <span className="muted">The app no longer has the full body.</span>
          ) : (
            <button onClick={() => onLoad(request, part)} disabled={!appConnected} title={appConnected ? '' : 'The app is disconnected'}>
              Load full body
            </button>
          )}
          {loaded?.status === 'error' && <span className="tone-failed"> {loaded.error}</span>}
        </div>
      )}
      {body.summary === 'form-data' && <p className="hint muted">Form fields sent as multipart/form-data. The multipart body itself isn’t captured.</p>}
      <pre className="code">{prettyBody(body)}</pre>
    </>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

function HeaderList({ headers }: { headers: Headers }) {
  const rows = Object.entries(headers)
  return rows.length ? <KeyValues rows={rows} /> : <p className="muted">None</p>
}

function KeyValues({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="kv">
      {rows.map(([k, v], i) => (
        <div key={`${k}-${i}`}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
