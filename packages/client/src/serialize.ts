import type { SerializedValue } from '@rn-debug-kit/protocol'

export interface SerializeLimits {
  /** Nesting depth below which objects are replaced by a truncation marker. */
  maxDepth: number
  /** Object keys / array items / map entries kept per container. */
  maxEntries: number
  /** Characters kept per string. */
  maxString: number
  /** Total values visited per call; caps the cost of logging huge, wide objects. */
  maxNodes: number
}

export const DEFAULT_LIMITS: SerializeLimits = { maxDepth: 6, maxEntries: 100, maxString: 10_000, maxNodes: 5_000 }

/**
 * Converts any value into JSON-safe {@link SerializedValue}. Never throws:
 * throwing getters, cycles, exotic types and oversize values are all replaced
 * with markers so a single bad log argument can't break logging.
 */
export function serialize(value: unknown, limits: Partial<SerializeLimits> = {}): SerializedValue {
  const full = { ...DEFAULT_LIMITS, ...limits }
  return walk(value, full, new Set(), 0, { visited: 0 })
}

interface Budget {
  visited: number
}

function walk(value: unknown, limits: SerializeLimits, ancestors: Set<object>, depth: number, budget: Budget): SerializedValue {
  if (++budget.visited > limits.maxNodes) return { $t: 'truncated', reason: 'size' }
  switch (typeof value) {
    case 'string':
      return value.length > limits.maxString
        ? `${value.slice(0, limits.maxString)}… (${value.length - limits.maxString} more chars)`
        : value
    case 'boolean':
      return value
    case 'number':
      if (Number.isNaN(value)) return { $t: 'number', v: 'NaN' }
      if (value === Infinity) return { $t: 'number', v: 'Infinity' }
      if (value === -Infinity) return { $t: 'number', v: '-Infinity' }
      return value
    case 'undefined':
      return { $t: 'undefined' }
    case 'bigint':
      return { $t: 'bigint', v: value.toString() }
    case 'symbol':
      return { $t: 'symbol', v: value.toString() }
    case 'function':
      return { $t: 'function', name: value.name || '(anonymous)' }
  }
  if (value === null) return null

  const obj = value as object
  if (obj instanceof Error) {
    return { $t: 'error', name: safeString(obj.name), message: safeString(obj.message), stack: obj.stack ? safeString(obj.stack) : undefined }
  }
  if (obj instanceof Date) {
    return { $t: 'date', v: Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString() }
  }
  if (ancestors.has(obj)) return { $t: 'circular' }
  if (depth >= limits.maxDepth) return { $t: 'truncated', reason: 'depth' }

  ancestors.add(obj)
  try {
    const child = (v: unknown) => walk(v, limits, ancestors, depth + 1, budget)
    const exhausted = () => budget.visited >= limits.maxNodes
    if (Array.isArray(obj)) return capArray(obj, limits, child, exhausted)
    if (obj instanceof Map) return capArray(Array.from(obj.entries()), limits, child, exhausted)
    if (obj instanceof Set) return capArray(Array.from(obj.values()), limits, child, exhausted)

    const out: { [key: string]: SerializedValue } = {}
    const keys = Object.keys(obj)
    for (const key of keys.slice(0, limits.maxEntries)) {
      if (exhausted()) {
        out['…'] = { $t: 'truncated', reason: 'size' }
        return out
      }
      let v: unknown
      try {
        v = (obj as Record<string, unknown>)[key]
      } catch (error) {
        v = `[getter threw: ${safeString((error as Error)?.message ?? error)}]`
      }
      // '$t' marks special values; escape a real '$t' key so it can't be misread.
      out[key.startsWith('$t') ? `$${key}` : key] = child(v)
    }
    if (keys.length > limits.maxEntries) out['…'] = { $t: 'truncated', reason: 'length' }
    return out
  } finally {
    ancestors.delete(obj)
  }
}

function capArray(
  items: unknown[],
  limits: SerializeLimits,
  child: (v: unknown) => SerializedValue,
  exhausted: () => boolean,
): SerializedValue[] {
  const out: SerializedValue[] = []
  for (const item of items.slice(0, limits.maxEntries)) {
    if (exhausted()) {
      out.push({ $t: 'truncated', reason: 'size' })
      return out
    }
    out.push(child(item))
  }
  if (items.length > limits.maxEntries) out.push({ $t: 'truncated', reason: 'length' })
  return out
}

function safeString(value: unknown): string {
  try {
    return String(value)
  } catch {
    return '[unprintable]'
  }
}
