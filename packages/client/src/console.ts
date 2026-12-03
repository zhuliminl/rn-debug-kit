import type { ConsoleEntryPayload, LogLevel } from '@rn-debug-kit/protocol'
import { serialize } from './serialize'

export interface ConsoleCaptureOptions {
  console?: Console
  onEntry: (entry: ConsoleEntryPayload) => void
  nextId: () => string
  now?: () => number
  /** Global error hook (React Native's ErrorUtils). Omit to skip uncaught-error capture. */
  errorUtils?: ErrorUtilsLike
}

export interface ErrorUtilsLike {
  getGlobalHandler(): (error: unknown, isFatal?: boolean) => void
  setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void
}

export const LEVELS: LogLevel[] = ['debug', 'log', 'info', 'warn', 'error']

/**
 * Patches console methods and the global error handler. The original console
 * method always runs first, so Metro output and LogBox behave exactly as before.
 * Returns a function that restores everything.
 */
export function installConsoleCapture(options: ConsoleCaptureOptions): () => void {
  const target = options.console ?? console
  const now = options.now ?? Date.now
  const originals = new Map<LogLevel, (...args: unknown[]) => void>()
  let reentrant = false

  const emit = (level: LogLevel, source: string, args: unknown[]) => {
    // A logger that logs while serializing (e.g. a toJSON that warns) must not loop.
    if (reentrant) return
    reentrant = true
    try {
      options.onEntry({ id: options.nextId(), level, source, args: args.map((a) => serialize(a)), timestamp: now() })
    } catch {
      // Logging must never throw into app code.
    } finally {
      reentrant = false
    }
  }

  for (const level of LEVELS) {
    const original = target[level] as ((...args: unknown[]) => void) | undefined
    if (typeof original !== 'function') continue
    originals.set(level, original)
    target[level] = function (...args: unknown[]) {
      original.apply(this, args)
      emit(level, 'console', args)
    }
  }

  let restoreErrorHandler = () => {}
  const errorUtils = options.errorUtils
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler()
    errorUtils.setGlobalHandler((error, isFatal) => {
      emit('error', 'exception', isFatal ? ['Uncaught (fatal)', error] : ['Uncaught', error])
      previous?.(error, isFatal)
    })
    restoreErrorHandler = () => errorUtils.setGlobalHandler(previous)
  }

  return () => {
    originals.forEach((original, level) => {
      target[level] = original
    })
    restoreErrorHandler()
  }
}

/** Untouched console methods for the SDK's own diagnostics, so they are not captured. */
export function snapshotConsole(target: Console = console): Pick<Console, 'warn' | 'log'> {
  return { warn: target.warn.bind(target), log: target.log.bind(target) }
}
