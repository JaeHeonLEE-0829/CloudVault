// Fast path for big files. rclone's MEGA reader pulls one file through a single slow stream; MEGA's own
// client is many times faster and checks each finished file against MEGA's checksum. So big files are
// downloaded by that client into a size-capped local staging folder, then encrypted and uploaded by rclone,
// and the local copy is removed.
//
// This is only an accelerator. It never decides that a folder is complete: after it returns, the queue runs
// the ordinary copy over the same folder, which moves whatever is left and confirms nothing is missing.
// Anything the fast path is unsure about is therefore simply skipped, never guessed.
import path from 'node:path'
import { buildStageMove } from '../rclone/commands'
import { sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { transferringOf } from '../rclone/stats'
import { stageFs } from '../stagefs'
import type { TransferStats } from '../../shared/types'

// Staged files keep their MEGA names, and Electron's own fs reads any file named *.asar as a folder.
const { existsSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync } = stageFs

export interface Downloader {
  /**
   * Queues `remotePath` (absolute, '/'-separated, in the source cloud) for download into `localDir`.
   * Must give up promptly once `shouldStop` turns true.
   */
  start(remotePath: string, localDir: string, shouldStop?: () => boolean): Promise<void>
  /** Drops every queued and running download. */
  cancelAll(): Promise<void>
  /** Optional: the client's own view of its downloads, by source path (a download can fail after `start`). */
  status?(shouldStop?: () => boolean): Promise<Map<string, { tag: string; state: string }> | undefined>
  /** Optional: cancels one download by the tag `status` reported. */
  cancel?(tag: string): Promise<void>
}

export type FastProgress = {
  totalFiles: number
  totalBytes: number
  doneFiles: number
  doneBytes: number
  downloading: number
  uploading: number
  stagedBytes: number
  capBytes: number
  /** Big files left for the ordinary copy (unsuitable name, too large for the disk, download failed...). */
  left: number
  stats?: TransferStats
}

export type FastResult = {
  stopped: boolean
  doneFiles: number
  doneBytes: number
  left: number
  /** Set when an upload failed in a way the queue has to react to (daily limit, sign-in expired, drive full). */
  error?: string
}

export type FastOptions = {
  rc: RcCaller
  downloader: Downloader
  /**
   * The source folder's files with their exact sizes and original dates. The dates matter: a download
   * only counts as finished once the local file carries exactly that date. For MEGA this is the official
   * client's own listing (rclone's MEGA reader reports upload dates instead).
   */
  listSource?: () => Promise<{ path: string; size: number; modTime: number }[]>
  /** Alternative to `listSource`: an rclone remote that reports original dates (used by the tests). */
  listFs?: string
  /** e.g. 'gcrypt:사진' */
  destFs: string
  /** Folder of the item inside the source cloud, as the downloader addresses it: '/사진', or '' for the top. */
  remoteRoot: string
  /** Parent of every staging folder; moves are only allowed from inside it. */
  stageRoot: string
  /** Staging folder of this item, inside `stageRoot`. */
  stageDir: string
  capBytes: number
  /**
   * Optional second staging place, normally on another drive, used only for files larger than the cap.
   * Such a file would otherwise need the main drive to have room for all of it.
   */
  bigStage?: { root: string; dir: string }
  protectedRemotes: string[]
  rootFilesOnly?: boolean
  shouldStop: () => boolean
  onProgress?: (p: FastProgress) => void
  /** Returns the kind of an upload error; anything but 'other' ends the fast path with that error. */
  classify?: (message: string) => string
  /** An upload error that passes within minutes (per-minute rate limit): retried later, not counted. */
  transient?: (message: string) => boolean
  /** Wait before retrying an upload that hit such a limit (default 30 s). */
  retryDelayMs?: number
  /**
   * Waits after consecutive failed download starts (the client restarting or reloading the account answers
   * "Not logged in." for minutes). Once they are used up, the fast path gives up on the item.
   */
  startRetryDelaysMs?: number[]
  /** How often the client is asked about downloads that have not finished (default 60 s). */
  statusEveryMs?: number
  /** A download not finished after this long is cancelled and left to the ordinary copy (default 20 min + 1 MiB/s). */
  downloadDeadlineMs?: (size: number) => number
  minSize?: number
  maxDownloads?: number
  maxUploads?: number
  /** Disk space that must stay free while a file larger than the cap is staged on its own. */
  reserveBytes?: number
  /** Disk space that must stay free while ordinary big files are staged (default 4 GB). */
  minFreeBytes?: number
  pollMs?: number
  /** No new bytes on disk and nothing finished for this long: the downloader is considered stuck. */
  stallMs?: number
  /** How long a full-size file may take to receive its original date before it is distrusted. */
  dateGraceMs?: number
  freeBytes?: (dir: string) => number
}

type Entry = { Path: string; Size: number; ModTime: string; IsDir: boolean }
type BigFile = {
  path: string
  size: number
  modTime: number
  sizeSeenAt?: number
  tries: number
  big?: boolean
  /** Uploads turned away by a passing rate limit; such a file is not uploaded again before `notBefore`. */
  throttled?: number
  notBefore?: number
  startedAt?: number
}

/** A download the client reports as failed is tried this many times in all before it is left to the ordinary copy. */
const MAX_CLIENT_FAILURES = 2

/** A file that keeps hitting the per-minute limit this often is handed to the ordinary copy after all. */
const MAX_THROTTLED = 20

const MB = 1024 * 1024
const GB = 1024 * MB

/**
 * Files at least this big go through the fast path; smaller ones are left to the ordinary copy.
 * 8 MiB, measured on 2026-11-27: while MEGA's client downloads, rclone's single MEGA stream drops to about
 * 270 KB/s, so a 50 MB file held one of the small-file slots for minutes (1,649 such files in one folder
 * alone). Below 8 MiB a file is one request to Drive and the per-file wait dominates, not bandwidth.
 */
export const BIG_FILE_MIN = 8 * MB

// Windows can not hold these names; the ordinary copy streams such files without touching the disk.
// Also refused: rclone's quote mark (‛), its stand-ins for control characters (␀...␟, ␡), and fullwidth
// forms that have no safe local reading (／ ＼, or ． ␠ at the end of a name).
const BAD_SEGMENT = /[<>:"|?*\\\x00-\x1f‛␀-␟␡／＼]|[. ．␠]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

// rclone reads these fullwidth characters in a LOCAL name as the ASCII ones (its Windows encoding), so a
// staged file must be addressed by the ASCII form. The vault keeps the original name.
const FULLWIDTH: Record<string, string> = {
  '：': ':',
  '＊': '*',
  '？': '?',
  '＂': '"',
  '＜': '<',
  '＞': '>',
  '｜': '|'
}

/** The name rclone's local backend gives a staged file that was written under `relPath`. */
export function localRemote(relPath: string): string {
  return relPath.replace(/[：＊？＂＜＞｜]/g, (c) => FULLWIDTH[c])
}

export function fitsLocal(relPath: string, stageDir: string): boolean {
  if (relPath.split('/').some((s) => s === '' || s === '..' || BAD_SEGMENT.test(s))) return false
  // "C：..." would read as a drive letter once mapped back to ASCII.
  if (/^[A-Za-z]:/.test(localRemote(relPath))) return false
  return stageDir.length + 1 + relPath.length < 240
}

/** A file whose download can not be started this many times is left to the ordinary copy. */
const MAX_START_TRIES = 3

/** Removes what other items left in an app-owned staging root (only one item runs at a time). */
function clearOtherItems(root: string, keep: string): void {
  if (path.basename(root) !== 'cloudvault-stage') return // never anything but our own folder
  let names: string[] = []
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  for (const n of names) {
    const p = path.join(root, n)
    if (path.resolve(p).toLowerCase() === path.resolve(keep).toLowerCase()) continue
    try {
      rmSync(p, { recursive: true, force: true })
    } catch {
      /* still in use: next time */
    }
  }
}

function diskFree(dir: string): number {
  const s = statfsSync(dir)
  return Number(s.bavail) * Number(s.bsize)
}

function treeSize(dir: string): number {
  let total = 0
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  for (const n of names) {
    const p = path.join(dir, n)
    try {
      const st = statSync(p)
      total += st.isDirectory() ? treeSize(p) : st.size
    } catch {
      /* vanished between listing and stat */
    }
  }
  return total
}

async function listFiles(rc: RcCaller, fs: string, recurse: boolean, minSize: number): Promise<Entry[]> {
  try {
    const r = await rc<{ list: Entry[] }>('operations/list', {
      fs,
      remote: '',
      opt: { recurse, filesOnly: true, noMimeType: true }
    })
    return (r.list ?? []).filter((e) => !e.IsDir && e.Size >= minSize)
  } catch (e: any) {
    if (/directory not found/i.test(String(e?.message ?? e))) return []
    throw e
  }
}

type SourceEntry = { path: string; size: number; modTime: number }

async function sourceFiles(o: FastOptions, recurse: boolean, minSize: number): Promise<SourceEntry[]> {
  if (o.listSource) return (await o.listSource()).filter((e) => e.size >= minSize)
  if (!o.listFs) throw new Error('fast path: no source listing')
  const list = await listFiles(o.rc, o.listFs, recurse, minSize)
  return list.map((e) => ({
    path: e.Path,
    size: e.Size,
    modTime: Date.parse(e.ModTime)
  }))
}

/**
 * Big files of the source that the vault does not hold yet. Compared by path and size only: files the
 * ordinary copy stored carry MEGA's upload date, files stored through here carry the original date.
 */
export async function missingBigFiles(
  rc: RcCaller,
  src: SourceEntry[],
  destFs: string,
  recurse: boolean,
  minSize: number
): Promise<BigFile[]> {
  const dst = await listFiles(rc, destFs, recurse, minSize)
  const have = new Map(dst.map((e) => [e.Path, e.Size]))
  const seen = new Map<string, number>()
  for (const e of src) {
    const k = e.path.normalize('NFC').toLowerCase()
    seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  const out: BigFile[] = []
  for (const e of src) {
    // Two names that differ only by case (or appear twice) would collide in a Windows folder.
    if (seen.get(e.path.normalize('NFC').toLowerCase()) !== 1) continue
    if (have.get(e.path) === e.size) continue
    if (!Number.isFinite(e.modTime)) continue
    out.push({ path: e.path, size: e.size, modTime: e.modTime, tries: 0 })
  }
  return out
}

export async function runFast(o: FastOptions): Promise<FastResult> {
  const minSize = o.minSize ?? BIG_FILE_MIN
  const maxDownloads = o.maxDownloads ?? 6
  const maxUploads = o.maxUploads ?? 6
  const reserve = o.reserveBytes ?? 8 * GB
  const minFree = o.minFreeBytes ?? 4 * GB
  const pollMs = o.pollMs ?? 2000
  const stallMs = o.stallMs ?? 10 * 60000
  const dateGraceMs = o.dateGraceMs ?? 60000
  const freeBytes = o.freeBytes ?? diskFree
  const classify = o.classify ?? (() => 'other')
  const transient = o.transient ?? (() => false)
  const retryDelayMs = o.retryDelayMs ?? 30000
  const startDelays = o.startRetryDelaysMs ?? [15000, 30000, 60000, 120000, 240000]
  const statusEveryMs = o.statusEveryMs ?? 60000
  const deadline = o.downloadDeadlineMs ?? ((size: number) => 20 * 60000 + (size / MB) * 1000)
  // Files other items left behind (an item that ended another way) would otherwise take up the disk for good.
  clearOtherItems(o.stageRoot, o.stageDir)
  if (o.bigStage) clearOtherItems(o.bigStage.root, o.bigStage.dir)
  const group = `fast-${Date.now()}`

  const result: FastResult = {
    stopped: false,
    doneFiles: 0,
    doneBytes: 0,
    left: 0
  }
  const source = await sourceFiles(o, !o.rootFilesOnly, minSize)
  if (o.shouldStop()) return { ...result, stopped: true }
  const missing = await missingBigFiles(o.rc, source, o.destFs, !o.rootFilesOnly, minSize)
  const main = { root: o.stageRoot, dir: o.stageDir }
  // A second drive that can not be used (unplugged, read-only, a file in the way) is simply not used:
  // it must never take the fast path down for the files the main folder can hold.
  let bigStage = o.bigStage
  if (bigStage) {
    try {
      mkdirSync(bigStage.dir, { recursive: true })
    } catch {
      bigStage = undefined
    }
  }
  const places = bigStage ? [main, bigStage] : [main]
  const home = (f: BigFile): { root: string; dir: string } => (f.big && bigStage ? bigStage : main)
  for (const f of missing) f.big = !!bigStage && f.size > o.capBytes
  const todo = missing.filter((f) => fitsLocal(f.path, home(f).dir))
  result.left = missing.length - todo.length
  if (!todo.length) return result

  const localOf = (f: BigFile): string => path.join(home(f).dir, ...f.path.split('/'))
  const complete = (f: BigFile): boolean => {
    try {
      const st = statSync(localOf(f))
      return st.size === f.size && Math.abs(st.mtimeMs - f.modTime) <= 2000
    } catch {
      return false
    }
  }

  // Whatever an earlier run left queued must not keep filling the disk behind our back.
  await o.downloader.cancelAll().catch(() => undefined)
  mkdirSync(main.dir, { recursive: true })

  // Finished files from an interrupted run are uploaded as they are; everything else in the folder is debris.
  const ready: BigFile[] = todo.filter(complete)
  const keep = new Set(ready.map((f) => path.resolve(localOf(f)).toLowerCase()))
  const sweep = (dir: string): void => {
    for (const n of readdirSync(dir)) {
      const p = path.join(dir, n)
      if (statSync(p).isDirectory()) sweep(p)
      else if (!keep.has(path.resolve(p).toLowerCase())) rmSync(p, { force: true })
    }
  }
  sweep(main.dir)
  if (bigStage) {
    try {
      sweep(bigStage.dir)
    } catch {
      /* leftovers on the second drive only cost space there */
    }
  }

  // Small before large, so a file bigger than the cap waits until the folder is otherwise empty.
  const queue = todo.filter((f) => !ready.includes(f)).sort((a, b) => a.size - b.size)
  const downloading = new Map<string, BigFile>()
  const uploads = new Map<number, BigFile>()
  let staged = ready.reduce((n, f) => n + f.size, 0)
  const totalFiles = todo.length
  const totalBytes = todo.reduce((n, f) => n + f.size, 0)
  let lastProgress = Date.now()
  let lastDiskBytes = -1
  let lastDiskCheck = 0
  let fatal: string | undefined

  const report = async (): Promise<void> => {
    if (!o.onProgress) return
    const s: any = await o.rc('core/stats', { group }).catch(() => undefined)
    const bytes = Math.max(result.doneBytes, Math.min(totalBytes, s?.bytes ?? 0))
    const speed = s?.speed ?? 0
    o.onProgress({
      totalFiles,
      totalBytes,
      doneFiles: result.doneFiles,
      doneBytes: result.doneBytes,
      downloading: downloading.size,
      uploading: uploads.size,
      stagedBytes: staged,
      capBytes: o.capBytes,
      left: result.left,
      stats: {
        bytes,
        totalBytes,
        speed,
        eta: speed > 0 ? Math.round((totalBytes - bytes) / speed) : null,
        transfers: result.doneFiles,
        totalTransfers: totalFiles,
        errors: 0,
        transferring: transferringOf(s)
      }
    })
  }

  const dropLocal = (f: BigFile): void => {
    rmSync(localOf(f), { force: true })
  }

  /** Stops every upload and waits (briefly) until rclone reports each one as ended. */
  const stopUploads = async (): Promise<void> => {
    const ids = [...uploads.keys()]
    for (const jobid of ids) await o.rc('job/stop', { jobid }).catch(() => undefined)
    for (const jobid of ids) {
      for (let i = 0; i < 50; i++) {
        const st = await o.rc<JobStatus>('job/status', { jobid }).catch(() => undefined)
        if (!st || st.finished) break
        await sleep(200)
      }
    }
    uploads.clear()
  }

  const safeFree = (dir: string): number => {
    try {
      return freeBytes(dir)
    } catch {
      return 0 // drive unplugged or unreadable: nothing may be staged there
    }
  }

  let startFailures = 0
  let startBlockedUntil = 0
  let lastStartError = ''
  let gaveUp = false
  let lastStatus = 0

  try {
    for (;;) {
      if (o.shouldStop()) {
        await o.downloader.cancelAll().catch(() => undefined)
        await stopUploads()
        result.stopped = true
        return result
      }

      // 1. Start downloads while they fit under the cap.
      while (!fatal && !gaveUp && queue.length && downloading.size < maxDownloads && Date.now() >= startBlockedUntil) {
        if (o.shouldStop()) break
        const f = queue[0]
        const pendingWrite = [...downloading.values()].reduce((n, d) => n + d.size, 0)
        const free = safeFree(home(f).dir)
        if (staged + f.size > o.capBytes) {
          if (staged > 0) break // wait for uploads to drain the folder
          // Larger than the cap on its own: only when the disk can really take it.
          if (free - f.size < reserve) {
            queue.shift()
            result.left++
            continue
          }
        } else if (free - pendingWrite - f.size < minFree) {
          if (staged > 0) break
          queue.shift()
          result.left++
          continue
        }
        queue.shift()
        const dir = path.dirname(localOf(f))
        mkdirSync(dir, { recursive: true })
        try {
          await o.downloader.start(`${o.remoteRoot}/${f.path}`, dir, o.shouldStop)
          staged += f.size
          f.startedAt = Date.now()
          downloading.set(f.path, f)
          startFailures = 0
        } catch (e: any) {
          if (o.shouldStop()) {
            queue.unshift(f)
            break
          }
          lastStartError = String(e?.message ?? e)
          f.tries++
          if (f.tries < MAX_START_TRIES)
            queue.push(f) // again later, after the others
          else result.left++
          if (++startFailures <= startDelays.length) {
            // Most often the client is restarting or reloading the account: give it time.
            startBlockedUntil = Date.now() + startDelays[startFailures - 1]
          } else {
            // The downloader itself is not working: leave every remaining file to the ordinary copy,
            // but still finish what is already downloading or uploading.
            gaveUp = true
            result.left += queue.length
            queue.length = 0
            result.error = `MEGA 공식 도구가 받기를 시작하지 못했습니다: ${lastStartError.slice(0, 200)}`
          }
          break // look after uploads and a possible pause before trying again
        }
      }

      // 2. A download is finished when the file has its full size AND its original date:
      //    the client sets the date last, after it has verified the content.
      const now = Date.now()
      for (const [p, f] of downloading) {
        if (complete(f)) {
          downloading.delete(p)
          ready.push(f)
          lastProgress = now
          continue
        }
        let size = -1
        try {
          size = statSync(localOf(f)).size
        } catch {
          /* still under its temporary name */
        }
        if (size === f.size) {
          f.sizeSeenAt ??= now
          if (now - f.sizeSeenAt > dateGraceMs) {
            // Full size but never dated: not known to be verified, so not uploaded.
            downloading.delete(p)
            dropLocal(f)
            staged -= f.size
            result.left++
          }
        }
      }

      // 2b. A download can still fail inside the client after it was queued (a file MEGA took down, a
      //     damaged key...), or crawl. Such a file would keep its slot and its share of the cap for good.
      if (downloading.size && o.downloader.status && Date.now() - lastStatus >= statusEveryMs) {
        lastStatus = Date.now()
        const states = await o.downloader.status(o.shouldStop).catch(() => undefined)
        for (const [p, f] of [...downloading]) {
          if (complete(f)) continue
          const st = states?.get(`${o.remoteRoot}/${f.path}`)
          // Right after a start the list may still show an older, cancelled transfer of the same file.
          const oldEnough = f.startedAt !== undefined && Date.now() - f.startedAt >= statusEveryMs
          const failed = oldEnough && !!st && (st.state === 'FAILED' || st.state === 'CANCELLED')
          const tooSlow = f.startedAt !== undefined && Date.now() - f.startedAt > deadline(f.size)
          if (!failed && !tooSlow) continue
          if (!failed && st && o.downloader.cancel) await o.downloader.cancel(st.tag).catch(() => undefined)
          downloading.delete(p)
          dropLocal(f)
          staged -= f.size
          f.tries++
          if (failed && f.tries < MAX_CLIENT_FAILURES)
            queue.push(f) // once more, later
          else result.left++
          lastProgress = Date.now()
        }
      }

      // 3. Upload finished files. One rclone process does all of them, so folders are created once.
      while (!fatal && ready.length && uploads.size < maxUploads) {
        const i = ready.findIndex((r) => !r.notBefore || r.notBefore <= Date.now())
        if (i < 0) break // everything ready is waiting out a rate limit
        const [f] = ready.splice(i, 1)
        const cmd = buildStageMove({
          stageRoot: home(f).root,
          srcDir: home(f).dir,
          srcRemote: localRemote(f.path),
          dstFs: o.destFs,
          dstRemote: f.path,
          protectedRemotes: o.protectedRemotes,
          group
        })
        const { jobid } = await o.rc<{ jobid: number }>(cmd.path, cmd.params)
        uploads.set(jobid, f)
      }

      // 4. Collect upload results.
      for (const [jobid, f] of [...uploads]) {
        let st: JobStatus
        try {
          st = await o.rc<JobStatus>('job/status', { jobid })
        } catch (e: any) {
          if (!/job not found/i.test(String(e?.message ?? e))) throw e
          // rclone forgets a finished job after a minute. The move deletes the local copy only once the
          // upload is stored, so the local file tells how it ended.
          st = {
            finished: true,
            success: !existsSync(localOf(f)),
            error: 'upload result was no longer known'
          }
        }
        if (!st.finished) continue
        uploads.delete(jobid)
        lastProgress = Date.now()
        if (st.success && !existsSync(localOf(f))) {
          staged -= f.size
          result.doneFiles++
          result.doneBytes += f.size
          continue
        }
        const message = st.error || 'upload did not remove the local file'
        if (classify(message) !== 'other') {
          fatal = message
          ready.unshift(f) // stays staged for the next attempt
          continue
        }
        if (transient(message) && (f.throttled = (f.throttled ?? 0) + 1) <= MAX_THROTTLED && complete(f)) {
          f.notBefore = Date.now() + retryDelayMs
          ready.push(f)
          continue
        }
        f.tries++
        if (f.tries < 3 && complete(f)) ready.push(f)
        else {
          dropLocal(f)
          staged -= f.size
          result.left++
        }
      }

      if (fatal && uploads.size === 0) {
        await o.downloader.cancelAll().catch(() => undefined)
        result.error = fatal
        result.left += queue.length + downloading.size + ready.length
        return result
      }

      await report()

      if (!queue.length && !downloading.size && !ready.length && !uploads.size) break

      // 5. Nothing finishing and nothing arriving on disk for a long time: stop trusting the downloader.
      if (downloading.size && Date.now() - lastDiskCheck > Math.min(30000, stallMs / 4)) {
        lastDiskCheck = Date.now()
        const bytes = places.reduce((n, p) => n + treeSize(p.dir), 0)
        if (bytes !== lastDiskBytes) {
          lastDiskBytes = bytes
          lastProgress = Date.now()
        }
      }
      if (downloading.size && !uploads.size && !ready.length && Date.now() - lastProgress > stallMs) {
        await o.downloader.cancelAll().catch(() => undefined)
        result.left += downloading.size + queue.length
        for (const f of downloading.values()) dropLocal(f)
        break
      }

      await sleep(pollMs)
    }
  } catch (e) {
    // Never leave uploads or downloads of ours running behind the final ordinary copy.
    await o.downloader.cancelAll().catch(() => undefined)
    await stopUploads().catch(() => undefined)
    throw e
  }

  // Normal end: nothing of ours is left inside, so the folder (and stray temporary files) can go.
  for (const p of places) {
    try {
      rmSync(p.dir, { recursive: true, force: true })
    } catch {
      /* a file still held open by another program: removed on the next run's sweep */
    }
  }
  return result
}
