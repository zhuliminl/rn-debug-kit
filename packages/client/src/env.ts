import type { Platform } from '@rn-debug-kit/protocol'

// Resolved by Metro at bundle time; no Node typings in this package.
declare const require: (id: string) => any

/** What the SDK reads from React Native. Injected in tests, where react-native isn't installed. */
export interface RuntimeEnv {
  /** URL the JS bundle was loaded from, e.g. http://192.168.1.5:8081/index.bundle?platform=ios */
  scriptURL?: string
  platform: Platform
  rnVersion?: string
  deviceName?: string
}

interface RNLike {
  NativeModules?: Record<string, any>
  TurboModuleRegistry?: { get?: (name: string) => any }
  Platform?: { OS?: string; constants?: Record<string, any> }
}

export function readRuntimeEnv(): RuntimeEnv {
  let rn: RNLike | undefined
  try {
    rn = require('react-native')
  } catch {
    rn = undefined
  }
  return {
    scriptURL: readScriptURL(rn),
    platform: toPlatform(rn?.Platform?.OS),
    rnVersion: readRNVersion(rn),
    deviceName: readDeviceName(rn),
  }
}

function readScriptURL(rn: RNLike | undefined): string | undefined {
  const candidates = [
    () => rn?.TurboModuleRegistry?.get?.('SourceCode'),
    () => rn?.NativeModules?.SourceCode,
  ]
  for (const get of candidates) {
    try {
      const module = get()
      if (!module) continue
      const url = module.getConstants?.().scriptURL ?? module.scriptURL
      if (typeof url === 'string' && url) return url
    } catch {
      // try the next lookup
    }
  }
  return undefined
}

function readRNVersion(rn: RNLike | undefined): string | undefined {
  const v = rn?.Platform?.constants?.reactNativeVersion
  if (!v || typeof v.major !== 'number') return undefined
  return `${v.major}.${v.minor}.${v.patch}${v.prerelease ? `-${v.prerelease}` : ''}`
}

function readDeviceName(rn: RNLike | undefined): string | undefined {
  const c = rn?.Platform?.constants
  if (!c) return undefined
  // Android exposes Model/Brand; iOS exposes systemName and interfaceIdiom only.
  if (typeof c.Model === 'string') return [c.Brand, c.Model].filter(Boolean).join(' ')
  if (typeof c.systemName === 'string') return `${c.systemName} ${c.osVersion ?? ''}`.trim()
  return undefined
}

function toPlatform(os: string | undefined): Platform {
  return os === 'ios' || os === 'android' || os === 'web' ? os : 'other'
}

/**
 * Host of the machine serving the bundle, which is the dev machine. It is
 * already reachable from the device (simulator localhost, emulator 10.0.2.2,
 * LAN IP, or localhost behind adb reverse). Undefined for embedded bundles.
 */
export function hostFromScriptURL(scriptURL: string | undefined): string | undefined {
  if (!scriptURL) return undefined
  const match = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(scriptURL)
  return match ? match[1] : undefined
}

/** Lower-cased `scheme://host[:port]` of a URL; used to keep Metro's and the server's own traffic out of the capture. */
export function originFromScriptURL(scriptURL: string | undefined): string | undefined {
  if (!scriptURL) return undefined
  const match = /^(https?:\/\/[^/?#]+)/i.exec(scriptURL)
  return match ? match[1].toLowerCase() : undefined
}
