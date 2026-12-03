import { useCallback, useEffect, useRef, useState } from 'react'
import type { MockWorkspace, MocksState } from '@rn-debug-kit/protocol'
import type { MockSaveEvent } from './useServer'

export type SaveStatus = { kind: 'saved' } | { kind: 'saving' } | { kind: 'offline' } | { kind: 'error'; message: string }

const DEBOUNCE_MS = 400

let saveCounter = 0
function nextSaveId(): string {
  return `${Date.now().toString(36)}-${++saveCounter}`
}

/**
 * Local draft of the mock workspace with autosave.
 *
 * - Edits apply to the draft at once and are saved after a short pause, or
 *   immediately for switches like "apply scenario".
 * - One save is in flight at a time and is only considered done when the server
 *   answers that exact save (by id). Edits made meanwhile go out afterwards.
 * - The draft keeps the version it was based on. A broadcast from another tab
 *   is adopted only when there are no pending edits; otherwise our next save is
 *   refused as a conflict and the server's state is adopted, so nothing is
 *   silently overwritten.
 * - While the server is unreachable, edits stay in the draft and are sent on reconnect.
 */
export function useMockDraft(
  mocks: MocksState | undefined,
  events: MockSaveEvent[],
  connected: boolean,
  save: (saveId: string, baseVersion: number, workspace: MockWorkspace) => boolean,
) {
  const [draft, setDraftState] = useState<MockWorkspace | undefined>(mocks?.workspace)
  const [status, setStatus] = useState<SaveStatus>({ kind: 'saved' })
  const draftRef = useRef(draft)
  const baseVersion = useRef(mocks?.version ?? 0)
  // The server content the draft is based on (serialized). Version numbers restart
  // with the server, so after a reconnect content is what tells whether anyone else changed it.
  const baseContent = useRef(mocks ? JSON.stringify(mocks.workspace) : '')
  const sentContent = useRef('')
  // After (re)connecting, wait for the server's snapshot before sending pending edits.
  const awaitingSnapshot = useRef(true)
  const inflight = useRef<string | null>(null)
  const dirty = useRef(false)
  const lastSeq = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  const adopt = useCallback((state: MocksState) => {
    draftRef.current = state.workspace
    baseVersion.current = state.version
    baseContent.current = JSON.stringify(state.workspace)
    setDraftState(state.workspace)
  }, [])

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (inflight.current || !dirty.current || !draftRef.current) return
    if (awaitingSnapshot.current) {
      setStatus({ kind: 'offline' })
      return
    }
    const id = nextSaveId()
    sentContent.current = JSON.stringify(draftRef.current)
    if (!save(id, baseVersion.current, draftRef.current)) {
      setStatus({ kind: 'offline' })
      return
    }
    inflight.current = id
    dirty.current = false
    setStatus({ kind: 'saving' })
  }, [save])

  // Answers to our own saves.
  useEffect(() => {
    for (const event of events) {
      if (event.seq <= lastSeq.current) continue
      lastSeq.current = event.seq
      if (event.saveId !== inflight.current) continue
      inflight.current = null
      if (event.type === 'saved') {
        baseVersion.current = event.version
        baseContent.current = sentContent.current
        if (dirty.current) flush()
        else setStatus({ kind: 'saved' })
      } else if (event.conflict && event.current) {
        dirty.current = false
        adopt(event.current)
        setStatus({ kind: 'error', message: event.error })
      } else {
        // Refused (e.g. invalid); keep the draft so the user can fix it. The next edit retries.
        dirty.current = true
        setStatus({ kind: 'error', message: event.error })
      }
    }
  }, [events, flush, adopt])

  // Broadcasts: someone (maybe us) saved, or the initial state after (re)connecting.
  useEffect(() => {
    if (!mocks) return
    if (!draftRef.current || (!inflight.current && !dirty.current)) {
      adopt(mocks)
    } else if (!inflight.current && JSON.stringify(mocks.workspace) === baseContent.current) {
      // Same content under a new version number (e.g. the server restarted while
      // we had unsaved edits): nobody else changed anything, so rebase and keep the edits.
      baseVersion.current = mocks.version
    }
    if (awaitingSnapshot.current) {
      awaitingSnapshot.current = false
      if (dirty.current) flush()
    }
  }, [mocks, adopt, flush])

  // Lost the connection: a save in flight may or may not have landed. Resend on
  // reconnect; if it did land, the version check turns it into a harmless conflict.
  useEffect(() => {
    if (!connected) {
      awaitingSnapshot.current = true
      if (inflight.current) {
        inflight.current = null
        dirty.current = true
      }
      if (dirty.current) setStatus({ kind: 'offline' })
    }
    // On reconnect, pending edits are sent once the server's snapshot arrives (see above).
  }, [connected])

  useEffect(() => () => clearTimeout(timer.current), [])

  const update = useCallback(
    (next: MockWorkspace, options: { immediate?: boolean } = {}) => {
      draftRef.current = next
      setDraftState(next)
      dirty.current = true
      if (options.immediate) {
        flush()
      } else {
        clearTimeout(timer.current)
        timer.current = setTimeout(flush, DEBOUNCE_MS)
      }
    },
    [flush],
  )

  return { draft, status, update, flush }
}
