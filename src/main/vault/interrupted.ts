// Copies into the vault drive (X:) that were cut off. Explorer writes into rclone's VFS cache; a file that was
// never closed keeps the record rclone wrote when it was opened ({"Size":0,"Rs":null,"Dirty":true}), and at the
// next mount rclone uploads its cache file as if it were whole (spec 3, appendix). Before every mount such files
// are moved out of rclone's vfs and vfsMeta folders into <cache>/cloudvault-interrupted, so that rclone can not see
// them. A file that was closed and only waits for its upload must never be moved: when in doubt, a record is left
// where it is (except a record rclone itself could not load, whose cache file rclone would delete).
//
// The cache may hold files named *.asar, which Electron's own fs takes for folders: everything here goes through
// stageFs. Runs only while no drive is mounted (the caller makes sure).
import path from 'node:path'
import { stageFs } from '../stagefs'
import type { XDriveInterrupted } from '../../shared/types'

export type CacheDirs = { files: string; meta: string }

/** <cacheRoot>/vfs/<vaultRemote> and <cacheRoot>/vfsMeta/<vaultRemote>. */
export function cacheDirs(cacheRoot: string, vaultRemote: string): CacheDirs {
  return { files: path.join(cacheRoot, 'vfs', vaultRemote), meta: path.join(cacheRoot, 'vfsMeta', vaultRemote) }
}

export type MetaVerdict = 'interrupted' | 'leave' | 'unknown'

/** `meta`: the parsed content of one vfsMeta file. `fileSize`: size of its cache file, undefined when there is none. */
export function judge(meta: unknown, fileSize: number | undefined): MetaVerdict {
  if (meta === null || typeof meta !== 'object') return 'unknown'
  const { Dirty, Size, Rs } = meta as { Dirty?: unknown; Size?: unknown; Rs?: unknown }
  if (typeof Dirty !== 'boolean') return 'unknown'
  if (!Dirty) return 'leave'
  // Never closed: no size and no written ranges were recorded. An empty file is whole as it is.
  const noRanges = Rs === null || Rs === undefined || (Array.isArray(Rs) && Rs.length === 0)
  return Size === 0 && noRanges && fileSize !== undefined && fileSize > 0 ? 'interrupted' : 'leave'
}

/** `rel`: '/' separated, relative to the cache dirs. */
export type Scan = { interrupted: { rel: string; size: number }[]; unknown: string[] }

/**
 * Judges every record under `dirs.meta`. Records that can not be read or have another shape go to `unknown`.
 * A record that is not JSON at all (left empty, zero-filled or cut off by a power cut) is the exception when its
 * cache file holds bytes: rclone deletes the cache file of a record it can not load at the next mount, so such a
 * file is set aside like a cut-off copy (spec 5.1). Nothing to judge only when the folder does not exist: a cache
 * that can not be read throws (the drive is then not mounted), it is never taken for an empty one.
 */
export function scanCache(dirs: CacheDirs): Scan {
  const scan: Scan = { interrupted: [], unknown: [] }
  if (stageFs.statSync(dirs.meta, { throwIfNoEntry: false }) === undefined) return scan
  const rels: string[] = []
  collectFiles(dirs.meta, '', rels)
  for (const rel of rels) {
    let text: string
    try {
      text = stageFs.readFileSync(path.join(dirs.meta, rel), 'utf8')
    } catch {
      scan.unknown.push(rel)
      continue
    }
    let meta: unknown
    try {
      meta = JSON.parse(text)
    } catch {
      const bytes = cacheFileSize(path.join(dirs.files, rel))
      if (bytes !== undefined && bytes > 0) scan.interrupted.push({ rel, size: bytes })
      else scan.unknown.push(rel)
      continue
    }
    const size = cacheFileSize(path.join(dirs.files, rel))
    const verdict = judge(meta, size)
    if (verdict === 'interrupted') scan.interrupted.push({ rel, size: size! })
    else if (verdict === 'unknown') scan.unknown.push(rel)
  }
  return scan
}

/**
 * Adds the '/' separated paths of all files under `dir` to `out`. One list for the whole walk: spreading a
 * sub-folder's list into push() would throw a RangeError for a very large folder.
 */
function collectFiles(dir: string, prefix: string, out: string[]): void {
  for (const e of stageFs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDirectory()) collectFiles(path.join(dir, e.name), rel, out)
    else if (e.isFile()) out.push(rel)
  }
}

function cacheFileSize(file: string): number | undefined {
  const st = stageFs.statSync(file, { throwIfNoEntry: false })
  return st?.isFile() ? st.size : undefined
}

/** Thrown by quarantine when a file can not be moved; `moved` holds the files it had already moved. */
export class QuarantineError extends Error {
  constructor(
    message: string,
    public moved: XDriveInterrupted[],
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'QuarantineError'
  }
}

/**
 * Moves each interrupted cache file and its record to <intoDir>/<stamp>/{vfs,vfsMeta}/<rel>, in the order of
 * `scan.interrupted`. Throws a QuarantineError if one can not be moved; what was moved before stays moved.
 */
export function quarantine(dirs: CacheDirs, scan: Scan, intoDir: string, stamp: string, now: number): XDriveInterrupted[] {
  const into = path.join(intoDir, stamp)
  const moved: XDriveInterrupted[] = []
  for (const f of scan.interrupted) {
    try {
      // The cache file first: once it is gone, rclone has nothing to upload even if its record stays, so from
      // then on the file counts as moved (the user has to be told to copy it again).
      moveTo(path.join(dirs.files, f.rel), path.join(into, 'vfs', f.rel))
      moved.push({ path: f.rel, size: f.size, at: now })
      moveTo(path.join(dirs.meta, f.rel), path.join(into, 'vfsMeta', f.rel))
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      throw new QuarantineError(`could not move ${f.rel} out of the drive's cache: ${reason}`, moved, { cause: e })
    }
  }
  return moved
}

function moveTo(from: string, to: string): void {
  stageFs.mkdirSync(path.dirname(to), { recursive: true })
  stageFs.renameSync(from, to)
}

/** The folder interrupted files are moved to: <cacheRoot>/cloudvault-interrupted (beside rclone's vfs and vfsMeta, same volume). */
export function quarantineDir(cacheRoot: string): string {
  return path.join(cacheRoot, 'cloudvault-interrupted')
}

/** Deletes the quarantine folder of `cacheRoot` and nothing else: it works the path out itself, so a caller can never hand it rclone's own cache. */
export function removeQuarantine(cacheRoot: string): void {
  stageFs.rmSync(quarantineDir(cacheRoot), { recursive: true, force: true })
}
