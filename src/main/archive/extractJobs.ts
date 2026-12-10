// v13.7: the archive jobs (design "The job", "After a restart"). One job at a time goes through
//   받는 중 (receive) → 확인 중 (check) → 암호 (password, only when needed) → 푸는 중 (extract) → 정리 (tidy)
// in its own temp folder `<profile>\extract-tmp\<id>\` (`a\` the volumes, `o\` what 7-Zip wrote, `w\` a wrap folder);
// the others wait in order. Then 올리는 중 (upload): the top entries go to the transfer queue (ordinary batches) and the
// next job may start while this one follows its batches. 끝: when every batch is done with nothing failed, cancelled or
// skipped on the user's answer, the archive (with its volumes) goes to the trash if that was chosen, by the app's
// ordinary delete, and the temp folder is removed; otherwise the archive stays, the row says why, and the temp folder
// stays as long as a batch of the job can still be tried again.
// [멈추기] at any step: the rclone job or 7-Zip is stopped, batches of the job not yet done are cancelled, the temp folder
// is removed; what arrived in the vault stays. The archive itself is never touched by a stop or a failure.
// Kept in extract-jobs.json (never a password). At start: a job that was anywhere before 'upload' ends as interrupted
// (its temp folder removed); one that was uploading goes on following its batches; temp folders no job names go.
// Everything outside (rclone, the queue, 7-Zip, the vault's listing and delete, the disk) comes in through ExtractDeps,
// so that this file runs without Electron.
import * as nodeFs from 'node:fs'
import path from 'node:path'
import { JsonStore, versionOne } from '../jsonStore'
import { archiveName, volumesOf, wrapNameOf, type ArchiveKind } from '../../shared/archiveNames'
import { pairKey } from '../transfer/names'
import { keepBothName } from '../vault/changeRules'
import { fromLocalName, toLocalName } from '../vault/rcloneNames'
import {
  codepageOf,
  doneSummary,
  JOB_ID,
  listFacts,
  localVolumeName,
  newJobId,
  needsTemp,
  roomText,
  SUMMARY,
  topShape,
  unsafeText,
  uploadOutcome,
  type ArchiveEntry
} from './archiveRules'
import type { ExtractOutcome, Handle, ListOutcome, TestOutcome } from './sevenZip'
import type { Volume } from './receive'
import type { ExtractCodepage, ExtractJob, ExtractPasswordAnswer, ExtractRequest, ExtractWrap, TransferBatch } from '../../shared/types'

export const EXTRACT_TMP = 'extract-tmp'
export const EXTRACT_JOBS_FILE = 'extract-jobs.json'
/** Ended jobs kept in the list (newest first). */
export const ENDED_KEPT = 30
/** While a job runs its progress is told at most this often. */
export const TELL_MS = 250

export const EXTRACT_TEXT = {
  blocked: '압축 풀기 기록 파일을 읽을 수 없어 지금은 풀 수 없습니다. 파일은 그대로 두었습니다.',
  notFound: (name: string): string => `보관함에서 찾지 못했습니다: ${name}`,
  missingVolume: (name: string): string => `분할 압축의 일부가 없습니다: ${name}`,
  already: (name: string): string => `이미 풀고 있는 압축 파일입니다: ${name}`,
  outside: '압축에서 나온 파일이 임시 폴더 밖을 가리켜 올리지 않았습니다.',
  changed: '그사이 바뀌어',
  closing: '앱을 끄는 중이라 풀 수 없습니다.'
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
  list(archive: string, o: { password?: string; codepage?: number | null; hide?: readonly string[]; rename?: [string, string][] }): Handle<ListOutcome>
  test(archive: string, o: { password: string; entry?: string | null; codepage?: number | null; hide?: readonly string[]; rename?: [string, string][] }): Handle<TestOutcome>
  extract(
    archive: string,
    out: string,
    o: { password?: string; codepage?: number | null; onPercent?: (n: number) => void; hide?: readonly string[]; rename?: [string, string][] }
  ): Handle<ExtractOutcome>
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
    add(label: string, password: string): unknown
  }
  vault: {
    /** The entries directly in a vault folder; throws when it can not be listed. */
    list(folder: string): Promise<FolderEntry[]>
    /** The volumes into `dir` (receive.ts). */
    receive(o: { volumes: Volume[]; dir: string; group: string; onBytes: (received: number, speed: number) => void; stopped: () => boolean }): Promise<'done' | 'stopped'>
    /** The archive's volumes to the app's ordinary delete (the trash): null when handed over, else why not. */
    trash(paths: string[]): Promise<string | null>
  }
  queue: {
    /** Upload batches of these local paths into the vault folder; their ids. Throws the queue's sentence. */
    enqueueUpload(localPaths: string[], vaultFolder: string): string[]
    batch(id: string): TransferBatch | undefined
    cancel(id: string): void
    /** transfers.json could not be read: the batches are not known now (nothing is judged by their absence). */
    unreadable(): boolean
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
}

/** What extract-jobs.json keeps of a job beyond what the screens see. Never a password. */
type StoredJob = ExtractJob & {
  wrap: ExtractWrap
  wrapName?: string
  codepage: ExtractCodepage
  kind: ArchiveKind
  /** Every volume as listed when the job was queued: the trash step goes only if they are still the same. */
  marks: (Volume & { modTime: string })[]
  /** Batches seen done with nothing failed or skipped on the user's answer. */
  doneBatches?: string[]
  /** Ended, and its temp folder kept for a failed batch that may be tried again. */
  tempKept?: true
  /** Cleared from the list, kept only for that temp folder. */
  hidden?: true
}

type Answer = { kind: 'stop' } | { kind: 'skip' } | { kind: 'password'; password: string; save: boolean; label: string; done: (r: 'fits' | 'wrong' | 'gone') => void }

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
const STATUSES: readonly string[] = ['waiting', 'running', 'asking', 'stopping', 'done', 'failed', 'stopped']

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
    (s.batches === undefined || (Array.isArray(s.batches) && s.batches.every((b) => typeof b === 'string')))
  )
}

/** The screens' copy of a job: without what only extract-jobs.json needs. */
function shown(j: StoredJob): ExtractJob {
  const { wrap: _w, wrapName: _n, codepage: _c, kind: _k, marks: _m, doneBatches: _d, tempKept: _t, hidden: _h, ...rest } = j
  return { ...rest, ...(rest.batches ? { batches: [...rest.batches] } : {}) }
}

export class ExtractJobs {
  private jobs: StoredJob[] = []
  private readonly runs = new Map<string, Run>()
  private readonly store: JsonStore<FileShape>
  private readonly now: () => number
  private readonly fs: ArchiveFs
  /** The job in receive … tidy now (one at a time). */
  private active: string | null = null
  /** The app is closing: nothing starts, nothing more is saved about a job that is cut. */
  private closing = false
  /** Upload-phase jobs whose end is being written (trash, temp folder): judged once. */
  private finishing = new Set<string>()
  private toldAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setTimeout> | null = null
  private started = false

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
    return this.jobs.flatMap((j) => [j.name, j.path, j.folder, ...(j.upload ? [j.upload.name] : [])])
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

  /** Why no job can be queued now (the state file does not read), or null. */
  refusal(): string | null {
    if (this.closing) return EXTRACT_TEXT.closing
    return this.store.blockedBy() !== null ? EXTRACT_TEXT.blocked : null
  }

  // ---- start, restart ----

  /**
   * At the app's start: the jobs of the last run. One that was before 'upload' ends as interrupted (its temp folder
   * goes); one that was uploading goes on following its batches; temp folders that no job names are removed.
   */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    const loaded = this.store.get().jobs.filter(storedJobOk)
    const at = this.now()
    let cut = 0
    let followed = 0
    for (const j of loaded) {
      if (!isActive(j)) continue
      if (j.phase === 'upload' && (j.status === 'running' || j.status === 'stopping')) {
        j.resumed = true
        followed++
        continue
      }
      cut++
      j.status = 'failed'
      j.summary = SUMMARY.interrupted
      j.endedAt = at
      delete j.ask
      delete j.speed
    }
    this.jobs = loaded
    const keep = new Set(this.jobs.filter((j) => (j.phase === 'upload' && isActive(j)) || j.tempKept).map((j) => j.id))
    let removed = 0
    try {
      // A file that is there but does not read may name folders a failed batch still needs: none is removed then.
      const known = this.store.blockedBy() === null
      for (const name of known && this.fs.existsSync(this.tmpRoot) ? this.fs.readdirSync(this.tmpRoot) : []) {
        if (keep.has(name)) continue
        await this.removeDir(path.join(this.tmpRoot, name))
        removed++
      }
    } catch {
      /* the next start looks again */
    }
    if (cut || followed || removed) this.log(`압축 풀기: 지난번 작업 중단 ${cut}개, 올리기 이어서 따라감 ${followed}개, 남은 임시 폴더 지움 ${removed}개`)
    this.trim()
    this.save()
    this.tellNow()
    this.queueChanged()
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
    if (j.status === 'waiting') {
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
    const run = this.runs.get(id)
    if (run) {
      run.stop = true
      void run.handle?.stop().catch(() => undefined)
      run.answer?.({ kind: 'stop' })
    }
    this.save()
    this.tellNow()
    return true
  }

  /** The password window's answer; resolves once it was tried. */
  answer(a: ExtractPasswordAnswer): Promise<'fits' | 'wrong' | 'skipped' | 'gone'> {
    const id = typeof a?.id === 'string' ? a.id : ''
    const j = this.jobs.find((x) => x.id === id)
    const run = this.runs.get(id)
    if (!j || j.status !== 'asking' || !run?.answer) return Promise.resolve('gone')
    const give = run.answer
    if ('skip' in a && a.skip === true) {
      give({ kind: 'skip' })
      return Promise.resolve('skipped')
    }
    const p = (a as { password?: unknown }).password
    if (typeof p !== 'string' || p === '' || /[\r\n]/.test(p)) return Promise.resolve('wrong')
    const save = (a as { save?: unknown }).save === true
    const label = typeof (a as { label?: unknown }).label === 'string' ? ((a as { label: string }).label) : ''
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
  private looking = false
  private lookAgain = false

  private follow(j: StoredJob): void {
    if (this.finishing.has(j.id)) return
    const ids = j.batches ?? []
    const seen = new Set(j.doneBatches ?? [])
    let grew = false
    for (const id of ids) {
      const b = this.d.queue.batch(id)
      if (b && b.status === 'done' && b.failed === 0 && !(b.policy === 'skip' && (b.conflicts?.length ?? 0) > 0) && !seen.has(id)) {
        seen.add(id)
        grew = true
      }
    }
    if (grew) {
      j.doneBatches = [...seen]
      this.save()
    }
    const out = uploadOutcome(ids, (id) => this.d.queue.batch(id), seen)
    if (out.kind === 'going') return
    this.finishing.add(j.id)
    const done = out.kind === 'done' ? this.finishDone(j) : this.finishFailed(j, out.why)
    void done.catch((e) => this.log(`압축 풀기: 끝내기 실패: ${messageOf(e)}`)).finally(() => this.settled(j.id))
  }

  /** A job's end was written: an update of the queue that came meanwhile is looked at now. */
  private settled(id: string): void {
    this.finishing.delete(id)
    this.queueChanged()
  }

  /** Every batch is done: the archive to the trash when chosen (and still the one that was extracted), the temp folder goes. */
  private async finishDone(j: StoredJob): Promise<void> {
    let trashed = false
    let kept: string | null = null
    if (j.afterwards === 'trash') {
      try {
        const listing = await this.d.vault.list(j.folder)
        const same = j.marks.every((m) => {
          const e = listing.find((x) => !x.isDir && x.name === lastPiece(m.path))
          return !!e && e.size === m.size && e.modTime === m.modTime
        })
        if (!same) kept = EXTRACT_TEXT.changed
        else {
          const why = await this.d.vault.trash(j.marks.map((m) => m.path))
          if (why === null) trashed = true
          else kept = why
        }
      } catch (e) {
        kept = messageOf(e)
      }
    }
    await this.settle()
    await this.removeDir(this.tmpOf(j.id))
    if (trashed) j.trashed = true
    this.end(j, 'done', doneSummary({ files: j.files ?? 0, trashed, kept, warnings: j.warnings === true }))
    this.log(`압축 풀기 끝: 파일 ${j.files ?? 0}개${trashed ? ', 압축 파일은 휴지통으로' : kept ? ', 압축 파일 남김' : ''}`)
  }

  /** A batch failed, was cancelled, or skipped files on the user's answer: the archive stays; the temp folder while needed. */
  private async finishFailed(j: StoredJob, why: 'failed' | 'cancelled' | 'skipped' | 'gone'): Promise<void> {
    const keep = (j.batches ?? []).some((id) => needsTemp(this.d.queue.batch(id)))
    if (keep) j.tempKept = true
    else {
      await this.settle()
      await this.removeDir(this.tmpOf(j.id))
    }
    this.end(j, 'failed', SUMMARY.upload[why])
    this.log(`압축 풀기: 올리기가 다 되지 않아 압축 파일 남김 (${why})`)
  }

  /** [멈추기] of an uploading job: its batches not done are cancelled; once none runs, the temp folder goes. */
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
    const arrived = ids.reduce((n, id) => n + (this.d.queue.batch(id)?.doneFiles ?? 0), 0) > 0 || (j.doneBatches?.length ?? 0) > 0
    void this.settle()
      .then(() => this.removeDir(this.tmpOf(j.id)))
      .then(() => this.end(j, 'stopped', arrived ? SUMMARY.stoppedArrived : SUMMARY.stopped))
      .catch((e) => this.log(`압축 풀기: 멈추기 마무리 실패: ${messageOf(e)}`))
      .finally(() => this.settled(j.id))
  }

  /** An ended job's temp folder goes once none of its batches can still need it. */
  private async releaseTemp(j: StoredJob): Promise<void> {
    if (this.finishing.has(j.id)) return
    if ((j.batches ?? []).some((id) => needsTemp(this.d.queue.batch(id)))) return
    this.finishing.add(j.id)
    try {
      await this.removeDir(this.tmpOf(j.id))
      delete j.tempKept
      if (j.hidden) this.jobs = this.jobs.filter((x) => x !== j)
      this.save()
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
    const stops: Promise<void>[] = []
    for (const run of this.runs.values()) {
      run.answer?.({ kind: 'stop' })
      if (run.handle) stops.push(run.handle.stop().catch(() => undefined))
    }
    await Promise.all(stops)
  }

  // ---- running one job ----

  private pump(): void {
    if (this.closing || this.active !== null) return
    const next = this.jobs.filter((j) => j.status === 'waiting').sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!next) return
    this.active = next.id
    const run: Run = { stop: false, handle: null, answer: null }
    this.runs.set(next.id, run)
    void this.runJob(next, run)
      .catch((e) => this.log(`압축 풀기: 예상하지 못한 오류: ${messageOf(e)}`))
      .finally(() => {
        this.runs.delete(next.id)
        this.active = null
        this.pump()
      })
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
    const o7 = { codepage, hide, rename }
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
      const short = roomText({ need: j.bytes, margin: this.d.disk.margin, free: this.d.disk.free(this.tmpRoot), drive, verb: '받지' })
      if (short) return await this.fail(j, run, short)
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
      if (got === 'stopped' || halted()) return await this.stopped(j, run)

      // 확인 중: the listing (with the password first when the names themselves are encrypted).
      this.step(j, 'check')
      let listed = await this.track(run, this.d.sevenZip.list(archive, o7))
      if (listed.kind === 'stopped' || halted()) return await this.stopped(j, run)
      if (listed.kind === 'password' || listed.kind === 'wrong') {
        const found = await this.findPassword(j, run, { archive, headers: true, probe: null, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
        listed = found.listed ?? (await this.track(run, this.d.sevenZip.list(archive, { ...o7, password })))
        if (listed.kind === 'stopped' || halted()) return await this.stopped(j, run)
        this.step(j, 'check')
      }
      if (listed.kind !== 'ok') return await this.fail(j, run, listed.kind === 'failed' ? listed.reason : SUMMARY.wrongPassword)
      const facts = listFacts(listed.entries)
      if (facts.unsafe > 0) return await this.fail(j, run, unsafeText(facts.unsafe))
      j.files = facts.files
      j.unpacked = facts.bytes
      j.encrypted = facts.encrypted
      const roomOut = roomText({ need: facts.bytes, margin: this.d.disk.margin, free: this.d.disk.free(this.tmpRoot), drive, verb: '풀지' })
      if (roomOut) return await this.fail(j, run, roomOut)

      // 암호: only when an entry is encrypted and no password is known yet.
      if (facts.encrypted && password === undefined) {
        const found = await this.findPassword(j, run, { archive, headers: false, probe: facts.probe, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
      }

      // 푸는 중 (a password asked for only now — an archive that listed no entry as encrypted — is asked once).
      let x: ExtractOutcome | undefined
      for (let attempt = 0; attempt < 2; attempt++) {
        this.step(j, 'extract')
        j.percent = 0
        await this.removeDir(dirO)
        this.fs.mkdirSync(dirO, { recursive: true })
        x = await this.track(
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
        if (x.kind !== 'password' || password !== undefined) break
        const found = await this.findPassword(j, run, { archive, headers: false, probe: null, o7 })
        if (found === null) return await this.unanswered(j, run)
        password = found.password
      }
      if (!x || x.kind === 'stopped' || halted()) return await this.stopped(j, run)
      if (x.kind === 'wrong' || x.kind === 'password') return await this.fail(j, run, SUMMARY.wrongPassword)
      if (x.kind === 'failed') return await this.fail(j, run, x.reason)
      if (x.warnings) j.warnings = true
      j.percent = 100
      // The password is not needed any more: held for the job only.
      password = undefined

      // 정리: links removed (never followed), everything inside; the shape decides what goes up.
      this.step(j, 'tidy')
      const walked = this.walk(dirO)
      j.files = walked.files
      if (walked.links > 0) this.log(`압축 풀기: 링크 ${walked.links}개를 따라가지 않고 지움`)
      const top = this.fs.readdirSync(dirO, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() }))
      const shape = topShape(top)
      if (shape === 'empty') {
        await this.removeDir(tmp)
        return this.end(j, 'done', SUMMARY.empty)
      }
      if (halted()) return await this.stopped(j, run)
      const listing = await this.d.vault.list(j.folder)
      const taken = (n: string): boolean => listing.some((e) => pairKey(e.name) === pairKey(n))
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
          sources = [local]
        } else {
          const names = top.map((t) => t.name).sort((a, b) => a.localeCompare(b, 'ko'))
          j.upload = { shape: 'loose', name: fromLocalName(names[0]), renamed: false }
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
        sources = [local]
      }
      if (halted()) return await this.stopped(j, run)

      // 올리는 중: ordinary batches of the queue; the job follows them from here (queueChanged).
      j.batches = this.d.queue.enqueueUpload(sources, j.folder)
      j.doneBatches = []
      this.step(j, 'upload')
      delete j.percent
      this.save()
      this.log(`압축 풀기: 올리기 시작 (${j.upload.shape === 'folder' ? '폴더 하나' : j.upload.shape === 'wrapped' ? '폴더로 묶음' : '그대로'}${j.upload.renamed ? ', 번호 붙임' : ''}, 묶음 ${j.batches.length}개, 파일 ${j.files}개)`)
      this.queueChanged()
    } catch (e) {
      if (this.closing) return
      if (halted()) return await this.stopped(j, run)
      return await this.fail(j, run, messageOf(e))
    } finally {
      password = undefined
    }
  }

  /**
   * The password of an encrypted archive: the saved ones first (most recently used first), then the password window
   * until one fits. `headers`: the names are encrypted, so a password is tried by listing (and the listing is kept);
   * else by testing `probe` (the smallest encrypted file; the whole archive without one). null: skipped or stopped.
   */
  private async findPassword(
    j: StoredJob,
    run: Run,
    o: { archive: string; headers: boolean; probe: string | null; o7: { codepage: number | null; hide: string[]; rename: [string, string][] } }
  ): Promise<{ password: string; listed?: ListOutcome } | null> {
    this.step(j, 'password')
    const tryOne = async (password: string): Promise<{ fits: boolean; listed?: ListOutcome } | 'stopped'> => {
      if (o.headers) {
        const r = await this.track(run, this.d.sevenZip.list(o.archive, { ...o.o7, password }))
        if (r.kind === 'stopped') return 'stopped'
        if (r.kind === 'failed') throw new Error(r.reason)
        return r.kind === 'ok' ? { fits: true, listed: r } : { fits: false }
      }
      const r = await this.track(run, this.d.sevenZip.test(o.archive, { ...o.o7, password, entry: o.probe }))
      if (r.kind === 'stopped') return 'stopped'
      if (r.kind === 'failed') throw new Error(r.reason)
      return { fits: r.kind === 'fits' }
    }
    const saved = this.d.passwords.candidates()
    let hit = false
    for (const c of saved) {
      if (this.closing || run.stop) return null
      const r = await tryOne(c.password)
      if (r === 'stopped') return null
      if (r.fits) {
        hit = true
        this.d.passwords.used(c.id)
        this.log(`저장된 암호 ${saved.length}개 중 맞는 것 있음`)
        return { password: c.password, listed: r.listed }
      }
    }
    if (!hit) this.log(`저장된 암호 ${saved.length}개 중 맞는 것 없음`)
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
      delete j.ask
      if (a.kind === 'stop') return null
      if (a.kind === 'skip') {
        run.stop = true
        run.skipped = true
        return null
      }
      j.status = 'running'
      this.tellNow()
      let r: Awaited<ReturnType<typeof tryOne>>
      try {
        r = await tryOne(a.password)
      } catch (e) {
        a.done('gone')
        throw e
      }
      if (r === 'stopped') {
        a.done('gone')
        return null
      }
      if (r.fits) {
        if (a.save) {
          try {
            this.d.passwords.add(a.label.trim() || wrapNameOf(j.name), a.password)
            this.d.passwordsChanged?.()
          } catch {
            // Saving is a convenience: the job goes on. Nothing about passwords is logged (design "Saved passwords").
          }
        }
        a.done('fits')
        return { password: a.password, listed: r.listed }
      }
      wrong = true
      a.done('wrong')
    }
  }

  /** The password window was skipped, or the job was stopped while it asked. */
  private async unanswered(j: StoredJob, run: Run): Promise<void> {
    if (this.closing) return
    if (run.skipped) {
      await this.removeDir(this.tmpOf(j.id))
      this.log('압축 풀기: 암호를 넣지 않아 건너뜀')
      return this.end(j, 'stopped', SUMMARY.skipped)
    }
    return this.stopped(j, run)
  }

  private async stopped(j: StoredJob, _run: Run): Promise<void> {
    if (this.closing) return
    await this.removeDir(this.tmpOf(j.id))
    this.end(j, 'stopped', SUMMARY.stopped)
  }

  private async fail(j: StoredJob, _run: Run, why: string): Promise<void> {
    if (this.closing) return
    await this.removeDir(this.tmpOf(j.id))
    this.log(`압축 풀기 실패 (${j.phase})`)
    this.end(j, 'failed', why)
  }

  /** Ends a job: its sentence, the time, saved and told. */
  private end(j: StoredJob, status: 'done' | 'failed' | 'stopped', summary: string): void {
    j.status = status
    j.summary = summary
    j.endedAt = this.now()
    delete j.ask
    delete j.speed
    if (status !== 'done') delete j.percent
    this.trim()
    this.save()
    this.tellNow()
  }

  private step(j: StoredJob, phase: ExtractJob['phase']): void {
    j.phase = phase
    if (j.status === 'asking') j.status = 'running'
    this.save()
    this.tellNow()
  }

  /** Waits for a 7-Zip run of the job; a stop asked meanwhile (or before) ends it. */
  private async track<T>(run: Run, h: Handle<T>): Promise<T> {
    run.handle = h as Handle<unknown>
    if (run.stop || this.closing) void h.stop().catch(() => undefined)
    try {
      return await h.result
    } finally {
      run.handle = null
    }
  }

  /**
   * Walks what 7-Zip wrote: a link (symbolic link, junction) is removed and never followed; every path must lie inside
   * `root`. Counts the files and folders.
   */
  private walk(root: string): { files: number; folders: number; links: number } {
    const base = path.resolve(root)
    let files = 0
    let folders = 0
    let links = 0
    const stack = [base]
    while (stack.length) {
      const dir = stack.pop() as string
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
          stack.push(p)
        } else if (st.isFile()) files++
        else {
          this.fs.unlinkSync(p)
          links++
        }
      }
    }
    return { files, folders, links }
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
