// Thumbnail scheduling for the vault screen (pure: no Electron). v13.2: one read of a file makes all its pictures at
// once (64 / 256 / 512 px, thumbRules.ts), so a list row, a tile of any size and a hover preview up to 512 css px are
// all answered from them, from memory or from the store on the disk, without reading the file again. v13.3 P1: while the
// preview setting needs more than 512 px (css × scale), every read makes a 1024 px picture too, and so does a hover
// that has to read the file; `previewStored` gives the best stored picture at once, never reading.
//
// A file is read one of two ways. Pictures Chromium decodes (png, jpg, webp, gif, bmp, avif; up to 48 MB) are read
// whole straight from rclone (--rc-serve, thumbFetch.ts) and decoded in a hidden window (`decoder`): many at a time,
// within the token bucket of the performance level (thumbRate.ts), which all Drive reads for thumbnails share. Everything
// else, and any file whose direct read or decode failed for another reason than Google refusing, goes the Windows way:
// Windows' own thumbnail of the file on the mounted drive (`shell`, four hidden windows), made into the same pictures.
//
// Order: the hover preview, then the rows in view, then files just uploaded (T4, at most two at a time, no Drive read),
// then background work (the rest of the folder, T3) at half the rate and not while `backgroundHeld()`. Three reads in a
// row that look like Google refusing stop every Drive read for thumbnails for a minute (`onPause`).
import type { Picture } from '../../shared/thumbContract'
import type { ThumbBackgroundBatch, ThumbItem, ThumbOutcome, ThumbResult } from '../../shared/types'
import { ICON_SIZE_PX, PREVIEW_BUCKETS } from '../../shared/uiPrefs'
import { THUMB_LARGE_CSS, THUMB_SMALL_CSS, extensionOf, thumbKind } from '../../shared/vaultNames'
import type { ThumbRate } from '../transfer/perf'
import type { Fetcher, FetchResult } from './thumbFetch'
import { RefusalBackoff, TokenBucket } from './thumbRate'
import type { RangeAnswer, VideoMakeResult, VideoMaker } from './videoThumb'
import {
  DIRECT_EXTENSIONS,
  DIRECT_MAX_BYTES,
  BIG_PX,
  bigNeeded,
  sizesOf,
  decodable,
  directKind,
  fileKey,
  imageSize,
  mimeOf,
  pictureFor,
  pictureUrl,
  previewFallbacks,
  sharpNames,
  previewRendition,
  renditionFor,
  renditionName,
  servedMatches,
  type RenditionName
} from './thumbRules'
import type { ThumbStoreKey } from './thumbStore'

/** Windows' thumbnail waits mostly for Google Drive, and Windows starts only ~4 file reads a second: four windows (v13.2: more did not help). */
export const THUMB_SHELL_SLOTS = 4
/** A Windows thumbnail is given up on after this long (a cold video of the drive takes up to ~7 s alone, and four run at once). */
export const THUMB_GIVE_UP_MS = 30_000
/** A file given up on is not tried again for this long; after it a scroll or a retry of the screen tries it again. */
export const THUMB_GIVE_UP_TTL_MS = 20_000
/** Windows failing (not answering empty) is tried this many times in all before the file ends as failed. */
export const THUMB_SHELL_TRIES = 2
/**
 * v13.12: videos made by ffmpeg from ranged reads (videoThumb.ts) at a time, and how long one is given up on (two ffmpeg
 * runs). v13.13: 16 (a run now decodes one key frame and reads ~5 MB: a file waits on Drive, not on the CPU).
 */
export const THUMB_VIDEO_AT_ONCE = 16
export const THUMB_VIDEO_GIVE_UP_MS = 100_000
/** One ranged read of a video is given up on after this long: it counts as Google being slow (a refusal). */
export const THUMB_VIDEO_READ_GIVE_UP_MS = 30_000
/** A direct read (and its decode) is given up on after this long, plus a second for every MB of the file. */
export const THUMB_DIRECT_GIVE_UP_MS = 30_000
/** v13.5 P3: how long a picture-size read waits for a token of the bucket, and how long the read itself may take. */
export const HEAD_WAIT_MS = 5000
export const HEAD_GIVE_UP_MS = 15_000
/** A decode that takes longer than this hangs: the decode window is replaced. */
export const THUMB_DECODE_HANG_MS = 20_000
/** Decodes at a time, and the pixels they may hold together (a 12 MP photo is 48 MB decoded; one bigger goes alone). */
export const THUMB_DECODE_AT_ONCE = 3
export const THUMB_DECODE_PIXELS = 120_000_000
/** Pixels assumed for a picture whose size its first bytes do not tell (review S6): all of them, so it is decoded alone. */
const UNKNOWN_PIXELS = THUMB_DECODE_PIXELS
/** Bytes of read files held at once (waiting for or in their decode); one file alone may always be held. */
export const THUMB_BYTES_IN_FLIGHT = 192 * 1024 * 1024
/** Files just uploaded (T4) made at a time. */
export const THUMB_UPLOAD_AT_ONCE = 2
/** Looks at the disk at a time for background work (before its file is read). */
const DISK_LOOKS_AT_ONCE = 8
/**
 * Background files looked at and waiting for their read, at most (review M1): the next ones are looked at only as reads
 * start, so a step of the scheduler never walks the list (it may hold a whole folder of 20,000 files).
 */
const BG_READY_MIN = 8
/** Background answers are told in batches (review S1), at most this often, with the last THUMB_BG_LOG_MAX for the log. */
export const THUMB_BG_BATCH_MS = 250
export const THUMB_BG_LOG_MAX = 30
/** While background work is held (a transfer batch or a bin run), how often the scheduler looks again. */
export const THUMB_HOLD_POLL_MS = 2000
/** Direct reads of one file that may be refused or time out before it counts as given up on. */
export const THUMB_MAX_TRIES = 3
/** Memory of made pictures, by the length of their data URLs (about bytes): the renditions, and the big previews. */
export const THUMB_MEMORY_BYTES = 48 * 1024 * 1024
export const THUMB_LARGE_MAX_BYTES = 64 * 1024 * 1024
/** How many given-up and "no thumbnail" files are remembered (the oldest drops out first). */
export const THUMB_GIVE_UP_MEMORY = 2000
export const THUMB_NONE_MEMORY = 4000

/** The css sizes a tile (large-icon view) and a hover preview may be asked for. */
export const TILE_CSS: readonly number[] = Object.values(ICON_SIZE_PX)
export const PREVIEW_CSS: readonly number[] = PREVIEW_BUCKETS
export const tileCssOk = (v: unknown): v is number => typeof v === 'number' && TILE_CSS.includes(v)
export const previewCssOk = (v: unknown): v is number => typeof v === 'number' && PREVIEW_CSS.includes(v)

export type ThumbSize = 'small' | 'large' | 'tile'

/** No picture is made bigger than this: a big preview on a scaled display is then shown a little soft. */
export const THUMB_MAX_PX = 1024

/**
 * css × scale, scale clamped to 1…4 (not finite → 1), rounded, at most THUMB_MAX_PX. css is 32 (small) / 256 (large)
 * unless given (a tile, or a bigger preview).
 */
export function thumbPx(size: ThumbSize, scale: number, css?: number): number {
  const s = Number.isFinite(scale) ? Math.min(4, Math.max(1, scale)) : 1
  return Math.min(THUMB_MAX_PX, Math.round((css ?? (size === 'large' ? THUMB_LARGE_CSS : THUMB_SMALL_CSS)) * s))
}

/** The Windows way: Windows' thumbnail of a path, made into pictures of `sizes`, on window `slot`. null: it has none. Rejects when the window died. */
export type ShellMaker = {
  make(slot: number, path: string, sizes: readonly number[]): Promise<Picture[] | null>
  /** `slot` was given up on: its window is replaced; a late answer from it is never used. */
  reset(slot: number): void
}

/** The decode window: the bytes of a picture file made into pictures of `sizes`. null: they could not be decoded. Rejects when the window died. */
export type Decoder = {
  decode(bytes: Uint8Array, type: string, sizes: readonly number[]): Promise<Picture[] | null>
  /** A decode hangs: the window is replaced (what it still had rejects). */
  reset(): void
}

/**
 * The pictures kept on this PC (thumbStore.ts). `get` gives the stored data URL or null; a failure of either call
 * counts as "not stored" and is never the thumbnail's.
 */
export type ThumbDisk = {
  get(key: ThumbStoreKey): Promise<string | null>
  put(key: ThumbStoreKey, data: Uint8Array): unknown
  /** v13.14: kept, without marking it as used (else `get`). */
  has?(key: ThumbStoreKey): Promise<boolean>
}

export type ThumbDeps = {
  shell: ShellMaker
  decoder: Decoder
  /** The direct read through rclone; without it every file goes the Windows way. */
  fetcher?: Fetcher
  xPath: (vaultPath: string) => string | null
  /** X: is this app's mount right now (the Windows way needs it; the direct read does not). */
  mounted: () => boolean
  /** A result for a row of the folder on display (not those want() answered itself). */
  onMade: (r: ThumbResult) => void
  /** Background answers of the folder on display, counted in batches (no pictures; review S1). */
  onBackground?: (b: ThumbBackgroundBatch) => void
  /** Reads were stopped until `until` after Google refused (null: they go on again). */
  onPause?: (until: number | null) => void
  /** The rate of the performance level now (default 빠르게's). */
  rate?: () => ThumbRate
  /** v13.3 P1: the hover preview's css size now (0: off); with the screen's scale it says whether every read makes the big picture. */
  previewCss?: () => number
  /** A transfer batch or a bin run is under way: background work waits (T3). */
  backgroundHeld?: () => boolean
  /** Reads a PC file whole (T4), null when it can not be read or is bigger than `maxBytes`. */
  readLocal?: (path: string, maxBytes: number) => Promise<Uint8Array | null>
  /** v13.12: makes video thumbnails from ranged reads (needs `fetcher.range`); without it videos go the Windows way. */
  video?: VideoMaker
  /** Without it nothing is kept on the disk. */
  disk?: ThumbDisk
  giveUpMs?: number
  directGiveUpMs?: number
  memoryBytes?: number
  largeBytes?: number
  /** Windows-way windows (default THUMB_SHELL_SLOTS); the shell maker has one for each. */
  shellSlots?: number
}

const DEFAULT_RATE: ThumbRate = { atOnce: 32, perSecond: 10, burst: 60 }

/** v13.14 'prefill': videos of the whole vault made ahead (prefillVideo), after everything else. */
type Lane = 'hover' | 'view' | 'upload' | 'background' | 'prefill'
const LANES: readonly Lane[] = ['hover', 'view', 'upload', 'background', 'prefill']

/**
 * A row in view (or of the background list) waiting for the picture of `px` px, shown at `css`. `item`: the file as this
 * row names it (its time text may differ from the job's, review S3): the answer goes back under it.
 */
type ViewAsk = { to: 'view' | 'background'; folder: string; css: number; px: number; round: number; item: ThumbItem }
/** The hover preview: the rendition of `px` (BIG_PX: the big one) of file `fk`; asks of one `group` (one hover) go together. */
type HoverAsk = { to: 'hover'; folder: string; px: number; group: number; fk: string; resolve: (url: string | null) => void }
/** A file just uploaded (T4): true when its pictures were kept. `prefill` (v13.14): a video made ahead, in the prefill lane. */
type UploadAsk = { to: 'upload'; resolve: (ok: boolean) => void; prefill?: true }
type Ask = ViewAsk | HoverAsk | UploadAsk

const ASK_LANE: Record<Ask['to'], Lane> = { hover: 'hover', view: 'view', upload: 'upload', background: 'background' }

type Job = {
  /** fileKey, or `L<px>|fileKey` for a big preview. */
  key: string
  item: ThumbItem
  name: string
  /** The long sides to make: RENDITIONS, and the big one (set when the read starts: the setting may change meanwhile). */
  sizes: number[]
  asks: Ask[]
  /** The lane it waits in (when `queued`), and which entry there is its own. */
  lane: Lane
  queued: boolean
  place: number
  /** The direct read failed for another reason than a refusal (or the bytes did not decode): the Windows way now. */
  windowsOnly: boolean
  /** T4 (a): the PC copy it is made from. */
  local: string | null
  /** T4 (b): made through the drive (the file it just uploaded). */
  viaMount: boolean
  /** Direct reads refused or timed out so far. */
  tries: number
  /** Windows-way attempts that failed (not "no thumbnail") so far. */
  shellTries: number
  /** Background: the disk was looked at (or is being looked at) before reading the file. */
  diskLooked: boolean
  looking: boolean
  /** Background: which queue of files ready for their read it waits in (null: in the list, not looked at yet). */
  ready: ReadyKind | null
}

/**
 * A lane: jobs put at the front (`head`, newest last) and the list (`tail`). An entry whose job moved, started or was
 * dropped is left where it is (dead) and skipped; they are cleaned out once many - a background list may hold a whole
 * folder, and nothing is ever searched for in it. The background lane takes its list from `cursor` on, each entry once
 * (review M1); what it took waits in a ready queue (below) until its read can start.
 */
type Entry = { job: Job; place: number }
type LaneList = { head: Entry[]; tail: Entry[]; dead: number; cursor: number }
const emptyLane = (): LaneList => ({ head: [], tail: [], dead: 0, cursor: 0 })
/** Background files ready for a read, by the way they are read; `at` is the first not started yet. */
type ReadyKind = 'direct' | 'shell' | 'video'
type ReadyQueue = { list: Entry[]; at: number }
const emptyReady = (): Record<ReadyKind, ReadyQueue> => ({ direct: { list: [], at: 0 }, video: { list: [], at: 0 }, shell: { list: [], at: 0 } })

type Way = 'direct' | 'windows' | 'local-decode' | 'local-shell' | 'mount-shell' | 'video'

type Running = {
  job: Job
  way: Way
  lane: Lane
  slot: number | null
  over: boolean
  generation: number
  startedAt: number
  timer: ReturnType<typeof setTimeout> | null
  abort: AbortController | null
  /** Bytes of the read file this run holds (THUMB_BYTES_IN_FLIGHT). */
  holding: number
  /** The direct read has its bytes (what runs now is the decode). */
  fetchDone: boolean
  /** A video run (v13.12) counted in videoRunning (and bgVideo), not yet counted out. */
  videoCounted: boolean
  /** It runs for the background lane (kept: `lane` is reset when the run ends). */
  background: boolean
}

/** Values (data URLs) kept by the length of their text; the least recently used go first (the newest always stays). */
class ByteLru {
  private readonly map = new Map<string, string>()
  private bytes = 0
  constructor(private readonly maxBytes: number) {}
  get(key: string): string | undefined {
    const v = this.map.get(key)
    if (v === undefined) return undefined
    this.map.delete(key)
    this.map.set(key, v)
    return v
  }
  set(key: string, value: string): void {
    this.drop(key)
    this.map.set(key, value)
    this.bytes += value.length
    while (this.bytes > this.maxBytes && this.map.size > 1) this.drop(this.map.keys().next().value as string)
  }
  private drop(key: string): void {
    const v = this.map.get(key)
    if (v === undefined) return
    this.bytes -= v.length
    this.map.delete(key)
  }
}

/** A set whose members are forgotten after `ttlMs` (and the oldest past `max`): what was given up on is tried again later. */
class ExpiringSet {
  private readonly map = new Map<string, number>()
  constructor(
    private readonly max: number,
    private readonly ttlMs: number
  ) {}
  has(key: string): boolean {
    const at = this.map.get(key)
    if (at === undefined) return false
    if (Date.now() - at >= this.ttlMs) {
      this.map.delete(key)
      return false
    }
    return true
  }
  add(key: string): void {
    this.map.delete(key)
    this.map.set(key, Date.now())
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string)
  }
  clear(): void {
    this.map.clear()
  }
}

/** A set that forgets its oldest member past `max`. */
function remember(set: Set<string>, key: string, max: number): void {
  set.delete(key)
  set.add(key)
  while (set.size > max) set.delete(set.values().next().value as string)
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const storeKey = (item: ThumbItem, rendition: RenditionName): ThumbStoreKey => ({
  path: item.path,
  size: item.size,
  modTime: item.modTime,
  rendition
})

export class ThumbnailService {
  private readonly giveUpMs: number
  private readonly directGiveUpMs: number
  /** `r<px>|fileKey` → data URL. */
  private readonly mem: ByteLru
  /** `l<px>|fileKey` → data URL. */
  private readonly largeMem: ByteLru
  /** fileKeys Windows had no thumbnail for. */
  private readonly none = new Set<string>()
  /**
   * Job keys given up on: answered "timeout" without reading them again, for THUMB_GIVE_UP_TTL_MS (a video that timed
   * out while many were read at once is fine alone). A changed file has another key. A dead worker, X: gone, another
   * mount and hover previews are never remembered.
   */
  private readonly gaveUp = new ExpiringSet(THUMB_GIVE_UP_MEMORY, THUMB_GIVE_UP_TTL_MS)
  private readonly lanes: Record<Lane, LaneList> = { hover: emptyLane(), view: emptyLane(), upload: emptyLane(), background: emptyLane(), prefill: emptyLane() }
  private places = 0
  private bgReady: Record<ReadyKind, ReadyQueue> = emptyReady()
  /** Background jobs in a ready queue now. */
  private bgReadyCount = 0
  /** Files whose direct read failed for good (404, too big, not decodable; review S4): the Windows way only, and while X: is not there they are answered as given up. */
  private readonly directFailed = new Set<string>()
  /** When the last refusal pause began (review S5: what timed out across it is not remembered as given up). */
  private pauseBegan = -Infinity
  /** Background answers not told yet (review S1), and their timer. */
  private bgBatch: ThumbBackgroundBatch | null = null
  private bgBatchTimer: ReturnType<typeof setTimeout> | null = null
  /** The want whose background list was applied last (review S2: a stale want still applies a newer list). */
  private bgListSeq = 0
  private readonly waiting = new Map<string, Job>()
  private readonly running = new Map<string, Running>()
  private readonly slots: Array<Running | null>
  private folder: string | null = null
  /** Bumped by dropAll (the mount went away): a Windows job of an older generation is never remembered. */
  private generation = 0
  /** Counts the calls of wantStored and of large: one whose look at the disk ends after a newer call began is stale. */
  private wantSeq = 0
  private largeSeq = 0
  /** Counts the view and background lists: an ask of an older list is not read again after a failed try. */
  private viewRound = 0
  private bgRound = 0
  /** The hover asks of the hover on now (a folder's: up to four), waiting or being read. */
  private readonly hovers = new Set<HoverAsk>()
  /** The group of the latest hover call; calls without one get a group of their own (negative numbers). */
  private latestGroup = 0
  private autoGroup = 0
  /** The display scale the screen asks with (devicePixelRatio, the zoom included). */
  private scale = 1
  private readonly bucket: TokenBucket
  private readonly bgBucket: TokenBucket
  private readonly backoff = new RefusalBackoff()
  private pauseTold: number | null = null
  private fetching = 0
  private bytesHeld = 0
  private bgRunning = 0
  private bgShell = 0
  private videoRunning = 0
  private bgVideo = 0
  private uploadRunning = 0
  private decodes = 0
  private decodePixels = 0
  private readonly decodeQueue: Array<{ pixels: number; go: () => void }> = []
  private diskLooks = 0
  private wake: ReturnType<typeof setTimeout> | null = null
  private wakeAt = Infinity

  constructor(private readonly deps: ThumbDeps) {
    this.giveUpMs = deps.giveUpMs ?? THUMB_GIVE_UP_MS
    this.directGiveUpMs = deps.directGiveUpMs ?? THUMB_DIRECT_GIVE_UP_MS
    this.mem = new ByteLru(deps.memoryBytes ?? THUMB_MEMORY_BYTES)
    this.largeMem = new ByteLru(deps.largeBytes ?? THUMB_LARGE_MAX_BYTES)
    this.slots = Array.from({ length: deps.shellSlots ?? THUMB_SHELL_SLOTS }, () => null)
    const r = this.rate()
    const now = Date.now()
    this.bucket = new TokenBucket(r.perSecond, r.burst, now)
    this.bgBucket = new TokenBucket(r.perSecond / 2, bgBurst(r), now)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Requests of the vault screen
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * want(), after a look at the disk for what memory does not hold: a picture found there is put into memory, so that
   * want() answers it at once and only the rest is read. When a newer call began while the disk was read, this one is
   * stale: it leaves the waiting lists alone and answers only what is known.
   */
  async wantStored(
    folder: string,
    scale: number,
    items: readonly ThumbItem[],
    tile?: number,
    background?: readonly ThumbItem[]
  ): Promise<ThumbResult[]> {
    const seq = ++this.wantSeq
    this.noteScale(scale)
    const disk = this.deps.disk
    if (!disk) return this.want(folder, scale, items, tile, background)
    const px = this.viewPx(scale, tile)
    const looks: Promise<void>[] = []
    const looked = new Set<string>()
    for (const item of items) {
      const fk = fileKey(item)
      if (looked.has(fk) || this.route(item) !== 'ok' || this.known(px, item) || this.running.has(fk)) continue
      looked.add(fk)
      looks.push(this.fromDisk(disk, item, renditionName(px), this.mem))
    }
    await Promise.all(looks)
    if (seq === this.wantSeq) return this.wantNow(folder, scale, items, tile, background, seq)
    // Stale: the rows of a newer call are the ones in view now. What is known is still answered (the caller drops
    // answers that are no longer its own). Its background list is not lost (review S2): it is taken unless a newer
    // want brought one already, or the folder on display is another one by now.
    const css = tile ?? THUMB_SMALL_CSS
    if (background !== undefined && seq > this.bgListSeq && (this.folder === null || this.folder === folder)) {
      this.enter(folder)
      this.setBackground(folder, css, px, background, seq)
      this.pump()
    }
    const answered: ThumbResult[] = []
    for (const item of items) {
      const k = this.known(px, item)
      if (k) answered.push({ ...item, folder, url: k.url, css, outcome: k.outcome })
    }
    return answered
  }

  /**
   * The rows in view (`tile`: the css size of a large-icon tile, validated by the caller; without it the 32 px list
   * thumbnails) replace those asked for before. What is known is answered now, the rest comes through onMade.
   * `background` (T3): the rest of the folder in the order to make it; replaces the earlier list, left out it stays.
   */
  want(folder: string, scale: number, items: readonly ThumbItem[], tile?: number, background?: readonly ThumbItem[]): ThumbResult[] {
    return this.wantNow(folder, scale, items, tile, background, this.wantSeq)
  }

  private wantNow(
    folder: string,
    scale: number,
    items: readonly ThumbItem[],
    tile: number | undefined,
    background: readonly ThumbItem[] | undefined,
    seq: number
  ): ThumbResult[] {
    this.noteScale(scale)
    this.enter(folder)
    const css = tile ?? THUMB_SMALL_CSS
    const px = this.viewPx(scale, tile)
    const answered: ThumbResult[] = []
    const round = ++this.viewRound
    const named = new Set<Job>()
    for (const item of items) {
      const job = this.ask(item, { to: 'view', folder, css, px, round, item }, answered)
      if (job) named.add(job)
    }
    // The rows in view now replace those before: a job only rows no longer in view asked for is dropped.
    // Not dropped: rows scrolled past keep their place as background work (their pictures are stored when made, and
    // answered at once when scrolled back to), so a scroll never throws a queue away.
    for (const job of this.jobsIn('view')) if (!named.has(job)) this.demote(job)
    this.relane('view', named)
    if (background !== undefined) this.setBackground(folder, css, px, background, seq)
    this.pump()
    return answered
  }

  /**
   * T3: the background list of the folder on display replaces the one before. What is known now is counted at once
   * (in the next batch, without pictures; review S1), the rest waits in the background lane in the list's order.
   */
  private setBackground(folder: string, css: number, px: number, background: readonly ThumbItem[], seq: number): void {
    this.bgListSeq = Math.max(this.bgListSeq, seq)
    const bgRound = ++this.bgRound
    const listed = new Set<Job>()
    const known: ThumbResult[] = []
    for (const item of background) {
      const job = this.ask(item, { to: 'background', folder, css, px, round: bgRound, item }, known)
      if (job) listed.add(job)
    }
    for (const r of known) this.countBackground(folder, css, r.path, r.outcome ?? 'stored')
    for (const job of this.jobsIn('background')) if (!listed.has(job)) this.dropAsks(job, (a) => a.to === 'background')
    this.relane('background', listed)
  }

  /**
   * The sharp hover preview of `item` at `css` (256 by default) on a display of `scale` (v13.3 P1): the rendition of at
   * least the pixels it needs, the big one (1024) above the master. From memory, then the disk (a v13.2 `l<px>` picture
   * too), else the file is read (the big one made with the others). `group`: the calls of one hover (a folder's up to
   * four pictures) do not drop one another; a call of another group drops what an older one still waits for. A hover
   * that moved on while the disk was read gets what is known and starts nothing.
   */
  large(folder: string, scale: number, item: ThumbItem, css: number = THUMB_LARGE_CSS, group?: number): Promise<string | null> {
    this.noteScale(scale)
    const g = group ?? --this.autoGroup
    this.latestGroup = g
    const { px, legacy } = previewRendition(css, scale)
    const fk = fileKey(item)
    const disk = this.deps.disk
    const lookable =
      disk !== undefined &&
      this.route(item) === 'ok' &&
      this.sharpKnown(px, legacy, item, fk) === undefined &&
      !this.running.has(fk) &&
      ![...this.hovers].some((a) => a.fk === fk)
    if (!lookable) return this.largeNow(folder, item, px, legacy, g)
    return (async () => {
      // The sharp ones on the disk, in order, until one is found.
      for (const n of sharpNames(px, legacy)) {
        await this.fromDisk(disk, item, n, this.memOf(n))
        if (this.memOf(n).get(`${n}|${fk}`) !== undefined) break
      }
      if (g === this.latestGroup) return this.largeNow(folder, item, px, legacy, g)
      return this.sharpKnown(px, legacy, item, fk) ?? null
    })()
  }

  private largeNow(folder: string, item: ThumbItem, px: number, legacy: RenditionName | null, group: number): Promise<string | null> {
    this.enter(folder)
    if (this.route(item) !== 'ok') return Promise.resolve(null)
    const fk = fileKey(item)
    const k = this.sharpKnown(px, legacy, item, fk)
    if (k !== undefined) return Promise.resolve(k)
    // While Google refuses, a preview is not waited for (it would be a minute; the stored picture shows meanwhile).
    if (this.pausedNow(Date.now()) !== null) return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      const ask: HoverAsk = { to: 'hover', folder, px, group, fk, resolve }
      this.dropHover(group)
      const job = this.running.get(fk)?.job ?? this.waiting.get(fk) ?? this.newJob(fk, item)
      job.asks.push(ask)
      this.hovers.add(ask)
      // In the order asked (a folder's pictures), all before the rows in view.
      if (this.waiting.get(fk) === job) this.queue(job, false)
      this.pump()
    })
  }

  /** The sharp picture memory knows for a preview: a data URL, null when the file has none, undefined when only a read can tell. */
  private sharpKnown(px: number, legacy: RenditionName | null, item: ThumbItem, fk: string): string | null | undefined {
    // The one needed, else a bigger one (review N2: a read only to swap in a smaller picture is never made).
    for (const n of sharpNames(px, legacy)) {
      const url = this.memOf(n).get(`${n}|${fk}`)
      if (url !== undefined) return url
    }
    if (px !== BIG_PX) {
      const k = this.known(px, item, fk)
      if (k) return k.url
    }
    return this.none.has(fk) ? null : undefined
  }

  /** The memory a picture is kept in: the big ones (and v13.2's) apart, by bytes. */
  private memOf(n: RenditionName): ByteLru {
    return n === renditionName(BIG_PX) || n.startsWith('l') ? this.largeMem : this.mem
  }

  /**
   * v13.3 P1: the best picture of `item` stored now for a preview of `css` (memory, then the disk; never a read), to show
   * at once while the sharp one comes. `sharp`: it is already the one the preview needs (no sharp call is needed).
   */
  async previewStored(scale: number, item: ThumbItem, css: number = THUMB_LARGE_CSS): Promise<{ url: string | null; sharp: boolean }> {
    this.noteScale(scale)
    const { px, legacy } = previewRendition(css, scale)
    const fk = fileKey(item)
    if (this.route(item) !== 'ok' || this.none.has(fk)) return { url: null, sharp: true }
    // Best first, each in memory and then on the disk (review M2: a 64 in memory never hides the 512 on the disk). A disk
    // look is one file read, never behind the queue of reads.
    const sharp = new Set(sharpNames(px, legacy))
    const disk = this.deps.disk
    for (const n of previewFallbacks(px, legacy)) {
      const mem = this.memOf(n)
      if (mem.get(`${n}|${fk}`) === undefined && disk) await this.fromDisk(disk, item, n, mem)
      const url = mem.get(`${n}|${fk}`)
      if (url !== undefined) return { url, sharp: sharp.has(n) }
    }
    return { url: null, sharp: false }
  }

  /**
   * v13.3 P1: the pointer left the item: a sharp request that has not started is dropped (null); one being read goes on
   * and is kept for next time. A disk look still under way starts nothing afterwards.
   */
  dropPreview(): void {
    this.latestGroup = --this.autoGroup
    this.dropHover(this.latestGroup)
  }

  /** The display scale the screen asks with (the zoom included): with the preview setting it says whether the big one is needed. */
  private noteScale(scale: number): void {
    if (Number.isFinite(scale) && scale > 0) this.scale = scale
  }

  /** Whether a read now makes the big picture too: the preview setting needs more than the master. */
  private bigNow(): boolean {
    let css = 0
    try {
      css = this.deps.previewCss?.() ?? 0
    } catch {
      css = 0
    }
    return bigNeeded(css, this.scale)
  }

  /** X: went away: everything waiting is dropped (the hover gets null), and the give-ups are forgotten. */
  dropAll(): void {
    for (const job of [...this.waiting.values()]) this.dropAsks(job, (a) => a.to !== 'upload')
    this.hovers.clear()
    this.gaveUp.clear()
    this.generation++
    this.viewRound++
    this.bgRound++
  }

  // ---------------------------------------------------------------------------------------------------------------
  // For stage 2 (T3, T4): entry points not yet called by the app
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * T4 (a): makes and keeps the pictures of vault entry `item` from its PC copy `localPath` (just uploaded), under the
   * key the listing will give it (the modified time to the second). No Drive read: pictures Chromium decodes are read
   * from the PC (not over 48 MB), anything else (videos, heic, …) by Windows' shell thumbnail of the PC copy. At most
   * THUMB_UPLOAD_AT_ONCE at a time, after the hover and the rows in view. Resolves true when they were kept; any
   * failure is silent (false).
   */
  makeFromLocal(item: ThumbItem, localPath: string): Promise<boolean> {
    const kind = thumbKind(baseName(item.path))
    if (kind === null || typeof localPath !== 'string' || localPath === '') return Promise.resolve(false)
    if (kind === 'image' && !(item.size <= DIRECT_MAX_BYTES)) return Promise.resolve(false)
    return this.uploadJob(item, localPath)
  }

  /**
   * T4 (b): the same through the Windows way on the mounted drive, for a file the drive just uploaded (rclone still
   * holds it locally, so Drive is not read). False at once when X: is not this app's mount or the path has no name there.
   */
  makeFromDrive(item: ThumbItem): Promise<boolean> {
    if (thumbKind(baseName(item.path)) === null || this.deps.xPath(item.path) === null || !this.deps.mounted()) return Promise.resolve(false)
    return this.uploadJob(item, null)
  }

  /**
   * v13.14: the thumbnails of vault video `item` made ahead (videoPrefill.ts), so that a folder opened later shows them
   * from the disk at once. Only by ffmpeg, after every other lane, within the background's half of the video runs and
   * its tokens, and not while background work is held. True when its pictures are on the disk (already, or made now).
   */
  async prefillVideo(item: ThumbItem): Promise<boolean> {
    const disk = this.deps.disk
    if (!disk || !this.videoReady(baseName(item.path)) || !this.deps.fetcher?.ready()) return false
    const fk = fileKey(item)
    if (this.none.has(fk) || this.directFailed.has(fk)) return false
    try {
      // The renditions are made and kept together: the largest one there means all are. Not marked as used (every pass
      // would make every video the newest in the store, and the pictures would go first).
      const key = storeKey(item, renditionName(Math.max(...sizesOf(false))))
      if (disk.has ? await disk.has(key) : (await disk.get(key)) !== null) return true
    } catch {
      // Looked at as not there.
    }
    return new Promise<boolean>((resolve) => {
      const ask: UploadAsk = { to: 'upload', resolve, prefill: true }
      const run = this.running.get(fk)
      if (run) return void run.job.asks.push(ask)
      const had = this.waiting.get(fk)
      const job = had ?? this.newJob(fk, item)
      job.asks.push(ask)
      // One the screen waits for already keeps its place (prefill is the lowest ask).
      if (!had) this.queue(job, false)
      this.pump()
    })
  }

  /** T3: drops the background list (of `folder` only, when given): its files are no longer read. */
  dropBackground(folder?: string): void {
    this.bgRound++
    for (const job of [...this.waiting.values()]) this.dropAsks(job, (a) => a.to === 'background' && (folder === undefined || a.folder === folder))
  }

  /** T3: looks at the lists again now (call it when a transfer batch or a bin run ended, instead of waiting for the next look). */
  poke(): void {
    this.pump()
  }

  /** When reads go on again after Google refused (null: they are not stopped). */
  pausedUntil(): number | null {
    return this.backoff.pausedUntil(Date.now())
  }

  // ---------------------------------------------------------------------------------------------------------------
  // What is known, and the asks of the jobs
  // ---------------------------------------------------------------------------------------------------------------

  private rate(): ThumbRate {
    try {
      return this.deps.rate?.() ?? DEFAULT_RATE
    } catch {
      return DEFAULT_RATE
    }
  }

  private viewPx(scale: number, tile?: number): number {
    return renditionFor(thumbPx(tile === undefined ? 'small' : 'tile', scale, tile))
  }

  /**
   * 'none': it has no thumbnail (not a picture or video, or the Windows way is its only way and the path has no name on
   * the drive); 'skip': only the Windows way could make it and X: is not this app's mount now; 'ok'.
   */
  private route(item: ThumbItem): 'none' | 'skip' | 'ok' {
    const name = baseName(item.path)
    if (thumbKind(name) === null) return 'none'
    if (this.deps.fetcher !== undefined && directKind(name, item.size)) return 'ok'
    // A video ffmpeg makes from ranged reads needs no drive letter.
    if (this.videoReady(name)) return 'ok'
    if (this.deps.xPath(item.path) === null) return 'none'
    return this.deps.mounted() ? 'ok' : 'skip'
  }

  /** Whether a video of this name can be made by ffmpeg from ranged reads (v13.12): the maker is usable and rclone serves ranges. */
  private videoReady(name: string): boolean {
    return thumbKind(name) === 'video' && this.deps.video?.ready() === true && this.deps.fetcher?.range !== undefined
  }

  /** The answer memory holds for the rendition of `px` of `item`; undefined when only a read can tell. */
  private known(px: number, item: ThumbItem, fk: string = fileKey(item)): { url: string | null; outcome: ThumbOutcome } | undefined {
    const url = this.mem.get(`${renditionName(px)}|${fk}`)
    if (url !== undefined) return { url, outcome: 'stored' }
    if (this.none.has(fk)) return { url: null, outcome: 'none' }
    if (this.gaveUp.has(fk)) return { url: null, outcome: 'timeout' }
    // Its direct read failed for good and the Windows way needs X: (review S4): not read again on every scroll.
    if (this.directFailed.has(fk) && !this.deps.mounted()) return { url: null, outcome: 'timeout' }
    return undefined
  }

  /** Reads one picture from the disk into memory. Whatever fails there, it is simply not stored. */
  private async fromDisk(disk: ThumbDisk, item: ThumbItem, name: RenditionName, mem: ByteLru): Promise<void> {
    const memKey = `${name}|${fileKey(item)}`
    let url: string | null = null
    try {
      url = await disk.get(storeKey(item, name))
    } catch {
      url = null
    }
    if (typeof url === 'string' && url !== '' && mem.get(memKey) === undefined) mem.set(memKey, url)
  }

  /**
   * A row's ask: answered now (into `answered`) when known, else added to the job of its file (running, waiting or new).
   * Returns the job when it waits.
   */
  private ask(item: ThumbItem, ask: ViewAsk, answered: ThumbResult[]): Job | null {
    const base = { ...item, folder: ask.folder, css: ask.css, ...(ask.to === 'background' ? { background: true as const } : {}) }
    const route = this.route(item)
    if (route === 'none') {
      answered.push({ ...base, url: null, outcome: 'none' })
      return null
    }
    if (route === 'skip') return null
    const key = fileKey(item)
    const k = this.known(ask.px, item, key)
    if (k) {
      answered.push({ ...base, url: k.url, outcome: k.outcome })
      return null
    }
    const job = this.running.get(key)?.job ?? this.waiting.get(key) ?? this.newJob(key, item)
    const same = job.asks.find(
      (a): a is ViewAsk =>
        (a.to === 'view' || a.to === 'background') && a.to === ask.to && a.folder === ask.folder && a.css === ask.css && a.px === ask.px
    )
    if (same) {
      same.round = ask.round
      same.item = ask.item
    } else job.asks.push(ask)
    return this.waiting.get(key) === job ? job : null
  }

  private newJob(key: string, item: ThumbItem): Job {
    const job: Job = {
      key,
      item,
      name: baseName(item.path),
      sizes: sizesOf(false),
      asks: [],
      lane: 'view',
      queued: false,
      place: 0,
      // A file whose direct read failed for good this session goes the Windows way at once.
      windowsOnly: this.directFailed.has(key),
      local: null,
      viaMount: false,
      tries: 0,
      shellTries: 0,
      diskLooked: false,
      looking: false,
      ready: null
    }
    this.waiting.set(key, job)
    return job
  }

  private uploadJob(item: ThumbItem, localPath: string | null): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const key = fileKey(item)
      const ask: UploadAsk = { to: 'upload', resolve }
      const run = this.running.get(key)
      if (run) {
        run.job.asks.push(ask)
        return
      }
      const job = this.waiting.get(key) ?? this.newJob(key, item)
      // A file waiting to be read from Drive is made from the PC copy instead.
      if (localPath !== null) job.local = localPath
      else if (job.local === null) job.viaMount = true
      job.asks.push(ask)
      this.queue(job, false)
      this.pump()
    })
  }

  /** The lane a waiting job belongs in: a T4 job's own, else that of its most urgent ask. */
  private laneOf(job: Job): Lane {
    if (job.local !== null || job.viaMount) return 'upload'
    let best = LANES.length
    for (const a of job.asks) best = Math.min(best, LANES.indexOf(a.to === 'upload' && a.prefill ? 'prefill' : ASK_LANE[a.to]))
    return LANES[best] ?? 'background'
  }

  /** Whether an entry of `lane` still stands for its job (one that moved, started or was dropped leaves a dead entry). */
  private live(e: Entry, lane: Lane): boolean {
    return e.job.queued && e.job.lane === lane && e.job.place === e.place && this.waiting.get(e.job.key) === e.job
  }

  /** The jobs waiting in `lane`, in order: those put at the front (newest first), then (background) the ready ones, then the list. */
  private *walk(lane: Lane): Generator<Job> {
    // v13.8.1: the lists as they are when the walk begins. A step of the caller between two yields may take a job out
    // (start, unqueue), and that can clean the lane: `leave` puts shorter lists in place of these. Indexing into the new
    // head with an old index read past its end ("reading 'job'" of undefined, crash.log 2026-12-10). The old lists stay
    // whole, and `live` tells for each entry whether it still stands for a waiting job.
    const l = this.lanes[lane]
    const head = l.head
    const tail = l.tail
    for (let i = head.length - 1; i >= 0; i--) if (this.live(head[i], lane)) yield head[i].job
    if (lane === 'background') {
      for (const q of [this.bgReady.direct, this.bgReady.video, this.bgReady.shell]) {
        const list = q.list
        for (let i = q.at; i < list.length; i++) if (this.live(list[i], lane)) yield list[i].job
      }
    }
    for (const e of tail) if (this.live(e, lane)) yield e.job
  }

  /** All jobs waiting in a lane: for replacing a list (once per want or per background list), never per scheduling step. */
  private jobsIn(lane: Lane): Job[] {
    return [...this.walk(lane)]
  }

  /** A job leaves its place: its entry is dead from now on, and the lane is cleaned once dead entries are many. */
  private leave(job: Job): void {
    if (!job.queued) return
    job.queued = false
    if (job.ready !== null) {
      // A ready queue is cleaned as its front is taken (pumpBackground).
      job.ready = null
      this.bgReadyCount--
      return
    }
    const l = this.lanes[job.lane]
    l.dead++
    if (l.dead > 256 && l.dead * 2 > l.head.length + l.tail.length - l.cursor) {
      const lane = job.lane
      l.head = l.head.filter((e) => this.live(e, lane))
      l.tail = l.tail.slice(l.cursor).filter((e) => this.live(e, lane))
      l.cursor = 0
      l.dead = 0
    }
  }

  /**
   * Puts a waiting job into the lane it belongs in (at the front or the back), out of the one it was in. Background
   * work that was looked at already (or needs no look) goes to its ready queue.
   */
  private queue(job: Job, front: boolean): void {
    this.leave(job)
    const lane = this.laneOf(job)
    if (lane === 'background' && (job.diskLooked || !this.deps.disk)) return this.toReady(job, front)
    job.lane = lane
    job.queued = true
    job.place = ++this.places
    const e = { job, place: job.place }
    if (front) this.lanes[lane].head.push(e)
    else this.lanes[lane].tail.push(e)
  }

  /** How a background job will be read: directly, or the Windows way (to the shell windows). */
  private readyKindOf(job: Job): ReadyKind {
    if (!job.windowsOnly && this.videoReady(job.name)) return 'video'
    return !job.windowsOnly && this.deps.fetcher !== undefined && directKind(job.name, job.item.size) ? 'direct' : 'shell'
  }

  /** A background job waits for its read now (in the order it was taken; `front`: before the others). */
  private toReady(job: Job, front: boolean, kind: ReadyKind = this.readyKindOf(job)): void {
    this.leave(job)
    job.lane = 'background'
    job.queued = true
    job.ready = kind
    job.place = ++this.places
    this.bgReadyCount++
    const q = this.bgReady[kind]
    const e = { job, place: job.place }
    if (front) q.list.splice(q.at, 0, e)
    else q.list.push(e)
  }

  /** The next background job of the list not taken yet (each entry is taken once); null at its end. */
  private nextListed(): Job | null {
    const l = this.lanes.background
    while (l.head.length > 0) {
      const e = l.head.pop() as Entry
      if (this.live(e, 'background')) return e.job
    }
    while (l.cursor < l.tail.length) {
      const e = l.tail[l.cursor++]
      if (this.live(e, 'background')) return e.job
    }
    return null
  }

  /** Out of the waiting lists altogether. */
  private unqueue(job: Job): void {
    this.leave(job)
    if (this.waiting.get(job.key) === job) this.waiting.delete(job.key)
  }

  /** The `lane` list becomes the jobs of `order` that belong in it, in that order. */
  private relane(lane: Lane, order: ReadonlySet<Job>): void {
    const old = this.jobsIn(lane)
    for (const job of old) {
      if (job.ready !== null) {
        job.ready = null
        this.bgReadyCount--
      }
    }
    const next: Entry[] = []
    for (const job of order) {
      if (this.waiting.get(job.key) !== job || this.laneOf(job) !== lane) continue
      if (job.queued && job.lane !== lane) this.leave(job)
      job.lane = lane
      job.queued = true
      job.place = ++this.places
      next.push({ job, place: job.place })
    }
    this.lanes[lane] = { head: [], tail: next, dead: 0, cursor: 0 }
    if (lane === 'background') this.bgReady = emptyReady()
    // One that is still waiting in this lane but was not named (none should be) is kept, at the back.
    for (const job of old) {
      if (this.waiting.get(job.key) !== job || !job.queued || job.lane !== lane || order.has(job)) continue
      job.queued = false
      this.queue(job, false)
    }
  }

  /** The view ask `a` of a row that left the view, as the background ask of the same row (null: not of the folder on display). */
  private asBackground(a: ViewAsk): ViewAsk | null {
    if (a.folder !== this.folder) return null
    return { ...a, to: 'background', round: this.bgRound }
  }

  /** A waiting job no row in view asks for any more: its view asks become background asks, so it stays in line. */
  private demote(job: Job): void {
    for (const a of [...job.asks]) {
      if (a.to !== 'view') continue
      const b = this.asBackground(a)
      if (b && !job.asks.some((x) => x.to === 'background' && x.folder === b.folder && x.css === b.css && x.px === b.px)) job.asks.push(b)
    }
    this.dropAsks(job, (a) => a.to === 'view')
  }

  /** Removes the asks `drop` picks from a waiting job (a hover one gets null); a job left without asks is dropped. */
  private dropAsks(job: Job, drop: (a: Ask) => boolean): void {
    if (this.waiting.get(job.key) !== job) return
    const gone = job.asks.filter(drop)
    if (gone.length === 0) return
    job.asks = job.asks.filter((a) => !drop(a))
    for (const a of gone) {
      if (a.to === 'hover') {
        this.hovers.delete(a)
        a.resolve(null)
      }
      if (a.to === 'upload') a.resolve(false)
    }
    if (job.asks.length === 0) this.unqueue(job)
    else if (this.laneOf(job) !== job.lane) this.queue(job, true)
  }

  /**
   * The hover asks of other groups than `keep` (an older hover): those still waiting get null; those whose file is
   * being read keep their answer (and the pictures are kept), but are no longer the hover's.
   */
  private dropHover(keep: number): void {
    for (const a of [...this.hovers]) {
      if (a.group === keep) continue
      this.hovers.delete(a)
      const job = this.waiting.get(a.fk)
      if (job && job.asks.includes(a)) this.dropAsks(job, (x) => x === a)
    }
  }

  /** Another folder on display: everything waiting for the old one is dropped (T4 work stays). */
  private enter(folder: string): void {
    if (this.folder !== null && this.folder !== folder) {
      for (const job of [...this.waiting.values()]) this.dropAsks(job, (a) => a.to !== 'upload')
      this.hovers.clear()
      this.viewRound++
      this.bgRound++
      // Background answers of the old folder are no one's any more.
      this.bgBatch = null
    }
    this.folder = folder
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Starting work
  // ---------------------------------------------------------------------------------------------------------------

  private held(): boolean {
    try {
      return this.deps.backgroundHeld?.() === true
    } catch {
      return false
    }
  }

  /** Whether reads are stopped after refusals; tells onPause when that changed. */
  private pausedNow(now: number): number | null {
    const until = this.backoff.pausedUntil(now)
    if (until !== this.pauseTold) {
      this.pauseTold = until
      try {
        this.deps.onPause?.(until)
      } catch {
        /* a failing listener must not stop the queue */
      }
    }
    return until
  }

  /** How a job is made now; null when no way is open (the Windows way is its only one and X: is not there). */
  private wayOf(job: Job): Way | null {
    if (job.local !== null) {
      return !job.windowsOnly && DIRECT_EXTENSIONS.includes(extensionOf(job.name)) && this.deps.readLocal ? 'local-decode' : 'local-shell'
    }
    const mounted = this.deps.mounted() && this.deps.xPath(job.item.path) !== null
    if (job.viaMount) return mounted ? 'mount-shell' : null
    if (!job.windowsOnly && this.deps.fetcher?.ready() && directKind(job.name, job.item.size)) return 'direct'
    if (!job.windowsOnly && this.deps.fetcher?.ready() && this.videoReady(job.name)) return 'video'
    return mounted ? 'windows' : null
  }

  private freeSlot(): number {
    return this.slots.findIndex((s) => s === null)
  }

  private room(job: Job, way: Way, lane: Lane, rate: ThumbRate): boolean {
    const shell = way === 'windows' || way === 'local-shell' || way === 'mount-shell'
    if (shell && this.freeSlot() < 0) return false
    if (lane === 'upload' && this.uploadRunning >= THUMB_UPLOAD_AT_ONCE) return false
    if (lane === 'background') {
      if (this.bgRunning >= Math.max(1, Math.floor(rate.atOnce / 2))) return false
      if (shell && this.bgShell >= Math.max(1, Math.floor(this.slots.length / 2))) return false
    }
    if (way === 'video') {
      if (this.videoRunning >= THUMB_VIDEO_AT_ONCE) return false
      if ((lane === 'background' || lane === 'prefill') && this.bgVideo >= Math.max(1, Math.floor(THUMB_VIDEO_AT_ONCE / 2))) return false
    }
    if (way === 'direct') {
      if (this.fetching >= rate.atOnce) return false
      if (this.bytesHeld > 0 && this.bytesHeld + job.item.size > THUMB_BYTES_IN_FLIGHT) return false
    }
    return true
  }

  /** Takes a token for a Drive read of `lane`: background only from its own half, and never the shared burst's lower half. */
  private token(lane: Lane, now: number, rate: ThumbRate): boolean {
    if (lane !== 'background') return this.bucket.take(now)
    if (this.bgBucket.available(now) < 1 - 1e-9) return false
    if (!this.bucket.take(now, Math.floor(rate.burst / 2))) return false
    return this.bgBucket.take(now)
  }

  private tokenWait(lane: Lane, now: number, rate: ThumbRate): number {
    if (lane !== 'background') return this.bucket.waitMs(now)
    return Math.max(this.bgBucket.waitMs(now), this.bucket.waitMs(now, Math.floor(rate.burst / 2)))
  }

  /** Starts what can start, in the order of the lanes, and sets the timer for what waits for a token or a pause. */
  private pump(): void {
    const now = Date.now()
    const rate = this.rate()
    this.bucket.set(rate.perSecond, rate.burst, now)
    this.bgBucket.set(rate.perSecond / 2, bgBurst(rate), now)
    const paused = this.pausedNow(now)
    let wakeAt = paused ?? Infinity
    let poll = false
    let noTokens = false
    for (const lane of LANES) {
      if (lane === 'background') {
        if (this.held()) {
          const l = this.lanes.background
          if (this.bgReadyCount > 0 || l.head.length > 0 || l.cursor < l.tail.length) poll = true
          continue
        }
        wakeAt = Math.min(wakeAt, this.pumpBackground(now, rate, paused !== null || noTokens))
        continue
      }
      if (lane === 'prefill' && this.held()) {
        const l = this.lanes.prefill
        if (l.head.length > 0 || l.tail.length > 0) poll = true
        continue
      }
      // What can not start in this lane any more this time: the jobs after one that could not start the same way wait
      // too. These lanes are short (the rows in view, the hover, at most 200 uploads); the walk ends once nothing can start.
      const blocked = new Set<'direct' | 'shell' | 'local' | 'video'>()
      for (const job of this.walk(lane)) {
        if (blocked.has('direct') && blocked.has('shell') && (lane !== 'upload' || blocked.has('local'))) break
        if (job.looking) continue
        const way = this.wayOf(job)
        if (way === null) {
          this.unqueue(job)
          this.noWay(job)
          continue
        }
        // Made ahead only by ffmpeg: a file it could not do is left to the screen (the Windows way, when it is opened).
        if (lane === 'prefill' && way !== 'video') {
          this.unqueue(job)
          this.noWay(job)
          continue
        }
        const drive = way === 'direct' || way === 'windows'
        const kind = way === 'direct' ? 'direct' : way === 'local-decode' ? 'local' : way === 'video' ? 'video' : 'shell'
        if (blocked.has(kind)) continue
        // A video's reads take their tokens one by one as they are made (readRange), not one at its start.
        if (way === 'video' && paused !== null) {
          blocked.add(kind)
          continue
        }
        if (drive && (paused !== null || noTokens)) {
          blocked.add(kind)
          continue
        }
        if (!this.room(job, way, lane, rate)) {
          blocked.add(kind)
          continue
        }
        if (drive && !this.token(lane, now, rate)) {
          wakeAt = Math.min(wakeAt, now + this.tokenWait(lane, now, rate))
          noTokens = true
          blocked.add('direct')
          blocked.add('shell')
          continue
        }
        this.start(job, way, lane, now)
      }
    }
    this.arm(Math.min(wakeAt, poll ? now + THUMB_HOLD_POLL_MS : Infinity), now)
  }

  /**
   * One step of the background lane (review M1), in time to the work it starts, never to the length of the list:
   * - the ready queues are started from their front, and each stops at its first job that can not start (no token, a
   *   pause, the rows in view waiting for tokens, its share of reads or windows taken) - nothing behind it is looked at;
   * - the list is taken from its cursor on, each entry once, and only while fewer than about one round of reads waits
   *   ready: while reads can not start, the list is not looked at at all.
   * Returns when to look again for a token (Infinity: no token is waited for).
   */
  private pumpBackground(now: number, rate: ThumbRate, driveBlocked: boolean): number {
    // The list: looked at on the disk (or, without a disk, made ready) in order, as far as a round of reads.
    const ahead = Math.max(BG_READY_MIN, Math.floor(rate.atOnce / 2))
    while (this.bgReadyCount < ahead && (!this.deps.disk || this.diskLooks < DISK_LOOKS_AT_ONCE)) {
      const job = this.nextListed()
      if (job === null) break
      if (job.looking) continue
      if (this.deps.disk && !job.diskLooked) this.lookFirst(job)
      else this.toReady(job, false)
    }
    let wakeAt = Infinity
    for (const kind of ['direct', 'video', 'shell'] as const) {
      const q = this.bgReady[kind]
      while (q.at < q.list.length) {
        const e = q.list[q.at]
        if (!this.live(e, 'background')) {
          q.at++
          continue
        }
        const job = e.job
        const way = this.wayOf(job)
        if (way === null) {
          q.at++
          this.unqueue(job)
          this.noWay(job)
          continue
        }
        const wayKind: ReadyKind = way === 'direct' ? 'direct' : way === 'video' ? 'video' : 'shell'
        if (wayKind !== kind) {
          // Its way changed (rclone or X: came or went): it waits in the other queue.
          q.at++
          this.toReady(job, false, wayKind)
          continue
        }
        if (driveBlocked || !this.room(job, way, 'background', rate)) break
        if (way !== 'video' && !this.token('background', now, rate)) {
          wakeAt = Math.min(wakeAt, now + this.tokenWait('background', now, rate))
          break
        }
        q.at++
        this.start(job, way, 'background', now)
      }
      if (q.at > 64 && q.at * 2 > q.list.length) {
        q.list = q.list.slice(q.at)
        q.at = 0
      }
    }
    return wakeAt
  }

  private arm(at: number, now: number): void {
    if (!Number.isFinite(at)) return
    if (this.wake !== null && this.wakeAt <= at) return
    if (this.wake !== null) clearTimeout(this.wake)
    this.wakeAt = at
    this.wake = setTimeout(
      () => {
        this.wake = null
        this.wakeAt = Infinity
        this.pump()
      },
      Math.max(0, at - now)
    )
    // A timer must never keep the process alive.
    ;(this.wake as { unref?: () => void }).unref?.()
  }

  /** Background work: is the picture already on the disk? Then it is answered from there and the file is not read. */
  private lookFirst(job: Job): void {
    const disk = this.deps.disk
    const ask = job.asks.find((a): a is ViewAsk => a.to === 'background')
    job.diskLooked = true
    if (!disk || !ask) return this.toReady(job, false)
    job.looking = true
    this.diskLooks++
    void this.fromDisk(disk, job.item, renditionName(ask.px), this.mem).then(() => {
      this.diskLooks--
      job.looking = false
      if (this.waiting.get(job.key) === job) {
        // Asked for by a list that was replaced meanwhile: that ask is gone.
        this.dropAsks(job, (a) => a.to === 'background' && a.round !== this.bgRound)
        if (this.waiting.get(job.key) === job) this.answerKnown(job)
        // Not on the disk: it waits for its read.
        if (this.waiting.get(job.key) === job && job.queued && job.lane === 'background' && job.ready === null) this.toReady(job, false)
      }
      this.pump()
    })
  }

  /** Answers the asks of a waiting job that memory can answer now. */
  private answerKnown(job: Job): void {
    const answered = new Set<Ask>()
    for (const a of job.asks) {
      if (a.to !== 'view' && a.to !== 'background') continue
      const k = this.known(a.px, job.item)
      if (!k || k.url === null) continue
      answered.add(a)
      this.tell(job, a, k.url, 'stored')
    }
    if (answered.size > 0) this.dropAsks(job, (a) => answered.has(a))
  }

  private start(job: Job, way: Way, lane: Lane, now: number): void {
    this.unqueue(job)
    job.sizes = this.sizesFor(job)
    const r: Running = {
      job,
      way,
      lane,
      slot: null,
      over: false,
      generation: this.generation,
      startedAt: now,
      timer: null,
      abort: null,
      holding: 0,
      fetchDone: false,
      videoCounted: false,
      // Prefill counts as background: its reads take the background's tokens, its runs the background's half.
      background: lane === 'background' || lane === 'prefill'
    }
    this.running.set(job.key, r)
    if (lane === 'background') this.bgRunning++
    if (lane === 'upload') this.uploadRunning++
    if (way === 'direct') return this.startDirect(r)
    if (way === 'video') return this.startVideo(r)
    if (way === 'local-decode') return this.startLocal(r)
    const path = way === 'local-shell' ? (job.local as string) : this.deps.xPath(job.item.path)
    if (path === null) {
      this.endRun(r)
      return this.finish(job, null, 'failed', 0)
    }
    this.startShell(r, this.freeSlot(), path)
  }

  /** The run is no longer counted as running (its bytes and its request are released on their own). */
  private endRun(r: Running): void {
    if (r.timer !== null) clearTimeout(r.timer)
    r.timer = null
    if (this.running.get(r.job.key) === r) this.running.delete(r.job.key)
    if (r.slot !== null && this.slots[r.slot] === r) {
      this.slots[r.slot] = null
      if (r.lane === 'background') this.bgShell--
    }
    if (r.lane === 'background') this.bgRunning--
    if (r.lane === 'upload') this.uploadRunning--
    if (r.videoCounted) {
      r.videoCounted = false
      this.videoRunning--
      if (r.background) this.bgVideo--
    }
    r.lane = 'view' // counted out once
  }

  private release(r: Running): void {
    this.bytesHeld -= r.holding
    r.holding = 0
  }

  /**
   * v13.5 P3: the first `bytes` of a vault file (a picture's header, for its size) in one ranged read, under the same
   * token bucket and refusal pause as the thumbnails: one token, as a row in view takes. Null when it can not be read now
   * (no direct read, a pause, no token within HEAD_WAIT_MS, refused, failed). A refusal counts as the thumbnails' do.
   */
  async readHead(item: ThumbItem, bytes: number): Promise<Uint8Array | null> {
    const fetcher = this.deps.fetcher
    if (!fetcher?.head || !fetcher.ready()) return null
    const deadline = Date.now() + HEAD_WAIT_MS
    for (;;) {
      const now = Date.now()
      const rate = this.rate()
      this.bucket.set(rate.perSecond, rate.burst, now)
      if (this.backoff.pausedUntil(now) !== null) return null
      if (this.bucket.take(now)) break
      const wait = this.bucket.waitMs(now)
      if (!Number.isFinite(wait) || now + wait > deadline) return null
      await new Promise((resolve) => setTimeout(resolve, Math.max(10, wait)))
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), HEAD_GIVE_UP_MS)
    ;(timer as { unref?: () => void }).unref?.()
    try {
      const r = await fetcher.head(item.path, { bytes, signal: abort.signal })
      if (r.ok) {
        this.backoff.ok()
        return r.bytes
      }
      if (r.refused) {
        const now = Date.now()
        if (this.backoff.refused(now)) this.pauseBegan = now
        this.pausedNow(now)
      }
      return null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The direct read
  // ---------------------------------------------------------------------------------------------------------------

  private startDirect(r: Running): void {
    const fetcher = this.deps.fetcher as Fetcher
    const size = r.job.item.size
    this.fetching++
    r.holding = size
    this.bytesHeld += size
    r.abort = new AbortController()
    r.timer = setTimeout(() => this.directTimedOut(r), this.directGiveUpMs + Math.ceil(size / (1024 * 1024)) * 1000)
    ;(r.timer as { unref?: () => void }).unref?.()
    let read: Promise<FetchResult>
    try {
      read = fetcher.get(r.job.item.path, { maxBytes: DIRECT_MAX_BYTES, signal: r.abort.signal })
    } catch (e) {
      read = Promise.resolve({ ok: false, refused: false, status: 0, why: String(e) })
    }
    read.then(
      (res) => this.fetched(r, res),
      (e: unknown) => this.fetched(r, { ok: false, refused: false, status: 0, why: String(e) })
    )
  }

  private fetched(r: Running, res: FetchResult): void {
    this.fetching--
    r.fetchDone = true
    if (r.over || !res.ok) {
      this.release(r)
      if (!r.over && !res.ok) {
        if (res.refused) this.refused(r)
        // Not found, an error answer, too big: that file fails the same way next time (review S4). No answer at all
        // (rclone restarting), wrong credentials, cut off: it may work next time.
        else this.windowsWay(r, (res.status >= 400 && res.status !== 401) || res.why === 'too big')
      }
      this.pump()
      return
    }
    this.backoff.ok()
    if (!servedMatches(r.job.item, res.length, res.lastModified)) {
      // The file changed since the listing: nothing is made under its old key (the next listing has the new one), and
      // the old key is not read again (remembered as given up on).
      this.release(r)
      r.over = true
      this.endRun(r)
      this.rememberGiveUp(r.job)
      this.finish(r.job, null, 'failed', Date.now() - r.startedAt)
      this.pump()
      return
    }
    if (!decodable(res.bytes)) {
      this.release(r)
      this.windowsWay(r, true)
      this.pump()
      return
    }
    this.decode(r, res.bytes)
  }

  /** Decodes read bytes in the decode window, within THUMB_DECODE_AT_ONCE and THUMB_DECODE_PIXELS. */
  private decode(r: Running, bytes: Uint8Array, mime?: string): void {
    const size = imageSize(bytes)
    const pixels = size ? size.width * size.height : UNKNOWN_PIXELS
    // A view into a bigger buffer (Node pools small ones) would send all of that buffer to the window: only the file goes.
    const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes)
    const go = (): void => {
      this.decodes++
      this.decodePixels += pixels
      let hung = false
      const hang = setTimeout(() => {
        // This one hangs (a picture made to blow up its decoder, review S6): the decode window is replaced, and the
        // file is not decoded here again.
        hung = true
        try {
          this.deps.decoder.reset()
        } catch {
          /* replaced by the decoder itself */
        }
      }, THUMB_DECODE_HANG_MS)
      ;(hang as { unref?: () => void }).unref?.()
      let made: Promise<Picture[] | null>
      try {
        made = this.deps.decoder.decode(own, mime ?? mimeOf(r.job.name), r.job.sizes)
      } catch (e) {
        made = Promise.reject(e)
      }
      const end = (pictures: Picture[] | null, forGood: boolean): void => {
        clearTimeout(hang)
        this.decodes--
        this.decodePixels -= pixels
        this.release(r)
        this.nextDecode()
        this.decoded(r, pictures, forGood)
      }
      made.then(
        // Answered null: the window could not decode it - it will not next time either.
        (p) => end(Array.isArray(p) && p.length > 0 ? p : null, true),
        // The window died or was replaced (for this file, or for another one that hung).
        () => end(null, hung)
      )
    }
    if (this.decodeFits(pixels)) go()
    else this.decodeQueue.push({ pixels, go })
  }

  private decodeFits(pixels: number): boolean {
    return this.decodes === 0 || (this.decodes < THUMB_DECODE_AT_ONCE && this.decodePixels + pixels <= THUMB_DECODE_PIXELS)
  }

  private nextDecode(): void {
    while (this.decodeQueue.length > 0 && this.decodeFits(this.decodeQueue[0].pixels)) this.decodeQueue.shift()?.go()
  }

  private decoded(r: Running, pictures: Picture[] | null, forGood: boolean): void {
    if (r.over) {
      if (pictures === null && forGood && r.way !== 'local-decode') this.failedForGood(r.job)
      return this.pump()
    }
    if (pictures === null) this.windowsWay(r, forGood)
    else {
      r.over = true
      this.endRun(r)
      this.made(r, pictures)
    }
    this.pump()
  }

  /** A direct read that did not answer in time: it counts as a refusal (Google's refusals make rclone wait and retry). */
  private directTimedOut(r: Running): void {
    if (r.over) return
    // Read but not decoded in time: the decode window is at fault, not Google (it is replaced when the decode hangs).
    if (r.fetchDone) this.windowsWay(r, false)
    else {
      r.abort?.abort()
      this.refused(r, true)
    }
    this.pump()
  }

  /**
   * Refused (or timed out): read again later. Three in a row stop all reads for a minute; what is refused during that
   * stop (or begins it) is read again after it without counting. Outside a stop a file is tried THUMB_MAX_TRIES times,
   * then ends without a picture - never remembered as given up (review S5): the file was fine, Google was not.
   */
  private refused(r: Running, timedOut = false, count = true): void {
    r.over = true
    this.endRun(r)
    const job = r.job
    const now = Date.now()
    // `count` false: the refusals were counted as they came (a video's ranged reads, readRange).
    if (count) {
      if (this.backoff.refused(now)) this.pauseBegan = now
      this.pausedNow(now)
    }
    const paused = this.backoff.pausedUntil(now) !== null
    if (!paused) job.tries++
    if (paused || job.tries < THUMB_MAX_TRIES) return this.requeue(job)
    this.finish(job, null, timedOut ? 'timeout' : 'failed', now - r.startedAt)
  }

  /**
   * The direct read or its decode failed (not a refusal): the Windows way, when there is one. `forGood`: it would fail
   * the same way again (not found, too big, not decodable): remembered for the session (review S4).
   */
  private windowsWay(r: Running, forGood: boolean): void {
    r.over = true
    this.endRun(r)
    r.job.windowsOnly = true
    if (forGood && r.way !== 'local-decode') this.failedForGood(r.job)
    this.requeue(r.job)
  }

  /** A file whose direct read fails for good: the Windows way only from now on, and none at all while X: is not there. */
  private failedForGood(job: Job): void {
    remember(this.directFailed, fileKey(job.item), THUMB_GIVE_UP_MEMORY)
  }

  /** A job no way is open for now (the Windows way is its only one and X: is not there). */
  private noWay(job: Job): void {
    this.finish(job, null, 'failed', 0)
  }

  /** A job tried again: back to the front of its lane, with only the asks still wanted (a newer list or hover drops the rest). */
  private requeue(job: Job): void {
    const stale = (a: Ask): boolean => {
      if (a.to === 'upload') return false
      if (a.to === 'hover') return !this.hovers.has(a)
      if (a.folder !== this.folder) return true
      return a.round !== (a.to === 'view' ? this.viewRound : this.bgRound)
    }
    for (const a of job.asks.filter(stale)) if (a.to === 'hover') a.resolve(null)
    // A row scrolled past while its file was being read keeps its place as background work.
    const moved: ViewAsk[] = []
    for (const a of job.asks) {
      if (a.to !== 'view' || !stale(a)) continue
      const b = this.asBackground(a)
      if (b) moved.push(b)
    }
    job.asks = job.asks.filter((a) => !stale(a))
    for (const b of moved) {
      if (!job.asks.some((x) => x.to === 'background' && x.folder === b.folder && x.css === b.css && x.px === b.px)) job.asks.push(b)
    }
    if (job.asks.length === 0) return
    // Another job of the same key came meanwhile: the asks go with it.
    const other = this.running.get(job.key)?.job ?? this.waiting.get(job.key)
    if (other && other !== job) {
      other.asks.push(...job.asks)
      if (this.waiting.get(other.key) === other) this.queue(other, true)
      return
    }
    this.waiting.set(job.key, job)
    job.queued = false
    this.queue(job, true)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Videos made by ffmpeg from ranged reads (v13.12)
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * One ranged read of a video for the maker (videoThumb.ts), under the token bucket and the refusal pause of every other
   * Drive read for thumbnails: a token for each call (the background's from its own half, as for a file in the list), and
   * none while Google's refusals have stopped the reads. A refusal or a call that takes too long counts as Google's.
   */
  async readRange(path: string, start: number, endInclusive: number, signal: AbortSignal, background = false): Promise<RangeAnswer> {
    const fetcher = this.deps.fetcher
    if (!fetcher?.range || !fetcher.ready()) return { ok: false, refused: false, why: 'no direct read' }
    const lane: Lane = background ? 'background' : 'view'
    for (;;) {
      if (signal.aborted) return { ok: false, refused: false, why: 'aborted' }
      const now = Date.now()
      const rate = this.rate()
      this.bucket.set(rate.perSecond, rate.burst, now)
      this.bgBucket.set(rate.perSecond / 2, bgBurst(rate), now)
      // Stopped: the job is read again after the stop, without counting (the refusal that began it was counted).
      if (this.pausedNow(now) !== null) return { ok: false, refused: true, why: 'paused' }
      if (this.token(lane, now, rate)) break
      const wait = this.tokenWait(lane, now, rate)
      await new Promise((resolve) => setTimeout(resolve, Number.isFinite(wait) ? Math.max(10, Math.min(wait, 1000)) : 1000))
    }
    const ctl = new AbortController()
    const stop = (): void => ctl.abort()
    signal.addEventListener('abort', stop, { once: true })
    let slow = false
    const timer = setTimeout(() => {
      slow = true
      ctl.abort()
    }, THUMB_VIDEO_READ_GIVE_UP_MS)
    ;(timer as { unref?: () => void }).unref?.()
    try {
      const r = await fetcher.range(path, { start, endInclusive, signal: ctl.signal })
      if (r.ok) {
        this.backoff.ok()
        return { ok: true, bytes: r.bytes, length: r.length }
      }
      if (r.refused || slow) {
        const now = Date.now()
        if (this.backoff.refused(now)) this.pauseBegan = now
        this.pausedNow(now)
        return { ok: false, refused: true, why: slow ? 'slow' : r.why }
      }
      return { ok: false, refused: false, why: r.why }
    } catch (e) {
      return { ok: false, refused: false, why: String((e as Error)?.message ?? e) }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  private startVideo(r: Running): void {
    const maker = this.deps.video as VideoMaker
    r.videoCounted = true
    this.videoRunning++
    if (r.background) this.bgVideo++
    r.abort = new AbortController()
    // The ranged reads, the two ffmpeg runs and the decode all lie within this; what is left of it after the frame is
    // read counts as the decode's (directTimedOut).
    r.timer = setTimeout(() => this.directTimedOut(r), THUMB_VIDEO_GIVE_UP_MS)
    ;(r.timer as { unref?: () => void }).unref?.()
    const maxPx = Math.max(...r.job.sizes)
    let made: Promise<VideoMakeResult>
    try {
      made = maker.make(r.job.item, { maxPx, signal: r.abort.signal, background: r.background })
    } catch (e) {
      made = Promise.resolve<VideoMakeResult>({ ok: false, kind: 'error', why: String(e) })
    }
    made.then(
      (res) => this.videoMade(r, res),
      (e: unknown) => this.videoMade(r, { ok: false, kind: 'error', why: String(e) })
    )
  }

  private videoMade(r: Running, res: VideoMakeResult): void {
    if (r.over) return
    if (res.ok) {
      r.fetchDone = true
      this.decode(r, res.png, 'image/png')
      return
    }
    switch (res.kind) {
      case 'refused':
        // Counted already, read by read (readRange): tried again, after the stop when there is one.
        this.refused(r, false, false)
        break
      case 'changed':
        // The file is not the one listed: nothing is made under its old key, nor is it read again for a while.
        r.over = true
        this.endRun(r)
        this.rememberGiveUp(r.job)
        this.finish(r.job, null, 'failed', Date.now() - r.startedAt)
        break
      case 'novideo':
        r.over = true
        this.endRun(r)
        if (!r.job.asks.every((a) => a.to === 'upload')) remember(this.none, fileKey(r.job.item), THUMB_NONE_MEMORY)
        this.finish(r.job, null, 'none', Date.now() - r.startedAt)
        break
      default:
        // No frame could be taken (or ffmpeg would not run): the Windows way, which may know this one. A file ffmpeg
        // found no frame in is not tried by ffmpeg again this session.
        this.windowsWay(r, res.kind === 'noframe')
    }
    this.pump()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The PC copy (T4 a) and the Windows way
  // ---------------------------------------------------------------------------------------------------------------

  private startLocal(r: Running): void {
    const read = this.deps.readLocal as NonNullable<ThumbDeps['readLocal']>
    r.timer = setTimeout(() => {
      if (r.over) return
      r.over = true
      this.endRun(r)
      this.finish(r.job, null, 'timeout', Date.now() - r.startedAt)
      this.pump()
    }, this.directGiveUpMs)
    ;(r.timer as { unref?: () => void }).unref?.()
    let bytes: Promise<Uint8Array | null>
    try {
      bytes = read(r.job.local as string, DIRECT_MAX_BYTES)
    } catch {
      bytes = Promise.resolve(null)
    }
    bytes.then(
      (b) => {
        if (r.over) return
        if (b === null || b.length === 0 || !decodable(b)) {
          this.windowsWay(r, false)
          this.pump()
          return
        }
        this.decode(r, b)
      },
      () => {
        if (r.over) return
        this.windowsWay(r, false)
        this.pump()
      }
    )
  }

  private startShell(r: Running, slot: number, path: string): void {
    this.slots[slot] = r
    r.slot = slot
    if (r.lane === 'background') this.bgShell++
    r.timer = setTimeout(() => this.shellGaveUp(r), this.giveUpMs)
    ;(r.timer as { unref?: () => void }).unref?.()
    let made: Promise<Picture[] | null>
    try {
      made = this.deps.shell.make(slot, path, r.job.sizes)
    } catch (e) {
      made = Promise.reject(e)
    }
    made.then(
      (p) => this.shellDone(r, p, true),
      () => this.shellDone(r, null, false)
    )
  }

  private shellGaveUp(r: Running): void {
    if (r.over) return
    r.over = true
    const slot = r.slot
    // Only while X: is this app's mount: a give-up caused by X: going away says nothing about the file. Nor does one
    // while Google refused (a stop is on, or began while it ran; review S5): it is read again after the stop.
    const now = Date.now()
    const refusing = this.backoff.pausedUntil(now) !== null || this.pauseBegan >= r.startedAt
    const remembered = r.way !== 'local-shell' && r.generation === this.generation && this.deps.mounted() && !refusing
    this.endRun(r)
    if (remembered) this.rememberGiveUp(r.job)
    try {
      if (slot !== null) this.deps.shell.reset(slot)
    } catch {
      // The window is replaced by the maker itself; nothing more to do here.
    }
    this.finish(r.job, null, 'timeout', Date.now() - r.startedAt)
    this.pump()
  }

  /** `answered`: Windows answered (pictures, or null for "none"); false when its window died. */
  private shellDone(r: Running, pictures: Picture[] | null, answered: boolean): void {
    if (r.over) return // given up on: a late answer is never used
    r.over = true
    this.endRun(r)
    // An answer through the drive counts only while it is still this app's mount: else it may be a failure of the drive.
    const ok = answered && (r.way === 'local-shell' || this.deps.mounted())
    const ms = Date.now() - r.startedAt
    if (!ok) {
      // Windows failed or its window died (not "no thumbnail"): once more before the file ends as failed.
      if (!answered && ++r.job.shellTries < THUMB_SHELL_TRIES) this.requeue(r.job)
      else this.finish(r.job, null, 'failed', ms)
    } else if (pictures === null || pictures.length === 0) {
      if (!r.job.asks.every((a) => a.to === 'upload')) remember(this.none, fileKey(r.job.item), THUMB_NONE_MEMORY)
      this.finish(r.job, null, 'none', ms)
    } else this.made(r, pictures)
    this.pump()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Results
  // ---------------------------------------------------------------------------------------------------------------

  /** A hover preview is never remembered as given up on (v13.1): it was asked for by hand, the next hover tries again. */
  private rememberGiveUp(job: Job): void {
    if (job.asks.some((a) => a.to === 'hover' || a.to === 'upload')) return
    this.gaveUp.add(job.key)
  }

  /**
   * The sizes a read makes, set when it starts (v13.3 P1): the renditions, and the big one when the preview setting
   * needs it now or a hover waiting for this file does. Never a read only to add the big one, except for a hover.
   */
  private sizesFor(job: Job): number[] {
    return sizesOf(this.bigNow() || job.asks.some((a) => a.to === 'hover' && a.px === BIG_PX))
  }

  /** The pictures of a job: every one goes to the disk, the asked ones to memory and to their askers. */
  private made(r: Running, pictures: Picture[]): void {
    const job = r.job
    const ms = Date.now() - r.startedAt
    const disk = this.deps.disk
    if (disk) {
      for (const px of job.sizes) {
        const p = pictures.find((x) => x.px === px)
        if (!p) continue
        try {
          void Promise.resolve(disk.put(storeKey(job.item, renditionName(px)), p.data)).catch(() => undefined)
        } catch {
          // Not kept: it is made again another time. A disk that can not be written never stops a thumbnail.
        }
      }
    }
    const fk = fileKey(job.item)
    const again: HoverAsk[] = []
    for (const a of job.asks) {
      if (a.to === 'upload') {
        a.resolve(true)
        continue
      }
      // A hover that needs the big one joined a read that began without it (the setting changed): read again for it.
      if (a.to === 'hover' && !pictures.some((x) => x.px === a.px)) {
        again.push(a)
        continue
      }
      const p = pictureFor(pictures, a.px)
      const url = p ? pictureUrl(p.data) : null
      if (url === null) {
        this.tell(job, a, null, 'failed', ms)
        continue
      }
      ;(a.px === BIG_PX ? this.largeMem : this.mem).set(`${renditionName(a.px)}|${fk}`, url)
      this.tell(job, a, url, 'made', ms)
    }
    job.asks = []
    for (const a of again) {
      if (!this.hovers.has(a) || this.running.has(fk)) {
        this.hovers.delete(a)
        a.resolve(null)
        continue
      }
      const next = this.waiting.get(fk) ?? this.newJob(fk, job.item)
      next.asks.push(a)
      this.queue(next, false)
    }
  }

  /** Every ask of a job that ends without pictures. */
  private finish(job: Job, url: string | null, outcome: ThumbOutcome, ms: number): void {
    for (const a of job.asks) {
      if (a.to === 'upload') a.resolve(false)
      else this.tell(job, a, url, outcome, ms)
    }
    job.asks = []
  }

  /**
   * Tells an asker: a row of the folder on display through onMade, under the file as that row named it (review S3);
   * background work counted in the next batch (no picture, review S1); the hover by its promise (null when it left the folder).
   */
  private tell(job: Job, a: ViewAsk | HoverAsk, url: string | null, outcome: ThumbOutcome, ms?: number): void {
    if (a.to === 'hover') {
      this.hovers.delete(a)
      a.resolve(a.folder === this.folder ? url : null)
      return
    }
    if (a.folder !== this.folder) return
    if (a.to === 'background') return this.countBackground(a.folder, a.css, a.item.path, outcome, ms)
    try {
      this.deps.onMade({ ...a.item, folder: a.folder, url, css: a.css, outcome, ...(ms === undefined ? {} : { ms }) })
    } catch {
      // A failing listener must not stop the queue.
    }
  }

  /**
   * One background answer, into the batch told within THUMB_BG_BATCH_MS (review S1): a count, and the last
   * THUMB_BG_LOG_MAX for the log. A batch is of one folder and css size; another one is told first.
   */
  private countBackground(folder: string, css: number, path: string, outcome: ThumbOutcome, ms?: number): void {
    const b = this.bgBatch
    if (b !== null && (b.folder !== folder || b.css !== css)) this.flushBackground()
    const batch = (this.bgBatch ??= { folder, css, done: 0, log: [] })
    batch.done++
    batch.log.push({ name: path.slice(path.lastIndexOf('/') + 1), outcome, ...(ms === undefined ? {} : { ms }) })
    if (batch.log.length > THUMB_BG_LOG_MAX * 2) batch.log.splice(0, batch.log.length - THUMB_BG_LOG_MAX)
    if (this.bgBatchTimer === null) {
      this.bgBatchTimer = setTimeout(() => this.flushBackground(), THUMB_BG_BATCH_MS)
      ;(this.bgBatchTimer as { unref?: () => void }).unref?.()
    }
  }

  private flushBackground(): void {
    if (this.bgBatchTimer !== null) clearTimeout(this.bgBatchTimer)
    this.bgBatchTimer = null
    const b = this.bgBatch
    this.bgBatch = null
    if (b === null || b.done === 0) return
    if (b.log.length > THUMB_BG_LOG_MAX) b.log = b.log.slice(b.log.length - THUMB_BG_LOG_MAX)
    try {
      this.deps.onBackground?.(b)
    } catch {
      // A failing listener must not stop the queue.
    }
  }
}

function bgBurst(r: ThumbRate): number {
  return Math.max(1, Math.ceil(r.perSecond / 2))
}
