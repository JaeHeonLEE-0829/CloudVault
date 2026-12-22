// Watches the mounted vault drive (X:). Turns rclone's own upload queue of the drive's VFS into the state the
// screens show, decides when to notify, and keeps in xdrive.json what has to outlive the app.
import { EventEmitter } from 'node:events'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { RcCaller } from '../rclone/client'
import type { XDriveFile, XDriveInterrupted, XDrivePhase, XDriveRecent, XDriveState } from '../../shared/types'

/** One entry of `vfs/queue`. `expiry`: seconds until the upload starts (negative once it has started). */
export type QueueItem = { name: string; id: number; size: number; expiry: number; tries: number; delay: number; uploading: boolean }
/** One entry of `core/stats` `transferring`. */
export type StatsEntry = { name: string; bytes?: number; size?: number; percentage?: number; speed?: number; eta?: number | null; group?: string; dstFs?: string; srcFs?: string }
/** One entry of `core/transferred`. */
export type DoneEntry = { name: string; size?: number; error?: string; completed_at?: string; group?: string; dstFs?: string; srcFs?: string }

export type XDriveNotice =
  | { kind: 'all-uploaded'; count: number }
  | { kind: 'failing'; names: string[]; tries: number }
  | { kind: 'out-of-space' }
  | { kind: 'interrupted'; count: number }

export const MAX_FILES = 100
export const MAX_RECENT = 100
export const FAILING_TRIES = 3
export const MAX_COPYING = 20
/** Looks in a row that rclone did not answer before the drive counts as gone. */
const MAX_FAILURES = 3

export function phaseOf(q: QueueItem): XDrivePhase {
  if (q.uploading) return 'uploading'
  return q.tries >= 1 ? 'retrying' : 'waiting'
}

/** The drive's own uploads: rclone's VFS sends from its cache folder `<cache>/vfs/<remote>` to `<remote>:`. */
export function isVaultUpload(e: { group?: string; dstFs?: string; srcFs?: string }, vaultRemote: string): boolean {
  const src = (e.srcFs ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  return e.group === 'global_stats' && e.dstFs === `${vaultRemote}:` && src.endsWith(`/vfs/${vaultRemote}`)
}

/** Uploading files first, then the order they start in; at most MAX_FILES. The counts are over the whole queue. */
export function toFiles(
  queue: QueueItem[],
  transferring: StatsEntry[],
  vaultRemote: string
): { files: XDriveFile[]; more: number; waiting: number; uploading: number } {
  const progress = new Map<string, StatsEntry>()
  for (const t of transferring) if (isVaultUpload(t, vaultRemote)) progress.set(t.name, t)
  const sorted = [...queue].sort((a, b) => Number(b.uploading) - Number(a.uploading) || a.expiry - b.expiry)
  const files = sorted.slice(0, MAX_FILES).map((q) => toFile(q, q.uploading ? progress.get(q.name) : undefined))
  const uploading = queue.filter((q) => q.uploading).length
  return { files, more: queue.length - files.length, waiting: queue.length - uploading, uploading }
}

function toFile(q: QueueItem, p: StatsEntry | undefined): XDriveFile {
  const f: XDriveFile = { id: q.id, path: q.name, size: q.size, phase: phaseOf(q), tries: q.tries }
  if (q.expiry > 0) f.startsInSec = Math.ceil(q.expiry)
  if (p) {
    if (typeof p.percentage === 'number') f.percent = Math.min(100, Math.max(0, p.percentage))
    if (typeof p.speed === 'number') f.speed = p.speed
    f.etaSec = p.eta ?? null
  }
  return f
}

/**
 * A clean record of the drive sending `name` that finished after the file was first seen. An older record of the
 * same name belongs to an earlier upload and proves nothing about this one.
 */
export function uploadedSince(name: string, firstSeenMs: number, done: DoneEntry[], vaultRemote: string): boolean {
  return done.some(
    (d) => d.name === name && isVaultUpload(d, vaultRemote) && !d.error && Date.parse(d.completed_at ?? '') >= firstSeenMs
  )
}

export type XDriveDeps = {
  rc: () => RcCaller
  vaultRemote: string
  mountPoint: () => string
  /** xdrive.json: { pending: number; at: number; interrupted: XDriveInterrupted[] } */
  statePath: string
  /** Between looks while there is work (default 2000). */
  pollMs?: number
  /** Between looks while there is none (default 5000). */
  idlePollMs?: number
  /** How long the queue stays empty before 'all-uploaded' (default 8000). */
  quietMs?: number
  notify?: (n: XDriveNotice) => void
  now?: () => number
  /** The files being written into the drive right now (index.ts passes Task 2's scan). Asked only while mounted. */
  copying?: () => { rel: string; size: number }[]
  /** Ask `copying` at most this often (default 2000). */
  copyingMs?: number
  /** True while the chosen cache place could not be used: files left there are not in this queue, so an empty one proves nothing. */
  cacheElsewhere?: () => boolean
  /** A line for app.log. What is logged here carries no file name (only an error code). */
  log?: (line: string) => void
}

/** The part of xdrive.json about the queue: how many files were waiting or uploading, and since when. */
type Pending = { pending: number; at: number }
type SavedState = Pending & { interrupted: XDriveInterrupted[] }

/** A queue id seen in the drive's current VFS. */
type Seen = { name: string; size: number; firstSeen: number; failingTold: boolean }

/** What one look at rclone found while the drive is mounted. */
type View = { queue: QueueItem[]; cache: Record<string, unknown>; transferring: StatsEntry[] }

const isInterrupted = (v: any): v is XDriveInterrupted =>
  !!v && typeof v.path === 'string' && typeof v.size === 'number' && typeof v.at === 'number'

/** The saved state; an empty one when the file is missing or does not read as one. */
function loadSaved(file: string): SavedState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && typeof raw === 'object') {
      return {
        pending: typeof raw.pending === 'number' && raw.pending > 0 ? raw.pending : 0,
        at: typeof raw.at === 'number' ? raw.at : 0,
        interrupted: Array.isArray(raw.interrupted) ? raw.interrupted.filter(isInterrupted) : []
      }
    }
  } catch {
    /* missing or damaged: nothing was left */
  }
  return { pending: 0, at: 0, interrupted: [] }
}

/** Atomic save, as transfers.json: write `<path>.tmp`, flush it to disk, then swap it in. */
function writeSaved(file: string, s: SavedState): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, JSON.stringify(s, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export class XDriveWatcher extends EventEmitter {
  state: XDriveState
  /** What xdrive.json holds about the queue. It changes only while the drive is mounted (or at stop()). */
  private saved: Pending
  private interrupted: XDriveInterrupted[]
  /** Queue ids of the current VFS, until they have left the queue and been judged. */
  private seen = new Map<number, Seen>()
  private queue: QueueItem[] = []
  private failures = 0
  /** When a look first found the queue empty and nothing being copied; null while either holds files. */
  private quietSince: number | null = null
  /** Files judged 'uploaded' since the last 'all-uploaded' notice. */
  private uploadedCount = 0
  private copyingAskedAt = -Infinity
  /** Every file being copied in as `copying` last answered (the state shows at most MAX_COPYING of them). */
  private copyingAll: string[] = []
  /** The interrupted list in memory is newer than the file: its save failed and is tried again at each look. */
  private interruptedUnsaved = false
  private looking?: Promise<void>
  private running = false
  /** Tells a loop started before stop() from one started after a later start(). */
  private round = 0
  private timer?: ReturnType<typeof setTimeout>
  private now: () => number

  constructor(private deps: XDriveDeps) {
    super()
    this.now = deps.now ?? Date.now
    const saved = loadSaved(deps.statePath)
    this.saved = { pending: saved.pending, at: saved.at }
    this.interrupted = saved.interrupted
    this.state = this.unmountedState([])
  }

  /** Looks again and again: every pollMs while there is work, every idlePollMs while there is none. */
  start(): void {
    if (this.running) return
    this.running = true
    const round = ++this.round
    const tick = (): void => {
      void this.poll().then(() => {
        if (!this.running || round !== this.round) return
        this.timer = setTimeout(tick, this.active() ? (this.deps.pollMs ?? 2000) : (this.deps.idlePollMs ?? 5000))
      })
    }
    tick()
  }

  stop(): void {
    this.running = false
    this.round++
    clearTimeout(this.timer)
    this.timer = undefined
    // The count is written on quit too, so that the next start knows how many files were left (spec 5.1).
    if (this.state.mounted && this.pending() !== this.saved.pending) this.savePending(this.pending())
  }

  /** One look at rclone. Never rejects; calls that overlap share one look. */
  poll(): Promise<void> {
    this.looking ??= this.look()
      .catch(() => undefined)
      .finally(() => {
        this.looking = undefined
      })
    return this.looking
  }

  /** Files waiting or uploading right now. */
  pending(): number {
    return this.state.waiting + this.state.uploading
  }

  /** Files being copied into the drive, waiting or uploading right now. */
  active(): boolean {
    return this.pending() > 0 || this.state.copying.length + this.state.copyingMore > 0
  }

  /** Every path in the queue right now (not capped). */
  queuedPaths(): string[] {
    return this.queue.map((q) => q.name)
  }

  /**
   * Every path Explorer was still copying into the drive at the watcher's last look (not capped, unlike the state's
   * list); empty while the drive is not connected. No fresh look is taken for it.
   */
  copyingPaths(): string[] {
    return [...this.copyingAll]
  }

  /** How many files xdrive.json says were left waiting to be uploaded; 0 when none. */
  leftover(): number {
    return this.saved.pending > 0 ? this.saved.pending : 0
  }

  addInterrupted(files: XDriveInterrupted[]): void {
    if (!files.length) return
    this.interrupted = [...this.interrupted, ...files]
    this.saveQuietly()
    this.set({ ...this.state, interrupted: this.interrupted })
    this.tell({ kind: 'interrupted', count: files.length })
  }

  clearInterrupted(): void {
    this.interrupted = []
    this.saveQuietly()
    this.set({ ...this.state, interrupted: this.interrupted })
  }

  private async look(): Promise<void> {
    // A list of interrupted copies that could not be written is written now, whatever this look finds.
    if (this.interruptedUnsaved) this.saveQuietly()
    const rc = this.deps.rc()
    const fs = `${this.deps.vaultRemote}:`
    let view: View
    try {
      const list = await rc<{ vfses?: string[] }>('vfs/list')
      if (!(list.vfses ?? []).includes(fs)) {
        this.failures = 0
        this.leaveDrive()
        return
      }
      const queue = (await rc<{ queue?: QueueItem[] }>('vfs/queue', { fs })).queue ?? []
      const stats = await rc<{ diskCache?: Record<string, unknown> }>('vfs/stats', { fs })
      const transferring = queue.some((q) => q.uploading)
        ? ((await rc<{ transferring?: StatsEntry[] }>('core/stats', { group: 'global_stats' })).transferring ?? [])
        : []
      view = { queue, cache: stats.diskCache ?? {}, transferring }
    } catch {
      // rclone is away (restarting, busy): the state stays. When it stays away, the drive is gone with it.
      if (++this.failures >= MAX_FAILURES) this.leaveDrive()
      return
    }
    this.failures = 0
    await this.update(rc, view)
  }

  private async update(rc: RcCaller, view: View): Promise<void> {
    const { queue } = view
    const now = this.now()
    const notices: XDriveNotice[] = []

    // Files that left the queue. One that is queued again under another id (rclone started again) has not left.
    const ids = new Set(queue.map((q) => q.id))
    const names = new Set(queue.map((q) => q.name))
    const gone: [number, Seen][] = []
    for (const [id, s] of this.seen) {
      if (ids.has(id)) continue
      if (names.has(s.name)) this.seen.delete(id)
      else gone.push([id, s])
    }
    const judged = await this.judge(rc, gone, now)

    const failing: string[] = []
    for (const q of queue) {
      let s = this.seen.get(q.id)
      if (!s) {
        s = { name: q.name, size: q.size, firstSeen: now, failingTold: false }
        this.seen.set(q.id, s)
      } else {
        s.name = q.name
        s.size = q.size
      }
      // rclone counts started tries: while the third one runs, it has not failed three times yet.
      if (q.tries >= FAILING_TRIES && !q.uploading && !s.failingTold) {
        s.failingTold = true
        failing.push(q.name)
      }
    }

    let { copying, copyingMore } = this.state
    if (this.deps.copying && now - this.copyingAskedAt >= (this.deps.copyingMs ?? 2000)) {
      this.copyingAskedAt = now
      try {
        const all = this.deps.copying()
        copying = all.slice(0, MAX_COPYING).map((c) => ({ path: c.rel, size: c.size }))
        copyingMore = all.length - copying.length
        this.copyingAll = all.map((c) => c.rel)
      } catch {
        /* the last answer stays */
      }
    }

    const { files, more, waiting, uploading } = toFiles(queue, view.transferring, this.deps.vaultRemote)
    const outOfSpace = view.cache.outOfSpace === true

    this.uploadedCount += judged.filter((r) => r.result === 'uploaded').length
    // Quiet = nothing queued and nothing still being copied in (a big file can be mid-copy after small ones are up).
    if (queue.length || copying.length + copyingMore > 0) this.quietSince = null
    else this.quietSince ??= now
    if (this.quietSince !== null && now - this.quietSince >= (this.deps.quietMs ?? 8000) && this.uploadedCount > 0) {
      notices.push({ kind: 'all-uploaded', count: this.uploadedCount })
      this.uploadedCount = 0
    }
    if (failing.length) notices.push({ kind: 'failing', names: failing, tries: FAILING_TRIES })
    if (outOfSpace && !this.state.outOfSpace) notices.push({ kind: 'out-of-space' })

    // Only 0 <-> positive is written while running; an empty queue on a mounted drive clears what was left.
    const pending = waiting + uploading
    if ((pending > 0) !== (this.saved.pending > 0)) this.savePending(pending)

    this.queue = queue
    this.set({
      mounted: true,
      mountPoint: this.deps.mountPoint(),
      waiting,
      uploading,
      errored: num(view.cache.erroredFiles),
      files,
      more,
      recent: [...judged, ...this.state.recent].slice(0, MAX_RECENT),
      cacheBytes: num(view.cache.bytesUsed),
      outOfSpace,
      interrupted: this.interrupted,
      copying,
      copyingMore
    })
    for (const n of notices) this.tell(n)
  }

  /** A notice that can not be shown must not stop the other notices, the look, or the caller. */
  private tell(n: XDriveNotice): void {
    try {
      this.deps.notify?.(n)
    } catch {
      /* the state already shows what the notice would have said */
    }
  }

  /**
   * Whether each file that left the queue reached the vault: a fresh clean record says so; without one, the vault
   * is asked whether it holds the path at the same size. A file that can not be judged now (rclone did not answer)
   * stays seen and is judged at a later look.
   */
  private async judge(rc: RcCaller, gone: [number, Seen][], now: number): Promise<XDriveRecent[]> {
    if (!gone.length) return []
    let done: DoneEntry[]
    try {
      done = (await rc<{ transferred?: DoneEntry[] }>('core/transferred', { group: 'global_stats' })).transferred ?? []
    } catch {
      return []
    }
    const out: XDriveRecent[] = []
    for (const [id, s] of gone) {
      let uploaded = uploadedSince(s.name, s.firstSeen, done, this.deps.vaultRemote)
      if (!uploaded) {
        try {
          const r = await rc<{ item?: { Size?: number } | null }>('operations/stat', {
            fs: `${this.deps.vaultRemote}:`,
            remote: s.name
          })
          uploaded = r.item != null && r.item.Size === s.size
        } catch {
          continue
        }
      }
      this.seen.delete(id)
      out.push({ path: s.name, size: s.size, at: now, result: uploaded ? 'uploaded' : 'removed' })
    }
    return out
  }

  /**
   * The drive is not mounted (or rclone stays away): nothing queued is visible, and its ids end with its VFS. The
   * last count seen while mounted is what stays behind in the cache, so it is written now; and the 'all-uploaded'
   * owed for this connection is dropped, so that it does not fire after the next mount.
   */
  private leaveDrive(): void {
    if (this.state.mounted && this.pending() !== this.saved.pending) this.savePending(this.pending())
    this.seen.clear()
    this.queue = []
    this.quietSince = null
    this.uploadedCount = 0
    this.copyingAskedAt = -Infinity
    this.copyingAll = []
    this.set(this.unmountedState(this.state.recent))
  }

  private unmountedState(recent: XDriveRecent[]): XDriveState {
    const s: XDriveState = {
      mounted: false,
      mountPoint: this.deps.mountPoint(),
      waiting: 0,
      uploading: 0,
      errored: 0,
      files: [],
      more: 0,
      recent,
      cacheBytes: 0,
      outOfSpace: false,
      interrupted: this.interrupted,
      copying: [],
      copyingMore: 0
    }
    if (this.saved.pending > 0) s.leftover = this.saved.pending
    return s
  }

  /** A count that could not be written is tried again at the next look (the comparison still differs). */
  private savePending(pending: number): void {
    // The files left in the chosen cache place can not be seen from here: their count is never lowered meanwhile.
    if (this.deps.cacheElsewhere?.() === true && pending <= this.saved.pending) return
    const next = { pending, at: this.now() }
    try {
      writeSaved(this.deps.statePath, { ...next, interrupted: this.interrupted })
      this.saved = next
      this.interruptedUnsaved = false
    } catch {
      /* tried again later */
    }
  }

  /**
   * The interrupted list lives in memory either way. A save that fails is written down in app.log once (the error's
   * code only: its text names the file) and tried again at every look until it goes through.
   */
  private saveQuietly(): void {
    try {
      writeSaved(this.deps.statePath, { ...this.saved, interrupted: this.interrupted })
      this.interruptedUnsaved = false
    } catch (e) {
      if (!this.interruptedUnsaved) {
        const code = (e as { code?: unknown } | null)?.code
        try {
          this.deps.log?.(`끊긴 복사 목록을 저장하지 못함 (다음 살핌 때 다시 저장): ${typeof code === 'string' ? code : '알 수 없는 오류'}`)
        } catch {
          /* the log is not there: the save is tried again all the same */
        }
      }
      this.interruptedUnsaved = true
    }
  }

  private set(next: XDriveState): void {
    if (JSON.stringify(next) === JSON.stringify(this.state)) return
    this.state = next
    this.emit('update', next)
  }
}
