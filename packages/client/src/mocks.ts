import { findRule, type MockRule } from '@rn-debug-kit/protocol'
import type { MockRouter } from './network'

export interface MockRulesOptions {
  /** `http://host:port` of the dev server, which serves the canned responses. */
  serverOrigin: string
  /** How long requests may wait for the first rule set after the SDK starts. 0 disables waiting. */
  startupWaitMs: number
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
}

/**
 * Holds the rule set pushed by the server and routes matching requests to it.
 *
 * The app's first requests usually fire before the socket is connected. To
 * mock those too, requests are held until the first rule set arrives, but only
 * once and for at most `startupWaitMs`; after that nothing is ever delayed.
 */
export class MockRules implements MockRouter {
  private rules: MockRule[] = []
  private settled: boolean
  private waiting: Array<() => void> = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly clear: typeof clearTimeout

  constructor(private readonly options: MockRulesOptions) {
    this.clear = options.clearTimeout ?? clearTimeout
    this.settled = options.startupWaitMs <= 0
    if (!this.settled) {
      this.timer = (options.setTimeout ?? setTimeout)(() => this.settle(), options.startupWaitMs)
    }
  }

  /** Replaces the active rules. The first call also releases held requests. */
  update(enabled: boolean, rules: MockRule[]): void {
    this.rules = enabled ? rules : []
    this.settle()
  }

  route(method: string, url: string): { ruleId: string; url: string } | undefined {
    if (!this.rules.length) return undefined
    const rule = findRule(this.rules, method, url)
    if (!rule) return undefined
    return { ruleId: rule.id, url: `${this.options.serverOrigin}/__mock/${encodeURIComponent(rule.id)}` }
  }

  holding(): boolean {
    return !this.settled
  }

  defer(send: () => void): boolean {
    if (this.settled) return false
    this.waiting.push(send)
    return true
  }

  /** Releases held requests without waiting further (on disconnect or timeout). */
  settle(): void {
    if (this.timer !== undefined) {
      this.clear(this.timer)
      this.timer = undefined
    }
    if (this.settled && !this.waiting.length) return
    this.settled = true
    const pending = this.waiting
    this.waiting = []
    for (const send of pending) {
      try {
        send()
      } catch {
        // One failing request must not keep the others waiting.
      }
    }
  }
}
