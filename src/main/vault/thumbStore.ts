// Thumbnails kept on this PC (v12.2 B; v13.2 T2): each picture made of a file is one WebP file in the app's `thumbs`
// folder, so that the next visit shows it without reading the file again. A file is named by a hash of what the picture
// was made of (vault path, size, modified time to the whole second, which rendition), so no original name shows in the
// folder. The folder is limited (a setting, 1-8 GB): once it passes the limit, the pictures unused for the longest go (a
// read counts as a use). The pictures are stored as they are, not encrypted. Nothing here ever fails its caller: a
// folder that can not be read or written only means that thumbnails are made as before.
import { createHash } from 'node:crypto'
// Through `promises` of node:fs, not node:fs/promises: one object, so a test can watch the calls.
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { modSecond, pictureMime, pictureUrl, type RenditionName } from './thumbRules'

/** The default limit (설정 > 보관함 > 썸네일 offers 1 / 2 / 4 / 8 GB). */
export const THUMB_STORE_MAX_BYTES = 2 * 1024 * 1024 * 1024
/** A prune goes down to this share of the limit, so that the next write does not prune again. */
const KEEP_SHARE = 0.9

/** What a picture was made of: the file as the listing gives it, and which rendition it is. */
export type ThumbStoreKey = { path: string; size: number; modTime: string; rendition: RenditionName }

export type ThumbStoreStats = { count: number; bytes: number }

/** The modified time goes in to the whole second: a picture made from the PC copy at upload matches the listing later. */
export function thumbFileName(key: ThumbStoreKey): string {
  const text = JSON.stringify([key.path, key.size, modSecond(key.modTime), key.rendition])
  return `${createHash('sha256').update(text, 'utf8').digest('hex')}.webp`
}

/** The store's own files: a picture, or one being written. Nothing else in the folder is counted or removed. */
const OWN = /^[0-9a-f]{64}\.(webp|tmp)$/
/** The PNG files of v12.2-v13.1: their names can no longer be found (another key), so they go at the start. */
const OLD = /^[0-9a-f]{64}\.png$/

const CLEAR_FAILED = '썸네일을 비우지 못했습니다'

export class ThumbStore {
  private maxBytes: number
  private keepBytes: number
  private readonly now: () => number
  /** The running total of the pictures in the folder: set by a look at the folder (start, prune), kept by the writes. */
  private count = 0
  private bytes = 0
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
      if (this.bytes > this.maxBytes) await this.prune(false)
    })
  }

  get limit(): number {
    return this.maxBytes
  }

  /** The stored picture as a data URL, or null when there is none (or it can not be read). Marks it as used now. */
  async get(key: ThumbStoreKey): Promise<string | null> {
    const file = path.join(this.dir, thumbFileName(key))
    let data: Buffer
    try {
      data = await fsp.readFile(file)
    } catch {
      return null
    }
    const url = data.length === 0 ? null : pictureUrl(data)
    if (url === null) {
      // A file a power cut left empty (or damaged) would show as a broken picture for ever: it goes and is made again.
      void this.queued(async () => {
        await fsp.unlink(file)
        this.count = Math.max(0, this.count - 1)
        this.bytes = Math.max(0, this.bytes - data.length)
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

  /** Keeps a made picture (WebP, or PNG / JPEG; anything else is not kept). Prunes when the total passes the limit. */
  put(key: ThumbStoreKey, data: Uint8Array): Promise<void> {
    if (!(data instanceof Uint8Array) || data.length === 0 || pictureMime(data) === null) return Promise.resolve()
    return this.queued(async () => {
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
      if (this.bytes > this.maxBytes) await this.prune(false)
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
   * A look at the whole folder: the total is set from what is really there, and when that is over the limit the
   * pictures unused for the longest are removed until `keepBytes` or less are left. `tidy`: half-written files of an
   * earlier run are removed too (only at the start: later one may be a write under way).
   */
  private async prune(tidy: boolean): Promise<void> {
    const kept: { file: string; bytes: number; used: number }[] = []
    for (const name of await this.names(OWN)) {
      const file = path.join(this.dir, name)
      if (name.endsWith('.tmp')) {
        if (tidy) await fsp.unlink(file).catch(() => undefined)
        continue
      }
      try {
        const st = await fsp.stat(file)
        if (st.isFile()) kept.push({ file, bytes: st.size, used: st.mtimeMs })
      } catch {
        /* gone meanwhile, or unreadable: not counted */
      }
    }
    let bytes = kept.reduce((n, f) => n + f.bytes, 0)
    let count = kept.length
    if (bytes > this.maxBytes) {
      kept.sort((a, b) => a.used - b.used)
      for (const f of kept) {
        if (bytes <= this.keepBytes) break
        try {
          await fsp.unlink(f.file)
          bytes -= f.bytes
          count--
        } catch {
          /* held open by another program: it stays, and stays counted */
        }
      }
    }
    this.count = count
    this.bytes = bytes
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
