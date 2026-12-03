import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppSession } from '@rn-debug-kit/protocol'
import type { BodyPayload, CapturedRequest } from '@rn-debug-kit/protocol'
import { ConsolePanel, type TimeWindow } from './ConsolePanel'
import { MocksPanel, type MockSelection } from './MocksPanel'
import { NetworkPanel } from './NetworkPanel'
import { requestKey } from './format'
import { mockFromCapture } from './mockEdit'
import { useMockDraft } from './useMockDraft'
import { useServer } from './useServer'

type View = 'split' | 'network' | 'console' | 'mocks'
type Direction = 'rows' | 'columns'

interface LayoutPrefs {
  view: View
  direction: Direction
  /** Share of the split given to the network pane, 0.15–0.85. */
  ratio: number
}

const PREFS_KEY = 'rn-debug-kit:layout'
const DEFAULT_PREFS: LayoutPrefs = { view: 'split', direction: 'rows', ratio: 0.6 }

function loadPrefs(): LayoutPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null')
    if (saved && typeof saved === 'object') {
      return {
        view: ['split', 'network', 'console', 'mocks'].includes(saved.view) ? saved.view : DEFAULT_PREFS.view,
        direction: saved.direction === 'columns' ? 'columns' : 'rows',
        ratio: typeof saved.ratio === 'number' ? clampRatio(saved.ratio) : DEFAULT_PREFS.ratio,
      }
    }
  } catch {
    // Storage may be unavailable (private window, blocked site data).
  }
  return DEFAULT_PREFS
}

function clampRatio(ratio: number): number {
  return Math.min(0.85, Math.max(0.15, ratio))
}

function sessionLabel(s: AppSession): string {
  const device = s.hello.deviceName ? ` · ${s.hello.deviceName}` : ''
  return `${s.hello.appName} (${s.hello.platform}${device})`
}

export function App() {
  const { state, loadBody, clear, saveMocks } = useServer()
  const mockDraft = useMockDraft(state.mocks, state.mockEvents, state.connected, saveMocks)
  const [mockSelection, setMockSelection] = useState<MockSelection>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(t)
  }, [notice])

  const mockThis = (r: CapturedRequest, body: BodyPayload | undefined) => {
    if (!mockDraft.draft) return
    const result = mockFromCapture(mockDraft.draft, r, body)
    mockDraft.update(result.workspace, { immediate: true })
    setMockSelection({ kind: 'endpoint', id: result.endpointId })
    setPrefs((p) => ({ ...p, view: 'mocks' }))
    setNotice(result.active ? 'Mock created and active. Repeat the request in the app to get it.' : 'Mock added. A scenario is running, so add it to the scenario or stop the scenario to use it.')
  }
  const mockedEndpointLabel = (ruleId: string) => {
    const e = mockDraft.draft?.endpoints.find((x) => x.id === ruleId)
    return e ? e.name?.trim() || `${e.method} ${e.path.value}` : ruleId
  }
  const [prefs, setPrefs] = useState<LayoutPrefs>(loadPrefs)
  const [clientFilter, setClientFilter] = useState<string>('all')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      // Not persisting the layout is fine.
    }
  }, [prefs])

  const sessions = Object.values(state.sessions).sort((a, b) => b.connectedAt - a.connectedAt)
  const online = sessions.filter((s) => s.disconnectedAt === undefined)
  const requests = useMemo(() => {
    const all = [...state.requests.values()]
    return clientFilter === 'all' ? all : all.filter((r) => r.clientId === clientFilter)
  }, [state.requests, clientFilter])
  const logs = useMemo(() => (clientFilter === 'all' ? state.logs : state.logs.filter((l) => l.clientId === clientFilter)), [state.logs, clientFilter])
  const errorCount = useMemo(() => logs.filter((l) => l.level === 'error').length, [logs])

  const selected = selectedKey ? requests.find((r) => requestKey(r) === selectedKey) : undefined
  // Logs written while the selected request was in flight, from the same app.
  const inFlight: TimeWindow | undefined = selected
    ? { clientId: selected.clientId, from: selected.request.startedAt, to: selected.response?.endedAt ?? Date.now() }
    : undefined

  const network = (
    <NetworkPanel
      title={prefs.view === 'split' ? 'Network' : undefined}
      requests={requests}
      bodies={state.bodies}
      selectedKey={selected ? selectedKey : null}
      onSelect={setSelectedKey}
      appConnected={(id) => !!state.sessions[id] && state.sessions[id].disconnectedAt === undefined}
      onLoadBody={loadBody}
      onClear={() => clear('requests')}
      onMockThis={mockDraft.draft && !state.mocks?.loadError ? mockThis : undefined}
      mockLabel={mockedEndpointLabel}
      version={state.serverVersion ?? '0.0.0'}
      onOpenMock={(id) => {
        setMockSelection({ kind: 'endpoint', id })
        setPrefs((p) => ({ ...p, view: 'mocks' }))
      }}
    />
  )
  const console_ = (
    <ConsolePanel
      title={prefs.view === 'split' ? 'Console' : undefined}
      logs={logs}
      highlight={inFlight}
      showApp={clientFilter === 'all' && sessions.length > 1}
      appLabel={(id) => (state.sessions[id] ? state.sessions[id].hello.appName : id)}
      onClear={() => clear('logs')}
    />
  )

  return (
    <div className="app">
      <header className="header">
        <span className="brand">rn-debug-kit</span>
        <nav className="views" aria-label="Layout">
          <button className={prefs.view === 'split' ? 'active' : ''} onClick={() => setPrefs({ ...prefs, view: 'split' })} title="Network and console together">
            Both
          </button>
          <button className={prefs.view === 'network' ? 'active' : ''} onClick={() => setPrefs({ ...prefs, view: 'network' })}>
            Network <span className="count">{requests.length}</span>
          </button>
          <button className={prefs.view === 'console' ? 'active' : ''} onClick={() => setPrefs({ ...prefs, view: 'console' })}>
            Console <span className="count">{logs.length}</span>
            {errorCount > 0 && <span className="count error">{errorCount}</span>}
          </button>
          <button className={prefs.view === 'mocks' ? 'active' : ''} onClick={() => setPrefs({ ...prefs, view: 'mocks' })}>
            Mocks
            {mockDraft.draft?.enabled && (mockDraft.draft.appliedScenarioId || mockDraft.draft.endpoints.some((e) => e.activeResponseId)) && <span className="count on">on</span>}
          </button>
        </nav>
        {prefs.view === 'split' && (
          <button
            className="icon"
            onClick={() => setPrefs({ ...prefs, direction: prefs.direction === 'rows' ? 'columns' : 'rows' })}
            title={prefs.direction === 'rows' ? 'Place side by side' : 'Stack top and bottom'}
            aria-label="Toggle split direction"
          >
            {prefs.direction === 'rows' ? '◫' : '⬓'}
          </button>
        )}
        <span className="spacer" />
        <select value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} title="Show data from">
          <option value="all">All apps ({online.length} connected)</option>
          {sessions.map((s) => (
            <option key={s.clientId} value={s.clientId}>
              {s.disconnectedAt === undefined ? '● ' : '○ '}
              {sessionLabel(s)}
            </option>
          ))}
        </select>
        <span className={`status ${state.connected ? 'on' : 'off'}`} title={state.connected ? `Server ${state.serverVersion ?? ''}` : 'Reconnecting to the server…'}>
          {state.connected ? (online.length ? `${online.length} app${online.length > 1 ? 's' : ''} connected` : 'Waiting for an app') : 'Server offline'}
        </span>
      </header>
      <main className="main">
        {prefs.view === 'network' && network}
        {prefs.view === 'console' && console_}
        {prefs.view === 'mocks' && (
          <MocksPanel mocks={state.mocks} draft={mockDraft.draft} status={mockDraft.status} update={mockDraft.update} selection={mockSelection} onSelect={setMockSelection} />
        )}
        {prefs.view === 'split' && (
          <Split direction={prefs.direction} ratio={prefs.ratio} onRatio={(ratio) => setPrefs((p) => ({ ...p, ratio }))} first={network} second={console_} />
        )}
      </main>
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}

function Split({
  direction,
  ratio,
  onRatio,
  first,
  second,
}: {
  direction: Direction
  ratio: number
  onRatio: (ratio: number) => void
  first: React.ReactNode
  second: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault()
      const container = ref.current
      if (!container) return
      const target = event.currentTarget as HTMLElement
      target.setPointerCapture(event.pointerId)
      setDragging(true)
      const rect = container.getBoundingClientRect()
      const move = (e: PointerEvent) => {
        const value = direction === 'rows' ? (e.clientY - rect.top) / rect.height : (e.clientX - rect.left) / rect.width
        onRatio(clampRatio(value))
      }
      const up = () => {
        setDragging(false)
        target.removeEventListener('pointermove', move)
        target.removeEventListener('pointerup', up)
        target.removeEventListener('pointercancel', up)
      }
      target.addEventListener('pointermove', move)
      target.addEventListener('pointerup', up)
      target.addEventListener('pointercancel', up)
    },
    [direction, onRatio],
  )

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 0.1 : 0.02
    const back = direction === 'rows' ? 'ArrowUp' : 'ArrowLeft'
    const forward = direction === 'rows' ? 'ArrowDown' : 'ArrowRight'
    if (event.key === back) onRatio(clampRatio(ratio - step))
    else if (event.key === forward) onRatio(clampRatio(ratio + step))
    else return
    event.preventDefault()
  }

  const template = `minmax(0, ${ratio}fr) 6px minmax(0, ${1 - ratio}fr)`
  return (
    <div
      ref={ref}
      className={`splitview ${direction} ${dragging ? 'dragging' : ''}`}
      style={direction === 'rows' ? { gridTemplateRows: template } : { gridTemplateColumns: template }}
    >
      <div className="pane">{first}</div>
      <div
        className="divider"
        role="separator"
        aria-orientation={direction === 'rows' ? 'horizontal' : 'vertical'}
        aria-valuenow={Math.round(ratio * 100)}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={() => onRatio(DEFAULT_PREFS.ratio)}
        title="Drag to resize · double-click to reset"
      />
      <div className="pane">{second}</div>
    </div>
  )
}
