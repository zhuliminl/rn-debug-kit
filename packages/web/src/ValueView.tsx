import { useState } from 'react'
import type { SerializedValue, SpecialValue } from '@rn-debug-kit/protocol'

function isSpecial(value: SerializedValue): value is SpecialValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as any).$t === 'string'
}

function specialText(value: SpecialValue): string {
  switch (value.$t) {
    case 'undefined':
      return 'undefined'
    case 'number':
    case 'bigint':
      return value.$t === 'bigint' ? `${value.v}n` : value.v
    case 'symbol':
      return value.v
    case 'function':
      return `ƒ ${value.name}()`
    case 'date':
      return value.v
    case 'error':
      return `${value.name}: ${value.message}`
    case 'circular':
      return '[Circular]'
    case 'truncated':
      return value.reason === 'depth' ? '[…]' : '…'
  }
}

/** One-line preview of a value, used for collapsed objects and top-level args. */
export function preview(value: SerializedValue, depth = 0): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return depth === 0 ? value : JSON.stringify(value)
  if (typeof value !== 'object') return String(value)
  if (isSpecial(value)) return specialText(value)
  if (depth > 1) return Array.isArray(value) ? `Array(${value.length})` : '{…}'
  if (Array.isArray(value)) {
    const items = value.slice(0, 5).map((v) => preview(v, depth + 1))
    return `[${items.join(', ')}${value.length > 5 ? ', …' : ''}]`
  }
  const entries = Object.entries(value)
  const shown = entries.slice(0, 4).map(([k, v]) => `${k}: ${preview(v, depth + 1)}`)
  return `{${shown.join(', ')}${entries.length > 4 ? ', …' : ''}}`
}

export function ValueView({ value, name, top = false }: { value: SerializedValue; name?: string; top?: boolean }) {
  const [open, setOpen] = useState(false)
  const label = name !== undefined ? <span className="v-key">{name}: </span> : null

  if (value === null || typeof value !== 'object') {
    if (top && typeof value === 'string') return <span className="v-plain">{value}</span>
    const cls = value === null ? 'v-null' : typeof value === 'string' ? 'v-string' : typeof value === 'number' ? 'v-number' : 'v-bool'
    return (
      <span>
        {label}
        <span className={cls}>{typeof value === 'string' ? JSON.stringify(value) : String(value)}</span>
      </span>
    )
  }

  if (isSpecial(value)) {
    if (value.$t === 'error') {
      return (
        <span className="v-error">
          {label}
          <span className="v-toggle" onClick={() => setOpen(!open)}>
            {value.stack ? (open ? '▾ ' : '▸ ') : ''}
            {value.name}: {value.message}
          </span>
          {open && value.stack && <pre className="v-stack">{value.stack}</pre>}
        </span>
      )
    }
    return (
      <span>
        {label}
        <span className="v-special">{specialText(value)}</span>
      </span>
    )
  }

  const entries: Array<[string, SerializedValue]> = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value)
  return (
    <span className="v-object">
      {label}
      <span className="v-toggle" onClick={() => setOpen(!open)}>
        {open ? '▾ ' : '▸ '}
        <span className="v-preview">{Array.isArray(value) ? `Array(${value.length}) ` : ''}{preview(value, 1)}</span>
      </span>
      {open && (
        <div className="v-children">
          {entries.map(([k, v]) => (
            <div key={k}>
              <ValueView value={v} name={k} />
            </div>
          ))}
        </div>
      )}
    </span>
  )
}
