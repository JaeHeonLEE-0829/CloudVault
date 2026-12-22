// v13.7: the archive jobs (design "The job", "After a restart"). One job at a time goes through
//   받는 중 (receive) → 확인 중 (check) → 암호 (password, only when needed) → 푸는 중 (extract) → 정리 (tidy)
// in its own temp folder `<profile>\extract-tmp\<id>\` (`a\` the volumes, `o\` what 7-Zip wrote, `w\` a wrap folder);
// the others wait in order. A job that asks for its password gives its turn away meanwhile (review note 6): the next
// one goes on, and the asking one takes the next turn once its password fitted. Then 올리는 중 (upload): the top entries
// go to the transfer queue (ordinary batches) and the next job may start while this one follows its batches.
// 끝 (review M1/M2): 'done' when every file the archive lists landed (exit 0, each with its size) and every one of them is
// confirmed in the vault — sent, or skipped as identical; then the archive (with its volumes) goes to the trash if that
// was chosen, by the app's ordinary delete. 'kept' when the job went through but not every file is confirmed (7-Zip's
// warnings, a file that did not land, a `skip` answer, files taken for the same without a comparison, files not sent)
// or the trash step could not be made: the archive stays and the row says why. 'failed' when a batch failed, was
// cancelled or left the list. The temp folder stays as long as a batch of the job can still be tried again.
// [멈추기] at any step: the rclone job or 7-Zip is stopped, batches of the job not yet done are cancelled, the temp folder
// is removed; what arrived in the vault stays. The archive itself is never touched by a stop or a failure.
// Kept in extract-jobs.json (never a password). At start: a 7-Zip a crash left running is ended; a job that was
// anywhere before 'upload' ends as interrupted (its temp folder removed); one that was uploading goes on following its
// batches; temp folders no job names go.
// Everything outside (rclone, the queue, 7-Zip, the vault's listing and delete, the disk, processes) comes in through
// ExtractDeps, so that this file runs without Electron.
import * as nodeFs from 'node:fs'
import path from 'node:path'
import { JsonStore, versionOne } from '../jsonStore'
import { archiveName, sameSet, volumesOf, wrapNameOf, type ArchiveKind } from '../../shared/archiveNames'
import { pairKey } from '../transfer/names'
import { shownError } from '../transfer/errorText'
import { withoutIds } from '../upload/pickerErrors'
import { keepBothName } from '../vault/changeRules'
import { fromLocalName, toLocalName } from '../vault/rcloneNames'
import { landedPath } from '../../shared/landed'
import {
  batchVerdict,
  codepageOf,
  collisionPairs,
  collisionText,
  diskLowText,
  doneSummary,
  JOB_ID,
  KEPT,
  keptSummary,
  landedCheck,
  listFacts,
  localVolumeName,
  needsTemp,
  newJobId,
  roomText,
  SUMMARY,
  topShape,
  unsafeText,
  uploadOutcome,
  type ArchiveEntry,
  type BatchVerdict,
  type LandedFile
} from './archiveRules'
import type { ExtractOutcome, Handle, ListOutcome, RunOptions, TestOutcome } from './sevenZip'
import type { Volume } from './receive'
import { isOwn7z, type Procs } from './procs'
import type {
  ExtractCodepage,
  ExtractJob,
  ExtractPasswordAnswer,
  ExtractPasswordResult,
  ExtractRequest,
  ExtractSaveNote,
  ExtractWrap,
  TransferBatch
} from '../../shared/types'

export const EXTRACT_TMP = 'extract-tmp'
export const EXTRACT_JOBS_FILE = 'extract-jobs.json'
/** Ended jobs kept in the list (newest first). */
export const ENDED_KEPT = 30
/** While a job runs its progress is told at most this often. */
export const TELL_MS = 250
/** Review note 8: how often the temp drive's free space is looked at while 7-Zip writes. */
export const DISK_POLL_MS = 2000

export const EXTRACT_TEXT = {
  blocked: '압축 풀기 기록 파일을 읽을 수 없어 지금은 풀 수 없습니다. 파일은 그대로 두었습니다.',
  notFound: (name: string): string => `보관함에서 찾지 못했습니다: ${name}`,
  missingVolume: (name: string): string => `분할 압축의 일부가 없습니다: ${name}`,
  already: (name: string): string => `이미 풀고 있는 압축 파일입니다: ${name}`,
  outside: '압축에서 나온 파일이 임시 폴더 밖을 가리켜 올리지 않았습니다.',
  closing: '앱을 끄는 중이라 풀 수 없습니다.',
  notReady: '압축 풀기를 준비하는 중입니다. 잠시 뒤 다시 해 주세요.',
  listFailed: '보관함 폴더를 읽지 못해'
} as const

/** What one archive of a request becomes (planJobs): its volumes as listed now, each with its name in the temp folder. */
export type PlannedArchive = {
  path: string
  name: string
  folder: string
  kind: ArchiveKind
  volumes: (Volume & { modTime: string })[]
  bytes: number
}

/** A listed entry of the archive's folder. */
export type FolderEntry = { name: string; isDir: boolean; size: number; modTime: string }

const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const joinVault = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/**
 * The archives (first volumes, by vault path, all of one folder) with their volumes, from one listing of that folder.
 * Refused with the sentence when one is not there or a volume of a set is missing.
 */
export function planJobs(archives: readonly string[], listing: readonly FolderEntry[]): { planned: PlannedArchive[] } | { refusal: string } {
  const files = listing.filter((e) => !e.isDir)
  const names = files.map((e) => e.name)
  const planned: PlannedArchive[] = []
  for (const p of archives) {
    const name = lastPiece(p)
    const a = archiveName(name)
    if (!a || !files.some((e) => e.name === name)) return { refusal: EXTRACT_TEXT.notFound(name) }
    const set = volumesOf(name, names)
    if (set.missing !== null) return { refusal: EXTRACT_TEXT.missingVolume(set.missing) }
    const folder = parentOf(p)
    const volumes = set.volumes.map((v) => {
      const e = files.find((f) => f.name === v) as FolderEntry
      return { path: joinVault(folder, v), local: localVolumeName(archiveName(v)?.suffix ?? ''), size: Math.max(0, e.size), modTime: e.modTime }
    })
    planned.push({ path: p, name, folder, kind: a.kind, volumes, bytes: volumes.reduce((n, v) => n + v.size, 0) })
  }
  return { planned }
}

/** The fs this file walks and changes the temp folders with (Electron's original-fs in the app: an `.asar` is a file). */
export type ArchiveFs = Pick<typeof nodeFs, 'readdirSync' | 'lstatSync' | 'mkdirSync' | 'renameSync' | 'unlinkSync' | 'rmdirSync' | 'existsSync'> & {
  /** Removes a folder with everything in it (retrying a file held for a moment); never follows a link. */
  rmTree: (dir: string) => Promise<void>
}

const defaultFs: ArchiveFs = {
  readdirSync: nodeFs.readdirSync,
  lstatSync: nodeFs.lstatSync,
  mkdirSync: nodeFs.mkdirSync,
  renameSync: nodeFs.renameSync,
  unlinkSync: nodeFs.unlinkSync,
  rmdirSync: nodeFs.rmdirSync,
  existsSync: nodeFs.existsSync,
  rmTree: (dir) => nodeFs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/** The 7-Zip wrapper as the jobs use it (sevenZip.ts). */
export type SevenZipLike = {
  verify(): Promise<void>
  list(archive: string, o: RunOptions & { password?: string }): Handle<ListOutcome>
  test(archive: string, o: RunOptions & { password: string; entry?: string | null }): Handle<TestOutcome>
  extract(archive: string, out: string, o: RunOptions & { password?: string; onPercent?: (n: number) => void }): Handle<ExtractOutcome>
}

export type ExtractDeps = {
  /** The profile folder: `extract-tmp\` and `extract-jobs.json` are in it. */
  profile: string
  now?: () => number
  newId?: () => string
  sevenZip: SevenZipLike
  passwords: {
    canSave(): boolean
    count(): number
    candidates(): { id: string; password: string }[]
    used(id: string): void
    /** `이 암호 저장` (review S4): never throws, says what became of it. */
    trySave(label: string, password: string): ExtractSaveNote
  }
  vault: {
    /** The entries directly in a vault folder; throws when it can not be listed. */
    list(folder: string): Promise<FolderEntry[]>
    /** The volumes into `dir` (receive.ts). */
    receive(o: { volumes: Volume[]; dir: string; group: string; onBytes: (received: number, speed: number) => void; stopped: () => boolean }): Promise<'done' | 'stopped'>
    /** The archive's volumes to the app's ordinary delete (the trash): null when handed over, else why not (`…이라`). */
    trash(paths: string[]): Promise<string | null>
    /**
     * Sandbox pass 1: removes ONE folder of the vault only if it holds nothing (rclone's rmdir, never a purge). Never
     * throws: a folder that is not empty, or any failure, leaves it as it is.
     */
    removeEmptyFolder?(path: string): Promise<void>
  }
  queue: {
    /** Upload batches of these local paths into the vault folder; their ids. Throws the queue's sentence. */
    enqueueUpload(localPaths: string[], vaultFolder: string): string[]
    batch(id: string): TransferBatch | undefined
    cancel(id: string): void
    /** transfers.json could not be read: the batches are not known now (nothing is judged by their absence). */
    unreadable(): boolean
    /** Review S2: the vault names unfinished upload batches put directly into `folder` (taken for a new folder's name). */
    uploadsInto?(folder: string): string[]
  }
  disk: { free(dir: string): number | null; drive(dir: string): string; /** the disk guard's stop margin */ margin: number }
  log?: (line: string) => void
  tell?: (jobs: ExtractJob[]) => void
  /** A job began to ask for its password (the window is brought forward, as for an asking batch). */
  asked?: (job: ExtractJob) => void
  /** A password was saved from the password window. */
  passwordsChanged?: () => void
  fs?: ArchiveFs
  /** How long a finished upload's temp folder waits before it goes (the queue's listeners read its files once more). */
  settleMs?: number
  /** Review note 8: how often the free space is looked at while 7-Zip writes (default DISK_POLL_MS). */
  diskPollMs?: number
  /** Review note 10: asking Windows about one process, and ending one; with `toolExe`, the full path of our 7z.exe. */
  procs?: Procs
  toolExe?: string
}

/** What extract-jobs.json keeps of a job beyond what the screens see. Never a password. */
type StoredJob = ExtractJob & {
  wrap: ExtractWrap
  wrapName?: string
  codepage: ExtractCodepage
  kind: ArchiveKind
  /** Every volume as listed when the job was queued: the trash step goes only if they are still the same. */
  marks: (Volume & { modTime: string })[]
  /** The verdict of each batch of the job, as last seen ended (a batch may leave the list later). */
  seen?: Record<string, BatchVerdict>
  /** Review M1: 7-Zip ended with warnings, or a listed file did not land as listed: the archive is never trashed. */
  incomplete?: true
  /** Review pass 2 (N4): files that landed with another size than listed, removed before the upload. */
  dropped?: number
  /** Review S2: the top-level names this job puts into its folder (a later job's new folder takes none of them). */
  reserved?: string[]
  /** Review note 10: the 7-Zip process the job runs now, and when it started. */
  proc?: { pid: number; at: number }
  /** Review note 12: the job's record, read at a start, does not hold up: it never trashes (the reason, `…어`). */
  noTrash?: string
  /** Ended, and its temp folder kept for a failed batch that may be tried again. */
  tempKept?: true
  /** Cleared from the list, kept only for that temp folder. */
  hidden?: true
}

type Answer =
  | { kind: 'stop' }
  | { kind: 'skip' }
  | { kind: 'password'; password: string; save: boolean; label: string; done: (r: ExtractPasswordResult) => void }

/**
 * What a job carries in memory only while it runs (never saved): [멈추기], the 7-Zip run, the password window, and
 * whether the password window was skipped.
 */
type Run = { stop: boolean; handle: Handle<unknown> | null; answer: ((a: Answer) => void) | null; skipped?: boolean }

const ACTIVE: readonly ExtractJob['status'][] = ['waiting', 'running', 'asking', 'stopping']
const isActive = (j: ExtractJob): boolean => ACTIVE.includes(j.status)

type FileShape = { version: 1; jobs: StoredJob[] }

const readFile = (raw: unknown): FileShape | null => (versionOne(raw, ['jobs']) ? (raw as FileShape) : null)

const PHASES: readonly string[] = ['receive', 'check', 'password', 'extract', 'tidy', 'upload']
const STATUSES: readonly string[] = ['waiting', 'running', 'asking', 'stopping', 'done', 'kept', 'failed', 'stopped']

/** A job of the file that this build can follow (anything else is left out: it never reaches the temp folders). */
function storedJobOk(j: unknown): j is StoredJob {
  const s = j as StoredJob | null
  return (
    !!s &&
    typeof s === 'object' &&
    typeof s.id === 'string' &&
    JOB_ID.test(s.id) &&
    typeof s.name === 'string' &&
    typeof s.path === 'string' &&
    typeof s.folder === 'string' &&
    STATUSES.includes(s.status) &&
    PHASES.includes(s.phase) &&
    Array.isArray(s.marks) &&
    s.marks.length > 0 &&
    // A temp name is `a` and a volume suffix: nothing that could name a place outside the job's folder.
    s.marks.every((m) => !!m && typeof m.path === 'string' && typeof m.local === 'string' && /^a(\.[A-Za-z0-9]+)+$/.test(m.local) && typeof m.size === 'number') &&
    (s.batches === undefined || (Array.isArray(s.batches) && s.batches.every((b) => typeof b === 'string'))) &&
    (s.tops === undefined || (Array.isArray(s.tops) && s.tops.every((t) => typeof t === 'string')))
  )
}

/**
 * Review note 12: whether a job's record holds up for the trash step: its archive is a first volume the rules accept,
 * in the job's folder, and every volume is of that set in that folder with a recorded time; an uploading job names its
 * batches. null: it does; else the reason the archive stays.
 */
function recordDoubt(j: StoredJob): string | null {
  const a = archiveName(lastPiece(j.path))
  if (!a || a.index !== 1 || parentOf(j.path) !== j.folder || j.marks[0]?.path !== j.path) return KEPT.record
  for (const m of j.marks) {
    const b = archiveName(lastPiece(m.path))
    if (!b || !sameSet(a, b) || parentOf(m.path) !== j.folder || typeof m.modTime !== 'string' || m.modTime === '') return KEPT.record
  }
  if (j.phase === 'upload' && (!j.batches || j.batches.length === 0)) return KEPT.record
  return null
}

/** The screens' copy of a job: without what only extract-jobs.json needs. */
function shown(j: StoredJob): ExtractJob {
  const {
    wrap: _w,
    wrapName: _n,
    codepage: _c,
    kind: _k,
    marks: _m,
    seen: _s,
    incomplete: _i,
    dropped: _dr,
    reserved: _r,
    proc: _p,
    noTrash: _x,
    tempKept: _t,
    hidden: _h,
    ...rest
  } = j
  const copy: ExtractJob & { doneBatches?: unknown } = { ...rest, ...(rest.batches ? { batches: [...rest.batches] } : {}), ...(rest.tops ? { tops: [...rest.tops] } : {}), ...(rest.ask ? { ask: { ...rest.ask } } : {}) }
  // A record of the first build of v13.7 may still carry it.
  delete copy.doneBatches
  return copy
}

/** rclone's or Node's text as a row may keep it: without long-path heads, connection-string pieces and ids (review note 11). */
const cleanError = (e: unknown): string => withoutIds(shownError(messageOf(e)))

export class ExtractJobs {
  private jobs: StoredJob[] = []
  private readonly runs = new Map<string, Run>()
  private readonly store: JsonStore<FileShape>
  private readonly now: () => number
  private readonly fs: ArchiveFs
  /** The job that has the turn (receive … tidy, one at a time); null: none. */
  private slot: string | null = null
  /** Jobs whose password fitted and that wait for the turn again (they go before the jobs not started yet). */
  private waiters: { id: string; resolve: (got: boolean) => void }[] = []
  /** The app is closing: nothing starts, nothing more is saved about a job that is cut. */
  private closing = false
  /** Upload-phase jobs whose end is being written (trash, temp folder): judged once. */
  private finishing = new Set<string>()
  private toldAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setTimeout> | null = null
  private started = false
  /** start() has ended the last run's 7-Zip and removed its folders: jobs may run (review pass 2, N3/N7). */
  private ready = false
  private looking = false
  private lookAgain = false

  constructor(private readonly d: ExtractDeps) {
    this.now = d.now ?? Date.now
    this.fs = d.fs ?? defaultFs
    this.store = new JsonStore<FileShape>({
      file: path.join(d.profile, EXTRACT_JOBS_FILE),
      read: readFile,
      write: (v) => v,
      empty: { version: 1, jobs: [] },
      blocked: EXTRACT_TEXT.blocked
    })
  }

  get tmpRoot(): string {
    return path.join(this.d.profile, EXTRACT_TMP)
  }

  private tmpOf(id: string): string {
    return path.join(this.tmpRoot, id)
  }

  // ---- the list ----

  /** Active jobs first (in the order they were queued), then the newest ENDED_KEPT ended ones (newest first). Copies. */
  list(): ExtractJob[] {
    const visible = this.jobs.filter((j) => !j.hidden)
    const active = visible.filter(isActive).sort((a, b) => a.createdAt - b.createdAt)
    const ended = visible.filter((j) => !isActive(j)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    return [...active, ...ended].map(shown)
  }

  /** Jobs before their upload (what quitting cuts: an uploading job's batches are the queue's own work). */
  working(): number {
    return this.jobs.filter((j) => isActive(j) && j.phase !== 'upload').length
  }

  /** Counts by status, for the diagnostics (never a name). */
  counts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const j of this.jobs) if (!j.hidden) out[j.status] = (out[j.status] ?? 0) + 1
    return out
  }

  /** Every name and path the jobs hold (the diagnostics mask them in the logs). */
  names(): string[] {
    return this.jobs.flatMap((j) => [j.name, j.path, j.folder, ...(j.upload ? [j.upload.name] : []), ...(j.reserved ?? [])])
  }

  /** Whether `path` (a vault path) is, or holds, the archive or the folder of a job that is not over. */
  touches(p: string, overlaps: (a: string, b: string) => boolean): boolean {
    return this.jobs.some((j) => isActive(j) && (overlaps(p, j.path) || j.marks.some((m) => overlaps(p, m.path))))
  }

  /** The vault path of an archive a job not over is extracting, by the pairing rule; null when none. */
  busyWith(paths: readonly string[]): string | null {
    for (const p of paths) {
      const k = pairKey(p)
      const j = this.jobs.find((x) => isActive(x) && pairKey(x.path) === k)
      if (j) return j.name
    }
    return null
  }

  /** Why no job can be queued now (not started yet, closing, the state file does not read), or null. */
  refusal(): string | null {
    if (this.closing) return EXTRACT_TEXT.closing
    if (!this.started) return EXTRACT_TEXT.notReady
    return this.store.blockedBy() !== null ? EXTRACT_TEXT.blocked : null
  }

  // ---- start, restart ----

  /**
   * At the app's start: the jobs of the last run. A 7-Zip a crash left running is ended first. One that was before
   * 'upload' ends as interrupted (its temp folder goes); one that was uploading goes on following its batches; temp
   * folders that no job names are removed.
   */
  async start(): Promise<void> {
    if (this.started) return
    // Review pass 2 (N3): everything up to the first await is one step. The loaded jobs are in place, the file is
    // written and the folders to remove are listed before anything waits, so that a job queued meanwhile (archive:start
    // during the clean-up below) is neither dropped nor written over, and its temp folder is never one of those removed.
    this.started = true
    const loaded = this.store.get().jobs.filter(storedJobOk)
    const at = this.now()
    let cut = 0
    let followed = 0
    const leftovers: { j: StoredJob; proc: { pid: number; at: number } }[] = []
    for (const j of loaded) {
      if (j.proc) leftovers.push({ j, proc: j.proc })
      if (!isActive(j)) continue
      if (j.phase === 'upload' && (j.status === 'running' || j.status === 'stopping')) {
        j.resumed = true
        const doubt = recordDoubt(j)
        if (doubt) j.noTrash = doubt
        followed++
        continue
      }
      cut++
      j.status = 'failed'
      j.summary = SUMMARY.interrupted
      j.endedAt = at
      delete j.ask
      delete j.speed
      delete j.reserved
    }
    this.jobs = [...loaded, ...this.jobs.filter((x) => !loaded.some((l) => l.id === x.id))]
    const keep = new Set(this.jobs.filter((j) => (j.phase === 'upload' && isActive(j)) || j.tempKept).map((j) => j.id))
    // A file that is there but does not read may name folders a failed batch still needs: none is removed then.
    let stale: string[] = []
    try {
      if (this.store.blockedBy() === null && this.fs.existsSync(this.tmpRoot)) stale = this.fs.readdirSync(this.tmpRoot).filter((name) => !keep.has(name))
    } catch {
      /* the next start looks again */
    }
    this.trim()
    this.save()
    this.tellNow()
    this.queueChanged()

    let removed = 0
    try {
      // A 7-Zip the last run left (a crash, or a quit while it ran) is ended before its folder is removed.
      for (const { j, proc } of leftovers) {
        await this.endLeftover(proc)
        if (j.proc === proc) delete j.proc
      }
      for (const name of stale) {
        // Never a folder a job of this run has taken meanwhile (an id is never one of a folder that was there: freshId).
        if (this.jobs.some((j) => j.id === name && (isActive(j) || j.tempKept))) continue
        await this.removeDir(path.join(this.tmpRoot, name))
        removed++
      }
      if (leftovers.length) this.save()
      if (cut || followed || removed) this.log(`압축 풀기: 지난번 작업 중단 ${cut}개, 올리기 이어서 따라감 ${followed}개, 남은 임시 폴더 지움 ${removed}개`)
    } finally {
      // Jobs queued meanwhile start only now: no 7-Zip of this run exists while the last run's one is looked for (N7).
      this.ready = true
      this.pump()
    }
  }

  /** Review note 10: a 7-Zip the last run left: ended when it is still running and is exactly ours. */
  private async endLeftover(proc: { pid: number; at: number }): Promise<void> {
    const procs = this.d.procs
    const exe = this.d.toolExe
    if (!procs || !exe || !Number.isInteger(proc?.pid) || typeof proc?.at !== 'number') return
    try {
      const info = await procs.info(proc.pid)
      if (!isOwn7z(info, exe, proc.at)) return
      await procs.killTree(proc.pid)
      this.log('압축 풀기: 지난번에 남은 7-Zip 을 끝냄')
    } catch {
      /* its temp folder is removed at a later start */
    }
  }

  /**
   * [풀기]: one job per planned archive, waiting in order. Throws the sentence when the state file is not understood or
   * an archive is already being extracted.
   */
  add(planned: readonly PlannedArchive[], req: Pick<ExtractRequest, 'afterwards' | 'wrap' | 'wrapName' | 'codepage'>): ExtractJob[] {
    const why = this.refusal()
    if (why) throw new Error(why)
    const busy = this.busyWith(planned.map((p) => p.path))
    if (busy) throw new Error(EXTRACT_TEXT.already(busy))
    const at = this.now()
    const ids: string[] = []
    const made: StoredJob[] = planned.map((p, i) => ({
      id: this.freshId(ids),
      name: p.name,
      path: p.path,
      folder: p.folder,
      volumes: p.volumes.length,
      bytes: p.bytes,
      afterwards: req.afterwards === 'trash' ? 'trash' : 'keep',
      status: 'waiting',
      phase: 'receive',
      createdAt: at + i,
      wrap: req.wrap === 'typed' || req.wrap === 'none' ? req.wrap : 'archive',
      ...(req.wrap === 'typed' && typeof req.wrapName === 'string' ? { wrapName: req.wrapName } : {}),
      codepage: req.codepage === 'ko' || req.codepage === 'ja' || req.codepage === 'utf8' ? req.codepage : 'auto',
      kind: p.kind,
      marks: p.volumes.map((v) => ({ ...v }))
    }))
    this.jobs.push(...made)
    try {
      this.store.save({ version: 1, jobs: this.jobs })
    } catch (e) {
      this.jobs = this.jobs.filter((j) => !made.includes(j))
      throw e
    }
    this.log(`압축 풀기 예약: ${made.length}개 (볼륨 ${made.reduce((n, j) => n + j.volumes, 0)}개, ${made.reduce((n, j) => n + j.bytes, 0)}바이트)`)
    this.tellNow()
    this.pump()
    return this.list()
  }

  /** An id no job has (`taken`: those given out by this call already) and no temp folder uses. */
  private freshId(taken: string[]): string {
    for (;;) {
      const id = (this.d.newId ?? newJobId)()
      if (JOB_ID.test(id) && !taken.includes(id) && !this.jobs.some((j) => j.id === id) && !this.fs.existsSync(this.tmpOf(id))) {
        taken.push(id)
        return id
      }
    }
  }

  // ---- [멈추기], the password window, clearing ----

  /** [멈추기]: a waiting job ends at once; a running or asking one stops its step; an uploading one cancels its batches. */
  stop(id: string): boolean {
    const j = this.jobs.find((x) => x.id === id)
    if (!j || (j.status !== 'waiting' && j.status !== 'running' && j.status !== 'asking')) return false
    this.log('압축 풀기 멈추기 요청 (사용자)')
    const run = this.runs.get(id)
    if (j.status === 'waiting' && !run) {
      this.end(j, 'stopped', SUMMARY.stopped)
      return true
    }
    j.status = 'stopping'
    delete j.ask
    delete j.speed
    if (j.phase === 'upload') {
      this.save()
      this.tellNow()
      this.queueChanged()
      return true
    }
    if (run) {
      run.stop = true
      void run.handle?.stop().catch(() => undefined)
      run.answer?.({ kind: 'stop' })
      // A job whose password fitted and that waited for its turn: it goes on to find that it was stopped.
      this.dropWaiter(id)
    }
    this.save()
    this.tellNow()
    return true
  }

  /** The password window's answer; resolves once it was tried (review S1: the job stays 'asking' with `ask.checking`). */
  answer(a: ExtractPasswordAnswer): Promise<ExtractPasswordResult> {
    const id = typeof a?.id === 'string' ? a.id : ''
    const j = this.jobs.find((x) => x.id === id)
    const run = this.runs.get(id)
    if (j?.status === 'asking' && j.ask?.checking) return Promise.resolve({ ok: false, reason: 'busy' })
    if (!j || j.status !== 'asking' || !run?.answer) return Promise.resolve({ ok: false, reason: 'gone' })
    const give = run.answer
    if ('skip' in a && a.skip === true) {
      give({ kind: 'skip' })
      return Promise.resolve({ ok: true, skipped: true })
    }
    const p = (a as { password?: unknown }).password
    if (typeof p !== 'string' || p === '' || /[\r\n]/.test(p)) return Promise.resolve({ ok: false, reason: 'wrong' })
    const save = (a as { save?: unknown }).save === true
    const label = typeof (a as { label?: unknown }).label === 'string' ? (a as { label: string }).label : ''
    return new Promise((resolve) => give({ kind: 'password', password: p, save, label, done: resolve }))
  }

  /** Drops the ended jobs from the list (one whose temp folder is still kept stays in the file until it goes). */
  clearFinished(): void {
    for (const j of this.jobs) if (!isActive(j) && j.tempKept) j.hidden = true
    this.jobs = this.jobs.filter((j) => isActive(j) || j.tempKept)
    this.save()
    this.tellNow()
  }

  // ---- the queue ----

  /**
   * Every update of the transfer queue: the uploading jobs look at their batches. Never throws. A cancel made here
   * updates the queue at once (and comes back here): that look is made after this one, never inside it.
   */
  queueChanged(): void {
    if (this.looking) {
      this.lookAgain = true
      return
    }
    this.looking = true
    try {
      do {
        this.lookAgain = false
        if (this.closing || !this.started || this.d.queue.unreadable()) return
        for (const j of [...this.jobs]) {
          if (j.phase !== 'upload') continue
          if (j.status === 'running') this.follow(j)
          else if (j.status === 'stopping') this.followStop(j)
          else if (j.tempKept) void this.releaseTemp(j)
        }
      } while (this.lookAgain)
    } catch (e) {
      this.log(`압축 풀기: 전송 상태 확인 실패: ${messageOf(e)}`)
    } finally {
      this.looking = false
    }
  }

  /** Writes down the verdict of every batch of the job that is seen ended now (it may leave the list later). */
  private noteVerdicts(j: StoredJob): void {
    const seen = { ...(j.seen ?? {}) }
    let changed = false
    for (const id of j.batches ?? []) {
      const b = this.d.queue.batch(id)
      const v = b ? batchVerdict(b) : null
      if (!v) continue
      const was = seen[id]
      if (!was || was.status !== v.status || was.planned !== v.planned || was.short !== v.short) {
        seen[id] = v
        changed = true
      }
    }
    if (changed) {
      j.seen = seen
      this.save()
    }
  }

  private follow(j: StoredJob): void {
    if (this.finishing.has(j.id)) return
    this.noteVerdicts(j)
    const ids = j.batches ?? []
    const out = uploadOutcome(ids, (id) => this.d.queue.batch(id), j.seen ?? {})
    if (out.kind === 'going') return
    this.finishing.add(j.id)
    const done = out.kind === 'done' ? this.finishDone(j, out.planned, out.short) : this.finishFailed(j, out.why)
    void done.catch((e) => this.log(`압축 풀기: 끝내기 실패: ${messageOf(e)}`)).finally(() => this.settled(j.id))
  }

  /** A job's end was written: an update of the queue that came meanwhile is looked at now. */
  private settled(id: string): void {
    this.finishing.delete(id)
    this.queueChanged()
  }

  /**
   * Every batch is done. The archive goes to the trash only when every file of it is confirmed in the vault (review
   * M1/M2), the record holds up, the volumes are still the ones extracted, and the trash takes them; otherwise 'kept'.
   */
  private async finishDone(j: StoredJob, planned: number, short: 'skipped' | 'assumed' | 'unsent' | null): Promise<void> {
    const files = j.files ?? 0
    let why: string | null = j.incomplete ? KEPT.incomplete : short ? KEPT[short] : planned < files ? KEPT.unsent : null
    let trashed = false
    if (why === null && j.afterwards === 'trash') {
      why = j.noTrash ?? recordDoubt(j)
      if (why === null) {
        try {
          const listing = await this.d.vault.list(j.folder)
          const same = j.marks.every((m) => {
            const e = listing.find((x) => !x.isDir && x.name === lastPiece(m.path))
            return !!e && e.size === m.size && e.modTime === m.modTime
          })
          if (!same) why = KEPT.changed
          else {
            why = await this.d.vault.trash(j.marks.map((m) => m.path))
            trashed = why === null
          }
        } catch {
          why = EXTRACT_TEXT.listFailed
        }
      }
    }
    await this.settle()
    await this.removeDir(this.tmpOf(j.id))
    if (trashed) j.trashed = true
    if (why === null) this.end(j, 'done', doneSummary({ files, trashed }))
    else this.end(j, 'kept', keptSummary({ files, why, dropped: j.dropped }))
    this.log(`압축 풀기 끝: 파일 ${files}개${trashed ? ', 압축 파일은 휴지통으로' : why ? ', 압축 파일 남김' : ''}`)
  }

  /** A batch failed, was cancelled, or left the list unseen: the archive stays; the temp folder while needed. */
  private async finishFailed(j: StoredJob, why: 'failed' | 'cancelled' | 'gone'): Promise<void> {
    const keep = (j.batches ?? []).some((id) => needsTemp(this.d.queue.batch(id)))
    if (keep) j.tempKept = true
    else {
      await this.settle()
      await this.removeDir(this.tmpOf(j.id))
    }
    this.end(j, 'failed', SUMMARY.upload[why])
    this.log(`압축 풀기: 올리기가 다 되지 않아 압축 파일 남김 (${why})`)
  }

  /**
   * [멈추기] of an uploading job: its batches not done are cancelled; once none runs, the temp folder goes. A batch that
   * had already failed stays in the list as it was (what it sent stays sent); the row says it can not be tried again.
   */
  private followStop(j: StoredJob): void {
    if (this.finishing.has(j.id)) return
    const ids = j.batches ?? []
    let moving = false
    for (const id of ids) {
      const b = this.d.queue.batch(id)
      if (!b) continue
      if (b.status === 'waiting' || b.status === 'asking') {
        try {
          this.d.queue.cancel(id)
        } catch {
          /* looked at again with the next update */
        }
        if (this.d.queue.batch(id)?.status === 'waiting') moving = true
      } else if (b.status === 'scanning' || b.status === 'running') {
        if (!b.stopping) {
          try {
            this.d.queue.cancel(id)
          } catch {
            /* as above */
          }
        }
        moving = true
      }
    }
    if (moving) return
    this.finishing.add(j.id)
    this.noteVerdicts(j)
    const arrived = ids.reduce((n, id) => n + (this.d.queue.batch(id)?.doneFiles ?? 0), 0) > 0 || Object.values(j.seen ?? {}).some((v) => v.status === 'done')
    const dead = ids.some((id) => this.d.queue.batch(id)?.status === 'failed')
    void this.settle()
      .then(() => this.removeDir(this.tmpOf(j.id)))
      .then(() => this.removeEmptyOwnFolder(j))
      .then(() => this.end(j, 'stopped', (arrived ? SUMMARY.stoppedArrived : SUMMARY.stopped) + (dead ? SUMMARY.stoppedDeadBatch : '')))
      .catch((e) => this.log(`압축 풀기: 멈추기 마무리 실패: ${messageOf(e)}`))
      .finally(() => this.settled(j.id))
  }

  /**
   * Sandbox pass 1: after [멈추기] during the upload, the folder this job made in the vault — its wrap folder, or its
   * single top folder, whose name was chosen free (not in the folder's listing, not reserved, not an upload's) — is
   * removed when it holds nothing, so that the next run of the same archive does not go to `이름 (1)` for an empty
   * leftover. Never for loose entries (a folder of theirs may have been there before). Says nothing either way.
   */
  private async removeEmptyOwnFolder(j: StoredJob): Promise<void> {
    if (!j.upload || (j.upload.shape !== 'folder' && j.upload.shape !== 'wrapped') || !this.d.vault.removeEmptyFolder) return
    try {
      await this.d.vault.removeEmptyFolder(joinVault(j.folder, j.upload.name))
    } catch {
      /* left as it is */
    }
  }

  /** An ended job's temp folder goes once none of its batches can still need it. */
  private async releaseTemp(j: StoredJob): Promise<void> {
    if (this.finishing.has(j.id)) return
    if ((j.batches ?? []).some((id) => needsTemp(this.d.queue.batch(id)))) return
    const out = uploadOutcome(j.batches ?? [], (id) => this.d.queue.batch(id), j.seen ?? {})
    this.finishing.add(j.id)
    try {
      await this.settle()
      await this.removeDir(this.tmpOf(j.id))
      if (j.summary === SUMMARY.upload.failed) j.summary = out.kind === 'done' && !out.short && !j.incomplete ? SUMMARY.upload.retried : SUMMARY.upload.left
      delete j.tempKept
      delete j.reserved
      if (j.hidden) this.jobs = this.jobs.filter((x) => x !== j)
      this.save()
      this.tellNow()
    } finally {
      this.finishing.delete(j.id)
    }
  }

  // ---- quitting ----

  /** The app closes: nothing starts; 7-Zip and the download are ended; the file keeps the job's step for the next start. */
  async shutdown(): Promise<void> {
    this.closing = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    for (const w of this.waiters.splice(0)) w.resolve(false)
    const stops: Promise<void>[] = []
    for (const run of this.runs.values()) {
      run.answer?.({ kind: 'stop' })
      if (run.handle) stops.push(run.handle.stop().catch(() => undefined))
    }
    await Promise.all(stops)
  }

  // ---- the turn: one job at a time in receive … tidy ----

  private pump(): void {
    if (this.closing || !this.ready || this.slot !== null) return
    const next = this.jobs.filter((j) => j.status === 'waiting' && !this.runs.has(j.id)).sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!next) return
    this.slot = next.id
    const run: Run = { stop: false, handle: null, answer: null }
    this.runs.set(next.id, run)
    void this.runJob(next, run)
      .catch((e) => this.log(`압축 풀기: 예상하지 못한 오류: ${messageOf(e)}`))
      .finally(() => {
        this.runs.delete(next.id)
        this.release(next.id)
      })
  }

  /** The turn for a job that gave it away while it asked; false when the job was stopped (or the app closes) meanwhile. */
  private acquire(id: string): Promise<boolean> {
    if (this.closing) return Promise.resolve(false)
    if (this.slot === null) {
      this.slot = id
      return Promise.resolve(true)
    }
    return new Promise((resolve) => this.waiters.push({ id, resolve }))
  }

  /** The job gives the turn away: to a job whose password fitted first, else to the next job not started yet. */
  private release(id: string): void {
    if (this.slot !== id) return
    this.slot = null
    const next = this.waiters.shift()
    if (next) {
      if (this.closing) next.resolve(false)
      else {
        this.slot = next.id
        next.resolve(true)
        return
      }
    }
    this.pump()
  }

  private dropWaiter(id: string): void {
    const i = this.waiters.findIndex((w) => w.id === id)
    if (i >= 0) this.waiters.splice(i, 1)[0].resolve(false)
  }

  // ---- running one job ----

  /**
   * Why `need` bytes do not fit on the temp drive, or null once they do. While jobs before this one still upload, their
   * extracted files take room that comes back: the job waits for it (and says so) instead of failing. The caller looks
   * at [멈추기] afterwards.
   */
  private async room(j: StoredJob, halted: () => boolean, need: number, verb: '받지' | '풀지'): Promise<string | null> {
    try {
      for (;;) {
        const free = this.d.disk.free(this.tmpRoot)
        const short = roomText({ need, margin: this.d.disk.margin, free, drive: this.d.disk.drive(this.tmpRoot), verb })
        if (short === null || halted() || !this.jobs.some((o) => o !== j && isActive(o) && o.phase === 'upload')) return short
        if (!j.waitsRoom) {
          j.waitsRoom = true
          this.log('압축 풀기: 앞선 압축의 올리기가 끝나 빈 공간이 생기기를 기다림')
          this.tellNow()
        }
        await new Promise((r) => setTimeout(r, this.d.diskPollMs ?? DISK_POLL_MS))
      }
    } finally {
      if (j.waitsRoom) {
        delete j.waitsRoom
        this.tellNow()
      }
    }
  }

  private async runJob(j: StoredJob, run: Run): Promise<void> {
    const tmp = this.tmpOf(j.id)
    const dirA = path.join(tmp, 'a')
    const dirO = path.join(tmp, 'o')
    const first = j.marks[0]
    const archive = path.join(dirA, first.local)
    const codepage = j.kind === 'zip' ? codepageOf(j.codepage) : null
    const hide = [dirA, dirO, path.join(tmp, 'w'), tmp, this.d.profile]
    const rename: [string, string][] = j.marks.map((m) => [m.local, lastPiece(m.path)])
    const o7: RunOptions = { codepage, hide, rename, onSpawn: (pid) => this.spawned(j, pid) }
    let password: string | undefined
    const halted = (): boolean => this.closing || run.stop
    try {
      j.status = 'running'
      j.phase = 'receive'
      j.startedAt = this.now()
      j.received = 0
      this.save()
      this.tellNow()
      // 받는 중: room for the archive first (and the tool, so a changed one refuses before anything is downloaded).
      const drive = this.d.disk.drive(this.tmpRoot)
      const short = await this.room(j, halted, j.bytes, '받지')
      if (halted()) return await this.stopped(j)
      if (short) return await this.fail(j, short)
      await this.d.sevenZip.verify()
      this.fs.mkdirSync(dirA, { recursive: true })
      const got = await this.d.vault.receive({
        volumes: j.marks.map(({ path: p, local, size }) => ({ path: p, local, size })),
        dir: dirA,
        group: `extract-${j.id}`,
        onBytes: (received, speed) => {
          j.received = Math.min(j.bytes, Math.max(0, received))
          j.speed = speed
          this.tellSoon()
        },
        stopped: halted
      })
      delete j.speed
      if (got === 'stopped' || halted()) return await this.stopped(j)

      // 확인 중: the listing (with the password first when the names themselves are encrypted).
      this.step(j, 'check')
      let listed = await this.track(j, run, this.d.sevenZip.list(archive, o7))
      if (listed.kind === 'stopped' || halted()) return await this.stopped(j)
      if (listed.kind === 'password' || listed.kind === 'wrong') {
        const found = await this.findPassword(j, run, { archive, headers: true, probe: null, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
        listed = found.listed ?? (await this.track(j, run, this.d.sevenZip.list(archive, { ...o7, password })))
        if (listed.kind === 'stopped' || halted()) return await this.stopped(j)
        this.step(j, 'check')
      }
      if (listed.kind !== 'ok') return await this.fail(j, listed.kind === 'failed' ? listed.reason : SUMMARY.wrongPassword)
      const entries: ArchiveEntry[] = listed.entries
      const facts = listFacts(entries)
      if (facts.unsafe > 0) return await this.fail(j, unsafeText(facts.unsafe))
      // Review M1: entries that would land on one place on Windows are refused before anything is extracted.
      const pairs = collisionPairs(entries)
      if (pairs > 0) return await this.fail(j, collisionText(pairs))
      j.files = facts.files
      j.unpacked = facts.bytes
      j.encrypted = facts.encrypted
      const roomOut = await this.room(j, halted, facts.bytes, '풀지')
      if (halted()) return await this.stopped(j)
      if (roomOut) return await this.fail(j, roomOut)

      // 암호: only when an entry is encrypted and no password is known yet.
      if (facts.encrypted && password === undefined) {
        const found = await this.findPassword(j, run, { archive, headers: false, probe: facts.probe, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
        // Review pass 2 (N6): after hours of asking, other jobs may have used the room: looked at again, same sentence.
        if (found.asked) {
          const again = await this.room(j, halted, facts.bytes, '풀지')
          if (halted()) return await this.stopped(j)
          if (again) return await this.fail(j, again)
        }
      }

      // 푸는 중 (a password asked for only now — an archive that listed no entry as encrypted — is asked once). The
      // temp drive is looked at every DISK_POLL_MS: under the stop margin, 7-Zip is stopped and the job fails.
      let x: ExtractOutcome | undefined
      for (let attempt = 0; attempt < 2; attempt++) {
        this.step(j, 'extract')
        j.percent = 0
        await this.removeDir(dirO)
        this.fs.mkdirSync(dirO, { recursive: true })
        let diskShort: string | null = null
        const poll = setInterval(() => {
          const free = this.d.disk.free(this.tmpRoot)
          if (diskShort === null && free !== null && free < this.d.disk.margin) {
            diskShort = diskLowText({ drive, margin: this.d.disk.margin, free })
            void run.handle?.stop().catch(() => undefined)
          }
        }, this.d.diskPollMs ?? DISK_POLL_MS)
        try {
          x = await this.track(
            j,
            run,
            this.d.sevenZip.extract(archive, dirO, {
              ...o7,
              password,
              onPercent: (n) => {
                j.percent = n
                this.tellSoon()
              }
            })
          )
        } finally {
          clearInterval(poll)
        }
        if (diskShort !== null) {
          this.log('압축 풀기: 임시 드라이브의 빈 공간이 모자라 멈춤')
          return await this.fail(j, diskShort)
        }
        if (x.kind !== 'password' || password !== undefined) break
        const found = await this.findPassword(j, run, { archive, headers: false, probe: null, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
        if (found.asked) {
          const again = await this.room(j, halted, facts.bytes, '풀지')
          if (halted()) return await this.stopped(j)
          if (again) return await this.fail(j, again)
        }
      }
      if (!x || x.kind === 'stopped' || halted()) return await this.stopped(j)
      if (x.kind === 'wrong' || x.kind === 'password') return await this.fail(j, SUMMARY.wrongPassword)
      if (x.kind === 'failed') return await this.fail(j, x.reason)
      j.percent = 100
      // The password is not needed any more: held for the job only.
      password = undefined

      // 정리: links removed (never followed); what landed compared with the listing (review M1); the shape decides.
      this.step(j, 'tidy')
      const walked = this.walk(dirO)
      if (walked.links > 0) this.log(`압축 풀기: 링크 ${walked.links}개를 따라가지 않고 지움`)
      const landed = landedCheck(entries, walked.landed)
      // Review pass 2 (N4): a file that landed with another size than listed (a cut-off file) never goes up under its
      // real name: it is removed from the temp folder before the upload, and the row says how many.
      let dropped = 0
      for (const f of landed.wrongSize) {
        try {
          this.fs.unlinkSync(path.join(dirO, ...f.pieces))
          dropped++
        } catch (e) {
          throw new Error(`압축에서 나온 파일을 정리하지 못했습니다 (${(e as NodeJS.ErrnoException)?.code ?? 'error'}).`)
        }
      }
      if (dropped > 0) j.dropped = dropped
      j.files = walked.files - dropped
      if (x.warnings || landed.missing > 0) {
        j.incomplete = true
        this.log(`압축 풀기: 목록과 다르게 풀림 (빠진 파일 ${landed.missing}개, 크기가 달라 뺀 파일 ${dropped}개${x.warnings ? ', 7-Zip 경고' : ''}): 압축 파일은 남김`)
      }
      // Review note 7: the downloaded copy goes now; the temp folder holds what goes up only.
      await this.removeDir(dirA)
      const top = this.fs.readdirSync(dirO, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() }))
      const shape = topShape(top)
      if (shape === 'empty') {
        await this.removeDir(tmp)
        return j.incomplete ? this.end(j, 'kept', keptSummary({ files: 0, why: KEPT.incomplete, dropped: j.dropped })) : this.end(j, 'done', SUMMARY.empty)
      }
      if (halted()) return await this.stopped(j)
      const listing = await this.d.vault.list(j.folder)
      // Review S2: a name the folder has, a name another job not over puts there, or one an unfinished upload puts there.
      const reserved = new Set<string>()
      for (const o of this.jobs) {
        // Review pass 2 (N5): also a job whose failed batch may still be tried again (its temp folder is kept).
        if (o !== j && (isActive(o) || o.tempKept) && pairKey(o.folder) === pairKey(j.folder)) for (const n of o.reserved ?? []) reserved.add(pairKey(n))
      }
      for (const n of this.d.queue.uploadsInto?.(j.folder) ?? []) reserved.add(pairKey(n))
      const taken = (n: string): boolean => reserved.has(pairKey(n)) || listing.some((e) => pairKey(e.name) === pairKey(n))
      let sources: string[]
      if (shape === 'folder' || j.wrap === 'none') {
        if (shape === 'folder') {
          const name = fromLocalName(top[0].name)
          const free = taken(name) ? keepBothName(name, true, taken) : name
          let local = path.join(dirO, top[0].name)
          if (free !== name) {
            const to = path.join(dirO, toLocalName(free))
            this.fs.renameSync(local, to)
            local = to
          }
          j.upload = { shape: 'folder', name: free, renamed: free !== name }
          j.reserved = [free]
          j.tops = [landedPath(j.folder, free)]
          sources = [local]
        } else {
          const names = top.map((t) => t.name).sort((a, b) => a.localeCompare(b, 'ko'))
          j.upload = { shape: 'loose', name: fromLocalName(names[0]), renamed: false }
          j.reserved = names.map(fromLocalName)
          j.tops = j.reserved.map((n) => landedPath(j.folder, n))
          sources = names.map((n) => path.join(dirO, n))
        }
      } else {
        const name = j.wrap === 'typed' && j.wrapName ? j.wrapName : wrapNameOf(j.name)
        const free = taken(name) ? keepBothName(name, true, taken) : name
        const dirW = path.join(tmp, 'w')
        this.fs.mkdirSync(dirW, { recursive: true })
        const local = path.join(dirW, toLocalName(free))
        this.fs.renameSync(dirO, local)
        j.upload = { shape: 'wrapped', name: free, renamed: free !== name }
        j.reserved = [free]
        j.tops = [landedPath(j.folder, free)]
        sources = [local]
      }
      this.save()
      if (halted()) return await this.stopped(j)

      // 올리는 중: ordinary batches of the queue; the job follows them from here (queueChanged).
      j.batches = this.d.queue.enqueueUpload(sources, j.folder)
      j.seen = {}
      this.step(j, 'upload')
      delete j.percent
      this.save()
      this.log(
        `압축 풀기: 올리기 시작 (${j.upload.shape === 'folder' ? '폴더 하나' : j.upload.shape === 'wrapped' ? '폴더로 묶음' : '그대로'}${j.upload.renamed ? ', 번호 붙임' : ''}, 묶음 ${j.batches.length}개, 파일 ${j.files}개)`
      )
      this.queueChanged()
    } catch (e) {
      if (this.closing) return
      if (halted()) return await this.stopped(j)
      return await this.fail(j, cleanError(e))
    } finally {
      password = undefined
    }
  }

  /**
   * The password of an encrypted archive: the saved ones first (most recently used first), then the password window
   * until one fits. `headers`: the names are encrypted, so a password is tried by listing (and the listing is kept);
   * else by testing `probe` (the smallest encrypted file; the whole archive without one). While the window asks, the
   * job gives its turn away (review note 6) and takes it again once a password fitted. null: skipped or stopped.
   */
  private async findPassword(
    j: StoredJob,
    run: Run,
    o: { archive: string; headers: boolean; probe: string | null; o7: RunOptions }
  ): Promise<{ password: string; listed?: ListOutcome; asked: boolean } | null> {
    this.step(j, 'password')
    const tryOne = async (password: string): Promise<{ fits: boolean; listed?: ListOutcome } | 'stopped'> => {
      if (o.headers) {
        const r = await this.track(j, run, this.d.sevenZip.list(o.archive, { ...o.o7, password }))
        if (r.kind === 'stopped') return 'stopped'
        if (r.kind === 'failed') throw new Error(r.reason)
        return r.kind === 'ok' ? { fits: true, listed: r } : { fits: false }
      }
      const r = await this.track(j, run, this.d.sevenZip.test(o.archive, { ...o.o7, password, entry: o.probe }))
      if (r.kind === 'stopped') return 'stopped'
      if (r.kind === 'failed') throw new Error(r.reason)
      return { fits: r.kind === 'fits' }
    }
    const saved = this.d.passwords.candidates()
    for (const c of saved) {
      if (this.closing || run.stop) return null
      const r = await tryOne(c.password)
      if (r === 'stopped') return null
      if (r.fits) {
        this.d.passwords.used(c.id)
        this.log(`저장된 암호 ${saved.length}개 중 맞는 것 있음`)
        return { password: c.password, listed: r.listed, asked: false }
      }
    }
    this.log(`저장된 암호 ${saved.length}개 중 맞는 것 없음`)
    // The window may take hours: the next archive goes on meanwhile.
    this.release(j.id)
    let wrong = false
    for (;;) {
      if (this.closing || run.stop) return null
      j.status = 'asking'
      j.ask = { wrong, canSave: this.d.passwords.canSave() }
      this.save()
      this.tellNow()
      try {
        this.d.asked?.(shown(j))
      } catch {
        /* telling is not the job's */
      }
      const a = await new Promise<Answer>((resolve) => (run.answer = resolve))
      run.answer = null
      if (a.kind === 'stop') return null
      if (a.kind === 'skip') {
        run.stop = true
        run.skipped = true
        return null
      }
      // Still 'asking' for the screens: the window stays open until its call returns.
      if (j.status === 'asking') j.ask = { wrong, canSave: j.ask?.canSave ?? false, checking: true }
      this.tellNow()
      let r: Awaited<ReturnType<typeof tryOne>>
      try {
        r = await tryOne(a.password)
      } catch (e) {
        a.done({ ok: false, reason: 'gone' })
        throw e
      }
      if (r === 'stopped' || this.closing || run.stop) {
        a.done({ ok: false, reason: 'gone' })
        return null
      }
      if (!r.fits) {
        wrong = true
        a.done({ ok: false, reason: 'wrong' })
        continue
      }
      let saveNote: ExtractSaveNote | undefined
      if (a.save) {
        // Review S4: never fails the extraction; says what became of it.
        saveNote = this.d.passwords.trySave(a.label.trim() || wrapNameOf(j.name), a.password)
        j.saveNote = saveNote
        if (saveNote === 'saved') {
          try {
            this.d.passwordsChanged?.()
          } catch {
            /* the settings read it again when opened */
          }
        }
      }
      delete j.ask
      // Waits for its turn again (a job whose password fitted goes before the jobs not started yet).
      j.status = 'waiting'
      this.save()
      this.tellNow()
      a.done({ ok: true, ...(saveNote ? { saveNote } : {}) })
      const turn = await this.acquire(j.id)
      if (!turn || this.closing || run.stop) {
        if (turn) this.release(j.id)
        return null
      }
      j.status = 'running'
      this.tellNow()
      return { password: a.password, listed: r.listed, asked: true }
    }
  }

  /** The password window was skipped, or the job was stopped while it asked (or waited for its turn). */
  private async unanswered(j: StoredJob, run: Run): Promise<void> {
    if (this.closing) return
    if (run.skipped) {
      await this.removeDir(this.tmpOf(j.id))
      this.log('압축 풀기: 암호를 넣지 않아 건너뜀')
      return this.end(j, 'stopped', SUMMARY.skipped)
    }
    return this.stopped(j)
  }

  private async stopped(j: StoredJob): Promise<void> {
    if (this.closing) return
    await this.removeDir(this.tmpOf(j.id))
    this.end(j, 'stopped', SUMMARY.stopped)
  }

  private async fail(j: StoredJob, why: string): Promise<void> {
    if (this.closing) return
    await this.removeDir(this.tmpOf(j.id))
    this.log(`압축 풀기 실패 (${j.phase})`)
    this.end(j, 'failed', why)
  }

  /**
   * Ends a job: its sentence, the time, saved and told. The names it reserved are free again — unless its temp folder is
   * kept for a failed batch that may still be tried again (review pass 2, N5): those stay until the folder goes.
   */
  private end(j: StoredJob, status: 'done' | 'kept' | 'failed' | 'stopped', summary: string): void {
    j.status = status
    j.summary = summary
    j.endedAt = this.now()
    delete j.ask
    delete j.speed
    if (!j.tempKept) delete j.reserved
    delete j.proc
    if (status !== 'done' && status !== 'kept') delete j.percent
    this.trim()
    this.save()
    this.tellNow()
  }

  private step(j: StoredJob, phase: ExtractJob['phase']): void {
    j.phase = phase
    if (j.status === 'asking' || j.status === 'waiting') j.status = 'running'
    this.save()
    this.tellNow()
  }

  /** 7-Zip started for the job: its process id is written down (an app that crashes leaves it running). */
  private spawned(j: StoredJob, pid: number): void {
    j.proc = { pid, at: this.now() }
    this.save()
  }

  /** Waits for a 7-Zip run of the job; a stop asked meanwhile (or before) ends it. The process id goes with it. */
  private async track<T>(j: StoredJob, run: Run, h: Handle<T>): Promise<T> {
    run.handle = h as Handle<unknown>
    if (run.stop || this.closing) void h.stop().catch(() => undefined)
    try {
      return await h.result
    } finally {
      run.handle = null
      if (j.proc && !this.closing) {
        delete j.proc
        this.save()
      }
    }
  }

  /**
   * Walks what 7-Zip wrote: a link (symbolic link, junction) is removed and never followed. Every file found, with its
   * path pieces exactly as the folder listings name them and its size (for the comparison with the listing).
   */
  private walk(root: string): { files: number; folders: number; links: number; landed: LandedFile[] } {
    const base = path.resolve(root)
    let folders = 0
    let links = 0
    const landed: LandedFile[] = []
    const stack: { dir: string; pieces: string[] }[] = [{ dir: base, pieces: [] }]
    while (stack.length) {
      const { dir, pieces } = stack.pop() as { dir: string; pieces: string[] }
      for (const name of this.fs.readdirSync(dir)) {
        const p = path.join(dir, name)
        const rel = path.relative(base, path.resolve(p))
        if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(EXTRACT_TEXT.outside)
        const st = this.fs.lstatSync(p)
        if (st.isSymbolicLink()) {
          try {
            this.fs.unlinkSync(p)
          } catch {
            // A junction or a link to a folder is removed as a folder (its target is not touched).
            this.fs.rmdirSync(p)
          }
          links++
        } else if (st.isDirectory()) {
          folders++
          stack.push({ dir: p, pieces: [...pieces, name] })
        } else if (st.isFile()) landed.push({ pieces: [...pieces, name], size: st.size })
        else {
          this.fs.unlinkSync(p)
          links++
        }
      }
    }
    return { files: landed.length, folders, links, landed }
  }

  private async removeDir(dir: string): Promise<void> {
    // Only ever a folder inside extract-tmp.
    const rel = path.relative(this.tmpRoot, path.resolve(dir))
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return
    try {
      await this.fs.rmTree(dir)
    } catch (e) {
      this.log(`압축 풀기: 임시 폴더를 지우지 못함 (다음 시작 때 다시): ${(e as NodeJS.ErrnoException)?.code ?? 'error'}`)
    }
  }

  private settle(): Promise<void> {
    const ms = this.d.settleMs ?? 2000
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()
  }

  // ---- saving, telling ----

  /** Keeps the newest ENDED_KEPT ended jobs in the list; an older one whose temp folder is kept stays hidden. */
  private trim(): void {
    const ended = this.jobs.filter((j) => !isActive(j) && !j.hidden).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    for (const j of ended.slice(ENDED_KEPT)) {
      if (j.tempKept) j.hidden = true
      else this.jobs = this.jobs.filter((x) => x !== j)
    }
  }

  private save(): void {
    if (this.closing) return
    try {
      this.store.save({ version: 1, jobs: this.jobs })
    } catch (e) {
      this.log(`압축 풀기 기록 저장 실패: ${messageOf(e)}`)
    }
  }

  private log(line: string): void {
    try {
      this.d.log?.(line)
    } catch {
      /* logging never stops a job */
    }
  }

  private tellNow(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.toldAt = this.now()
    try {
      this.d.tell?.(this.list())
    } catch {
      /* a window going away */
    }
  }

  private tellSoon(): void {
    if (this.timer !== null) return
    const wait = TELL_MS - (this.now() - this.toldAt)
    if (wait <= 0) return this.tellNow()
    this.timer = setTimeout(() => {
      this.timer = null
      this.tellNow()
    }, wait)
  }
}

function messageOf(e: unknown): string {
  return String((e as { message?: unknown } | null)?.message ?? e)
}

/** The names of an archive's entries, for a test or a reviewer: never logged by the app. */
export type { ArchiveEntry }
