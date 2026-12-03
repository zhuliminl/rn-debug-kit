import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CapturedLog, LogLevel } from '@rn-debug-kit/protocol'
import { formatTime } from './format'
import { ValueView, preview } from './ValueView'

const LEVELS: LogLevel[] = ['debug', 'log', 'info', 'warn', 'error']
const MAX_RENDERED = 1500

/** Logs from one app inside a time range, highlighted while a request is selected. */
export interface TimeWindow {
  clientId: string
  from: number
  to: number
}

interface Props {
  title?: string
  logs: CapturedLog[]
  highlight?: TimeWindow
  showApp: boolean
  appLabel: (clientId: string) => string
  onClear: () => void
}

export function ConsolePanel({ title, logs, highlight, showApp, appLabel, onClear }: Props) {
  const [enabled, setEnabled] = useState<Record<LogLevel, boolean>>({ debug: true, log: true, info: true, warn: true, error: true })
  const [search, setSearch] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  const counts = useMemo(() => {
    const c: Record<LogLevel, number> = { debug: 0, log: 0, info: 0, warn: 0, error: 0 }
    for (const l of logs) c[l.level]++
    return c
  }, [logs])

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return logs.filter((l) => enabled[l.level] && (!needle || l.args.some((a) => preview(a).toLowerCase().includes(needle)) || l.source.toLowerCase().includes(needle)))
  }, [logs, enabled, search])
  const rendered = visible.length > MAX_RENDERED ? visible.slice(-MAX_RENDERED) : visible
  const inWindow = (l: CapturedLog) => !!highlight && l.clientId === highlight.clientId && l.timestamp >= highlight.from && l.timestamp <= highlight.to
  const inWindowCount = highlight ? visible.filter(inWindow).length : 0
  const firstInWindow = useRef<HTMLDivElement | null>(null)

  // Bring the highlighted logs into view when a request gets selected.
  useEffect(() => {
    if (highlight) firstInWindow.current?.scrollIntoView({ block: 'nearest' })
  }, [highlight?.clientId, highlight?.from])

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [rendered])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const onScroll = () => {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    }
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <div className="panel">
      <div className="toolbar">
        {title && <span className="panel-title">{title}</span>}
        <input className="search" placeholder="Search logs" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="levels">
          {LEVELS.map((level) => (
            <label key={level} className={`level-toggle level-${level} ${enabled[level] ? 'on' : ''}`}>
              <input type="checkbox" checked={enabled[level]} onChange={() => setEnabled({ ...enabled, [level]: !enabled[level] })} />
              {level} <span className="count">{counts[level]}</span>
            </label>
          ))}
        </div>
        {highlight && (
          <span className="muted highlight-note" title="Logs written while the selected request was in flight are highlighted">
            <span className="highlight-swatch" /> {inWindowCount} during selected request
          </span>
        )}
        <span className="spacer" />
        <button onClick={onClear} disabled={!logs.length}>
          Clear
        </button>
      </div>
      <div className="logs" ref={listRef}>
        {logs.length === 0 && (
          <div className="empty">
            <p>No logs yet.</p>
            <p className="muted">console.log, warn and error from connected apps show up here, along with uncaught errors.</p>
          </div>
        )}
        {visible.length > MAX_RENDERED && <div className="muted log-note">Showing the latest {MAX_RENDERED} of {visible.length} matching entries.</div>}
        {rendered.map((l, i) => {
          const hit = inWindow(l)
          const firstHit = hit && (i === 0 || !inWindow(rendered[i - 1]))
          return (
          <div
            key={`${l.clientId}/${l.id}`}
            ref={firstHit ? firstInWindow : undefined}
            className={`log-row level-${l.level}${hit ? ' in-window' : ''}`}
          >
            <span className="log-time">{formatTime(l.timestamp)}</span>
            {showApp && <span className="log-app">{appLabel(l.clientId)}</span>}
            {l.source !== 'console' && <span className="log-source">{l.source}</span>}
            <span className="log-args">
              {l.args.map((a, i) => (
                <span key={i} className="log-arg">
                  <ValueView value={a} top />
                </span>
              ))}
            </span>
          </div>
          )
        })}
      </div>
    </div>
  )
}
