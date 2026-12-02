// Copies into the vault drive (X:) that were cut off. Explorer writes into rclone's VFS cache; a file that was
// never closed keeps the record rclone wrote when it was opened ({"Size":0,"Rs":null,"Dirty":true}), and at the
// next mount rclone uploads its cache file as if it were whole (spec 3, appendix). Before every mount such files
// are moved out of the cache, so that rclone can not see them. A file that was closed and only waits for its
// upload must never be moved: when in doubt, a record is left where it is.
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

/** Judges every record under `dirs.meta`. Records that can not be read or have another shape go to `unknown`. */
export function scanCache(dirs: CacheDirs): Scan {
  const scan: Scan = { interrupted: [], unknown: [] }
  if (!stageFs.existsSync(dirs.meta)) return scan
  for (const rel of records(dirs.meta, '')) {
    let meta: unknown
    try {
      meta = JSON.parse(stageFs.readFileSync(path.join(dirs.meta, rel), 'utf8'))
    } catch {
      scan.unknown.push(rel)
      continue
    }
    const size = cacheFileSize(path.join(dirs.files, rel))
    const verdict = judge(meta, size)
    if (verdict === 'interrupted') scan.interrupted.push({ rel, size: size! })
    else if (verdict === 'unknown') scan.unknown.push(rel)
  }
  return scan
}

/** The '/' separated paths of all files under `dir`. */
function records(dir: string, prefix: string): string[] {
  const out: string[] = []
  for (const e of stageFs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...records(path.join(dir, e.name), rel))
    else if (e.isFile()) out.push(rel)
  }
  return out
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

/** Deletes everything under intoDir (the app's own folder). */
export function removeQuarantine(intoDir: string): void {
  stageFs.rmSync(intoDir, { recursive: true, force: true })
}
