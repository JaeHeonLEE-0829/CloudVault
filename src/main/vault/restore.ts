// Restores ONE chosen file or folder out of the Google Drive trash to its place in the vault, by a copy inside
// Google addressed by Drive id (the commands and fs strings come from commands.ts). The order of the calls keeps
// three promises:
// - nothing in the vault is overwritten: a file's destination is looked at as the last call before the copyid is
//   sent, with nothing awaited between the two, and anything there counts; a folder copy leaves the files that exist
//   as they are;
// - only what was chosen comes back: an id is taken only when the app's own record, or the trash listing of the
//   folder it was shown in, vouches for it as that kind, and a folder only while it is in the trash;
// - it is never called restored when it is not: the vault is looked at afterwards.
// One restore at a time. A folder restore writes a marker in deleted.json right before its copy is sent and keeps it
// until every file it should bring back is in the vault, so that one cut short can be finished later (at the
// marker's place). Once stop() is asked nothing more goes out towards a copy. No error leaves here without
// screenError (rclone's text holds Drive ids and encrypted paths), and app.log gets the vault path only.
// The destination is found in Drive as it is at that moment (spec 2.1): every call that reaches it by path, and the copy,
// go by fs strings rclone has never seen, with three nonces per attempt — the looks before the copy, the copy, the looks
// after it. A string rclone has seen may still lead to a folder that has since gone to the trash.
import { EventEmitter } from 'node:events'
import { waitJob, type JobStatus, type RcCaller } from '../rclone/client'
import { ProtectedRemoteError, buildEncode, buildTrashRestoreDir, buildTrashRestoreFile, freshVaultFs, trashViewFs, type RcCommand, type TrashSource } from '../rclone/commands'
import { isVaultPath } from '../transfer/paths'
import type { RestoreRequest, RestoreResult, TrashRunning } from '../../shared/types'
import type { DeletedLog } from './deletedLog'
import { PURGE_ERROR, PURGE_REFUSAL, RESTORE_REFUSAL, TRASH_ERROR, TRASH_UNAVAILABLE, freshNonce, isDirNotFound, itemAt, listTrash, restoreName } from './trash'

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
const FIXED_SENTENCES: ReadonlySet<string> = new Set<string>([
  ...Object.values(TRASH_UNAVAILABLE),
  ...Object.values(TRASH_ERROR),
  ...Object.values(RESTORE_REFUSAL),
  ...Object.values(PURGE_REFUSAL),
  ...Object.values(PURGE_ERROR)
])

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
/** Another folder may not be restored while one restore is cut short: its marker would be lost. */
export const markerBusyText = (name: string): string => `‘${name}’ 폴더를 되살리다 멈춘 기록이 있습니다. 먼저 ‘이어서 되살리기’나 ‘그만두기’를 눌러 주세요.`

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
  /** A value for an fs string rclone has not seen before; never the same twice (default freshNonce). */
  nonce?: () => string
  /** How long a folder restore waits between two looks at a folder Google is still moving to the trash (default 2 s). */
  settleMs?: number
}

const POLL_MS = 1000
/** A folder deleted moments ago (spec 2.1, 4.3): at most this many looks at its live view, SETTLE_MS apart. */
const SETTLE_LOOKS = 10
const SETTLE_MS = 2000
/** Copies sent again for files the trash shows only after a copy (the first one not counted). */
const MORE_ROUNDS = 4
const DRIVE_ID = /^[A-Za-z0-9_-]{8,}$/
const RECURSIVE_FILES = { recurse: true, filesOnly: true, noMimeType: true, noModTime: true }
/** Runs of folder restores so far in this process: each one counts its files in a stats group of its own. */
let folderRuns = 0

type Listing = { list?: { Path?: unknown; Name?: unknown }[] }
const listedPaths = (l: Listing | undefined): string[] => (l?.list ?? []).map((e) => e.Path).filter((p): p is string => typeof p === 'string' && p !== '')
const joinPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)
const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const isName = (name: unknown): name is string => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\\]/.test(name)

/** The vault path a request restores to, or null when it is not one Drive id and one name inside the vault. */
function destinationOf(req: RestoreRequest | null | undefined): string | null {
  if (!req || typeof req.id !== 'string' || !DRIVE_ID.test(req.id)) return null
  if (!isName(req.name) || !isVaultPath(req.dir)) return null
  return joinPath(req.dir, req.name)
}

/** The listing's answer, or undefined when the folder it reaches is not in the vault. */
const unlessNotFound = <T>(e: unknown): T | undefined => {
  if (isDirNotFound(e)) return undefined
  throw e
}

/** Throws the caller's refusal (a fixed sentence of RESTORE_REFUSAL, which screenError lets through). */
function refuse(why: string | null): void {
  if (why) throw new Error(why)
}

/** A step after the restore is done (telling others about it): its failure must not make a restore that happened look failed. */
async function quietly(step: () => unknown): Promise<void> {
  try {
    await step()
  } catch {
    // The restore stands; only the news of it was lost.
  }
}

/** The restore under way. */
type Run = {
  rc: RcCaller
  /** rclone for every call on the way to the copy: it refuses once stop() was asked. */
  ask: RcCaller
  running: TrashRunning
  /** The vault path restored to (it changes when a file is restored under a free name). */
  path: string
  /** The vault folder it is restored into ('' for the top of the vault). */
  dir: string
  /** A folder restore that goes on from its marker. */
  resume: boolean
  /** This attempt's nonces: for the looks at the destination before the copy, for the copy, for the looks after it. */
  nonces: { before: string; copy: string; after: string }
  jobid?: number
  /** The stats group a folder restore counts its files in; deleted when the restore has ended. */
  group?: string
  stopping: boolean
  /** Ends a pause at once (stop() was asked). */
  wake?: () => void
  /** Settles once the restore has ended, however it ended. */
  ended: Promise<void>
}

/** Throws RESTORE_ERROR.stopped once stop() was asked: from then on nothing more goes out towards a copy. */
function halt(run: Run): void {
  if (run.stopping) throw new TrashError(RESTORE_ERROR.stopped)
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
      let dest = destinationOf(req)
      if (dest === null) throw new TrashError(RESTORE_ERROR.badRequest)
      if (this.current) throw new Error(RESTORE_REFUSAL.running)
      let name = req.name
      let resume = false
      const recent = this.deps.log.recent()
      const record = recent.items.find((i) => i.id === req.id && i.isDir === req.isDir)
      const marker = req.isDir === true ? recent.restoring : null
      // One folder restore cut short at a time: another one would write over its marker.
      if (marker && marker.id !== req.id) throw new TrashError(markerBusyText(marker.name))
      if (marker) {
        // The restore that was cut short goes on where it went, whatever place and name the request carries.
        if (marker.path === '' || !isVaultPath(marker.path) || !isName(marker.name)) throw new TrashError(RESTORE_ERROR.badRequest)
        dest = marker.path
        name = marker.name
        resume = true
      } else if (record) {
        // A recorded id goes back to where the app deleted it from, whatever place and name the request carries.
        if (record.path === '' || !isVaultPath(record.path)) throw new TrashError(RESTORE_ERROR.badRequest)
        dest = record.path
        name = baseOf(record.path)
      }
      refuse(this.deps.refusal(dest))
      const rc = this.deps.rc()
      const nonce = this.deps.nonce ?? freshNonce
      const started: Run = {
        rc,
        ask: (path, params) => (started.stopping ? Promise.reject(new TrashError(RESTORE_ERROR.stopped)) : rc(path, params)),
        running: { id: req.id, name, isDir: req.isDir },
        path: dest,
        dir: parentOf(dest),
        resume,
        nonces: { before: nonce(), copy: nonce(), after: nonce() },
        stopping: false,
        ended: new Promise<void>((resolve) => (ended = resolve))
      }
      run = started
      this.current = run
      this.update()
      const src = await this.vouchedSource(run.ask, req, record !== undefined || marker !== null)
      return await (req.isDir ? this.restoreDir(run, src, req) : this.restoreFile(run, src, req))
    } catch (e) {
      throw screenError(e)
    } finally {
      if (run) {
        this.current = null
        ended()
        this.update()
        // The folder restore's stats group is of no use once it has ended, however it ended (done, failed, stopped):
        // rclone would keep it until it quits. Not waited for, and a failure is ignored.
        if (run.group !== undefined) void run.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
      }
    }
  }

  /** Stops the job that runs (the app is quitting). The marker of a folder restore stays. */
  async stop(): Promise<void> {
    const run = this.current
    if (!run) return
    run.stopping = true
    run.wake?.()
    if (run.jobid !== undefined) await run.rc('job/stop', { jobid: run.jobid }).catch(() => undefined)
    await run.ended
  }

  /**
   * The vault's config, read anew, once the id is vouched for before anything is written: by the app's own record as
   * the same kind (what it deleted, or the folder restore that was cut short), or by the trash listing of the folder
   * the line was shown in, read again by that folder's id, where a folder must be one in the trash. A live folder's
   * id (or the vault folder's) would bring back every trashed file under it.
   */
  private async vouchedSource(rc: RcCaller, req: RestoreRequest, recorded: boolean): Promise<TrashSource> {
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
    const { ask, dir, nonces } = run
    // The folder the file goes into, as Drive has it now: one string for the looks before the copy, one for the look
    // after it. Both are built (and checked) before anything is sent.
    const before = freshVaultFs({ ...src, path: dir, nonce: nonces.before })
    const after = freshVaultFs({ ...src, path: dir, nonce: nonces.after })
    // Every free name is made from the name the file had: after 'a (되살림).txt' comes 'a (되살림 2).txt'.
    const original = run.running.name
    const freeName = (): Promise<string> => this.freeName(ask, before, original)
    if (await this.occupied(ask, before, original)) {
      const suggested = await freeName()
      if (!req.rename) return { result: 'exists', path: run.path, suggested }
      const renamed = joinPath(dir, suggested)
      refuse(this.deps.refusal(renamed))
      run.path = renamed
      run.running = { ...run.running, name: suggested }
      this.update()
    }
    const dest = run.path
    const name = run.running.name
    const protectedRemotes = await this.deps.protectedRemotes()
    const encPath = await this.encode(ask, src.vaultRemote, dest)
    const cmd = buildTrashRestoreFile({ ...src, fileId: req.id, encPath, nonce: nonces.copy, protectedRemotes })
    // A copyid overwrites what is there: this look is the last call before it is sent, and nothing is awaited between.
    if (await this.occupied(ask, before, name)) return { result: 'exists', path: dest, suggested: await freeName() }
    const outcome = await this.copy(run, cmd)
    // Stopped while it was waited for, the copy may still have been made (the place was free right before it was
    // sent): one look tells which.
    const copied = await itemAt(run.rc, after, name).catch((e: unknown) => {
      if (outcome === 'stopped') return null
      throw e
    })
    if (!copied || copied.isDir || (req.size !== undefined && copied.size !== req.size)) {
      throw new TrashError(outcome === 'stopped' ? RESTORE_ERROR.stopped : RESTORE_ERROR.notVerified)
    }
    await quietly(() => this.deps.forget(dir))
    await quietly(() => this.deps.log.remove(req.id))
    await quietly(() => this.deps.appLog(`보관함 되살림: ${dest} (파일)`))
    return { result: 'restored', path: dest, name }
  }

  private async restoreDir(run: Run, src: TrashSource, req: RestoreRequest): Promise<RestoreResult> {
    const { ask, dir, nonces } = run
    const { id } = req
    const dest = run.path
    const name = run.running.name
    // The folder is looked for in its parent, and read itself, as Drive has them now: by strings of the looks before
    // the copy and of the looks after it, all built (and checked) before anything is sent.
    const own = baseOf(dest)
    const parentBefore = freshVaultFs({ ...src, path: dir, nonce: nonces.before })
    const parentAfter = freshVaultFs({ ...src, path: dir, nonce: nonces.after })
    const destBefore = freshVaultFs({ ...src, path: dest, nonce: nonces.before })
    const destAfter = freshVaultFs({ ...src, path: dest, nonce: nonces.after })
    if (!run.resume && (await this.occupied(ask, parentBefore, own))) throw new TrashError(dirExistsText(name))
    // A folder deleted moments ago: Google flags the files inside as trashed only gradually, and the trash shows only the
    // flagged ones. Its live view by id shows the others until then.
    await this.settle(run, trashViewFs({ ...src, dirId: id, trashed: false }))
    // What must be in the vault afterwards: every file under the trashed folder, by its path inside it.
    const trashedFs = trashViewFs({ ...src, dirId: id, trashed: true })
    const readTrash = async (): Promise<string[]> => listedPaths(await ask<Listing>('operations/list', { fs: trashedFs, remote: '', opt: RECURSIVE_FILES }))
    const files = [...new Set(await readTrash())]
    // Going on from its marker, the files an earlier run brought back count as done (spec 4.3).
    const already = run.resume ? await this.alreadyThere(ask, destBefore, files) : 0
    run.running = { ...run.running, done: already, total: files.length }
    this.update()
    const protectedRemotes = await this.deps.protectedRemotes()
    const encPath = await this.encode(ask, src.vaultRemote, dest)
    const group = `trash-restore-${++folderRuns}`
    run.group = group
    // Every round of this attempt sends the same copy: the destination this attempt resolved, and one stats group, so
    // that the count goes on.
    const cmd = buildTrashRestoreDir({ ...src, dirId: id, encPath, nonce: nonces.copy, protectedRemotes, group })
    const onTick = async (): Promise<void> => {
      // Files copied so far by this run; a count that can not be read leaves the number as it was.
      const stats = await run.rc<{ transfers?: unknown }>('core/stats', { group }).catch(() => undefined)
      const copied = stats?.transfers
      if (typeof copied !== 'number' || !Number.isFinite(copied) || already + copied === run.running.done) return
      run.running = { ...run.running, done: already + copied }
      this.update()
    }
    /** The trash still showed new files after the last round allowed. */
    let growing = false
    for (let round = 0; ; round++) {
      const outcome = await this.copy(run, cmd, {
        // Written once the command is ready, right before the first send: a copy that never went out leaves no marker.
        beforeSend: round === 0 ? () => this.deps.log.setRestoring({ id, path: dest, name, at: (this.deps.now ?? Date.now)() }) : undefined,
        onTick
      })
      if (outcome === 'stopped') throw new TrashError(RESTORE_ERROR.stopped)
      // The trash again: files Google has flagged since the list was read are copied by another round.
      const known = new Set(files)
      const added = [...new Set(await readTrash())].filter((p) => !known.has(p))
      if (added.length === 0) break
      for (const p of added) files.push(p)
      run.running = { ...run.running, total: files.length }
      this.update()
      if (round === MORE_ROUNDS) {
        growing = true
        break
      }
    }
    const total = files.length
    let found = 0
    if (total === 0) {
      if (!(await itemAt(run.rc, parentAfter, own))?.isDir) throw new TrashError(RESTORE_ERROR.notVerified)
    } else {
      // Each Path is relative to the folder itself. A folder that is not in the vault at all was not restored.
      const listing = await run.rc<Listing>('operations/list', { fs: destAfter, remote: '', opt: RECURSIVE_FILES }).catch((e: unknown) => {
        throw isDirNotFound(e) ? new TrashError(RESTORE_ERROR.notVerified) : e
      })
      const inVault = new Set(listedPaths(listing))
      found = files.filter((f) => inVault.has(f)).length
    }
    // A list that still grew after the last round: what is known may be done, but not the folder (the marker stays, and
    // [이어서 되살리기] a little later finishes it).
    if (growing || found < total) {
      await quietly(() => this.deps.forget(dir))
      return { result: 'partial', path: dest, done: found, total }
    }
    await quietly(() => this.deps.log.setRestoring(null))
    await quietly(() => this.deps.log.remove(id))
    await quietly(() => this.deps.forget(dir))
    await quietly(() => this.deps.appLog(`보관함 되살림: ${dest} (폴더)`))
    return { result: 'restored', path: dest, name, files: total }
  }

  /**
   * Sends the copy and waits for its end: 'done', or 'stopped' when stop() ended the wait. Nothing is sent once stop()
   * was asked; `beforeSend` runs right before the send, with nothing awaited between. When the job's end can no longer
   * be followed (a poll failed), the job is stopped as well as can be before the error goes on: a later attempt must
   * not run beside it. Throws rclone's reason (screened) when the copy failed.
   */
  private async copy(run: Run, cmd: RcCommand, o: { beforeSend?: () => void; onTick?: () => Promise<void> } = {}): Promise<'done' | 'stopped'> {
    halt(run)
    o.beforeSend?.()
    const { jobid } = await run.rc<{ jobid: number }>(cmd.path, cmd.params)
    run.jobid = jobid
    let st: JobStatus & { stopped: boolean }
    try {
      st = await waitJob(run.rc, jobid, { pollMs: this.deps.pollMs ?? POLL_MS, shouldStop: () => run.stopping, onTick: o.onTick })
    } catch (e) {
      await run.rc('job/stop', { jobid }).catch(() => undefined)
      throw e
    }
    if (st.success) return 'done'
    if (run.stopping) return 'stopped'
    throw new TrashError(restoreReason(st.error))
  }

  /**
   * Whether anything is at `name` inside the folder `fs` names now. Only rclone's `item: null` counts as free: this is the
   * look that keeps a copy from overwriting, so an item without an id, or an answer without an item, counts as there.
   */
  private async occupied(rc: RcCaller, fs: string, name: string): Promise<boolean> {
    const answer = await rc<{ item?: unknown }>('operations/stat', { fs, remote: name })
    return answer?.item !== null
  }

  /**
   * Waits while the folder's live view (`liveFs`, by id, top level) still shows entries Google has not flagged as trashed
   * yet: at most SETTLE_LOOKS looks, settleMs apart, then it goes on anyway (the readings after each copy catch the rest).
   * A look that can not be made ends the wait; stop() ends it with RESTORE_ERROR.stopped.
   */
  private async settle(run: Run, liveFs: string): Promise<void> {
    for (let looks = 1; ; looks++) {
      let entries: number
      try {
        const live = await run.ask<Listing>('operations/list', { fs: liveFs, remote: '' })
        entries = Array.isArray(live?.list) ? live.list.length : 0
      } catch {
        halt(run)
        return
      }
      if (entries === 0 || looks >= SETTLE_LOOKS) return
      await this.pause(run, this.deps.settleMs ?? SETTLE_MS)
      halt(run)
    }
  }

  /** Waits `ms`, or less when stop() is asked meanwhile. */
  private pause(run: Run, ms: number): Promise<void> {
    if (run.stopping) return Promise.resolve()
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        run.wake = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      run.wake = done
    })
  }

  /** How many of `files` (paths inside the folder `fs` names) are there now; none when the folder is not in the vault. */
  private async alreadyThere(rc: RcCaller, fs: string, files: string[]): Promise<number> {
    const listing = await rc<Listing>('operations/list', { fs, remote: '', opt: RECURSIVE_FILES }).catch(unlessNotFound<Listing>)
    const there = new Set(listedPaths(listing))
    return files.filter((f) => there.has(f)).length
  }

  /** The encrypted form of a vault path, as the vault remote gives it. */
  private async encode(rc: RcCaller, vaultRemote: string, path: string): Promise<string> {
    const cmd = buildEncode({ vaultRemote, paths: [path] })
    const answer = await rc<{ result?: unknown }>(cmd.path, cmd.params)
    const encPath = Array.isArray(answer?.result) ? answer.result[0] : undefined
    if (typeof encPath !== 'string' || encPath === '') throw new TrashError(RESTORE_ERROR.noReason)
    return encPath
  }

  /** The name a file is offered under when its own is taken: the first free one in the folder `fs` names, as it is now (none taken when it is not in the vault). */
  private async freeName(rc: RcCaller, fs: string, name: string): Promise<string> {
    const answer = await rc<Listing>('operations/list', { fs, remote: '', opt: { noMimeType: true, noModTime: true } }).catch(unlessNotFound<Listing>)
    return restoreName(name, (answer?.list ?? []).map((e) => e.Name).filter((n): n is string => typeof n === 'string'))
  }

  /** Tells each listener on its own: one that throws (a window that is gone) must not change a restore's outcome or keep the others from hearing. */
  private update(): void {
    const payload = { running: this.running() }
    for (const listener of this.rawListeners('update')) {
      try {
        Reflect.apply(listener, this, [payload])
      } catch {
        // What runs is what it is; a listener's failure changes nothing about it.
      }
    }
  }
}
