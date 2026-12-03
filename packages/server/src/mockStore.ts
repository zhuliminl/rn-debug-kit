import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { emptyWorkspace, validateWorkspace, type MockWorkspace, type MocksState } from '@rn-debug-kit/protocol'

export type SaveResult = { ok: true; state: MocksState } | { ok: false; error: string; conflict?: boolean }

/**
 * Mock workspace persisted as pretty-printed JSON in the app project, so it can
 * be reviewed and committed. The file is only created on the first save.
 *
 * A file that can't be read or fails validation is never overwritten: the
 * store starts empty, reports `loadError`, and refuses saves until it's fixed.
 */
export class MockStore {
  private state: MocksState

  constructor(readonly file: string) {
    this.state = { version: 1, workspace: emptyWorkspace(), file }
    this.load()
  }

  get current(): MocksState {
    return this.state
  }

  /** (Re)reads the file. Called at startup. */
  load(): void {
    const version = this.state.version + 1
    if (!existsSync(this.file)) {
      this.state = { version, workspace: emptyWorkspace(), file: this.file }
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      this.state = { version, workspace: emptyWorkspace(), file: this.file, loadError: `cannot read ${this.file}: ${(error as Error).message}` }
      return
    }
    const errors = validateWorkspace(parsed)
    if (errors.length) {
      this.state = { version, workspace: emptyWorkspace(), file: this.file, loadError: `${this.file} is invalid: ${errors.slice(0, 5).join('; ')}` }
      return
    }
    this.state = { version, workspace: parsed as MockWorkspace, file: this.file }
  }

  save(baseVersion: number, workspace: MockWorkspace): SaveResult {
    if (this.state.loadError) return { ok: false, error: `${this.state.loadError}. Fix or remove the file, then restart the server.` }
    if (baseVersion !== this.state.version) {
      return { ok: false, error: 'Mocks were changed elsewhere (another browser tab?). Reloaded the latest version.', conflict: true }
    }
    const errors = validateWorkspace(workspace)
    if (errors.length) return { ok: false, error: errors.join('; ') }
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(workspace, null, 2) + '\n')
      renameSync(tmp, this.file)
    } catch (error) {
      return { ok: false, error: `cannot write ${this.file}: ${(error as Error).message}` }
    }
    this.state = { version: this.state.version + 1, workspace, file: this.file }
    return { ok: true, state: this.state }
  }
}
