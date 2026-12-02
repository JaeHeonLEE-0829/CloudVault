// Restores ONE chosen file or folder out of the Google Drive trash to its place in the vault, by a copy inside
// Google addressed by Drive id (the commands and fs strings come from commands.ts). The order of the calls keeps
// three promises:
// - nothing in the vault is overwritten: a file's destination is looked at as the last call before the copyid is
//   sent, with nothing awaited between the two; a folder copy leaves the files that exist as they are;
// - only what was chosen comes back: an id is taken only when the app's own record, or the trash listing of the
//   folder it was shown in, vouches for it as that kind, and a folder only while it is in the trash;
// - it is never called restored when it is not: the vault is looked at afterwards.
// One restore at a time. A folder restore leaves a marker in deleted.json until every file it should bring back is
// in the vault, so that one cut short can be finished later. No error leaves here without screenError (rclone's
// text holds Drive ids and encrypted paths), and app.log gets the vault path only.
import { EventEmitter } from 'node:events'
import { waitJob, type RcCaller } from '../rclone/client'
import { ProtectedRemoteError, buildEncode, buildTrashRestoreDir, buildTrashRestoreFile, trashViewFs, type RcCommand, type TrashSource } from '../rclone/commands'
import { isVaultPath } from '../transfer/paths'
import type { RestoreRequest, RestoreResult, TrashRunning } from '../../shared/types'
import type { DeletedLog } from './deletedLog'
import { RESTORE_REFUSAL, TRASH_ERROR, TRASH_UNAVAILABLE, listTrash, liveItem, restoreName } from './trash'

export const RESTORE_ERROR = {
  gone: '휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).',
  noSpace: 'Google Drive 저장 공간이 부족합니다.',
  dailyLimit: 'Google 의 하루 올리기·복사 한도에 걸렸습니다. 내일 다시 해 주세요.',
  notVerified: '되살린 것을 보관함에서 확인하지 못했습니다.',
  noReason: '되살리기가 실패했습니다 (rclone 이 사유를 알려 주지 않았습니다).',
  stopped: '되살리기를 멈췄습니다. 다시 누르면 이어서 합니다.',
  badRequest: '되살릴 항목이 올바르지 않습니다.'
} as const

/** rclone's reason, made fit for the screen and the log: a known cause gets its sentence; in anything else every run of 20 or more letters, digits, '_' or '-' (a Drive id, an encrypted name) becomes '…'. */
export function restoreReason(raw: string | undefined): string {
  const text = typeof raw === 'string' ? raw : ''
  if (/couldn't find id|notFound|Error 404/i.test(text)) return RESTORE_ERROR.gone
  if (/storageQuotaExceeded/i.test(text)) return RESTORE_ERROR.noSpace
  if (/userRateLimitExceeded|rateLimitExceeded|dailyLimitExceeded|User rate limit/i.test(text)) return RESTORE_ERROR.dailyLimit
  if (text.trim() === '') return RESTORE_ERROR.noReason
  return text.replace(/[A-Za-z0-9_-]{20,}/g, '…')
}

/** An error whose message is one of this feature's own sentences (it may hold a file name, never an id or an encrypted path). */
export class TrashError extends Error {}

/** The fixed sentences of trash.ts: they hold nothing but themselves. */
const FIXED_SENTENCES: ReadonlySet<string> = new Set<string>([...Object.values(TRASH_UNAVAILABLE), ...Object.values(TRASH_ERROR), ...Object.values(RESTORE_REFUSAL)])

/**
 * What a trash channel may throw to the screen and the log: a TrashError as it is; an error whose message is one of the
 * fixed sentences of TRASH_UNAVAILABLE / TRASH_ERROR / RESTORE_REFUSAL as it is; a ProtectedRemoteError (its message
 * holds the refused value) as RESTORE_ERROR.badRequest; anything else (rclone's own text) through restoreReason.
 */
export function screenError(e: unknown): Error {
  if (e instanceof TrashError) return e
  if (e instanceof ProtectedRemoteError) return new TrashError(RESTORE_ERROR.badRequest)
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : undefined
  if (message !== undefined && FIXED_SENTENCES.has(message)) return e instanceof Error ? e : new Error(message)
  return new TrashError(restoreReason(message))
}

export const dirExistsText = (name: string): string => `‘${name}’ 폴더가 이미 보관함에 있습니다. 폴더 안으로 들어가 필요한 파일을 되살려 주세요.`

export type RestorerDeps = {
  rc: () => RcCaller
  source: () => Promise<TrashSource>
  protectedRemotes: () => Promise<string[]>
  /** Why nothing may be restored to this vault path now, or null (that another restore runs is the restorer's own rule). */
  refusal: (path: string) => string | null
  log: DeletedLog
  /** Tells the drive that this vault folder changed. */
  forget: (dir: string) => Promise<void>
  appLog: (line: string) => void
  now?: () => number
  pollMs?: number
}

const POLL_MS = 1000
const DRIVE_ID = /^[A-Za-z0-9_-]{8,}$/
const RECURSIVE_FILES = { recurse: true, filesOnly: true, noMimeType: true, noModTime: true }
/** Runs of folder restores so far in this process: each one counts its files in a stats group of its own. */
let folderRuns = 0

type Listing = { list?: { Path?: unknown; Name?: unknown }[] }
const listedPaths = (l: Listing | undefined): string[] => (l?.list ?? []).map((e) => e.Path).filter((p): p is string => typeof p === 'string' && p !== '')
const joinPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/** The vault path a request restores to, or null when it is not one Drive id and one name inside the vault. */
function destinationOf(req: RestoreRequest | null | undefined): string | null {
  if (!req || typeof req.id !== 'string' || !DRIVE_ID.test(req.id)) return null
  const { name, dir } = req
  if (typeof name !== 'string' || name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) return null
  return isVaultPath(dir) ? joinPath(dir, name) : null
}

/** Throws the caller's refusal (a fixed sentence of RESTORE_REFUSAL, which screenError lets through). */
function refuse(why: string | null): void {
  if (why) throw new Error(why)
}

/** The restore under way. */
type Run = {
  rc: RcCaller
  running: TrashRunning
  /** The vault path restored to (it changes when a file is restored under a free name). */
  path: string
  jobid?: number
  stopping: boolean
  /** Settles once the restore has ended, however it ended. */
  ended: Promise<void>
}

/** Restores one thing at a time out of the Drive trash. Emits 'update' with `{ running: TrashRunning | null }`. */
export class TrashRestorer extends EventEmitter {
  private current: Run | null = null

  constructor(private deps: RestorerDeps) {
    super()
  }

  running(): TrashRunning | null {
    return this.current ? { ...this.current.running } : null
  }

  /** The vault path that is being restored to, or null. */
  runningPath(): string | null {
    return this.current?.path ?? null
  }

  async restore(req: RestoreRequest): Promise<RestoreResult> {
    let run: Run | undefined
    let ended = (): void => undefined
    try {
      const dest = destinationOf(req)
      if (dest === null) throw new TrashError(RESTORE_ERROR.badRequest)
      if (this.current) throw new Error(RESTORE_REFUSAL.running)
      refuse(this.deps.refusal(dest))
      run = {
        rc: this.deps.rc(),
        running: { id: req.id, name: req.name, isDir: req.isDir },
        path: dest,
        stopping: false,
        ended: new Promise<void>((resolve) => (ended = resolve))
      }
      this.current = run
      this.update()
      const src = await this.vouchedSource(run.rc, req)
      return await (req.isDir ? this.restoreDir(run, src, req) : this.restoreFile(run, src, req))
    } catch (e) {
      throw screenError(e)
    } finally {
      if (run) {
        this.current = null
        ended()
        this.update()
      }
    }
  }

  /** Stops the job that runs (the app is quitting). The marker of a folder restore stays. */
  async stop(): Promise<void> {
    const run = this.current
    if (!run) return
    run.stopping = true
    if (run.jobid !== undefined) await run.rc('job/stop', { jobid: run.jobid }).catch(() => undefined)
    await run.ended
  }

  /**
   * The vault's config, read anew, once the id is vouched for before anything is written: by the app's own record as
   * the same kind (what it deleted, or the folder restore that was cut short), or by the trash listing of the folder
   * the line was shown in, read again by that folder's id, where a folder must be one in the trash. A live folder's
   * id (or the vault folder's) would bring back every trashed file under it.
   */
  private async vouchedSource(rc: RcCaller, req: RestoreRequest): Promise<TrashSource> {
    const recent = this.deps.log.recent()
    const recorded = recent.items.some((i) => i.id === req.id && i.isDir === req.isDir) || (req.isDir === true && recent.restoring?.id === req.id)
    const parentId = req.parentId
    if (!recorded && typeof parentId !== 'string') throw new TrashError(RESTORE_ERROR.badRequest)
    const src = await this.deps.source()
    if (!recorded) {
      const lines = await listTrash(rc, src, parentId as string)
      if (!lines.some((l) => l.id === req.id && l.isDir === req.isDir && !l.live)) throw new TrashError(RESTORE_ERROR.badRequest)
    }
    return src
  }

  private async restoreFile(run: Run, src: TrashSource, req: RestoreRequest): Promise<RestoreResult> {
    const { rc } = run
    let name = req.name
    let dest = run.path
    if (await liveItem(rc, src.vaultRemote, dest)) {
      const suggested = await this.freeName(rc, src.vaultRemote, req.dir, name)
      if (!req.rename) return { result: 'exists', path: dest, suggested }
      name = suggested
      dest = joinPath(req.dir, name)
      refuse(this.deps.refusal(dest))
      run.path = dest
    }
    const protectedRemotes = await this.deps.protectedRemotes()
    const encPath = await this.encode(rc, src.vaultRemote, dest)
    const cmd = buildTrashRestoreFile({ ...src, fileId: req.id, encPath, protectedRemotes })
    // A copyid overwrites what is there: this look is the last call before it is sent, and nothing is awaited between.
    if (await liveItem(rc, src.vaultRemote, dest)) return { result: 'exists', path: dest, suggested: await this.freeName(rc, src.vaultRemote, req.dir, name) }
    await this.copy(run, cmd)
    const copied = await liveItem(rc, src.vaultRemote, dest)
    if (!copied || copied.isDir || (req.size !== undefined && copied.size !== req.size)) throw new TrashError(RESTORE_ERROR.notVerified)
    await this.deps.forget(req.dir)
    this.deps.log.remove(req.id)
    this.deps.appLog(`보관함 되살림: ${dest} (파일)`)
    return { result: 'restored', path: dest, name }
  }

  private async restoreDir(run: Run, src: TrashSource, req: RestoreRequest): Promise<RestoreResult> {
    const { rc } = run
    const { id, name, dir } = req
    const dest = run.path
    const resume = this.deps.log.recent().restoring?.id === id
    if (!resume && (await liveItem(rc, src.vaultRemote, dest))) throw new TrashError(dirExistsText(name))
    // What must be in the vault afterwards: every file under the trashed folder, by its path inside it.
    const inTrash = await rc<Listing>('operations/list', { fs: trashViewFs({ ...src, dirId: id, trashed: true }), remote: '', opt: RECURSIVE_FILES })
    const files = [...new Set(listedPaths(inTrash))]
    const total = files.length
    this.deps.log.setRestoring({ id, path: dest, name, at: (this.deps.now ?? Date.now)() })
    run.running = { ...run.running, done: 0, total }
    this.update()
    const protectedRemotes = await this.deps.protectedRemotes()
    const encPath = await this.encode(rc, src.vaultRemote, dest)
    const group = `trash-restore-${++folderRuns}`
    const cmd = buildTrashRestoreDir({ ...src, dirId: id, encPath, protectedRemotes, group })
    await this.copy(run, cmd, async () => {
      // Files copied so far; a count that can not be read leaves the number as it was.
      const stats = await rc<{ transfers?: unknown }>('core/stats', { group }).catch(() => undefined)
      const done = stats?.transfers
      if (typeof done !== 'number' || !Number.isFinite(done) || done === run.running.done) return
      run.running = { ...run.running, done }
      this.update()
    })
    let found = 0
    if (total === 0) {
      if (!(await liveItem(rc, src.vaultRemote, dest))?.isDir) throw new TrashError(RESTORE_ERROR.notVerified)
    } else {
      // rclone gives each Path from the root of the fs: the folder's own path comes first.
      const inVault = new Set(listedPaths(await rc<Listing>('operations/list', { fs: `${src.vaultRemote}:`, remote: dest, opt: RECURSIVE_FILES })))
      found = files.filter((f) => inVault.has(`${dest}/${f}`)).length
    }
    if (found < total) {
      await this.deps.forget(dir)
      return { result: 'partial', path: dest, done: found, total }
    }
    this.deps.log.setRestoring(null)
    this.deps.log.remove(id)
    await this.deps.forget(dir)
    this.deps.appLog(`보관함 되살림: ${dest} (폴더)`)
    return { result: 'restored', path: dest, name, files: total }
  }

  /** Sends the copy and waits for its end. Nothing is sent once stop() was asked. */
  private async copy(run: Run, cmd: RcCommand, onTick?: () => Promise<void>): Promise<void> {
    if (run.stopping) throw new TrashError(RESTORE_ERROR.stopped)
    const { jobid } = await run.rc<{ jobid: number }>(cmd.path, cmd.params)
    run.jobid = jobid
    const st = await waitJob(run.rc, jobid, { pollMs: this.deps.pollMs ?? POLL_MS, shouldStop: () => run.stopping, onTick })
    if (!st.success) throw new TrashError(run.stopping ? RESTORE_ERROR.stopped : restoreReason(st.error))
  }

  /** The encrypted form of a vault path, as the vault remote gives it. */
  private async encode(rc: RcCaller, vaultRemote: string, path: string): Promise<string> {
    const cmd = buildEncode({ vaultRemote, paths: [path] })
    const answer = await rc<{ result?: unknown }>(cmd.path, cmd.params)
    const encPath = Array.isArray(answer?.result) ? answer.result[0] : undefined
    if (typeof encPath !== 'string' || encPath === '') throw new TrashError(RESTORE_ERROR.noReason)
    return encPath
  }

  /** The name a file is offered under when its own is taken: the first free one in the folder as it is now. */
  private async freeName(rc: RcCaller, vaultRemote: string, dir: string, name: string): Promise<string> {
    const answer = await rc<Listing>('operations/list', { fs: `${vaultRemote}:`, remote: dir, opt: { noMimeType: true, noModTime: true } })
    return restoreName(name, (answer?.list ?? []).map((e) => e.Name).filter((n): n is string => typeof n === 'string'))
  }

  private update(): void {
    this.emit('update', { running: this.running() })
  }
}
