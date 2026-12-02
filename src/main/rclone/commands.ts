// Builds every write command the app sends to rclone.
// Invariant: a protected remote (the MEGA source) is never a write target,
// and the only bulk transfer verb is sync/copy (never sync/sync or sync/move).
// The single move that exists (buildStageMove) can only start from the app's own local staging folder.
// Deletes exist only as buildVaultDeleteFile / buildVaultPurge: one path inside the vault remote, never its root.
import path from 'node:path'
import { isVaultPath } from '../transfer/paths'

export type RcCommand = { path: string; params: Record<string, unknown> }

export class ProtectedRemoteError extends Error {}

/** 'mega:a/b' -> 'mega'. Local paths ('C:\\x', '/x', 'rel') -> null. */
export function remoteOf(fs: string): string | null {
  if (fs.startsWith(':')) {
    // On-the-fly backend such as ':mega,user=x:path'. Report it by backend type.
    const m = /^:([A-Za-z0-9_-]+)/.exec(fs)
    return m ? ':' + m[1] : ':'
  }
  const m = /^([^:/\\,]+)(,[^:]*)?:/.exec(fs)
  if (!m) return null
  if (m[1].length === 1) return null // Windows drive letter
  return m[1]
}

export function assertWritable(fs: string, protectedRemotes: string[]): void {
  const name = remoteOf(fs)
  if (name === null) return
  if (name.startsWith(':')) {
    throw new ProtectedRemoteError(`on-the-fly remote is not allowed as a write target: ${fs}`)
  }
  const lowered = protectedRemotes.map((r) => r.toLowerCase())
  if (lowered.includes(name.toLowerCase())) {
    throw new ProtectedRemoteError(`'${name}' is a protected source remote and can not be written to`)
  }
}

/**
 * Remotes that must never be written: every remote of a protected type,
 * every explicitly named one, and anything that wraps one of those
 * (alias / crypt / union / combine ...).
 */
export function computeProtected(
  dump: Record<string, Record<string, string>>,
  extraNames: string[] = [],
  protectedTypes: string[] = ['mega']
): string[] {
  const names = Object.keys(dump)
  const out = new Set<string>()
  for (const n of names) {
    if (protectedTypes.includes(dump[n].type)) out.add(n)
    if (extraNames.some((e) => e.toLowerCase() === n.toLowerCase())) out.add(n)
  }
  for (const e of extraNames) out.add(e)
  let changed = true
  while (changed) {
    changed = false
    for (const n of names) {
      if (out.has(n)) continue
      const refs = [dump[n].remote, dump[n].upstreams, dump[n].remotes].filter(Boolean).join(' ')
      for (const p of [...out]) {
        if (new RegExp(`(^|[\\s=])${escapeRe(p)}(,[^:]*)?:`, 'i').test(refs)) {
          out.add(n)
          changed = true
          break
        }
      }
    }
  }
  return [...out]
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function joinFs(remote: string, path: string): string {
  return `${remote}:${path.replace(/^\/+/, '')}`
}

export type CopyOptions = {
  srcFs: string
  dstFs: string
  protectedRemotes: string[]
  rootFilesOnly?: boolean
  transfers?: number
  checkers?: number
  /**
   * Treat a file as already copied when the destination has the same path and size, whatever its date.
   * Needed for the migration: files stored by the fast path keep their original date, while rclone's
   * MEGA reader reports the upload date, so comparing dates would upload every such file a second time.
   */
  sizeOnly?: boolean
  /** Copy only files of at most this many bytes (the bigger ones are taken care of by the fast path). */
  maxSize?: number
  /** Copy only files of at least this many bytes (when the fast path could not take them). */
  minSize?: number
  /** List each side in one go where the remote can (Google Drive): a few hundred requests instead of one per folder. */
  fastList?: boolean
  /** Copy exactly the files named in this UTF-8 file (one path per line, relative to `srcFs`, taken verbatim). */
  filesFromRaw?: string
  /** Stats group the job's transfers are counted in. */
  group?: string
  /** Leave every file the destination already has under that name as it is. */
  ignoreExisting?: boolean
}

export function buildCopy(o: CopyOptions): RcCommand {
  assertWritable(o.dstFs, o.protectedRemotes)
  const config: Record<string, unknown> = {
    Transfers: o.transfers ?? 4,
    Checkers: o.checkers ?? 8,
    LowLevelRetries: 20
  }
  if (o.rootFilesOnly) config.MaxDepth = 1
  if (o.sizeOnly) config.SizeOnly = true
  if (o.fastList) config.UseListR = true
  if (o.ignoreExisting) config.IgnoreExisting = true
  const params: Record<string, unknown> = {
    srcFs: o.srcFs,
    dstFs: o.dstFs,
    createEmptySrcDirs: true,
    _async: true,
    _config: config
  }
  const filter: Record<string, unknown> = {}
  if (o.maxSize !== undefined) filter.MaxSize = Math.floor(o.maxSize)
  if (o.minSize !== undefined) filter.MinSize = Math.floor(o.minSize)
  if (o.filesFromRaw !== undefined) filter.FilesFromRaw = [o.filesFromRaw]
  if (Object.keys(filter).length) params._filter = filter
  if (o.group) params._group = o.group
  return { path: 'sync/copy', params }
}

export function buildCopyFile(o: {
  srcFs: string
  srcRemote: string
  dstFs: string
  dstRemote: string
  protectedRemotes: string[]
  group?: string
  /** Leave the destination file as it is when it already exists. */
  ignoreExisting?: boolean
}): RcCommand {
  assertWritable(o.dstFs, o.protectedRemotes)
  const params: Record<string, unknown> = {
    srcFs: o.srcFs,
    srcRemote: o.srcRemote,
    dstFs: o.dstFs,
    dstRemote: o.dstRemote,
    _async: true
  }
  if (o.group) params._group = o.group
  if (o.ignoreExisting) params._config = { IgnoreExisting: true }
  return { path: 'operations/copyfile', params }
}

/** Creates a folder (and its parents). Succeeds when it already exists. */
export function buildMkdir(o: { fs: string; remote: string; protectedRemotes: string[] }): RcCommand {
  assertWritable(o.fs, o.protectedRemotes)
  return { path: 'operations/mkdir', params: { fs: o.fs, remote: o.remote } }
}

/**
 * Uploads one file out of the local staging folder and removes the local copy once it is stored.
 * rclone deletes the source only after the upload has been verified. The source can never be a remote.
 */
export function buildStageMove(o: {
  stageRoot: string
  srcDir: string
  srcRemote: string
  dstFs: string
  dstRemote: string
  protectedRemotes: string[]
  group?: string
}): RcCommand {
  assertWritable(o.dstFs, o.protectedRemotes)
  if (!o.stageRoot || !path.isAbsolute(o.stageRoot) || !path.isAbsolute(o.srcDir) || remoteOf(o.srcDir) !== null) {
    throw new ProtectedRemoteError('a move may only start from the local staging folder')
  }
  const root = path.resolve(o.stageRoot)
  const dir = path.resolve(o.srcDir)
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    throw new ProtectedRemoteError(`not inside the staging folder: ${o.srcDir}`)
  }
  if (!o.srcRemote || path.isAbsolute(o.srcRemote) || o.srcRemote.split(/[\\/]/).includes('..')) {
    throw new ProtectedRemoteError(`not a file inside the staging folder: ${o.srcRemote}`)
  }
  const params: Record<string, unknown> = {
    srcFs: dir,
    srcRemote: o.srcRemote,
    dstFs: o.dstFs,
    dstRemote: o.dstRemote,
    _async: true,
    _config: { LowLevelRetries: 20 }
  }
  if (o.group) params._group = o.group
  return { path: 'operations/movefile', params }
}

type VaultDelete = { vaultRemote: string; path: string; protectedRemotes: string[] }

/**
 * The fs of a delete: the vault remote's root, named by the remote alone so that no other fs can be passed in.
 * Refuses a name that is not a plain remote name, a protected remote, and the vault root itself.
 */
function vaultDeleteFs(o: VaultDelete): string {
  if (!o.vaultRemote || /[:/\\,]/.test(o.vaultRemote)) {
    throw new ProtectedRemoteError(`not a remote name to delete in: ${JSON.stringify(o.vaultRemote)}`)
  }
  const fs = `${o.vaultRemote}:`
  // A one-letter name passes the rule above, but rclone reads 'C:' as the local drive C:.
  if (remoteOf(fs) !== o.vaultRemote) throw new ProtectedRemoteError(`'${fs}' is not a remote to delete in`)
  assertWritable(fs, o.protectedRemotes)
  if (o.path === '' || !isVaultPath(o.path)) {
    throw new ProtectedRemoteError(`not a path inside the vault: ${JSON.stringify(o.path)}`)
  }
  return fs
}

/** Deletes one file of the vault. */
export function buildVaultDeleteFile(o: VaultDelete): RcCommand {
  return { path: 'operations/deletefile', params: { fs: vaultDeleteFs(o), remote: o.path } }
}

/** Deletes one folder of the vault with everything in it, as a job. */
export function buildVaultPurge(o: VaultDelete): RcCommand {
  return { path: 'operations/purge', params: { fs: vaultDeleteFs(o), remote: o.path, _async: true } }
}

/**
 * Read-only verification. Never alters either side. Each side is listed in one go where the remote can
 * (Google Drive): folder by folder, checking the whole vault took 20 minutes.
 */
export function buildCheck(o: { srcFs: string; dstFs: string; download: boolean }): RcCommand {
  const config: Record<string, unknown> = { UseListR: true }
  if (!o.download) config.SizeOnly = true
  const params: Record<string, unknown> = {
    srcFs: o.srcFs,
    dstFs: o.dstFs,
    oneWay: true,
    download: o.download,
    _async: true,
    _config: config
  }
  return { path: 'operations/check', params }
}
