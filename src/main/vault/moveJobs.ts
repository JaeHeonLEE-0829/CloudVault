// v13.6 T1: the moves and merges inside the vault as jobs of the transfer tab (and the transfer window). In memory only:
// never in transfers.json, never part of TransferState. index.ts begins one in moveNow for every move (vault:move and
// safety:resumeMove), feeds it from onProgress, asks it whether to stop (move.ts `stop`) and ends it in moveNow's
// finally (or drops it there: a move that threw before anything went). Every change goes to the listener ('vault:jobs'):
// at most TELL_MS apart while a job runs, at once when one begins, is asked to stop, ends or is dropped, or the list is
// cleared. The newest FINISHED_KEPT finished jobs are kept.
import type { MoveChoice, MoveReport, VaultJob } from '../../shared/types'
import { withoutIds } from '../upload/pickerErrors'
import { FOCUS_MAX, landedPath } from '../../shared/landed'

/** Finished jobs kept (newest first); older ones are dropped, so the list never grows without bound. */
export const FINISHED_KEPT = 30
/** While a job runs its progress is told at most this often (four times a second). */
export const TELL_MS = 250
/** A running job's rate is over about this many of the last milliseconds. */
export const RATE_WINDOW_MS = 10_000

export type JobStart = {
  /** undefined: a plain move. */
  choice?: MoveChoice
  /** The first picked item's name, and how many were picked. */
  name: string
  count: number
  target: string
  resumed?: boolean
}

/** How a job ended: the move's report, or what it threw (a refusal before anything went, or a failure to start). */
export type JobEnd = { report: MoveReport } | { error: unknown }

type Run = { job: VaultJob; stop: boolean; samples: { at: number; moved: number }[] }

const live = (j: VaultJob): boolean => j.status === 'running' || j.status === 'stopping'
const messageOf = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e)
/** Rates are told to a tenth. */
const tenth = (x: number): number => Math.round(x * 10) / 10

/** Items a second between the first and the last sample; none until two items went or while no time has passed. */
function rateOf(samples: readonly { at: number; moved: number }[], moved: number): number | undefined {
  if (moved < 2 || samples.length < 2) return undefined
  const first = samples[0]
  const last = samples[samples.length - 1]
  const seconds = (last.at - first.at) / 1000
  if (seconds <= 0) return undefined
  return tenth((last.moved - first.moved) / seconds)
}

/**
 * M4: the time and rate of a move for app.log, `(12초, 초당 3.4개)`: `items` that went (a merge's children included)
 * in `ms` milliseconds. Under ten seconds the time has one decimal.
 */
export function moveTimeText(items: number, ms: number): string {
  const seconds = Math.max(0, ms) / 1000
  const time = seconds < 10 ? (Math.round(seconds * 10) / 10).toFixed(1) : String(Math.round(seconds))
  const rate = Math.max(0, items) / Math.max(seconds, 0.001)
  return `(${time}초, 초당 ${rate.toFixed(1)}개)`
}

/**
 * v13.11: where the picked items that went (`went`, the asked paths) are now: the new path a move change told for it (a
 * kept-both name included), else (a folder merged into one of its name) the folder its children went into, as spelled there. At most FOCUS_MAX.
 */
export function arrivedOf(went: readonly string[], changes: readonly { kind: string; from?: string; to?: string }[], target: string): string[] {
  const to = new Map<string, string>()
  for (const c of changes) if (c.kind === 'move' && typeof c.from === 'string' && typeof c.to === 'string') to.set(c.from, c.to)
  const root = target === '' ? '' : `${target}/`
  return went.slice(0, FOCUS_MAX).map((p) => {
    const direct = to.get(p)
    if (direct !== undefined) return direct
    // Review note N1: a merged folder by the spelling its children went into (the folder that was there already).
    for (const [from, dest] of to) {
      if (from.startsWith(`${p}/`) && dest.startsWith(root)) return landedPath(target, dest.slice(root.length).split('/')[0])
    }
    return landedPath(target, p.slice(p.lastIndexOf('/') + 1))
  })
}

export class MoveJobs {
  /** By id, in the order they began. */
  private readonly runs = new Map<string, Run>()
  private seq = 0
  private toldAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number

  constructor(private readonly o: { tell?: (jobs: VaultJob[]) => void; now?: () => number } = {}) {
    this.now = o.now ?? Date.now
  }

  /** Running and stopping jobs first (oldest first), then the finished ones (newest first). Copies. */
  list(): VaultJob[] {
    const all = [...this.runs.values()].map((r) => r.job)
    const running = all.filter(live).sort((a, b) => a.startedAt - b.startedAt)
    const finished = all.filter((j) => !live(j)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    return [...running, ...finished].map((j) => ({ ...j }))
  }

  /** A move begins: a running job; its id. Told at once. */
  begin(s: JobStart): string {
    const id = `move-${++this.seq}`
    const at = this.now()
    const job: VaultJob = {
      id,
      kind: s.choice ?? 'move',
      name: s.name,
      count: Math.max(0, Math.floor(s.count)),
      target: s.target,
      status: 'running',
      done: 0,
      moved: 0,
      startedAt: at,
      ...(s.resumed === true ? { resumed: true as const } : {})
    }
    this.runs.set(id, { job, stop: false, samples: [{ at, moved: 0 }] })
    this.tellNow()
    return id
  }

  /**
   * After an item went: `done` picked items, `moved` items in all, `total` the picked items of this run (review S-2: a
   * resume runs only on what is still in its folder, fewer than it was begun with). Told at most TELL_MS apart.
   */
  progress(id: string, done: number, moved: number, total?: number): void {
    const run = this.runs.get(id)
    if (!run || !live(run.job)) return
    const j = run.job
    if (typeof total === 'number' && Number.isFinite(total) && total >= 0) j.count = Math.floor(total)
    j.done = Math.max(j.done, Math.min(Math.floor(done), j.count))
    j.moved = Math.max(j.moved, Math.floor(moved))
    const at = this.now()
    run.samples.push({ at, moved: j.moved })
    // The oldest sample kept is the newest one at or before the window's start, so the rate spans about the window.
    while (run.samples.length > 2 && run.samples[1].at <= at - RATE_WINDOW_MS) run.samples.shift()
    const rate = rateOf(run.samples, j.moved)
    if (rate === undefined) delete j.rate
    else j.rate = rate
    this.tellSoon()
  }

  /**
   * The move ended (moveNow's finally): 'stopped' when its report says so, 'failed' with where and why when it failed
   * or threw, else 'done'. The rate becomes the whole job's; `count` becomes the report's `total` (review S-2). A report
   * of nothing to do (`total` 0: a resume whose items had all gone already) leaves the list as discard does. A second
   * end, or one of an unknown id, changes nothing.
   */
  end(id: string, how: JobEnd, arrived?: readonly string[]): void {
    const run = this.runs.get(id)
    if (!run || !live(run.job)) return
    if ('report' in how && how.report.total <= 0 && how.report.moved <= 0) {
      this.discard(id)
      return
    }
    const j = run.job
    j.endedAt = this.now()
    delete j.failedName
    delete j.error
    delete j.kept
    delete j.arrived
    // v13.11: the transfer row's 앱에서 열기 selects these.
    if (arrived !== undefined && arrived.length > 0) j.arrived = arrived.slice(0, FOCUS_MAX)
    if ('report' in how) {
      const r = how.report
      j.count = Math.max(0, Math.floor(r.total))
      j.done = Math.max(0, r.moved)
      j.moved = Math.max(0, r.done?.items ?? r.moved)
      if (r.failed) {
        j.status = 'failed'
        j.failedName = r.failed.name
        j.error = withoutIds(r.failed.error)
      } else if (r.stopped) {
        j.status = 'stopped'
      } else {
        j.status = 'done'
      }
      const kept = r.done?.kept.length ?? 0
      if (kept > 0) j.kept = kept
    } else {
      j.status = 'failed'
      j.error = withoutIds(messageOf(how.error))
    }
    const seconds = (j.endedAt - j.startedAt) / 1000
    if (j.moved >= 2 && seconds > 0) j.rate = tenth(j.moved / seconds)
    else delete j.rate
    run.samples = []
    this.trim()
    this.tellNow()
  }

  /**
   * Follow-up 1: a move that threw before anything went (it could not start, or the checks or the dry walk refused it;
   * the vault screen shows why) leaves the list at once instead of ending as 'failed'. Only a running or stopping job;
   * false (nothing changes, nothing told) for an unknown or finished id.
   */
  discard(id: string): boolean {
    const run = this.runs.get(id)
    if (!run || !live(run.job)) return false
    this.runs.delete(id)
    this.tellNow()
    return true
  }

  /** [멈추기]: a running job becomes 'stopping' until it ends. False (nothing changes) for an unknown or finished id. */
  requestStop(id: string): boolean {
    const run = this.runs.get(id)
    if (!run || run.job.status !== 'running') return false
    run.stop = true
    run.job.status = 'stopping'
    this.tellNow()
    return true
  }

  /** Whether the job was asked to stop (move.ts asks before each item starts). */
  stopAsked(id: string): boolean {
    return this.runs.get(id)?.stop === true
  }

  /** Drops every finished job; running ones stay. Told at once. */
  clearFinished(): void {
    for (const [id, run] of this.runs) if (!live(run.job)) this.runs.delete(id)
    this.tellNow()
  }

  /** Keeps the newest FINISHED_KEPT finished jobs. */
  private trim(): void {
    const finished = [...this.runs.values()].filter((r) => !live(r.job)).sort((a, b) => (b.job.endedAt ?? 0) - (a.job.endedAt ?? 0))
    for (const r of finished.slice(FINISHED_KEPT)) this.runs.delete(r.job.id)
  }

  private tellNow(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.toldAt = this.now()
    try {
      this.o.tell?.(this.list())
    } catch {
      /* a window going away; the next change reaches the next one */
    }
  }

  private tellSoon(): void {
    if (this.timer !== null) return
    const wait = TELL_MS - (this.now() - this.toldAt)
    if (wait <= 0) return this.tellNow()
    this.timer = setTimeout(() => {
      this.timer = null
      this.tellNow()
    }, wait)
  }
}
