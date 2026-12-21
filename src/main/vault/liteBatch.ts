// v13.20: a batch of lightweight copies over the vault (설정 › 영상 경량 사본).
//
// The scan reads the vault with rclone's `operations/list` (the same listing the name index uses); the conversion of
// each video is the one of the right-click menu (`LiteCopyService.start`), one video at a time: the in-memory read
// through rclone --rc-serve, ffmpeg to stdout, the encrypted stream into rclone's uploadfile. Nothing here writes a
// plaintext file, and the original is checked to be the one listed just as for a single copy.
import {
  IDLE_LITE_BATCH,
  planLiteBatch,
  type LiteBatchFailure,
  type LiteBatchScope,
  type LiteBatchState,
  type LiteQuality,
  type LiteScanEntry
} from '../../shared/liteCopy'
import type { RcCaller } from '../rclone/client'
import { withoutIds } from '../upload/pickerErrors'
import { LITE_TEXT } from './liteCopy'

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

  constructor(private readonly deps: LiteBatchDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.progressMs = deps.progressMs ?? 500
    this.maxFailures = deps.maxFailures ?? 10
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
      })
    return this.state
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
