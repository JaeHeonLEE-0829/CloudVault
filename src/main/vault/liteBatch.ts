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
  type LiteCleanupItem,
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
 * listing per top folder, as the name index's first build does), one folder with everything below it, or the picked
 * items of the right-click menu (v13.24). For picked videos the folder holding them is read one level deep (the
 * originals and their copies sit there); for picked folders everything below them is read. A folder inside another
 * picked folder is covered by its parent's listing, and each entry is returned once.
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
    if (scope.kind === 'pick') {
      const out: LiteScanEntry[] = []
      const seen = new Set<string>()
      const add = (entries: LiteScanEntry[]): void => {
        for (const e of entries) {
          if (seen.has(e.path)) continue
          seen.add(e.path)
          out.push(e)
        }
      }
      const folders = [...scope.folders].sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }))
      for (const folder of folders) {
        if (folders.some((f) => f !== folder && folder.startsWith(`${f}/`))) continue
        add((await one(folder, true)).map((it) => toEntry(it, folder)))
      }
      const dirs = [...new Set(scope.paths.map(parentOfLite))]
      for (const dir of dirs) add((await one(dir, false)).map((it) => toEntry(it, dir)))
      return out
    }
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

/** The folder holding a vault path ('' at the vault's top). */
const parentOfLite = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

/**
 * v13.21: the one run of lightweight copy work at a time — a batch making copies or a cleanup removing them. Both
 * runners share it, so a copy batch and a cleanup never run at once; the other kind is refused with its busy sentence.
 */
export class LiteRunLock {
  private holder: 'copy' | 'cleanup' | null = null
  private singles = 0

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

  /**
   * One copy from the right-click menu, under the lock: refused with the reason while a batch or a cleanup runs. Single
   * copies may overlap one another (LiteCopyService queues them); the last one to end, however it ended, frees the lock.
   */
  async single<T>(work: () => Promise<T>): Promise<T> {
    if (this.singles === 0 && !this.tryAcquire('copy')) {
      throw new Error(this.holder === 'cleanup' ? LITE_CLEAN_TEXT.busy : LITE_TEXT.busy)
    }
    this.singles++
    try {
      return await work()
    } finally {
      if (--this.singles === 0) this.release('copy')
    }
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
  /** v13.22: how many videos are converted at once (default LITE_BATCH_CONCURRENCY = 2). */
  concurrency?: number
}

/** v13.22: videos a batch converts in parallel, so the Drive download, the encoder and the upload overlap. */
export const LITE_BATCH_CONCURRENCY = 2

const messageOf = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e ?? '')

/** One video still to convert. `order` keeps the plan's path order when a paused video goes back to the queue. */
type TodoItem = { path: string; name: string; size: number; order: number }
type ActiveSlot = { path: string; bytes: number; order: number }

/**
 * Runs one batch at a time: scan → skip what already has a current copy → copy each remaining video in path order,
 * up to `concurrency` videos at once (v13.22). `start` returns at once; the work goes on in the background and every
 * change is pushed through `deps.onState`.
 *
 * v13.22 [일시정지] / [계속]: `pause()` cancels the videos being converted now (their partial uploads are destroyed, so
 * nothing of them is saved) and keeps the rest of the queue and every count as they are; the state says 'paused'
 * until `resume()` continues from the remaining videos (the cancelled ones go back to the queue), or `stop()` ends the
 * run. The lock is held for the whole time, paused included.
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
  private readonly concurrency: number
  private pending: TodoItem[] = []
  private activeList: ActiveSlot[] = []
  private pauseRequested = false
  private stopRequested = false
  private wake: (() => void) | null = null

  constructor(private readonly deps: LiteBatchDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.progressMs = deps.progressMs ?? 500
    this.maxFailures = deps.maxFailures ?? 10
    this.lock = deps.lock ?? new LiteRunLock()
    this.concurrency = Math.max(1, Math.floor(deps.concurrency ?? LITE_BATCH_CONCURRENCY))
  }

  /** The state as it is now (the last run's result while nothing runs). */
  get current(): LiteBatchState {
    return this.state
  }

  /** True while a run is under way (scanning, converting, pausing, paused or stopping). */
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
      this.running = true
      this.abort = null
      this.pending = []
      this.activeList = []
      this.pauseRequested = false
      this.stopRequested = false
      this.wake = null
      this.state = {
        ...IDLE_LITE_BATCH,
        failures: [],
        phase: 'scanning',
        scope: req.scope,
        quality: req.quality,
        startedAt: this.now()
      }
      this.deps.onState(this.state)
      this.completion = this.orchestrate(req.scope, req.quality)
        .catch((e) => {
          // Nothing inside orchestrate() throws on purpose; if it ever did, the card must not be left saying 'running'.
          if (!this.ended()) {
            this.patch({ phase: 'failed', error: messageOf(e), current: null, currentBytes: 0, active: [], endedAt: this.now() })
          }
        })
        .finally(() => {
          this.running = false
          this.abort = null
          this.wake = null
          this.pending = []
          this.activeList = []
          this.lock.release('copy')
        })
      return this.state
    } catch (e) {
      this.running = false
      this.lock.release('copy')
      throw e
    }
  }

  /**
   * v13.22 [일시정지]: the videos being converted now are cancelled (never saved) and no further one starts. The
   * remaining queue and the counts so far stay; [계속] (`resume`) continues from them.
   */
  pause(): LiteBatchState {
    if (!this.running) return this.state
    const phase = this.state.phase
    if (phase === 'pausing' || phase === 'paused' || phase === 'stopping' || this.ended()) return this.state
    this.pauseRequested = true
    this.patch({ phase: 'pausing' })
    // During the scan there is no copy to cancel: the plan is kept as the queue and the state turns 'paused' then.
    if (phase === 'running') this.abort?.abort()
    return this.state
  }

  /** v13.22 [계속]: continues a paused run from its remaining videos, with every count kept. */
  resume(): LiteBatchState {
    if (!this.running || this.state.phase !== 'paused') return this.state
    this.pauseRequested = false
    this.patch({ phase: 'running' })
    this.wake?.()
    this.wake = null
    return this.state
  }

  /** [중지]: the videos being converted are cancelled and no further one starts. The state stays until the run ends. */
  stop(): LiteBatchState {
    if (!this.running) return this.state
    const phase = this.state.phase
    if (phase === 'paused') {
      this.stopRequested = true
      this.pauseRequested = false
      this.patch({ phase: 'cancelled', current: null, currentBytes: 0, active: [], endedAt: this.now() })
      this.wake?.()
      this.wake = null
      return this.state
    }
    if (phase === 'done' || phase === 'cancelled' || phase === 'failed' || phase === 'stopping') return this.state
    this.stopRequested = true
    this.patch({ phase: 'stopping' })
    this.abort?.abort()
    return this.state
  }

  private ended(): boolean {
    const p = this.state.phase
    return p === 'done' || p === 'cancelled' || p === 'failed'
  }

  private patch(p: Partial<LiteBatchState>): void {
    this.state = { ...this.state, ...p }
    this.deps.onState(this.state)
  }

  /** Publishes the active videos together with `extra`; `current` / `currentBytes` stay the first active video. */
  private publishActive(extra: Partial<LiteBatchState> = {}): void {
    const active = this.activeList.map((a) => ({ path: a.path, bytes: a.bytes }))
    this.patch({ ...extra, active, current: active[0]?.path ?? null, currentBytes: active[0]?.bytes ?? 0 })
  }

  private pauseWait(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.wake = resolve
    })
  }

  private async orchestrate(scope: LiteBatchScope, quality: LiteQuality): Promise<void> {
    let entries: LiteScanEntry[]
    try {
      entries = await this.deps.list(scope)
    } catch (e) {
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, currentBytes: 0, active: [], endedAt: this.now() })
      } else {
        this.patch({ phase: 'failed', error: messageOf(e), endedAt: this.now() })
      }
      return
    }
    if (this.stopRequested) {
      this.patch({ phase: 'cancelled', current: null, currentBytes: 0, active: [], endedAt: this.now() })
      return
    }
    const filter = scope.kind === 'pick' ? { paths: scope.paths, folders: scope.folders } : undefined
    const plan = planLiteBatch(entries, quality, filter)
    this.pending = plan.todo.map((t, order) => ({ ...t, order }))
    this.activeList = []
    // Skipped videos are handled from the start: the bar begins at their share, with the reason of each skip counted.
    const base = {
      total: plan.todo.length + plan.skip.length,
      skipped: plan.skip.length,
      skippedExisting: plan.skippedExisting,
      skippedTooLong: plan.skippedTooLong,
      skippedEmpty: plan.skippedEmpty,
      handled: plan.skip.length
    }
    if (this.pauseRequested && this.pending.length > 0) {
      const wait = this.pauseWait()
      this.patch({ ...base, phase: 'paused', current: null, currentBytes: 0, active: [] })
      await wait
      if (this.stopRequested) return // stop() already put the state to 'cancelled'
    } else {
      this.pauseRequested = false
      this.patch({ ...base, phase: 'running', current: null, currentBytes: 0, active: [] })
    }
    while (this.pending.length > 0) {
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, currentBytes: 0, active: [], endedAt: this.now() })
        return
      }
      const abort = new AbortController()
      this.abort = abort
      await this.runWorkers(quality, abort.signal)
      this.abort = null
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, currentBytes: 0, active: [], endedAt: this.now() })
        return
      }
      if (this.pauseRequested) {
        this.pauseRequested = false
        if (this.pending.length > 0) {
          const wait = this.pauseWait()
          this.patch({ phase: 'paused', current: null, currentBytes: 0, active: [] })
          await wait
          if (this.stopRequested) return // stop() already put the state to 'cancelled'
        }
      }
    }
    this.patch({
      phase: this.stopRequested ? 'cancelled' : 'done',
      current: null,
      currentBytes: 0,
      active: [],
      endedAt: this.now()
    })
  }

  private async runWorkers(quality: LiteQuality, signal: AbortSignal): Promise<void> {
    const n = Math.min(this.concurrency, this.pending.length)
    if (n <= 0) return
    const workers: Promise<void>[] = []
    for (let i = 0; i < n; i++) workers.push(this.worker(quality, signal))
    await Promise.all(workers)
  }

  private async worker(quality: LiteQuality, signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted || this.pauseRequested || this.stopRequested) return
      const item = this.pending.shift()
      if (!item) return
      const slot: ActiveSlot = { path: item.path, bytes: 0, order: item.order }
      this.activeList.push(slot)
      this.publishActive()
      let told = Number.NEGATIVE_INFINITY
      try {
        await this.deps.copy({
          path: item.path,
          quality,
          signal,
          onProgress: (bytes) => {
            const at = this.now()
            const idx = this.activeList.findIndex((a) => a.order === item.order)
            if (idx >= 0) this.activeList[idx] = { ...this.activeList[idx], bytes }
            if (at - told < this.progressMs) return
            told = at
            this.publishActive()
          }
        })
        const idx = this.activeList.findIndex((a) => a.order === item.order)
        if (idx >= 0) this.activeList.splice(idx, 1)
        this.publishActive({ done: this.state.done + 1, handled: this.state.handled + 1 })
      } catch (e) {
        const reason = messageOf(e)
        const idx = this.activeList.findIndex((a) => a.order === item.order)
        if (idx >= 0) this.activeList.splice(idx, 1)
        if (signal.aborted || this.pauseRequested || this.stopRequested || reason === LITE_TEXT.cancelled) {
          // Paused or stopped while converting: not a failure. The video goes back to the queue (in its plan order)
          // unless the run is being stopped.
          if (!this.stopRequested) {
            this.pending.push(item)
            this.pending.sort((a, b) => a.order - b.order)
          }
          this.publishActive()
          return
        }
        const failures: LiteBatchFailure[] = [...this.state.failures, { path: item.path, reason }].slice(-this.maxFailures)
        this.publishActive({
          failed: this.state.failed + 1,
          handled: this.state.handled + 1,
          failures
        })
      }
    }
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
 *
 * v13.22 [일시정지] / [계속] as for the copy batch: `pause()` stops after the copy under way (the copy already sent to the
 * Drive trash is counted) and keeps the rest of the queue and the counts; `resume()` continues; the lock is held while
 * paused.
 */
export class LiteCleanupRunner {
  private state: LiteCleanupState = { ...IDLE_LITE_CLEANUP, failures: [] }
  private abort: AbortController | null = null
  private running = false
  private completion: Promise<void> | null = null
  private readonly now: () => number
  private readonly maxFailures: number
  private readonly lock: LiteRunLock
  private pending: LiteCleanupItem[] = []
  private pauseRequested = false
  private stopRequested = false
  private wake: (() => void) | null = null

  constructor(private readonly deps: LiteCleanupDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.maxFailures = deps.maxFailures ?? 10
    this.lock = deps.lock ?? new LiteRunLock()
  }

  /** The state as it is now (the last run's result while nothing runs). */
  get current(): LiteCleanupState {
    return this.state
  }

  /** True while a run is under way (scanning, removing, pausing, paused or stopping). */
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
      this.running = true
      this.abort = null
      this.pending = []
      this.pauseRequested = false
      this.stopRequested = false
      this.wake = null
      this.state = { ...IDLE_LITE_CLEANUP, failures: [], phase: 'scanning', scope: req.scope, startedAt: this.now() }
      this.deps.onState(this.state)
      this.completion = this.orchestrate(req.scope)
        .catch((e) => {
          // Nothing inside orchestrate() throws on purpose; if it ever did, the card must not be left saying 'running'.
          if (!this.ended()) {
            this.patch({ phase: 'failed', error: messageOf(e), current: null, endedAt: this.now() })
          }
        })
        .finally(() => {
          this.running = false
          this.abort = null
          this.wake = null
          this.pending = []
          this.lock.release('cleanup')
        })
      return this.state
    } catch (e) {
      this.running = false
      this.lock.release('cleanup')
      throw e
    }
  }

  /** v13.22 [일시정지]: no further copy is removed after the one under way; the queue and counts stay. */
  pause(): LiteCleanupState {
    if (!this.running) return this.state
    const phase = this.state.phase
    if (phase === 'pausing' || phase === 'paused' || phase === 'stopping' || this.ended()) return this.state
    this.pauseRequested = true
    this.patch({ phase: 'pausing' })
    if (phase === 'running') this.abort?.abort()
    return this.state
  }

  /** v13.22 [계속]: continues a paused cleanup from its remaining copies. */
  resume(): LiteCleanupState {
    if (!this.running || this.state.phase !== 'paused') return this.state
    this.pauseRequested = false
    this.patch({ phase: 'running' })
    this.wake?.()
    this.wake = null
    return this.state
  }

  /** [중지]: no further copy is removed; the state stays until the run ends. */
  stop(): LiteCleanupState {
    if (!this.running) return this.state
    const phase = this.state.phase
    if (phase === 'paused') {
      this.stopRequested = true
      this.pauseRequested = false
      this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
      this.wake?.()
      this.wake = null
      return this.state
    }
    if (phase === 'done' || phase === 'cancelled' || phase === 'failed' || phase === 'stopping') return this.state
    this.stopRequested = true
    this.patch({ phase: 'stopping' })
    this.abort?.abort()
    return this.state
  }

  private ended(): boolean {
    const p = this.state.phase
    return p === 'done' || p === 'cancelled' || p === 'failed'
  }

  private patch(p: Partial<LiteCleanupState>): void {
    this.state = { ...this.state, ...p }
    this.deps.onState(this.state)
  }

  private pauseWait(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.wake = resolve
    })
  }

  private async orchestrate(scope: LiteBatchScope): Promise<void> {
    let entries: LiteScanEntry[]
    try {
      entries = await this.deps.list(scope)
    } catch (e) {
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
      } else {
        this.patch({ phase: 'failed', error: messageOf(e), endedAt: this.now() })
      }
      return
    }
    if (this.stopRequested) {
      this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
      return
    }
    const plan = planLiteCleanup(entries)
    this.pending = [...plan.todo]
    if (this.pauseRequested && this.pending.length > 0) {
      const wait = this.pauseWait()
      this.patch({ phase: 'paused', total: plan.todo.length, current: null })
      await wait
      if (this.stopRequested) return
    } else {
      this.pauseRequested = false
      this.patch({ phase: 'running', total: plan.todo.length, current: null })
    }
    while (this.pending.length > 0) {
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
        return
      }
      const abort = new AbortController()
      this.abort = abort
      await this.runWorker(abort.signal)
      this.abort = null
      if (this.stopRequested) {
        this.patch({ phase: 'cancelled', current: null, endedAt: this.now() })
        return
      }
      if (this.pauseRequested) {
        this.pauseRequested = false
        if (this.pending.length > 0) {
          const wait = this.pauseWait()
          this.patch({ phase: 'paused', current: null })
          await wait
          if (this.stopRequested) return
        }
      }
    }
    this.patch({ phase: this.stopRequested ? 'cancelled' : 'done', current: null, endedAt: this.now() })
  }

  private async runWorker(signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted || this.pauseRequested || this.stopRequested) return
      const item = this.pending.shift()
      if (!item) return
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
        if (signal.aborted || this.pauseRequested || this.stopRequested || reason === LITE_CLEAN_TEXT.cancelled) {
          if (!this.stopRequested) this.pending.unshift(item)
          this.patch({ current: null })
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
  }
}
