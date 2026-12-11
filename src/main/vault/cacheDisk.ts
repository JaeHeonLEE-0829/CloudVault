// v13.9 A: the disk side of the playback cache — its size on disk, whether anything in it still waits to be uploaded,
// and removing our remote's part of it. Only our remote's `vfs\<remote>` and `vfsMeta\<remote>` are ever looked at or
// removed; no name found there leaves this file (counts and bytes only).
//
// The cache files are sparse (rclone writes only the ranges read): their apparent size says little. The size here is
// what is allocated: Node's stat `blocks` (512-byte units) comes from the file's AllocationSize on Windows (libuv),
// which for a sparse file is the allocated part — measured 12-11 against GetCompressedFileSizeW (same values; NTFS
// reports a fresh write a few seconds late).
//
// The cache may hold files named *.asar, which Electron's own fs takes for folders: the sync work goes through stageFs,
// the walk through an fs the caller hands in (index.ts: original-fs).
import { rmSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { stageFs } from '../stagefs'
import { cacheDirs, type CacheDirs } from './interrupted'
import { CACHE_SUBDIR } from './playbackCache'

type WalkFs = {
  readdir: (dir: string, o: { withFileTypes: true }) => Promise<{ name: string; isDirectory(): boolean; isFile(): boolean }[]>
  lstat: (p: string) => Promise<{ size: number; blocks?: number; isFile(): boolean }>
}

/** Bytes a file takes on disk: allocated blocks where the system tells them, its size otherwise. */
export function onDiskBytes(st: { size: number; blocks?: number }): number {
  return typeof st.blocks === 'number' && Number.isFinite(st.blocks) && st.blocks >= 0 ? st.blocks * 512 : st.size
}

/** Size on disk of everything under `dir` (0 when it is not there). One entry that can not be read is skipped. */
async function treeBytes(dir: string, fs: WalkFs): Promise<{ bytes: number; files: number }> {
  let bytes = 0
  let files = 0
  const stack = [dir]
  while (stack.length) {
    const d = stack.pop()!
    let entries: Awaited<ReturnType<WalkFs['readdir']>>
    try {
      entries = await fs.readdir(d, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) {
        try {
          bytes += onDiskBytes(await fs.lstat(p))
          files++
        } catch {
          /* gone meanwhile */
        }
      }
    }
  }
  return { bytes, files }
}

/** The size on disk of our remote's part of the cache under `root` (vfs + vfsMeta). */
export async function cacheBytes(root: string, vaultRemote: string, fs: WalkFs = fsPromises as unknown as WalkFs): Promise<{ bytes: number; files: number }> {
  const dirs = cacheDirs(root, vaultRemote)
  const a = await treeBytes(dirs.files, fs)
  const b = await treeBytes(dirs.meta, fs)
  // Files: the cached copies only (a record per copy sits in vfsMeta).
  return { bytes: a.bytes + b.bytes, files: a.files }
}

/**
 * How many records under `dirs.meta` may still have something to upload: `Dirty` not false. A record that can not be
 * read or has another shape counts too (when in doubt, nothing is removed). Nothing there: 0. Throws only when the
 * folder can not be listed.
 */
export function dirtyRecords(dirs: CacheDirs): number {
  if (stageFs.statSync(dirs.meta, { throwIfNoEntry: false }) === undefined) return 0
  let n = 0
  const walk = (dir: string): void => {
    for (const e of stageFs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) {
        try {
          const meta = JSON.parse(stageFs.readFileSync(p, 'utf8')) as { Dirty?: unknown } | null
          if (!meta || typeof meta !== 'object' || meta.Dirty !== false) n++
        } catch {
          n++
        }
      }
    }
  }
  walk(dirs.meta)
  return n
}

/**
 * Removes our remote's `vfs` and `vfsMeta` parts under `root`. `dropEmpty` (a place no longer in use) and `root` is our
 * own CloudVault-cache folder: the folders left empty by that go too (never one that still holds anything). Throws the
 * first failure.
 */
export function removeParts(root: string, vaultRemote: string, o: { dropEmpty?: boolean } = {}): void {
  const dirs = cacheDirs(root, vaultRemote)
  stageFs.rmSync(dirs.files, { recursive: true, force: true })
  stageFs.rmSync(dirs.meta, { recursive: true, force: true })
  if (o.dropEmpty !== true || path.basename(root) !== CACHE_SUBDIR) return
  for (const d of [path.join(root, 'vfs'), path.join(root, 'vfsMeta'), root]) {
    try {
      // Only a folder found empty goes (rmSync wants `recursive` for any folder).
      if (stageFs.readdirSync(d).length === 0) stageFs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* not there, or not empty */
    }
  }
}

/** Makes `root` and writes (and removes) a small file in it: whether rclone could keep its cache there. */
export function usableRoot(root: string): boolean {
  try {
    stageFs.mkdirSync(root, { recursive: true })
    // The probe's own name is no *.asar: plain fs is fine for it.
    const probe = path.join(root, `.cloudvault-write-${process.pid}-${Date.now()}`)
    writeFileSync(probe, 'x', { flag: 'wx' })
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}
