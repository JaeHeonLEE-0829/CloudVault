// Transfer queue: uploads (PC -> vault) and downloads (vault -> PC) of what the user picked.
// One pick is one batch. Batches wait in two lanes, one per direction, and each lane runs one batch at a
// time. A batch is pre-checked (scan.ts) and then sends exactly the files the pre-check found new: as a
// list copy where the receiving path is the sending path, one file at a time where the receiving side
// already spells a folder or the file differently. Nothing is deleted or overwritten here: a batch with
// conflicts stops at 'asking'. The state lives in transfers.json; after a restart, interrupted batches
// run again and what they sent before still counts as sent.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, rmSync, writeFileSync, type Dirent } from 'node:fs'
import path from 'node:path'
import { buildCopy, buildCopyFile, buildMkdir, type RcCommand } from '../rclone/commands'
import { sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { pairKey, scanBatch, type ContentChecker, type ScanResult } from './scan'
import { loadTransferState, nextWaiting, resetInterrupted, saveTransferState } from './state'
import type { TransferBatch, TransferDirection, TransferState } from '../../shared/types'

export type TransferDeps = {
  rc: () => RcCaller
  statePath: string
  /** The app's own folder for temporary files (file lists, content-check files). start() removes what a crash left there. */
  tmpDir: string
  vaultRemote: string
  protectedRemotes: () => Promise<string[]>
  check: ContentChecker
  pollMs?: number
  /** Called once each time a batch becomes done, failed, cancelled or asking. */
  notify?: (b: TransferBatch) => void
}

/** Most names of failed files a batch keeps. */
const MAX_FAILED_NAMES = 20
/** Consecutive failed status reads after which a job is stopped instead of being followed any longer. */
const MAX_POLL_FAILURES = 5
/** Progress numbers are saved at most this often; status changes are saved at once. */
const PROGRESS_SAVE_MS = 5000

const DIRECTIONS: TransferDirection[] = ['up', 'down']

/** The parts of core/stats the queue reads. */
type RcStats = { bytes?: number; transfers?: number; speed?: number; eta?: number | null; errors?: number; lastError?: string }

/** One run of a batch. */
type Run = {
  /** Stats group of every job of the run. */
  group: string
  /** What earlier runs of the batch sent. */
  baseFiles: number
  baseBytes: number
  /** Errors and transfers in the group's stats at the last read. */
  errors: number
  transfers: number
  /** Bytes of the files this run sends, as they are and as rclone counts them (encrypted, for uploads). */
  sendBytes: number
  countedBytes: number
  failedNames: Set<string>
  error?: string
  listFiles: string[]
}

const errorText = (e: unknown): string => String((e as Error)?.message ?? e)

/** Last component of a '/'-separated vault path. */
function vaultName(p: string): string {
  const clean = p.replace(/^\/+|\/+$/g, '')
  return clean.slice(clean.lastIndexOf('/') + 1)
}

/** rclone crypt: a 32-byte header, then the data in blocks of up to 64 KiB, each with a 16-byte tag. */
function encryptedSize(size: number): number {
  return 32 + size + 16 * Math.ceil(size / 65536)
}

function missingError(names: string[]): string {
  return names.length === 1
    ? `보낼 항목을 찾을 수 없습니다: ${names[0]}`
    : `보낼 항목 ${names.length}개를 찾을 수 없습니다: ${names[0]} 외`
}

/** Names of the temporary files this module (file lists) and cryptcheckChecker create. */
const OWN_TEMP_FILE = /^(transfer-[0-9a-f-]+-\d+\.txt|cryptcheck-[0-9a-f]+(\.conf|-files\.txt|-result\.txt))$/

/** Removes the temporary files a crash left behind. Nothing else in the folder is touched. */
function clearOwnTempFiles(dir: string): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile() || !OWN_TEMP_FILE.test(e.name)) continue
    try {
      rmSync(path.join(dir, e.name), { force: true })
    } catch {
      /* still in use: it does no harm, and the next start tries again */
    }
  }
}

export class TransferQueue extends EventEmitter {
  state: TransferState
  private lanes: Promise<void>[] = []
  private stopping = false
  /** Lanes waiting for a batch. */
  private idle = new Set<() => void>()
  /** Waits that stop() cuts short: pauses between status reads, and pre-checks. */
  private waits = new Set<() => void>()
  /** When the state file was last written. */
  private savedAt = 0
  /** Every call asks for the current caller: the daemon can be started again. */
  private rc: RcCaller = (p, params) => this.deps.rc()(p, params)

  constructor(private deps: TransferDeps) {
    super()
    this.state = loadTransferState(deps.statePath)
  }

  start(): void {
    if (this.lanes.length) return
    this.stopping = false
    this.state = resetInterrupted(loadTransferState(this.deps.statePath))
    clearOwnTempFiles(this.deps.tmpDir)
    this.changed()
    this.lanes = DIRECTIONS.map((dir) => this.lane(dir))
  }

  enqueueUpload(localPaths: string[], vaultFolder: string): TransferBatch[] {
    return this.enqueue('up', localPaths, vaultFolder, (p) => path.basename(p))
  }

  enqueueDownload(items: { path: string; isDir: boolean }[], localFolder: string): TransferBatch[] {
    return this.enqueue(
      'down',
      items.map((i) => i.path),
      localFolder,
      vaultName
    )
  }

  /**
   * For closing the app: stops the running jobs and the lanes. A pre-check still running is abandoned, not
   * waited for. Batches keep their status; the next start() runs the interrupted ones again.
   */
  async stop(): Promise<void> {
    this.stopping = true
    for (const wake of [...this.idle, ...this.waits]) wake()
    await Promise.all(this.lanes)
    this.lanes = []
  }

  /**
   * One batch per drop, except that picks whose names pair (pairKey) go into separate batches: within one
   * batch they would be sent to the same receiving path.
   */
  private enqueue(direction: TransferDirection, sources: string[], target: string, nameOf: (p: string) => string): TransferBatch[] {
    const parts: { sources: string[]; names: Set<string> }[] = []
    for (const source of sources) {
      const key = pairKey(nameOf(source))
      let part = parts.find((p) => !p.names.has(key))
      if (!part) parts.push((part = { sources: [], names: new Set() }))
      part.sources.push(source)
      part.names.add(key)
    }
    const createdAt = Date.now()
    const batches = parts.map(
      ({ sources }): TransferBatch => ({
        id: randomUUID(),
        direction,
        sources,
        target,
        name: sources.length === 1 ? nameOf(sources[0]) : `${nameOf(sources[0])} 외 ${sources.length - 1}개`,
        status: 'waiting',
        plannedFiles: 0,
        plannedBytes: 0,
        doneFiles: 0,
        doneBytes: 0,
        skipped: 0,
        failed: 0,
        failedNames: [],
        speed: 0,
        eta: null,
        createdAt
      })
    )
    this.state.batches.push(...batches)
    this.changed()
    for (const wake of [...this.idle]) wake()
    return batches
  }

  /** A status change: saved at once and shown. A failure here ends the run; the lane survives it. */
  private changed(): void {
    saveTransferState(this.deps.statePath, this.state)
    this.savedAt = Date.now()
    this.emit('update', this.state)
  }

  /**
   * New progress numbers: shown at once, saved now and then. Neither a failed save (antivirus or the indexer
   * holding the file) nor a failing listener stops a transfer; the next save writes the same numbers.
   */
  private progressed(): void {
    try {
      if (Date.now() - this.savedAt >= PROGRESS_SAVE_MS) {
        saveTransferState(this.deps.statePath, this.state)
        this.savedAt = Date.now()
      }
    } catch {
      /* tried again on the next round */
    }
    try {
      this.emit('update', this.state)
    } catch {
      /* a listener's failure is not the transfer's */
    }
  }

  private async lane(dir: TransferDirection): Promise<void> {
    while (!this.stopping) {
      const batch = this.state.paused || this.state.blocked[dir] ? undefined : nextWaiting(this.state, dir)
      if (batch) {
        try {
          await this.run(batch)
        } catch (e) {
          this.runFailed(batch, e)
        }
      } else
        await new Promise<void>((resolve) => {
          const wake = (): void => {
            this.idle.delete(wake)
            resolve()
          }
          this.idle.add(wake)
        })
    }
  }

  /**
   * A run that ended by an exception it could not handle itself (saving the state file, a listener, notify).
   * A batch that had not reached its end is failed; one that had keeps its status. Nothing here may throw.
   */
  private runFailed(batch: TransferBatch, e: unknown): void {
    if (this.stopping) return
    if (batch.status === 'scanning' || batch.status === 'running') {
      batch.status = 'failed'
      batch.error = errorText(e)
      batch.failed = Math.max(0, batch.plannedFiles - batch.doneFiles - batch.skipped)
      batch.speed = 0
      batch.eta = null
      batch.finishedAt = Date.now()
      delete batch.checking
      try {
        this.changed()
      } catch {
        /* the next status change saves it */
      }
      try {
        this.deps.notify?.(batch)
      } catch {
        /* nothing left to do about it */
      }
      return
    }
    try {
      this.changed()
    } catch {
      /* the next status change saves it */
    }
  }

  /** Sleep that stop() cuts short. */
  private nap(ms: number): Promise<void> {
    if (this.stopping) return Promise.resolve()
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        this.waits.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.waits.add(wake)
    })
  }

  /**
   * The work's result, or undefined as soon as stop() is called. Work that can not be cancelled (a
   * pre-check) is then abandoned: whatever it ends with is ignored, including a failure because rclone went
   * away while the app quits.
   */
  private unlessStopped<T>(work: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const wake = (): void => {
        this.waits.delete(wake)
        resolve(undefined)
      }
      work.then(
        (value) => {
          this.waits.delete(wake)
          resolve(value)
        },
        (e) => {
          this.waits.delete(wake)
          reject(e)
        }
      )
      if (this.stopping) wake()
      else this.waits.add(wake)
    })
  }

  /** One run of a batch: the pre-check, then sending what it found new. Returns at once when stopping. */
  private async run(batch: TransferBatch): Promise<void> {
    batch.status = 'scanning'
    batch.startedAt ??= Date.now()
    delete batch.error
    this.changed()
    const run: Run = {
      group: `transfer-${batch.id}`,
      baseFiles: 0,
      baseBytes: 0,
      errors: 0,
      transfers: 0,
      sendBytes: 0,
      countedBytes: 0,
      failedNames: new Set(),
      listFiles: []
    }
    let abandoned = false
    let asking = false
    try {
      const scan = await this.unlessStopped(
        scanBatch(this.rc, this.deps.vaultRemote, batch, this.deps.check, (done, total) => {
          if (this.stopping || abandoned) return
          batch.checking = { done, total }
          this.progressed()
        })
      )
      if (!scan || this.stopping) {
        abandoned = true
        return
      }
      delete batch.checking
      this.plan(batch, scan)
      if (scan.conflicts.length && !batch.policy) {
        // The answer and its three choices come later; until then nothing of the batch is sent.
        batch.conflicts = scan.conflicts
        asking = true
      } else await this.send(batch, scan, run)
    } catch (e) {
      run.error = errorText(e)
    } finally {
      for (const file of run.listFiles) rmSync(file, { force: true })
    }
    if (this.stopping) return
    if (asking) this.settle(batch, 'asking')
    else await this.finish(batch, run)
  }

  /** The first pre-check fixes what the batch is about; later runs (after a restart) keep those numbers. */
  private plan(batch: TransferBatch, scan: ScanResult): void {
    if (batch.scannedAt !== undefined) return
    const identical = new Set(scan.identical)
    let bytes = 0
    for (const g of scan.groups) for (const f of g.files) if (!identical.has(f.rel)) bytes += f.size
    batch.scannedAt = Date.now()
    // A picked item that is gone counts as one file that could not be sent.
    batch.plannedFiles = scan.totalFiles + scan.missing.length
    batch.plannedBytes = bytes
    batch.skipped = scan.identical.length
  }

  private async send(batch: TransferBatch, scan: ScanResult, run: Run): Promise<void> {
    const toSend = new Set(scan.newFiles)
    const groups = scan.groups.map((g) => ({ g, files: g.files.filter((f) => toSend.has(f.rel)) }))
    let count = 0
    let bytes = 0
    let counted = 0
    for (const { files } of groups) {
      count += files.length
      for (const f of files) {
        bytes += f.size
        counted += batch.direction === 'up' ? encryptedSize(f.size) : f.size
      }
    }
    run.sendBytes = bytes
    run.countedBytes = counted
    // What is neither skipped, missing nor still to send was sent by an earlier run: it is identical now.
    run.baseFiles = Math.max(0, batch.plannedFiles - batch.skipped - scan.missing.length - count)
    run.baseBytes = Math.max(0, batch.plannedBytes - bytes)
    batch.doneFiles = run.baseFiles
    batch.doneBytes = run.baseBytes
    for (const name of scan.missing) this.failedName(run, name)
    if (scan.missing.length) run.error = missingError(scan.missing)
    if (!count && !scan.groups.some((g) => g.emptyDirs.length)) return

    batch.status = 'running'
    this.changed()
    const protectedRemotes = await this.deps.protectedRemotes()
    // A run stopped earlier on this daemon left its counts and failures in the group.
    await this.rc('core/stats-delete', { group: run.group })
    // Everything sent here is new. A file that turned up on the receiving side since the pre-check (which
    // can be hours old by the time the copy reaches it) is left alone and counts as not sent.
    for (const { g, files } of groups) {
      // A list copy writes every file under its sending-side name.
      const listed = files.filter((f) => f.dstRel === undefined)
      if (listed.length) {
        // Named as OWN_TEMP_FILE expects, so start() can remove it after a crash.
        const list = path.join(this.deps.tmpDir, `${run.group}-${run.listFiles.length}.txt`)
        mkdirSync(this.deps.tmpDir, { recursive: true })
        run.listFiles.push(list)
        writeFileSync(list, listed.map((f) => f.rel).join('\n'), 'utf8')
        const cmd = buildCopy({
          srcFs: g.srcFs,
          dstFs: g.dstFs,
          filesFromRaw: list,
          group: run.group,
          ignoreExisting: true,
          protectedRemotes
        })
        if ((await this.follow(batch, run, cmd)) === 'stopped') return
      }
      for (const f of files) {
        if (f.dstRel === undefined) continue
        const cmd = buildCopyFile({
          srcFs: g.srcFs,
          srcRemote: f.rel,
          dstFs: g.dstFs,
          dstRemote: f.dstRel,
          group: run.group,
          ignoreExisting: true,
          protectedRemotes
        })
        const before = run.transfers
        const result = await this.follow(batch, run, cmd)
        if (result === 'stopped') return
        // A file that can not be read fails, and one that is already there is skipped, both without an
        // entry in core/transferred.
        if (result === 'failed' || run.transfers === before) this.failedName(run, f.rel)
      }
    }
    for (const g of scan.groups) {
      for (const dir of g.emptyDirs) {
        if (this.stopping) return
        const cmd = buildMkdir({ fs: g.dstFs, remote: dir, protectedRemotes })
        await this.rc(cmd.path, cmd.params)
      }
    }
  }

  /**
   * Starts one job and follows it until it ends, as the migration's copyJob does: a few failed status reads
   * are tolerated, the batch's numbers come from the group's stats, and a job that succeeded with new errors
   * in its stats has failed. Whatever ends the following early, the job is stopped first: it never runs on
   * unwatched.
   */
  private async follow(batch: TransferBatch, run: Run, cmd: RcCommand): Promise<'ok' | 'failed' | 'stopped'> {
    if (this.stopping) return 'stopped'
    const { jobid } = await this.rc<{ jobid: number }>(cmd.path, cmd.params)
    try {
      return await this.watch(batch, run, jobid)
    } catch (e) {
      await this.stopJob(jobid)
      throw e
    }
  }

  private async watch(batch: TransferBatch, run: Run, jobid: number): Promise<'ok' | 'failed' | 'stopped'> {
    const pollMs = this.deps.pollMs ?? 1000
    const errorsBefore = run.errors
    let failures = 0
    for (;;) {
      if (this.stopping) {
        await this.stopJob(jobid)
        return 'stopped'
      }
      // The stats decide what was sent, so a round whose stats can not be read is read again: after the job
      // has ended, a missed read would show files that did arrive as not sent.
      let st: JobStatus
      let stats: RcStats
      try {
        st = await this.rc<JobStatus>('job/status', { jobid })
        stats = await this.rc<RcStats>('core/stats', { group: run.group })
        failures = 0
      } catch (e) {
        if (++failures < MAX_POLL_FAILURES) {
          await this.nap(pollMs)
          continue
        }
        throw e
      }
      this.progress(batch, run, stats)
      // rclone keeps only the latest finished transfers of a group: read them on every round. Every file
      // sent here is new, so one that rclone only checked was already there and was skipped.
      const done = await this.rc<{ transferred?: { name: string; error?: string; checked?: boolean }[] }>(
        'core/transferred',
        { group: run.group }
      ).catch(() => undefined)
      for (const t of done?.transferred ?? []) if (t.error || t.checked) this.failedName(run, t.name)
      if (st.finished) {
        const error = !st.success
          ? st.error || stats.lastError
          : run.errors > errorsBefore
            ? (stats.lastError ?? `오류 ${run.errors - errorsBefore}개`)
            : undefined
        if (!error) return 'ok'
        run.error = String(error)
        return 'failed'
      }
      await this.nap(pollMs)
    }
  }

  private async stopJob(jobid: number): Promise<void> {
    await this.rc('job/stop', { jobid }).catch(() => undefined)
    for (let i = 0; i < 25; i++) {
      const st = await this.rc<JobStatus>('job/status', { jobid }).catch(() => undefined)
      if (!st || st.finished) return
      await sleep(200)
    }
  }

  private progress(batch: TransferBatch, run: Run, stats: RcStats): void {
    batch.doneFiles = run.baseFiles + (stats.transfers ?? 0)
    // rclone counts an upload's encrypted bytes: shown as the same share of the files' own bytes. When
    // everything has gone the share is exactly 1.
    const share = run.countedBytes ? (stats.bytes ?? 0) / run.countedBytes : 0
    batch.doneBytes = Math.min(batch.plannedBytes, run.baseBytes + Math.floor(share * run.sendBytes))
    batch.speed = stats.speed ?? 0
    batch.eta = stats.eta ?? null
    run.errors = stats.errors ?? 0
    run.transfers = stats.transfers ?? 0
    this.progressed()
  }

  private failedName(run: Run, name: string): void {
    if (run.failedNames.size < MAX_FAILED_NAMES) run.failedNames.add(name)
  }

  /** Ends a run: whatever had to be sent and was not counts as failed. */
  private async finish(batch: TransferBatch, run: Run): Promise<void> {
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    batch.failed = Math.max(0, batch.plannedFiles - batch.doneFiles - batch.skipped)
    batch.failedNames = [...run.failedNames]
    if (batch.failed && !run.error) run.error = `${batch.failed}개 파일을 보내지 못했습니다.`
    if (run.error) batch.error = run.error
    batch.finishedAt = Date.now()
    this.settle(batch, run.error ? 'failed' : 'done')
  }

  /** The batch reaches a status the user is told about. */
  private settle(batch: TransferBatch, status: 'done' | 'failed' | 'asking'): void {
    batch.status = status
    batch.speed = 0
    batch.eta = null
    delete batch.checking
    this.changed()
    this.deps.notify?.(batch)
  }
}
