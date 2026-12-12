// Thumbnails kept on this PC (v12.2 B; v13.2 T2): each picture made of a file is one WebP file in the app's `thumbs`
// folder, so that the next visit shows it without reading the file again. A file is named by a hash of what the picture
// was made of (vault path, size, modified time to the whole second, which rendition), so no original name shows in the
// folder. The folder is limited (a setting, 1-8 GB): once it passes the limit, the pictures unused for the longest go (a
// read counts as a use). v13.3 (review S3): the big pictures (1024, and v13.2's hover-made ones) are files of their own
// kind (`.b.webp`); they may hold at most half of the limit, and they go first - the small ones (64 / 256 / 512) only
// when no big one is left and the small ones alone pass the limit. The pictures are stored as they are, not encrypted.
// Nothing here ever fails its caller: a folder that can not be read or written only means that thumbnails are made as before.
import { createHash } from 'node:crypto'
// Through `promises` of node:fs, not node:fs/promises: one object, so a test can watch the calls.
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { MASTER_PX, imageSize, modSecond, pictureMime, pictureUrl, type RenditionName } from './thumbRules'

/** The default limit (설정 > 보관함 > 썸네일 offers 1 / 2 / 4 / 8 GB). */
export const THUMB_STORE_MAX_BYTES = 2 * 1024 * 1024 * 1024
/** A prune goes down to this share of the limit, so that the next write does not prune again. */
const KEEP_SHARE = 0.9
/** The big pictures may hold at most this share of the limit. */
const BIG_SHARE = 0.5
/** A plain file of v13.2 bigger than this may be one of its big hover pictures: its first bytes are looked at, once. */
const LEGACY_BIG_HINT = 32 * 1024

/** What a picture was made of: the file as the listing gives it, and which rendition it is. */
export type ThumbStoreKey = { path: string; size: number; modTime: string; rendition: RenditionName }

export type ThumbStoreStats = { count: number; bytes: number }

/** Whether a rendition is a big one: the 1024, or a preview v13.2 made at its own size (`l<px>`). */
export const isBigRendition = (r: RenditionName): boolean => r.startsWith('l') || Number(r.slice(1)) > MASTER_PX

/**
 * The modified time goes in to the whole second: a picture made from the PC copy at upload matches the listing later.
 * A big one is named `.b.webp` (so that a prune can tell it apart); the small ones keep v13.2's names.
 */
export function thumbFileName(key: ThumbStoreKey): string {
  return `${hashOf(key)}${isBigRendition(key.rendition) ? '.b' : ''}.webp`
}

function hashOf(key: ThumbStoreKey): string {
  const text = JSON.stringify([key.path, key.size, modSecond(key.modTime), key.rendition])
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The store's own files: a picture (a big one `.b`), or one being written. Nothing else in the folder is counted or removed. */
const OWN = /^[0-9a-f]{64}(\.b)?\.(webp|tmp)$/
const isBigFile = (name: string): boolean => /\.b\.(webp|tmp)$/.test(name)
/** The PNG files of v12.2-v13.1: their names can no longer be found (another key), so they go at the start. */
const OLD = /^[0-9a-f]{64}\.png$/

const CLEAR_FAILED = '썸네일을 비우지 못했습니다'

/**
 * v13.4 S5, set from the free space of the disk: 'free' as ever; 'level' (under 5 GB) the folder does not grow — a new
 * picture is still kept, but the oldest go so that the total stays at most what it was when the level began; 'none'
 * (under 2 GB) nothing is written (pictures are still made and shown, only not kept).
 */
export type ThumbGrowth = 'free' | 'level' | 'none'

export class ThumbStore {
  private maxBytes: number
  private keepBytes: number
  private growth: ThumbGrowth = 'free'
  /** The total when 'level' began: the most the folder may hold while it lasts. */
  private levelBytes = 0
  private readonly now: () => number
  /** The running total of the pictures in the folder: set by a look at the folder (start, prune), kept by the writes. */
  private count = 0
  private bytes = 0
  /** Of those, the big pictures' bytes (they may hold BIG_SHARE of the limit). */
  private bigBytes = 0
  /** Writes, prunes and counts run one after another: the total is never changed by two at once. */
  private chain: Promise<unknown> = Promise.resolve()
  /** The marks of a use that are still being written. */
  private touching = new Set<Promise<void>>()

  constructor(
    private readonly dir: string,
    o: { maxBytes?: number; keepBytes?: number; now?: () => number } = {}
  ) {
    this.maxBytes = o.maxBytes ?? THUMB_STORE_MAX_BYTES
    this.keepBytes = o.keepBytes ?? Math.floor(this.maxBytes * KEEP_SHARE)
    this.now = o.now ?? Date.now
  }

  /** Once when the app starts: removes the PNG files of older versions and half-written files, counts, prunes when over. */
  start(): Promise<void> {
    return this.queued(async () => {
      for (const name of await this.names(OLD)) await fsp.unlink(path.join(this.dir, name)).catch(() => undefined)
      await this.prune(true)
    })
  }

  /** A new limit (the setting changed): pruned down to it at once when the folder holds more. */
  setLimit(maxBytes: number): Promise<void> {
    if (!(maxBytes > 0) || maxBytes === this.maxBytes) return Promise.resolve()
    this.maxBytes = maxBytes
    this.keepBytes = Math.floor(maxBytes * KEEP_SHARE)
    return this.queued(async () => {
      if (this.bytes > this.maxBytes || this.bigBytes > this.maxBytes * BIG_SHARE) await this.prune(false)
    })
  }

  get limit(): number {
    return this.maxBytes
  }

  /** v13.4 S5: how the folder may grow now (see ThumbGrowth). Takes effect for the writes after the ones under way. */
  setGrowth(growth: ThumbGrowth): void {
    if (growth === this.growth) return
    // The level is set when the disk first runs low; from 'none' back to 'level' it stays (nothing was written meanwhile).
    const fresh = this.growth === 'free'
    this.growth = growth
    // The level is the total as counted once the writes before this call have ended.
    if (fresh) {
      this.levelBytes = this.bytes
      void this.queued(async () => {
        this.levelBytes = this.bytes
      })
    }
  }

  get growthMode(): ThumbGrowth {
    return this.growth
  }

  /** The stored picture as a data URL, or null when there is none (or it can not be read). Marks it as used now. */
  async get(key: ThumbStoreKey): Promise<string | null> {
    let file = path.join(this.dir, thumbFileName(key))
    let data: Buffer
    try {
      data = await fsp.readFile(file)
    } catch {
      // A v13.2 hover picture not renamed yet (start() renames those it finds) keeps its plain name.
      if (!key.rendition.startsWith('l')) return null
      file = path.join(this.dir, `${hashOf(key)}.webp`)
      try {
        data = await fsp.readFile(file)
      } catch {
        return null
      }
    }
    const url = data.length === 0 ? null : pictureUrl(data)
    if (url === null) {
      // A file a power cut left empty (or damaged) would show as a broken picture for ever: it goes and is made again.
      void this.queued(async () => {
        await fsp.unlink(file)
        this.count = Math.max(0, this.count - 1)
        this.bytes = Math.max(0, this.bytes - data.length)
        if (isBigFile(path.basename(file))) this.bigBytes = Math.max(0, this.bigBytes - data.length)
      })
      return null
    }
    const at = new Date(this.now())
    const touch: Promise<void> = fsp
      .utimes(file, at, at)
      .catch(() => undefined)
      .finally(() => this.touching.delete(touch))
    this.touching.add(touch)
    return url
  }

  /** v13.14: whether the picture is kept, without reading it or marking it as used (the prefill's look). */
  has(key: ThumbStoreKey): Promise<boolean> {
    return exists(path.join(this.dir, thumbFileName(key)))
  }

  /** Keeps a made picture (WebP, or PNG / JPEG; anything else is not kept). Prunes when the total passes the limit. */
  put(key: ThumbStoreKey, data: Uint8Array): Promise<void> {
    if (!(data instanceof Uint8Array) || data.length === 0 || pictureMime(data) === null) return Promise.resolve()
    // v13.4 S5: the disk is nearly full: nothing is written.
    if (this.growth === 'none') return Promise.resolve()
    return this.queued(async () => {
      if (this.growth === 'none') return
      // While the disk is low the folder does not grow: a picture that would take it past the level is not kept.
      if (this.growth === 'level' && this.bytes + data.length > this.levelBytes) return
      const file = path.join(this.dir, thumbFileName(key))
      // Already kept: written once, counted once.
      if (await exists(file)) return
      await fsp.mkdir(this.dir, { recursive: true })
      // Written beside its place and moved in: a crash never leaves half a picture under the name.
      const tmp = file.replace(/\.webp$/, '.tmp')
      await fsp.writeFile(tmp, data)
      await fsp.rename(tmp, file)
      this.count++
      this.bytes += data.length
      if (isBigRendition(key.rendition)) this.bigBytes += data.length
      if (this.bytes > this.maxBytes || this.bigBytes > this.maxBytes * BIG_SHARE) await this.prune(false)
    })
  }

  /** How many pictures are kept and how much room they take (after the count of start, when that is still running). */
  async stats(): Promise<ThumbStoreStats> {
    await this.queued(async () => undefined)
    return { count: this.count, bytes: this.bytes }
  }

  /** [썸네일 비우기]: removes every picture of the folder. Rejects (with what is left counted) when one can not be removed. */
  async clear(): Promise<ThumbStoreStats> {
    let failure: unknown
    await this.queued(async () => {
      for (const name of [...(await this.names(OWN)), ...(await this.names(OLD))]) {
        try {
          await fsp.unlink(path.join(this.dir, name))
        } catch (e) {
          if ((e as NodeJS.ErrnoException | null)?.code !== 'ENOENT') failure = e
        }
      }
      // What could not be removed is still there, and is counted.
      await this.prune(false)
    })
    if (failure !== undefined) throw new Error(`${CLEAR_FAILED}: ${String((failure as Error)?.message ?? failure)}`)
    return { count: this.count, bytes: this.bytes }
  }

  /** Everything started so far has ended (for closing the app, and for tests). */
  async settled(): Promise<void> {
    await this.chain
    await Promise.all([...this.touching])
  }

  /** Runs `work` after the works before it. Its failure is swallowed: the store never fails its caller. */
  private queued(work: () => Promise<void>): Promise<void> {
    const next = this.chain.then(work).catch(() => undefined)
    this.chain = next
    return next
  }

  /** The names in the folder that match `pattern`; none when the folder is not there or can not be read. */
  private async names(pattern: RegExp): Promise<string[]> {
    try {
      return (await fsp.readdir(this.dir)).filter((name) => pattern.test(name))
    } catch {
      return []
    }
  }

  /**
   * A look at the whole folder: the totals are set from what is really there. Then (review S3) the big pictures go
   * first, unused for the longest first: down to 90 % of their share when they hold more than BIG_SHARE of the limit,
   * and further, while the whole folder is over the limit, until none is left. The small pictures go (unused for the
   * longest first, down to `keepBytes`) only when they alone pass the limit. `tidy` (the start): half-written files
   * of an earlier run are removed too, and v13.2's big hover pictures are found by their size and renamed `.b.webp`.
   */
  private async prune(tidy: boolean): Promise<void> {
    type Kept = { file: string; bytes: number; used: number }
    const big: Kept[] = []
    const small: Kept[] = []
    for (const name of await this.names(OWN)) {
      let file = path.join(this.dir, name)
      if (name.endsWith('.tmp')) {
        if (tidy) await fsp.unlink(file).catch(() => undefined)
        continue
      }
      try {
        const st = await fsp.stat(file)
        if (!st.isFile()) continue
        let isBig = isBigFile(name)
        if (!isBig && tidy && st.size > LEGACY_BIG_HINT && (await this.bigPicture(file))) {
          const renamed = file.replace(/\.webp$/, '.b.webp')
          await fsp.rename(file, renamed)
          file = renamed
          isBig = true
        }
        ;(isBig ? big : small).push({ file, bytes: st.size, used: st.mtimeMs })
      } catch {
        /* gone meanwhile, or unreadable: not counted */
      }
    }
    const sum = (l: Kept[]): number => l.reduce((n, f) => n + f.bytes, 0)
    let bigBytes = sum(big)
    let smallBytes = sum(small)
    let count = big.length + small.length
    const drop = async (f: Kept): Promise<boolean> => {
      try {
        await fsp.unlink(f.file)
        count--
        return true
      } catch {
        return false // held open by another program: it stays, and stays counted
      }
    }
    big.sort((a, b) => a.used - b.used)
    const max = this.maxBytes
    const keep = this.keepBytes
    const bigShare = max * BIG_SHARE
    const bigKeep = Math.floor(bigShare * KEEP_SHARE)
    const overAll = bigBytes + smallBytes > max
    if (bigBytes > bigShare || overAll) {
      for (const f of big) {
        const total = bigBytes + smallBytes
        if (bigBytes <= bigKeep && (!overAll || total <= keep)) break
        if (await drop(f)) bigBytes -= f.bytes
      }
    }
    if (smallBytes > max) {
      small.sort((a, b) => a.used - b.used)
      for (const f of small) {
        if (bigBytes + smallBytes <= keep) break
        if (await drop(f)) smallBytes -= f.bytes
      }
    }
    this.count = count
    this.bytes = bigBytes + smallBytes
    this.bigBytes = bigBytes
  }

  /** Whether a stored file is a big picture (its long side over the master), by its first bytes. */
  private async bigPicture(file: string): Promise<boolean> {
    let h: Awaited<ReturnType<typeof fsp.open>> | undefined
    try {
      h = await fsp.open(file, 'r')
      const head = Buffer.alloc(64)
      const { bytesRead } = await h.read(head, 0, 64, 0)
      const size = imageSize(head.subarray(0, bytesRead))
      return size !== null && Math.max(size.width, size.height) > MASTER_PX
    } catch {
      return false
    } finally {
      await h?.close().catch(() => undefined)
    }
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file)
    return true
  } catch {
    return false
  }
}
