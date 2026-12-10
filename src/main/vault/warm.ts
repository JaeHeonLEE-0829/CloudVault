// Keeping the drive's listings warm (v13.5 W2-W4): so that "탐색기에서 보기" finds the folder already listed by the mount,
// main asks rclone once to read the folder on display into the mount's directory cache (rc vfs/refresh, not
// recursive), after the user has stayed 1.5 s; and the parent of the one item whose menu offers reveal outside the
// folder view (search results, favourites), at once. The cache then lasts 6 h (W1: RCLONE_DIR_CACHE_TIME in the
// daemon's environment), with Drive's changes polled every minute.
//
// Rules (pure; the clock and the timer are passed in):
// - a folder is read once until the app forgets it (its own vfs/forget for it or a folder above it, a vault:changed
//   for it), the drive disconnects or rclone restarts (everything forgotten), or WARM_KEEP_MS has passed;
// - one read at a time; a newer folder replaces the one waiting (at most one waits); a running one is left to finish;
// - nothing while `allowed()` says no (the drive not connected — safe mode's hold included —, quitting);
// - a failure is logged once per run and the folder may be read again at its next visit; a folder that is not there
//   is simply not marked.
// app.log gets times only, never a folder's name.

export const WARM_DWELL_MS = 1500
/** As long as the mount keeps a listing (W1). */
export const WARM_KEEP_MS = 6 * 60 * 60 * 1000

export type WarmOutcome = 'ok' | 'missing' | 'failed'

export type WarmDeps = {
  /** Reads one folder into the mount's cache ('' = the top). Never throws (failures are 'failed'). */
  refresh: (dir: string) => Promise<WarmOutcome>
  /** Whether reading is allowed now (the drive connected and not held, not quitting). */
  allowed: () => boolean
  log: (line: string) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

const inside = (p: string, dir: string): boolean => dir === '' || p === dir || p.startsWith(`${dir}/`)

export class WarmScheduler {
  /** Folders read into the cache, and when. */
  private readonly marks = new Map<string, number>()
  private dwell: { dir: string; timer: unknown } | null = null
  private running: { dir: string; spoiled: boolean } | null = null
  private waiting: string | null = null
  private failTold = false
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (t: unknown) => void

  constructor(private readonly deps: WarmDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  }

  /** The app's browser listed `dir` (the folder on display): read it once the user has stayed WARM_DWELL_MS. */
  shown(dir: string): void {
    if (this.dwell?.dir === dir) return
    this.cancelDwell()
    const timer = this.setTimer(() => {
      if (this.dwell?.timer !== timer) return
      this.dwell = null
      this.request(dir)
    }, WARM_DWELL_MS)
    this.dwell = { dir, timer }
  }

  /** A menu offering reveal for one item outside the folder view: its folder is read at once (no dwell). */
  intent(dir: string): void {
    this.request(dir)
  }

  /** The app forgot `dir` in the mount (or changed what is in it): it and every folder under it may be read again. */
  forgot(dir: string): void {
    for (const k of [...this.marks.keys()]) if (inside(k, dir)) this.marks.delete(k)
    if (this.running && inside(this.running.dir, dir)) this.running.spoiled = true
  }

  changed(dirs: readonly string[]): void {
    for (const d of dirs) this.forgot(d)
  }

  /** The drive disconnected or rclone restarted: everything is forgotten, nothing waits. */
  reset(): void {
    this.marks.clear()
    this.waiting = null
    this.cancelDwell()
    if (this.running) this.running.spoiled = true
  }

  /** For the tests: what is marked, waiting and running. */
  get state(): { marked: string[]; waiting: string | null; running: string | null; dwell: string | null } {
    return { marked: [...this.marks.keys()].sort(), waiting: this.waiting, running: this.running?.dir ?? null, dwell: this.dwell?.dir ?? null }
  }

  private cancelDwell(): void {
    if (this.dwell) this.clearTimer(this.dwell.timer)
    this.dwell = null
  }

  private fresh(dir: string): boolean {
    const at = this.marks.get(dir)
    if (at === undefined) return false
    if (this.now() - at < WARM_KEEP_MS) return true
    this.marks.delete(dir)
    return false
  }

  private allowed(): boolean {
    try {
      return this.deps.allowed()
    } catch {
      return false
    }
  }

  private request(dir: string): void {
    if (!this.allowed() || this.fresh(dir) || this.running?.dir === dir) return
    this.waiting = dir
    this.pump()
  }

  private pump(): void {
    if (this.running !== null || this.waiting === null) return
    const dir = this.waiting
    this.waiting = null
    if (!this.allowed() || this.fresh(dir)) return this.pump()
    const run = { dir, spoiled: false }
    this.running = run
    const started = this.now()
    let read: Promise<WarmOutcome>
    try {
      read = this.deps.refresh(dir)
    } catch {
      read = Promise.resolve('failed')
    }
    void read
      .catch((): WarmOutcome => 'failed')
      .then((outcome) => {
        if (this.running === run) this.running = null
        const ms = this.now() - started
        if (outcome === 'ok') {
          // Forgotten (or everything reset) while it was read: the mount may not hold it.
          if (!run.spoiled) this.marks.set(dir, started)
          this.log(`드라이브 목록 미리 읽기 (${ms}ms)`)
        } else if (outcome === 'failed' && !this.failTold) {
          this.failTold = true
          this.log(`드라이브 목록 미리 읽기 실패 (${ms}ms)`)
        }
        this.pump()
      })
  }

  private log(line: string): void {
    try {
      this.deps.log(line)
    } catch {
      /* logging never stops it */
    }
  }
}

/**
 * What rc `vfs/refresh` answered for one folder (checked on a scratch mount, rclone 1.76): `{ result: { <dir>: 'OK' } }`,
 * or `'file does not exist'` for a folder that is not there; the top of the vault is asked without `dir` (with
 * `dir: ''` rclone answers 'file does not exist').
 */
export function refreshOutcome(answer: unknown): WarmOutcome {
  const result = (answer as { result?: unknown } | null)?.result
  if (!result || typeof result !== 'object') return 'failed'
  const values = Object.values(result as Record<string, unknown>)
  if (values.length === 0) return 'failed'
  if (values.every((v) => v === 'OK')) return 'ok'
  if (values.some((v) => typeof v === 'string' && /does not exist|not found/i.test(v))) return 'missing'
  return 'failed'
}

/** The parameters of rc `vfs/refresh` for one folder of the vault mounted from `fs` ('gcrypt:'). */
export function refreshParams(fs: string, dir: string): Record<string, string> {
  return dir === '' ? { fs } : { fs, dir }
}
