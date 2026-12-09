// Thumbnail scheduling for the vault screen (pure: no Electron). Which requests go to the hidden worker windows and in
// what order: the hover (large) one first, then the small ones of the rows in view, at most THUMB_CONCURRENCY at a time
// (one per worker slot), each given up on after THUMB_GIVE_UP_MS. Made thumbnails are kept in a size-split LRU, and
// (v12.2) in a store on the disk that is asked after the LRU and before Windows: a thumbnail found there is shown
// without the file being read through X: at all.
import { ICON_SIZE_PX, PREVIEW_BUCKETS } from '../../shared/uiPrefs'
import { THUMB_LARGE_CSS, THUMB_SMALL_CSS, thumbKind } from '../../shared/vaultNames'
import type { ThumbItem, ThumbOutcome, ThumbResult } from '../../shared/types'
import type { ThumbStoreKey } from './thumbStore'

/** Making one waits mostly for Google Drive, not for this PC: four at a time (two until v12.1). thumbWorkers.ts has a window for each. */
export const THUMB_CONCURRENCY = 4
export const THUMB_GIVE_UP_MS = 15_000
export const THUMB_CACHE = { small: 4000, large: 100, tile: 600 } as const
/** The large ones are PNG data URLs of up to 1024 px: their memory is bounded by size as well as by count (about 64 MB). */
export const THUMB_LARGE_MAX_BYTES = 64 * 1024 * 1024
/** How many given-up job keys are remembered (the oldest drops out first). */
export const THUMB_GIVE_UP_MEMORY = 2000

/** The css sizes a tile (large-icon view) and a hover preview may be asked for. */
export const TILE_CSS: readonly number[] = Object.values(ICON_SIZE_PX)
export const PREVIEW_CSS: readonly number[] = PREVIEW_BUCKETS
export const tileCssOk = (v: unknown): v is number => typeof v === 'number' && TILE_CSS.includes(v)
export const previewCssOk = (v: unknown): v is number => typeof v === 'number' && PREVIEW_CSS.includes(v)

export type ThumbSize = 'small' | 'large' | 'tile'

/** Windows is never asked for more: larger thumbnails are not sure to exist, and a refusal would be remembered as "none". */
export const THUMB_MAX_PX = 1024

/**
 * css × scale, scale clamped to 1…4 (not finite → 1), rounded, at most THUMB_MAX_PX (a big preview on a scaled display
 * is then shown a little soft rather than not at all). css is 32 (small) / 256 (large) unless given (a tile, or a bigger preview).
 */
export function thumbPx(size: ThumbSize, scale: number, css?: number): number {
  const s = Number.isFinite(scale) ? Math.min(4, Math.max(1, scale)) : 1
  return Math.min(THUMB_MAX_PX, Math.round((css ?? (size === 'large' ? THUMB_LARGE_CSS : THUMB_SMALL_CSS)) * s))
}

export type ThumbMaker = {
  /** Windows' thumbnail of `xPath` at `px` on worker `slot` (0 … THUMB_CONCURRENCY - 1): a PNG data URL, or null when it has none. Rejects when the worker died. */
  make(slot: number, xPath: string, px: number): Promise<string | null>
  /** `slot` was given up on: its worker is replaced; a late answer from it is never used. */
  reset(slot: number): void
}

/**
 * The thumbnails kept on this PC (thumbStore.ts). `get` gives the stored data URL or null; a failure of either call
 * counts as "not stored" and is never the thumbnail's.
 */
export type ThumbDisk = {
  get(key: ThumbStoreKey): Promise<string | null>
  put(key: ThumbStoreKey, url: string): unknown
}

export type ThumbDeps = {
  maker: ThumbMaker
  xPath: (vaultPath: string) => string | null
  /** X: is this app's mount right now. */
  usable: () => boolean
  /** A small one made for the folder on display (not those want() answered itself). */
  onMade: (r: ThumbResult) => void
  giveUpMs?: number
  cache?: { small: number; large: number; tile?: number; largeBytes?: number }
  /** Without it nothing is kept on the disk (thumbnails are made as before). */
  disk?: ThumbDisk
  /** How many are made at a time (default THUMB_CONCURRENCY); the maker has a worker for each. */
  concurrency?: number
}

type Request = {
  key: string
  size: ThumbSize
  folder: string
  item: ThumbItem
  xPath: string
  px: number
  /** The css size asked for (px before the scale). */
  css: number
  /** Only a large request has waiters: the hover calls waiting for its answer. */
  waiters: Array<(url: string | null) => void>
}

type Running = Request & { timer: ReturnType<typeof setTimeout>; over: boolean; generation: number; startedAt: number }

class Lru {
  private readonly map = new Map<string, string | null>()
  private bytes = 0
  /** `maxBytes`: the values' lengths together stay within it too (the newest is always kept). */
  constructor(
    private readonly capacity: number,
    private readonly maxBytes: number = Infinity
  ) {}
  has(key: string): boolean {
    return this.map.has(key)
  }
  get(key: string): string | null | undefined {
    if (!this.map.has(key)) return undefined
    const v = this.map.get(key) as string | null
    this.map.delete(key)
    this.map.set(key, v)
    return v
  }
  set(key: string, value: string | null): void {
    this.drop(key)
    this.map.set(key, value)
    this.bytes += value?.length ?? 0
    while (this.map.size > this.capacity || (this.bytes > this.maxBytes && this.map.size > 1)) {
      this.drop(this.map.keys().next().value as string)
    }
  }
  private drop(key: string): void {
    if (!this.map.has(key)) return
    this.bytes -= this.map.get(key)?.length ?? 0
    this.map.delete(key)
  }
}

export class ThumbnailService {
  private readonly giveUpMs: number
  private readonly caches: Record<ThumbSize, Lru>
  private readonly running: Array<Running | null>
  /** Counts the calls of wantStored and of large: one whose look at the disk ends after a newer call began is stale. */
  private wantSeq = 0
  private largeSeq = 0
  private waitingSmall: Request[] = []
  private waitingLarge: Request | null = null
  private folder: string | null = null
  /**
   * Keys (size class, px, path, size, modTime) of jobs given up on after giveUpMs: answered "none" without making them
   * again. A changed file has another key. A dead worker, X: gone or another mount are never remembered. Insertion order = age.
   */
  private readonly gaveUp = new Set<string>()
  /** Bumped by dropAll (the mount went away): a job of an older generation never gets remembered. */
  private generation = 0

  constructor(private readonly deps: ThumbDeps) {
    this.giveUpMs = deps.giveUpMs ?? THUMB_GIVE_UP_MS
    const c: { small: number; large: number; tile?: number; largeBytes?: number } = deps.cache ?? THUMB_CACHE
    this.caches = { small: new Lru(c.small), large: new Lru(c.large, c.largeBytes ?? THUMB_LARGE_MAX_BYTES), tile: new Lru(c.tile ?? THUMB_CACHE.tile) }
    this.running = Array.from({ length: deps.concurrency ?? THUMB_CONCURRENCY }, () => null)
  }

  /**
   * want(), after a look at the disk for what memory does not hold: a thumbnail found there is put into memory, so that
   * want() answers it at once and Windows is asked only for the rest (X: is not read for it). When a newer call began
   * while the disk was read, this one is stale: it leaves the waiting list alone and answers only what is known.
   */
  async wantStored(folder: string, scale: number, items: readonly ThumbItem[], tile?: number): Promise<ThumbResult[]> {
    const seq = ++this.wantSeq
    const disk = this.deps.disk
    if (!disk || !this.deps.usable()) return this.want(folder, scale, items, tile)
    const size: ThumbSize = tile === undefined ? 'small' : 'tile'
    const px = thumbPx(size, scale, tile)
    const looks: Promise<void>[] = []
    const looked = new Set<string>()
    for (const item of items) {
      const key = keyOf(size, px, item)
      if (looked.has(key) || !this.unknown(size, key, item)) continue
      looked.add(key)
      looks.push(this.fromDisk(disk, size, px, key, item))
    }
    await Promise.all(looks)
    if (seq === this.wantSeq) return this.want(folder, scale, items, tile)
    // Stale: the rows of a newer call are the ones in view now. What is known is still answered (the caller drops
    // answers that are no longer its own).
    const css = tile ?? THUMB_SMALL_CSS
    const answered: ThumbResult[] = []
    for (const item of items) {
      const cached = this.caches[size].get(keyOf(size, px, item))
      if (cached !== undefined) answered.push({ ...item, folder, url: cached, css, outcome: cached === null ? 'none' : 'stored' })
    }
    return answered
  }

  /** Whether only the disk or Windows can answer for `item`: it can have a thumbnail, and none is in memory, given up on or being made. */
  private unknown(size: ThumbSize, key: string, item: ThumbItem): boolean {
    if (!thumbKind(baseName(item.path)) || this.deps.xPath(item.path) === null) return false
    if (this.caches[size].has(key) || this.gaveUp.has(key)) return false
    return !this.running.some((r) => r !== null && r.key === key)
  }

  /** Reads one thumbnail from the disk into memory. Whatever fails there, it is simply not stored. */
  private async fromDisk(disk: ThumbDisk, size: ThumbSize, px: number, key: string, item: ThumbItem): Promise<void> {
    let url: string | null = null
    try {
      url = await disk.get(diskKey(size, px, item))
    } catch {
      url = null
    }
    if (typeof url === 'string' && url !== '' && !this.caches[size].has(key)) this.caches[size].set(key, url)
  }

  /** `tile`: the css size of a large-icon tile (validated by the caller); without it the 32 px list thumbnails. */
  want(folder: string, scale: number, items: readonly ThumbItem[], tile?: number): ThumbResult[] {
    this.enter(folder)
    if (!this.deps.usable()) {
      this.dropWaiting()
      return []
    }
    const answered: ThumbResult[] = []
    const waiting: Request[] = []
    const seen = new Set<string>()
    const size: ThumbSize = tile === undefined ? 'small' : 'tile'
    const css = tile ?? THUMB_SMALL_CSS
    const px = thumbPx(size, scale, tile)
    for (const item of items) {
      const xPath = thumbKind(baseName(item.path)) ? this.deps.xPath(item.path) : null
      if (xPath === null) {
        answered.push({ ...item, folder, url: null, css, outcome: 'none' })
        continue
      }
      const key = keyOf(size, px, item)
      const cached = this.caches[size].get(key)
      if (cached !== undefined) {
        answered.push({ ...item, folder, url: cached, css, outcome: cached === null ? 'none' : 'stored' })
        continue
      }
      if (this.gaveUp.has(key)) {
        answered.push({ ...item, folder, url: null, css, outcome: 'timeout' })
        continue
      }
      const running = this.running.find((r) => r !== null && r.key === key)
      if (running) {
        // Still being made: it belongs to the folder on display now.
        running.folder = folder
        continue
      }
      if (seen.has(key)) continue
      seen.add(key)
      waiting.push({ key, size, folder, item, xPath, px, css, waiters: [] })
    }
    this.waitingSmall = waiting
    this.pump()
    return answered
  }

  /**
   * `css`: the preview's css size (256 by default). With a disk store the disk is looked at first, as in wantStored;
   * a hover that moved on to another file meanwhile gets what is known and starts nothing.
   */
  large(folder: string, scale: number, item: ThumbItem, css: number = THUMB_LARGE_CSS): Promise<string | null> {
    const seq = ++this.largeSeq
    const disk = this.deps.disk
    if (!disk || !this.deps.usable()) return this.largeNow(folder, scale, item, css)
    const px = thumbPx('large', scale, css)
    const key = keyOf('large', px, item)
    if (!this.unknown('large', key, item) || this.waitingLarge?.key === key) return this.largeNow(folder, scale, item, css)
    return this.fromDisk(disk, 'large', px, key, item).then(() => {
      if (seq === this.largeSeq) return this.largeNow(folder, scale, item, css)
      return this.caches.large.get(key) ?? null
    })
  }

  private largeNow(folder: string, scale: number, item: ThumbItem, css: number): Promise<string | null> {
    this.enter(folder)
    if (!this.deps.usable()) {
      this.dropWaiting()
      return Promise.resolve(null)
    }
    const xPath = thumbKind(baseName(item.path)) ? this.deps.xPath(item.path) : null
    if (xPath === null) return Promise.resolve(null)
    const px = thumbPx('large', scale, css)
    const key = keyOf('large', px, item)
    const cached = this.caches.large.get(key)
    if (cached !== undefined) return Promise.resolve(cached)
    if (this.gaveUp.has(key)) return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      const running = this.running.find((r) => r !== null && r.key === key)
      if (running) {
        running.folder = folder
        running.waiters.push(resolve)
        return
      }
      if (this.waitingLarge && this.waitingLarge.key === key) {
        this.waitingLarge.waiters.push(resolve)
        return
      }
      this.settleWaiters(this.waitingLarge, null)
      this.waitingLarge = { key, size: 'large', folder, item, xPath, px, css, waiters: [resolve] }
      this.pump()
    })
  }

  dropAll(): void {
    this.dropWaiting()
    this.gaveUp.clear()
    this.generation++
  }

  /** Another folder on display: everything waiting belongs to the old one. */
  private enter(folder: string): void {
    if (this.folder !== null && this.folder !== folder) this.dropWaiting()
    this.folder = folder
  }

  private dropWaiting(): void {
    this.waitingSmall = []
    const large = this.waitingLarge
    this.waitingLarge = null
    this.settleWaiters(large, null)
  }

  private settleWaiters(r: Request | null, url: string | null): void {
    if (!r) return
    const waiters = r.waiters.splice(0)
    for (const w of waiters) w(url)
  }

  private pump(): void {
    for (let slot = 0; slot < this.running.length; slot++) {
      if (this.running[slot] !== null) continue
      if (!this.deps.usable()) {
        this.dropWaiting()
        return
      }
      const next = this.waitingLarge ?? this.waitingSmall.shift() ?? null
      if (next === null) return
      if (next === this.waitingLarge) this.waitingLarge = null
      this.start(slot, next)
    }
  }

  private start(slot: number, req: Request): void {
    const job: Running = {
      ...req,
      over: false,
      generation: this.generation,
      startedAt: Date.now(),
      timer: setTimeout(() => this.giveUp(slot, job), this.giveUpMs)
    }
    // A timer must never keep the process alive.
    ;(job.timer as { unref?: () => void }).unref?.()
    this.running[slot] = job
    let made: Promise<string | null>
    try {
      made = this.deps.maker.make(slot, job.xPath, job.px)
    } catch (e) {
      made = Promise.reject(e)
    }
    made.then(
      (url) => this.finish(slot, job, url, true),
      () => this.finish(slot, job, null, false)
    )
  }

  private giveUp(slot: number, job: Running): void {
    if (job.over) return
    job.over = true
    this.running[slot] = null
    // Only while X: is this app's mount: a give-up caused by X: going away says nothing about the file.
    // A large one (a hover preview) is not remembered (v13.1): it was asked for by hand and is often late only because
    // the small ones of a big folder were being made; the next hover tries again.
    if (job.size !== 'large' && job.generation === this.generation && this.deps.usable()) {
      this.gaveUp.delete(job.key)
      this.gaveUp.add(job.key)
      while (this.gaveUp.size > THUMB_GIVE_UP_MEMORY) this.gaveUp.delete(this.gaveUp.values().next().value as string)
    }
    try {
      this.deps.maker.reset(slot)
    } catch {
      // The worker is replaced by the maker itself; nothing more to do here.
    }
    this.settleWaiters(job, null)
    // The rows in view are told it was given up on (the progress counts it as answered).
    if (job.size !== 'large' && job.folder === this.folder && this.deps.usable()) this.tell(job, null, 'timeout')
    this.pump()
  }

  /** `answered`: Windows answered (a URL or "none"); false when the worker died. */
  private finish(slot: number, job: Running, url: string | null, answered: boolean): void {
    if (job.over) return // given up on: a late answer is never used
    job.over = true
    clearTimeout(job.timer)
    this.running[slot] = null
    const usable = this.deps.usable()
    if (answered && usable) this.caches[job.size].set(job.key, url)
    // Only a thumbnail Windows really made goes to the disk: "none" may be a file that was not readable just then.
    if (answered && usable && url !== null) this.keep(job, url)
    const onDisplay = job.folder === this.folder
    if (job.size === 'large') {
      this.settleWaiters(job, answered && usable && onDisplay ? url : null)
    } else if (usable && onDisplay) {
      // A dead worker is told too (outcome 'failed'), so that the progress ends; the screen does not keep it as "none".
      this.tell(job, answered ? url : null, answered ? (url === null ? 'none' : 'made') : 'failed')
    }
    this.pump()
  }

  private tell(job: Running, url: string | null, outcome: ThumbOutcome): void {
    try {
      this.deps.onMade({ ...job.item, folder: job.folder, url, css: job.css, outcome, ms: Date.now() - job.startedAt })
    } catch {
      // A failing listener must not stop the queue.
    }
  }

  /** Puts a made thumbnail on the disk. A disk that can not be written never stops the thumbnail from showing. */
  private keep(job: Running, url: string): void {
    const disk = this.deps.disk
    if (!disk) return
    try {
      void Promise.resolve(disk.put(diskKey(job.size, job.px, job.item), url)).catch(() => undefined)
    } catch {
      // Not kept: it is made again another time.
    }
  }
}

/** Job key: the size class too, so a tile and a preview of the same pixel size never share a running job. */
function keyOf(size: ThumbSize, px: number, item: ThumbItem): string {
  return `${size}|${px}|${item.path}|${item.size}|${item.modTime}`
}

/** What a stored thumbnail is found by: the same five values as the job key. */
function diskKey(size: ThumbSize, px: number, item: ThumbItem): ThumbStoreKey {
  return { path: item.path, size: item.size, modTime: item.modTime, kind: size, px }
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}
