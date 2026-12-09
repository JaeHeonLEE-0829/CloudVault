// Builds every write command the app sends to rclone.
// Invariant: a protected remote (the MEGA source) is never a write target,
// and the only bulk transfer verb is sync/copy (sync/move exists only inside buildVaultMoveDir, never sync/sync).
// Moves exist only as buildStageMove (from the app's own local staging folder) and buildVaultMoveFile / buildVaultMoveDir
// (one file or one folder of the vault to another path of it, never the top, both sides named by the one vaultTopFs string,
// no filter: rclone moves inside Google; the caller vault/move.ts first checks that the name is free and that operations/fsinfo
// lists Move / DirMove, so rclone does not copy and delete instead).
// Deletes exist only as buildVaultDeleteFile / buildVaultPurge: one path inside the vault remote, never its root.
// Restores from the Drive trash exist only as buildTrashRestoreFile / buildTrashRestoreDir: into the vault folder of the wrapped Drive remote,
// by a destination string rclone has never seen (a per-use `description=<nonce>`): a string it has seen may still lead to a folder
// that has since gone to the trash (spec 2.1). freshVaultFs names a vault folder the same way, freshVaultTopFs the top of the vault.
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
  /** Download a file of at least `cutoffBytes` in this many streams (rclone's own: 4 streams from 256 MiB). */
  multiThread?: MultiThread
}

export type MultiThread = { streams: number; cutoffBytes: number }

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
  if (o.multiThread) {
    config.MultiThreadStreams = o.multiThread.streams
    config.MultiThreadCutoff = Math.floor(o.multiThread.cutoffBytes)
  }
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
  multiThread?: MultiThread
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
  const config: Record<string, unknown> = {}
  if (o.ignoreExisting) config.IgnoreExisting = true
  if (o.multiThread) {
    config.MultiThreadStreams = o.multiThread.streams
    config.MultiThreadCutoff = Math.floor(o.multiThread.cutoffBytes)
  }
  if (Object.keys(config).length) params._config = config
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

/** The vault's crypt remote and what it wraps: folder `vaultFolder` of the Google Drive remote `driveRemote`. */
export type TrashSource = { vaultRemote: string; driveRemote: string; vaultFolder: string }

const DRIVE_ID = /^[A-Za-z0-9_-]{8,}$/

/** A plain remote name: rclone's own spelling, nothing that breaks an fs string, and not a Windows drive letter. */
const REMOTE_NAME = /^[\p{L}\p{N}_.+@][\p{L}\p{N}_.+@ -]*$/u
function plainRemote(name: string, what: string): string {
  if (typeof name !== 'string' || !name || /[:/\\,"]/.test(name)) {
    throw new ProtectedRemoteError(`not a ${what} name: ${JSON.stringify(name)}`)
  }
  if (!REMOTE_NAME.test(name) || name.endsWith(' ')) {
    throw new ProtectedRemoteError(`not a name rclone allows for a ${what}: ${JSON.stringify(name)}`)
  }
  // Rclone reads 'C:' as the local drive C:, so a one-letter name is no remote. This round-trip is also what keeps
  // `\`, `/`, `:` and `,` out of a name should the checks above ever be loosened: rclone reads `g\x:` as a local path.
  if (remoteOf(name + ':') !== name) throw new ProtectedRemoteError(`'${name}:' is not a ${what}`)
  return name
}

/** A non-empty path inside a folder: no '..', no '.', no empty parts, no backslash. */
function innerPath(p: string, what: string): string {
  if (p === '' || !isVaultPath(p)) throw new ProtectedRemoteError(`not a ${what} inside the vault: ${JSON.stringify(p)}`)
  return p
}

function driveId(id: string): string {
  if (typeof id !== 'string' || !DRIVE_ID.test(id)) throw new ProtectedRemoteError(`not a Drive id: ${JSON.stringify(id)}`)
  return id
}

/** A per-use value that makes an fs string one rclone has never seen (spec 2.1): nothing in it can break the string. */
const NONCE = /^[A-Za-z0-9-]{1,40}$/
function nonceOf(nonce: string): string {
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new ProtectedRemoteError(`not a nonce: ${JSON.stringify(nonce)}`)
  return nonce
}

/** The one guard of the trash functions: checks the names and paths, returns the checked remote names and folder. */
function trashGuard(o: TrashSource): TrashSource {
  const vaultRemote = plainRemote(o.vaultRemote, 'vault remote')
  const driveRemote = plainRemote(o.driveRemote, 'drive remote')
  if (driveRemote === vaultRemote) throw new ProtectedRemoteError('the vault remote and the drive remote must differ')
  return { vaultRemote, driveRemote, vaultFolder: innerPath(o.vaultFolder, 'vault folder') }
}

/** Read-only fs of ONE Drive folder, named by its id and seen through the vault's encryption: what is in the trash there (`trashed`), or what is in the vault now. */
export function trashViewFs(o: TrashSource & { dirId: string; trashed: boolean }): string {
  const g = trashGuard(o)
  return `${g.vaultRemote},remote="${g.driveRemote},${o.trashed ? 'trashed_only,' : ''}root_folder_id=${driveId(o.dirId)}:":`
}

/** Asks the vault remote for the encrypted form of vault paths (read-only). The answer is `{ result: string[] }`, one per path. */
export function buildEncode(o: { vaultRemote: string; paths: string[] }): RcCommand {
  const vaultRemote = plainRemote(o.vaultRemote, 'vault remote')
  if (!Array.isArray(o.paths) || o.paths.length === 0) throw new ProtectedRemoteError('no paths to encode')
  const arg = o.paths.map((p) => innerPath(p, 'path'))
  return { path: 'backend/command', params: { command: 'encode', fs: `${vaultRemote}:`, arg } }
}

/**
 * The top of the vault as an fs string rclone has not seen before (spec 2.1), for a picker window that must not show
 * folders put in the trash or renamed since the app started (spec 5, one string per window). The picker lists through it
 * and makes folders with it (the write guard in buildMkdir still parses it as the vault remote).
 */
export function freshVaultTopFs(o: TrashSource & { nonce: string }): string {
  const g = trashGuard(o)
  const nonce = nonceOf(o.nonce)
  // The vault folder goes inside the quoted value, where a '"' would end it.
  if (g.vaultFolder.includes('"')) throw new ProtectedRemoteError(`not a vault folder to quote: ${JSON.stringify(g.vaultFolder)}`)
  return `${g.vaultRemote},remote="${g.driveRemote},description=${nonce}:${g.vaultFolder}":`
}

/**
 * A folder of the vault as an fs string rclone has not seen before (spec 2.1): freshVaultTopFs's string with the folder
 * after it. '' is the top of the vault, which keeps its plain string here (all but the picker windows use this).
 */
export function freshVaultFs(o: TrashSource & { path: string; nonce: string }): string {
  // Checks everything first, so a bad config or nonce is refused for the top as well.
  const top = freshVaultTopFs(o)
  if (o.path === '') return `${o.vaultRemote}:`
  return top + innerPath(o.path, 'path')
}

/** The destination of a restore: the encrypted path inside the vault folder, by a string rclone has not seen before, copied inside Google. */
function restoreDestination(g: TrashSource, o: { encPath: string; nonce: string }): string {
  return `${g.driveRemote},server_side_across_configs,description=${nonceOf(o.nonce)}:${g.vaultFolder}/${innerPath(o.encPath, 'path')}`
}

/** Copies ONE file out of the trash, named by its Drive id, to an encrypted path inside the vault folder, inside Google. Overwrites what is there: the caller checks first. */
export function buildTrashRestoreFile(o: TrashSource & { fileId: string; encPath: string; nonce: string; protectedRemotes: string[] }): RcCommand {
  const g = trashGuard(o)
  const dst = restoreDestination(g, o)
  assertWritable(dst, o.protectedRemotes)
  return { path: 'backend/command', params: { command: 'copyid', fs: `${g.driveRemote}:`, arg: [driveId(o.fileId), dst], _async: true } }
}

/** Copies one trashed folder, named by its Drive id, with everything in it to an encrypted path inside the vault folder, inside Google. Files that exist are left as they are. */
export function buildTrashRestoreDir(o: TrashSource & { dirId: string; encPath: string; nonce: string; protectedRemotes: string[]; group?: string }): RcCommand {
  const g = trashGuard(o)
  const dstFs = restoreDestination(g, o)
  assertWritable(dstFs, o.protectedRemotes)
  const params: Record<string, unknown> = {
    srcFs: `${g.driveRemote},trashed_only,server_side_across_configs,root_folder_id=${driveId(o.dirId)}:`,
    dstFs,
    createEmptySrcDirs: true,
    _async: true,
    _config: { IgnoreExisting: true, Transfers: 4, Checkers: 8, LowLevelRetries: 20 }
  }
  if (o.group) params._group = o.group
  return { path: 'sync/copy', params }
}

/**
 * Deleting for good out of the trash (v12.4). Worked out against the real Drive (raw/2026-12-05-v12.4/v12.4-report.md):
 * - rclone has no call that deletes by Drive id, and refuses a purge through a `trashed_only` fs;
 * - a `trashed_only` fs sees the trashed files of ONE folder (and every sub-folder, live or not), never a live file, and
 *   with `use_trash=false` its deletes do not go to the trash;
 * - by name rclone takes one of two equal names on its own, so a name is used only when the caller has seen that it is
 *   there once; a file can be renamed by its id first (`moveid`), a folder can not.
 * Every string carries a nonce: rclone builds the fs anew, so nothing it remembers of a folder is used.
 */
export type TrashPurge = TrashSource & { nonce: string; protectedRemotes: string[] }

/** A name inside one folder: not empty, no '/', no '\', not '.' or '..'. */
function leafName(name: string): string {
  if (typeof name !== 'string' || name.includes('/')) throw new ProtectedRemoteError(`not a name inside a folder: ${JSON.stringify(name)}`)
  return innerPath(name, 'name')
}

/** The name a file is given, by its id, right before it is deleted for good (two files of one name can not be told apart by name). */
export function purgeTempName(nonce: string): string {
  return `cvpurge-${nonceOf(nonce)}`
}

/** The trash of ONE Drive folder, by its id, as Drive has it (encrypted names): what is deleted through it is gone for good. */
function purgeDriveFs(o: TrashPurge, dirId: string): string {
  const g = trashGuard(o)
  const fs = `${g.driveRemote},trashed_only,use_trash=false,description=${nonceOf(o.nonce)},root_folder_id=${driveId(dirId)}:`
  assertWritable(fs, o.protectedRemotes)
  return fs
}

/** The same, seen through the vault's encryption (names as the trash view shows them). */
export function trashPurgeFs(o: TrashPurge & { dirId: string }): string {
  const g = trashGuard(o)
  const fs = `${g.vaultRemote},remote="${purgeDriveFs(o, o.dirId)}":`
  assertWritable(fs, o.protectedRemotes)
  return fs
}

/** The raw string of the same folder's trash (for the look at a file renamed by buildTrashPurgeRename). */
export function trashPurgeDriveFs(o: TrashPurge & { dirId: string }): string {
  return purgeDriveFs(o, o.dirId)
}

/** Deletes for good the ONE trashed file of this name in the folder `dirId`. The caller has seen that the name is there once. */
export function buildTrashPurgeFile(o: TrashPurge & { dirId: string; name: string }): RcCommand {
  return { path: 'operations/deletefile', params: { fs: trashPurgeFs(o), remote: leafName(o.name) } }
}

/** Renames ONE trashed file, named by its Drive id, to purgeTempName(nonce) inside its own folder `dirId` (it stays in the trash). */
export function buildTrashPurgeRename(o: TrashPurge & { dirId: string; fileId: string }): RcCommand {
  const g = trashGuard(o)
  const fs = `${g.driveRemote},trashed_only,root_folder_id=${driveId(o.dirId)}:`
  assertWritable(fs, o.protectedRemotes)
  return { path: 'backend/command', params: { command: 'moveid', fs, arg: [driveId(o.fileId), fs + purgeTempName(o.nonce)] } }
}

/** Deletes for good the file buildTrashPurgeRename renamed with this nonce. */
export function buildTrashPurgeRenamed(o: TrashPurge & { dirId: string }): RcCommand {
  return { path: 'operations/deletefile', params: { fs: purgeDriveFs(o, o.dirId), remote: purgeTempName(o.nonce) } }
}

/**
 * Empties ONE trashed folder, named by its own Drive id, for good: first every (trashed) file under it, then the folders
 * under it. Two jobs, sent in this order. Nothing outside that folder can be reached through this fs.
 */
export function buildTrashPurgeInside(o: TrashPurge & { dirId: string }): [RcCommand, RcCommand] {
  const fs = purgeDriveFs(o, o.dirId)
  return [
    { path: 'operations/delete', params: { fs, _async: true } },
    { path: 'operations/rmdirs', params: { fs, remote: '', leaveRoot: true, _async: true } }
  ]
}

/**
 * Deletes for good the emptied trashed folder of this name in the folder `dirId`. The caller has seen that no other
 * folder there, live or trashed, has the name. rclone answers ok without deleting a folder that still holds trashed
 * files, and refuses one that holds live ones: the caller reads the trash again afterwards.
 */
export function buildTrashPurgeDir(o: TrashPurge & { dirId: string; name: string }): RcCommand {
  return { path: 'operations/rmdir', params: { fs: trashPurgeFs(o), remote: leafName(o.name) } }
}

export type FreshVault = { driveRemote: string; vaultFolder: string; nonce: string }

/** The one top of the vault both sides of a change are named by: freshVaultTopFs's string, or '<vault remote>:' when fresh is null. */
export function vaultTopFs(vaultRemote: string, fresh: FreshVault | null): string {
  const name = plainRemote(vaultRemote, 'vault remote')
  if (fresh === null) return `${name}:`
  return freshVaultTopFs({ vaultRemote: name, driveRemote: fresh.driveRemote, vaultFolder: fresh.vaultFolder, nonce: fresh.nonce })
}

export type VaultMove = {
  vaultRemote: string
  fresh: FreshVault | null
  from: string
  to: string
  protectedRemotes: string[]
  group?: string
}

/**
 * The guard of both moves: one top for both sides, never protected; two different paths inside it (never the top),
 * neither the same as, nor inside, the other. Pieces are compared exactly, so 'abc' -> 'ABC' is a rename and 'ab' is not inside 'a'.
 */
function vaultMoveGuard(o: VaultMove): { top: string; from: string; to: string } {
  const top = vaultTopFs(o.vaultRemote, o.fresh)
  assertWritable(top, o.protectedRemotes)
  const from = innerPath(o.from, 'source')
  const to = innerPath(o.to, 'destination')
  const f = from.split('/')
  const t = to.split('/')
  const n = Math.min(f.length, t.length)
  if (f.slice(0, n).every((piece, i) => piece === t[i])) {
    throw new ProtectedRemoteError(`a move needs two paths, neither inside the other: ${JSON.stringify(from)} -> ${JSON.stringify(to)}`)
  }
  return { top, from, to }
}

/**
 * Moves ONE file of the vault to another path of the vault, by rclone inside Google (no download). Both sides are the same
 * string, so no filter and no other fs can be passed in. The caller (vault/move.ts) has checked first that the destination
 * has no such name and that the remote supports Move (operations/fsinfo), so rclone does not copy and delete instead.
 */
export function buildVaultMoveFile(o: VaultMove): RcCommand {
  const g = vaultMoveGuard(o)
  const params: Record<string, unknown> = { srcFs: g.top, srcRemote: g.from, dstFs: g.top, dstRemote: g.to }
  if (o.group) params._group = o.group
  return { path: 'operations/movefile', params }
}

/**
 * Moves ONE folder of the vault to another path of the vault, as a job. Both sides come from the same top, so the config
 * name is the same and rclone tries a server-side DirMove first. When the destination exists rclone falls back to moving file by
 * file, so the caller (vault/move.ts) checks first that the name is free and that the remote supports DirMove. No filter, no config.
 */
export function buildVaultMoveDir(o: VaultMove): RcCommand {
  const g = vaultMoveGuard(o)
  const params: Record<string, unknown> = {
    srcFs: g.top + g.from,
    dstFs: g.top + g.to,
    createEmptySrcDirs: true,
    deleteEmptySrcDirs: false,
    _async: true
  }
  if (o.group) params._group = o.group
  return { path: 'sync/move', params }
}
