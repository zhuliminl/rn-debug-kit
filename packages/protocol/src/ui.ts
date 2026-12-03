/**
 * Messages between the dev server and its own web UI.
 *
 * Both ends ship in the same npm package and the UI only connects over
 * localhost, so these are typed but not versioned or validated like the
 * app protocol.
 */
import type {
  BodyPart,
  BodyPayload,
  ConsoleEntryPayload,
  Headers,
  HelloPayload,
  NetworkRequestPayload,
  NetworkResponsePayload,
} from './index'
import type { MockWorkspace } from './mock'

export interface MocksState {
  /** Increases on every saved change; saves must name the version they were based on. */
  version: number
  workspace: MockWorkspace
  /** Where the workspace is stored, for display. */
  file: string
  /** Set when the file on disk could not be used; saving is refused until it is fixed. */
  loadError?: string
}

export interface AppSession {
  clientId: string
  hello: HelloPayload
  connectedAt: number
  /** Absent while connected. */
  disconnectedAt?: number
}

/** A captured exchange as the server stores it: request plus, once it arrives, the response. */
export interface CapturedRequest {
  clientId: string
  id: string
  request: NetworkRequestPayload
  response?: NetworkResponsePayload
}

export interface CapturedLog extends ConsoleEntryPayload {
  clientId: string
}

export interface UiSnapshot {
  serverVersion: string
  sessions: AppSession[]
  requests: CapturedRequest[]
  logs: CapturedLog[]
}

export type ServerToUiMessage =
  | { type: 'snapshot'; payload: UiSnapshot }
  | { type: 'session'; payload: AppSession }
  | { type: 'request'; payload: CapturedRequest }
  | { type: 'log'; payload: CapturedLog }
  | { type: 'body'; payload: { clientId: string; id: string; part: BodyPart; body: BodyPayload } }
  | { type: 'bodyError'; payload: { clientId: string; id: string; part: BodyPart; error: string } }
  | { type: 'cleared'; payload: { kind: 'requests' | 'logs' } }
  | { type: 'mocks'; payload: MocksState }
  /** Sent only to the tab that saved, after the save was written. */
  | { type: 'mocksSaved'; payload: { saveId: string; version: number } }
  /**
   * Sent only to the tab that saved, when the save was refused. On a conflict
   * (someone else saved first) `current` carries the state to adopt.
   */
  | { type: 'mocksError'; payload: { saveId: string; error: string; conflict?: boolean; current?: MocksState } }

export type UiToServerMessage =
  | { type: 'getBody'; payload: { clientId: string; id: string; part: BodyPart } }
  | { type: 'clear'; payload: { kind: 'requests' | 'logs' } }
  | { type: 'saveMocks'; payload: { saveId: string; baseVersion: number; workspace: MockWorkspace } }

export type { Headers }
