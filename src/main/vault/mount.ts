// Drive-letter mount of the encrypted vault, plus upload / download helpers.
import path from 'node:path'
import { stageFs } from '../stagefs'
import { buildCopy, buildCopyFile, joinFs } from '../rclone/commands'
import type { RcCaller } from '../rclone/client'
import type { DirEntry, Usage } from '../../shared/types'

const norm = (p: string): string => p.replace(/[\\/]+$/, '').toLowerCase()

export async function isMounted(rc: RcCaller, mountPoint: string): Promise<boolean> {
  const r = await rc<{ mountPoints?: { MountPoint: string }[] }>('mount/listmounts')
  return (r.mountPoints ?? []).some((m) => norm(m.MountPoint) === norm(mountPoint))
}

export async function mount(rc: RcCaller, vaultRemote: string, mountPoint: string): Promise<void> {
  if (await isMounted(rc, mountPoint)) return
  await rc('mount/mount', {
    fs: `${vaultRemote}:`,
    mountPoint,
    vfs_cache_mode: 'full',
    volname: 'CloudVault'
  })
}

export async function unmount(rc: RcCaller, mountPoint: string): Promise<void> {
  if (!(await isMounted(rc, mountPoint))) return
  await rc('mount/unmount', { mountPoint })
}

/**
 * Tells the drive that folder `dir` of the vault changed (an upload or a delete through the app), so that X: shows
 * it now rather than when its directory cache runs out (5 minutes). Any failure is swallowed: rclone answers with
 * an error while the drive is not mounted, and the cache runs out by itself anyway.
 */
export async function forget(rc: RcCaller, vaultRemote: string, dir: string): Promise<void> {
  try {
    await rc('vfs/forget', { fs: `${vaultRemote}:`, dir })
  } catch {
    /* not mounted, or rclone is away */
  }
}

export async function usage(rc: RcCaller, driveRemote: string): Promise<Usage> {
  const r = await rc<Usage>('operations/about', { fs: `${driveRemote}:` })
  return { total: r.total, used: r.used, free: r.free }
}

export async function list(rc: RcCaller, remote: string, p: string, dirsOnly = false): Promise<DirEntry[]> {
  return listFs(rc, `${remote}:`, p, dirsOnly)
}

/** `list` through any fs string, such as a picker window's fresh one (folders first, then by name). */
export async function listFs(rc: RcCaller, fs: string, p: string, dirsOnly = false): Promise<DirEntry[]> {
  const r = await rc<{ list: any[] }>('operations/list', {
    fs,
    remote: p,
    opt: { dirsOnly, noMimeType: true }
  })
  return (r.list ?? [])
    .map((e) => ({ name: e.Name, path: e.Path, isDir: !!e.IsDir, size: e.Size ?? 0, modTime: e.ModTime ?? '' }))
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'ko'))
}

const joinRemote = (dir: string, name: string): string => (dir ? `${dir.replace(/\/+$/, '')}/${name}` : name)

/** Starts one background job per dropped file or folder. Returns the number of jobs. */
export async function upload(
  rc: RcCaller,
  vaultRemote: string,
  protectedRemotes: string[],
  localPaths: string[],
  destPath: string
): Promise<number> {
  let jobs = 0
  for (const local of localPaths) {
    const name = path.basename(local)
    // A dropped file may be named *.asar, which Electron's own fs takes for a folder.
    const cmd = stageFs.statSync(local).isDirectory()
      ? buildCopy({ srcFs: local, dstFs: joinFs(vaultRemote, joinRemote(destPath, name)), protectedRemotes })
      : buildCopyFile({
          srcFs: path.dirname(local),
          srcRemote: name,
          dstFs: `${vaultRemote}:`,
          dstRemote: joinRemote(destPath, name),
          protectedRemotes
        })
    await rc(cmd.path, cmd.params)
    jobs++
  }
  return jobs
}

export async function download(
  rc: RcCaller,
  vaultRemote: string,
  protectedRemotes: string[],
  p: string,
  isDir: boolean,
  localDir: string
): Promise<string> {
  const name = path.posix.basename(p)
  const target = path.join(localDir, name)
  const cmd = isDir
    ? buildCopy({ srcFs: joinFs(vaultRemote, p), dstFs: target, protectedRemotes })
    : buildCopyFile({ srcFs: `${vaultRemote}:`, srcRemote: p, dstFs: localDir, dstRemote: name, protectedRemotes })
  await rc(cmd.path, cmd.params)
  return target
}
