// v13.20: a batch of lightweight copies over the vault (설정 › 영상 경량 사본).
//
// The scan reads the vault with rclone's `operations/list` (the same listing the name index uses); the conversion of
// each video is the one of the right-click menu (`LiteCopyService.start`), one video at a time: the in-memory read
// through rclone --rc-serve, ffmpeg to stdout, the encrypted stream into rclone's uploadfile. Nothing here writes a
// plaintext file, and the original is checked to be the one listed just as for a single copy.
import {
  IDLE_LITE_BATCH,
  IDLE_LITE_CLEANUP,
  planLiteBatch,
  planLiteCleanup,
  type LiteBatchFailure,
  type LiteBatchScope,
  type LiteBatchState,
  type LiteCleanupFailure,
  type LiteCleanupState,
  type LiteQuality,
  type LiteScanEntry
} from '../../shared/liteCopy'
import type { RcCaller } from '../rclone/client'
import { withoutIds } from '../upload/pickerErrors'
import { LITE_CLEAN_TEXT, LITE_TEXT } from './liteCopy'

/** One entry of rclone's `operations/list` answer. */
type RcItem = { Path?: string; Name?: string; Size?: number; ModTime?: string; IsDir?: boolean }

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

function toEntry(it: RcItem, dir: string): LiteScanEntry {
  const name = it.Name ?? lastPiece(it.Path ?? '')
  const path = it.Path ?? (dir === '' ? name : `${dir}/${name}`)
  const isDir = it.IsDir === true
  const mod = it.ModTime ? Date.parse(it.ModTime) : NaN
  return {
    name,
    path,
    isDir,
    size: isDir ? 0 : Math.max(0, Number(it.Size ?? 0)),
    ...(Number.isFinite(mod) ? { modTimeMs: mod } : {})
  }
}

/**
 * Lists what a batch over `scope` covers, as vault-relative entries: the whole vault (its top, then one recursive
 * listing per top folder, as the name index's first build does) or one folder with everything below it.
 */
export async function listVaultForLite(rc: RcCaller, vaultRemote: string, scope: LiteBatchScope): Promise<LiteScanEntry[]> {
  const one = async (remote: string, recursive: boolean): Promise<RcItem[]> => {
    const r = await rc<{ list?: RcItem[] }>('operations/list', {
      fs: `${vaultRemote}:`,
      remote,
      opt: recursive ? { recurse: true, noMimeType: true } : { noMimeType: true },
      ...(recursive ? { _config: { UseListR: true } } : {})
    })
    return r?.list ?? []
  }
  try {
    if (scope.kind === 'folder') return (await one(scope.path, true)).map((it) => toEntry(it, scope.path))
    const out: LiteScanEntry[] = []
    const top = await one('', false)
    for (const it of top) out.push(toEntry(it, ''))
    for (const d of top) {
      if (d.IsDir !== true) continue
      const dir = d.Path ?? d.Name ?? ''
      if (dir === '') continue
      for (const it of await one(dir, true)) out.push(toEntry(it, dir))
    }
    return out
  } catch (e: any) {
    throw new Error(`보관함에서 영상 목록을 읽지 못했습니다: ${withoutIds(String(e?.message ?? e))}`)
  }
}

/**
 * v13.21: the one run of lightweight copy work at a time — a batch making copies or a cleanup removing them. Both
 * runners share it, so a copy batch and a cleanup never run at once; the other kind is refused with its busy sentence.
 */
export class LiteRunLock {
  private holder: 'copy' | 'cleanup' | null = null

  /** True while either kind of work runs. */
  get busy(): boolean {
    return this.holder !== null
  }

  /** Which kind holds it now (null: nothing runs). */
  get by(): 'copy' | 'cleanup' | null {
    return this.holder
  }

  /** Takes the lock for `task`; false when any work (of either kind) already holds it. */
  tryAcquire(task: 'copy' | 'cleanup'): boolean {
    if (this.holder !== null) return false
    this.holder = task
    return true
  }

  release(task: 'copy' | 'cleanup'): void {
    if (this.holder === task) this.holder = null
  }
}

export type LiteBatchDeps = {
  /** Lists what the scope covers (see listVaultForLite). */
  list: (scope: LiteBatchScope) => Promise<LiteScanEntry[]>
  /** Makes one copy; rejects with the user-facing sentence when it failed. */
  copy: (o: { path: string; quality: LiteQuality; signal: AbortSignal; onProgress?: (bytes: number) => void }) => Promise<unknown>
  /** The state changed (each one is a new object: show it, or send it to the window). */
  onState: (state: LiteBatchState) => void
  now?: () => number
  /** How often the bytes of the copy being made are told (ms). */
  progressMs?: number
  /** How many single-video failures the state keeps. */
  maxFailures?: number
  /** v13.21: shared with the cleanup runner so the two never run together (own lock when absent). */
  lock?: LiteRunLock
}

const messageOf = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e ?? '')

/**
 * Runs one batch at a time: scan → skip what already has a current copy → copy each remaining video in path order.
 * `start` returns at once; the work goes on in the background and every change is pushed through `deps.onState`.
 */
export class LiteBatchRunner {
  private state: LiteBatchState = { ...IDLE_LITE_BATCH, failures: [] }
  private abort: AbortController | null = null
  private running = false
  private completion: Promise<void> | null = null
  private readonly now: () => number
  private readonly progressMs: number
  private readonly maxFailures: number
  private readonly lock: LiteRunLock

  constructor(private readonly deps: LiteBatchDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.progressMs = deps.progressMs ?? 500
    this.maxFailures = deps.maxFailures ?? 10
    this.lock = deps.lock ?? new LiteRunLock()
  }

  /** The state as it is now (the last run's result while nothing runs). */
  get current(): LiteBatchState {
    return this.state
  }

  /** True while a run is scanning, converting or stopping. */
  get active(): boolean {
    return this.running
  }

  /** Resolves when the run under way (or the last one) ended; at once when nothing ran yet. */
  whenDone(): Promise<void> {
    return this.completion ?? Promise.resolve()
  }

  /**
   * Starts a run over `scope` at `quality`. Throws when one is already under way. Videos with a current copy at that
   * quality are skipped; nothing is converted twice.
   */
  start(req: { scope: LiteBatchScope; quality: LiteQuality }): LiteBatchState {
    if (this.running) throw new Error(LITE_TEXT.busy)
    // v13.21: a cleanup holds the same lock; starting a copy batch while one runs is refused too.
    if (!this.lock.tryAcquire('copy')) throw new Error(LITE_TEXT.busy)
    try {
      const abort = new AbortController()
      this.abort = abort
      this.running = true
      this.state = {
        ...IDLE_LITE_BATCH,
        failures: [],
        phase: 'scanning',
        scope: req.scope,
        quality: req.quality,
        startedAt: this.now()
      }
      this.deps.onState(this.state)
      this.completion = this.run(req.scope, req.quality, abort.signal)
        .catch((e) => {
          // Nothing inside run() throws on purpose; if it ever did, the card must not be left saying 'running'.
          if (this.state.phase !== 'done' && this.state.phase !== 'cancelled' && this.state.phase !== 'failed') {
            this.patch({ phase: 'failed', error: messageOf(e), current: null, currentBytes: 0, endedAt: this.now() })
          }
        })
        .finally(() => {
          this.running = false
          if (this.abort === abort) this.abort = null
          this.lock.release('copy')
        })
      return this.state
    } catch (e) {
      this.running = false
      this.lock.release('copy')
      throw e
    }
  }

  /** [중지]: the video being converted is cancelled and no further one starts. The state stays until the run ends. */
  stop(): LiteBatchState {
    if (!this.running) return this.state
    if (this.state.phase !== 'stopping') this.patch({ phase: 'stopping' })
    this.abort?.abort()
    return this.state
  }

  private patch(p: Partial<LiteBatchState>): void {
    this.state = { ...this.state, ...p }
    this.deps.onState(this.state)
  }

  private async run(scope: LiteBatchScope, quality: LiteQuality, signal: AbortSignal): Promise<void> {
    let entries: LiteScanEntry[]
    try {
      entries = await this.deps.list(scope)
    } catch (e) {
      this.patch({ phase: 'failed', error: messageOf(e), endedAt: this.now() })
      return
    }
    if (signal.aborted) {
      this.patch({ phase: 'cancelled', current: null, currentBytes: 0, endedAt: this.now() })
      return
    }
    const plan = planLiteBatch(entries, quality)
    // Skipped videos are handled from the start: the bar begins at their share.
    this.patch({
      phase: 'running',
      total: plan.todo.length + plan.skip.length,
      skipped: plan.skip.length,
      handled: plan.skip.length,
      current: null,
      currentBytes: 0
    })

    for (const item of plan.todo) {
      if (signal.aborted) {
        this.patch({ phase: 'cancelled', current: null, currentBytes: 0, endedAt: this.now() })
        return
      }
      let told = Number.NEGATIVE_INFINITY
      this.patch({ current: item.path, currentBytes: 0 })
      try {
        await this.deps.copy({
          path: item.path,
          quality,
          signal,
          onProgress: (bytes) => {
            const at = this.now()
            if (at - told < this.progressMs) return
            told = at
            this.patch({ currentBytes: bytes })
          }
        })
        this.patch({ done: this.state.done + 1, handled: this.state.handled + 1, current: null, currentBytes: 0 })
      } catch (e) {
        const reason = messageOf(e)
        if (signal.aborted || reason === LITE_TEXT.cancelled) {
          this.patch({ phase: 'cancelled', current: null, currentBytes: 0, endedAt: this.now() })
          return
        }
        const failures: LiteBatchFailure[] = [...this.state.failures, { path: item.path, reason }].slice(-this.maxFailures)
        this.patch({
          failed: this.state.failed + 1,
          handled: this.state.handled + 1,
          failures,
          current: null,
          currentBytes: 0
        })
      }
    }
    this.patch({
      phase: signal.aborted ? 'cancelled' : 'done',
      current: null,
      currentBytes: 0,
      endedAt: this.now()
    })
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// v13.21: a cleanup of the lightweight copies over the vault (설정 › 영상 경량 사본 › 경량 사본 정리).
// ---------------------------------------------------------------------------------------------------------------------

export type LiteCleanupDeps = {
  /** Lists what the scope covers (see listVaultForLite). */
  list: (scope: LiteBatchScope) => Promise<LiteScanEntry[]>
  /** Removes one copy (to the Drive trash); rejects with the user-facing sentence when it failed. */
  remove: (o: { path: string; sourceName: string; orphan: boolean; signal: AbortSignal }) => Promise<unknown>
  /** The state changed (each one is a new object: show it, or send it to the window). */
  onState: (state: LiteCleanupState) => void
  now?: () => number
  /** How many single-copy failures the state keeps. */
  maxFailures?: number
  /** v13.21: the same lock as LiteBatchRunner (own lock when absent). */
  lock?: LiteRunLock
}

/**
 * Runs one cleanup at a time: scan → plan every lightweight copy in the scope → remove each one in path order.
 * `start` returns at once; the work goes on in the background and every change is pushed through `deps.onState`.
 */
export class LiteCleanupRunner {
  private state: LiteCleanupState = { ...IDLE_LITE_CLEANUP, failures: [] }
  private abort: AbortController | null = null
  private running = false
  private completion: Promise<void> | null = null
  private readonly now: () => number
  private readonly maxFailures: number
  private readonly lock: LiteRunLock

  constructor(private readonly deps: LiteCleanupDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.maxFailures = deps.maxFailures ?? 10
    this.lock = deps.lock ?? new LiteRunLock()
  }

  /** The state as it is now (the last run's result while nothing runs). */
  get current(): LiteCleanupState {
    return this.state
  }

  /** True while a run is scanning, removing or stopping. */
  get active(): boolean {
    return this.running
  }

  /** Resolves when the run under way (or the last one) ended; at once when nothing ran yet. */
  whenDone(): Promise<void> {
    return this.completion ?? Promise.resolve()
  }

  /**
   * Starts a cleanup over `scope`. Throws when a cleanup or a copy batch is already under way (the shared lock).
   */
  start(req: { scope: LiteBatchScope }): LiteCleanupState {
    if (this.running) throw new Error(LITE_CLEAN_TEXT.busy)
    if (!this.lock.tryAcquire('cleanup')) throw new Error(LITE_CLEAN_TEXT.busy)
    try {
      const abort = new AbortController()
      this.abort = abort
      this.running = true
      this.state = { ...IDLE_LITE_CLEANUP, failures: [], phase: 'scanning', scope: req.scope, startedAt: this.now() }
      this.deps.onState(this.state)
      this.completion = this.run(req.scope, abort.signal)
        .catch((e) => {
          // Nothing inside run() throws on purpose; if it ever did, the card must not be left saying 'running'.
          if (this.state.phase !== 'done' && this.state.phase !== 'cancelled' && this.state.phase !== 'failed') {
            this.patch({ phase: 'failed', error: messageOf(e), current: null, endedAt: this.now() })
          }
        })
        .finally(() => {
          this.running = false
          if (this.abort === abort) this.abort = null
          this.lock.release('cleanup')
        })
      return this.state
    } catch (e) {
      this.running = false
      this.lock.release('cleanup')
      throw e
    }
  }

  /** [중지]: no further copy starts; the state stays until the run ends. */
  stop(): LiteCleanupState {
    if (!this.running) return this.state
    if (this.state.phase !== 'stopping') this.patch({ phase: 'stopping' })
    this.abort?.abort()
    return this.state
  }

  private patch(p: Partial<LiteCleanupState>): void {
    this.state = { ...this.state, ...p }
    this.deps.onState(this.state)
  }

  private async run(scope: LiteBatchScope, signal: AbortSignal): Promise<void> {
    let entries: LiteScanEntry[]
    try {
      entries = await this.deps.list(scope)
    } catch (e) {
      this.patch({ phase: 'failed', error: messageOf(e), endedAt: this.now() })
      return
    }
    if (signal.aborted) {
      this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
      return
    }
    const plan = planLiteCleanup(entries)
    this.patch({ phase: 'running', total: plan.todo.length, current: null })
    for (const item of plan.todo) {
      if (signal.aborted) {
        this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
        return
      }
      const orphan = item.standing === 'orphan'
      this.patch({ current: item.path })
      try {
        await this.deps.remove({ path: item.path, sourceName: item.sourceName, orphan, signal })
        this.patch({
          deleted: this.state.deleted + 1,
          orphan: this.state.orphan + (orphan ? 1 : 0),
          handled: this.state.handled + 1,
          current: null
        })
      } catch (e) {
        const reason = messageOf(e)
        if (signal.aborted || reason === LITE_CLEAN_TEXT.cancelled) {
          this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
          return
        }
        const failures: LiteCleanupFailure[] = [...this.state.failures, { path: item.path, reason }].slice(-this.maxFailures)
        this.patch({
          failed: this.state.failed + 1,
          handled: this.state.handled + 1,
          failures,
          current: null
        })
      }
    }
    this.patch({ phase: signal.aborted ? 'cancelled' : 'done', current: null, endedAt: this.now() })
  }
}
