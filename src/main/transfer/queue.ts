// Transfer queue: uploads (PC -> vault) and downloads (vault -> PC) of what the user picked.
// One pick is one batch. Batches wait in two lanes, one per direction, and each lane runs one batch at a
// time. A batch is pre-checked (scan.ts) and then sends exactly the files the pre-check found new: as a
// list copy where the receiving path is the sending path, one file at a time where the receiving side
// already spells a folder or the file differently. Nothing is ever deleted. A batch with conflicts stops at
// 'asking' until the user answers: 'replace' then overwrites exactly the files of the list they answered (a
// file that conflicts only later is asked about again), 'skip' leaves them, 'keepBoth' sends each under a
// free name beside the old one. The state lives in transfers.json; after a restart, interrupted batches run
// again and what they sent before still counts as sent. The user can cancel, retry, reorder and pause; an
// expired Google sign-in or the daily upload limit makes lanes wait (blocks.ts), and a batch whose run was cut off
// because rclone went away (its job is gone, or another rclone process answers after the run's error) runs again by
// itself; the MAX_LOST_RUNS-th such run in a row fails it.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, rmSync, writeFileSync, type Dirent } from 'node:fs'
import path from 'node:path'
import { buildCopy, buildCopyFile, buildMkdir, type RcCommand } from '../rclone/commands'
import { RcError, sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { transferringOf } from '../rclone/stats'
import { FULL_MESSAGE, blockerOf, type Blocker } from './blocks'
import { applyBwLimit } from './bwlimit'
import { NameSet, freeName } from './names'
import { pairKey, scanBatch, type ContentChecker, type ScanFile, type ScanGroup, type ScanResult } from './scan'
import { clearFinished, loadTransferState, moveToFront, nextWaiting, resetInterrupted, saveTransferState } from './state'
import type { ConflictPolicy, TransferBatch, TransferDirection, TransferState } from '../../shared/types'

export type TransferDeps = {
  rc: () => RcCaller
  statePath: string
  /** The app's own folder for temporary files (file lists, content-check files). start() removes what a crash left there. */
  tmpDir: string
  vaultRemote: string
  protectedRemotes: () => Promise<string[]>
  check: ContentChecker
  pollMs?: number
  /** How long the upload lane waits after Google's daily upload limit before it tries again (default 1 hour). */
  quotaWaitMs?: number
  /** Called once each time a batch becomes done, failed, cancelled or asking. */
  notify?: (b: TransferBatch) => void
  /**
   * How a batch names its vault folders: asked once per pre-check, so that every string of a batch is the same and no
   * two batches share one (spec 2.1). Without it, or when it fails, the vault remote and the path, as ever.
   */
  folderFs?: () => Promise<(path: string) => string>
  /** Writes a line to app.log. A failure there is not the transfer's. */
  log?: (line: string) => void
  /**
   * How long a run that waits for rclone (at its start, and after it ended with an error) waits before it asks again
   * whether rclone answers (default 2 seconds).
   */
  rcloneWaitMs?: number
}

/** Most names of failed files a batch keeps. */
const MAX_FAILED_NAMES = 20
/** Most files a running batch shows as being sent now; the others are only counted (currentMore). */
const MAX_CURRENT = 4
/** Consecutive failed status reads after which a job is stopped instead of being followed any longer. */
const MAX_POLL_FAILURES = 5
/** Progress numbers are saved at most this often; status changes are saved at once. */
const PROGRESS_SAVE_MS = 5000
/** As the migration queue: the daily limit is tried again every hour until it has passed. */
const QUOTA_WAIT_MS = 60 * 60 * 1000
/** How long stopJob waits for a job to end. */
const STOP_WAIT_MS = 5000
/**
 * The error of a run whose job may still be sending: its batch fails with it rather than sending again beside the job,
 * unless a different rclone process answers by then (the job went away with the old one; run()).
 */
const STOP_UNCONFIRMED = '보내던 작업이 멈췄는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.'
/**
 * How long a run that waits for rclone (at its start, and after it ended with an error) waits before it asks again
 * whether rclone answers.
 */
const RCLONE_WAIT_MS = 2000
/** How long stop() waits for the content checks of abandoned pre-checks to stop their rclone jobs. */
const CHECKS_STOP_WAIT_MS = 3000
/** A batch fails, rather than running again, when rclone's going away cuts off this many of its runs in a row. */
const MAX_LOST_RUNS = 3
const LOST_TOO_OFTEN = 'rclone 이 거듭 다시 시작되어 멈췄습니다.'

/**
 * A job as rclone started it: its number, and the rclone process that numbered it. A restarted rclone numbers
 * its jobs from 1 again, so there the same number can name another job.
 */
type Job = { jobid: number; executeId?: string }

const DIRECTIONS: TransferDirection[] = ['up', 'down']
const POLICIES: readonly ConflictPolicy[] = ['replace', 'skip', 'keepBoth']

/** The parts of core/stats the queue reads. */
type RcStats = {
  bytes?: number
  transfers?: number
  speed?: number
  eta?: number | null
  errors?: number
  lastError?: string
  transferring?: unknown[]
}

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
  /** An error that reaches beyond this run (blocks.ts). */
  blocker?: Blocker
  /** The run ended before its batch did: the batch was cancelled, the queue paused or the lane blocked. */
  cut?: boolean
  /**
   * rclone went away during the run: a job of the run could no longer be followed, or the run ended with an error and
   * another rclone process answers now.
   */
  lost?: boolean
  listFiles: string[]
}

/** A file a run sends: to `to` when that is not its own path, overwriting what is there only if `overwrite`. */
type Send = { g: ScanGroup; f: ScanFile; to?: string; overwrite: boolean }

/** What a run does with the files of its pre-check (route()). */
type Routed = { sends: Send[]; unsent: ScanFile[]; ask: ScanFile[] }

const errorText = (e: unknown): string => String((e as Error)?.message ?? e)

/** Whether two batch targets name the same folder (by the pairing rule, so a doubt counts as the same). */
function sameTarget(a: string, b: string): boolean {
  const key = (t: string): string => pairKey(t.replace(/^[\\/]+|[\\/]+$/g, ''))
  return key(a) === key(b)
}

/** Last component of a '/'-separated vault path. */
function vaultName(p: string): string {
  const clean = p.replace(/^\/+|\/+$/g, '')
  return clean.slice(clean.lastIndexOf('/') + 1)
}

/** rclone crypt: a 32-byte header, then the data in blocks of up to 64 KiB, each with a 16-byte tag. */
function encryptedSize(size: number): number {
  return 32 + size + 16 * Math.ceil(size / 65536)
}

/** The batch leaves 'running': the files it was sending at the moment (progress()) go with it. */
function notSending(batch: TransferBatch): void {
  delete batch.current
  delete batch.currentMore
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
  /**
   * Waits that end early: pauses between status reads, pre-checks and the wait for rclone at the start of a run when
   * their run has to end (halted()), and the wait for rclone after a run's error when the app quits. Each one looks
   * whether it is meant whenever interrupt() is called.
   */
  private waits = new Set<() => void>()
  /** Pre-checks that runs left behind, until they have settled: their content check may still be stopping its job. */
  private abandonedChecks = new Set<Promise<void>>()
  /** Running batches the user cancelled; their runs end at their next look. */
  private cancelling = new Set<string>()
  /**
   * How many runs in a row of each batch rclone's going away cut off. A run of the batch that ends any other way (done,
   * failed, asking, cancelled, cut) clears it. Kept in memory only.
   */
  private lostRuns = new Map<string, number>()
  /** Lifts the upload lane's wait for the daily limit at quotaRetryAt. */
  private quotaTimer?: ReturnType<typeof setTimeout>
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
    try {
      this.changed()
    } catch {
      /* antivirus or the indexer holding the file: the next status change saves it, and the lanes start anyway */
    }
    this.armQuotaRetry()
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
   * The user's answer to a batch's conflict question. The choice is written down and the batch waits again,
   * ahead of the other waiting batches of its lane. A batch that is not asking, or a value that is none of the
   * three choices (it comes over IPC), changes nothing.
   */
  answer(id: string, policy: ConflictPolicy): void {
    const batch = this.state.batches.find((b) => b.id === id)
    if (batch?.status !== 'asking' || !POLICIES.includes(policy)) return
    batch.policy = policy
    // For 'skip' the list starts over: from here on it holds the files the choice skipped, so that each is
    // counted once however often the batch runs (route()). Otherwise it stays the list that was answered.
    if (policy === 'skip') batch.conflicts = []
    batch.status = 'waiting'
    this.state = moveToFront(this.state, id)
    this.changed()
    this.wakeLanes()
  }

  /**
   * [취소]. A waiting batch leaves the list. A batch that asks ends as cancelled at once; one that runs ends as
   * cancelled once its job has stopped, with the numbers of what it sent. Nothing it sent is removed.
   */
  cancel(id: string): void {
    const batch = this.state.batches.find((b) => b.id === id)
    if (!batch) return
    switch (batch.status) {
      case 'waiting':
        this.state.batches = this.state.batches.filter((b) => b !== batch)
        this.changed()
        break
      case 'asking':
        batch.finishedAt = Date.now()
        this.settle(batch, 'cancelled')
        break
      case 'scanning':
      case 'running':
        this.cancelling.add(id)
        this.interrupt()
    }
  }

  /**
   * [다시 시도] on a failed batch: it waits again. A 'skip' or 'keepBoth' answer (with keepBothNames) stays, as
   * neither overwrites anything. A 'replace' answer is forgotten: a file it named may have changed since (the
   * retry can come days later), so the next pre-check asks again about whatever still conflicts. Its failure
   * numbers start from zero; the next run counts what earlier runs sent as sent, and sends only the rest.
   */
  retry(id: string): void {
    const batch = this.state.batches.find((b) => b.id === id)
    if (batch?.status !== 'failed') return
    if (batch.policy === 'replace') {
      delete batch.policy
      delete batch.conflicts
    }
    batch.status = 'waiting'
    batch.failed = 0
    batch.failedNames = []
    delete batch.error
    delete batch.finishedAt
    this.wakeLanes()
    this.changed()
  }

  /** [맨 앞으로]: a waiting batch runs next in its lane. The order is saved, so it holds after a restart. */
  moveToFront(id: string): void {
    const state = moveToFront(this.state, id)
    if (state === this.state) return
    this.state = state
    this.changed()
  }

  /** [끝난 항목 지우기]: done, failed and cancelled batches leave the list. Their files stay where they are. */
  clearFinished(): void {
    const state = clearFinished(this.state)
    if (state.batches.length === this.state.batches.length) return
    this.state = state
    this.changed()
  }

  /** [일시정지]: both lanes stop. Running batches stop their jobs and wait again. */
  pause(): void {
    if (this.state.paused) return
    this.state.paused = true
    this.interrupt()
    this.changed()
  }

  /** [계속]: lifts the pause and every lane block (sign-in, daily limit), and tries again at once. */
  resume(): void {
    this.state.paused = false
    this.state.blocked = {}
    delete this.state.quotaRetryAt
    this.armQuotaRetry()
    this.wakeLanes()
    this.changed()
  }

  /** The Google sign-in works again: the lanes that waited for it go on. A pause or the daily limit stays. */
  loginRestored(): void {
    const { blocked } = this.state
    if (blocked.up !== 'needs-login' && blocked.down !== 'needs-login') return
    for (const dir of DIRECTIONS) if (blocked[dir] === 'needs-login') delete blocked[dir]
    this.wakeLanes()
    this.changed()
  }

  /**
   * Speed limits in MB/s, one per direction. They are kept in the state (the app applies them whenever it
   * starts rclone) and applied to rclone now, which slows the transfers already running too. A value that is
   * not a positive number means no limit.
   */
  async setLimits(l: { uploadMBps?: number; downloadMBps?: number }): Promise<void> {
    const limiting = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    const limits: TransferState['limits'] = {}
    if (limiting(l.uploadMBps)) limits.uploadMBps = l.uploadMBps
    if (limiting(l.downloadMBps)) limits.downloadMBps = l.downloadMBps
    this.state.limits = limits
    this.changed()
    await applyBwLimit(this.rc, limits)
  }

  /**
   * For closing the app: stops the running jobs and the lanes. A pre-check still running is abandoned; its content
   * check gets up to CHECKS_STOP_WAIT_MS to stop its job, so that job/stop reaches rclone before the app stops it (a
   * cryptcheck is rclone's child, and ends neither with rclone nor with the app). Batches keep their status, except one
   * that the user cancelled while its run waited for rclone; the next start() runs the interrupted ones again.
   */
  async stop(): Promise<void> {
    this.stopping = true
    clearTimeout(this.quotaTimer)
    this.quotaTimer = undefined
    this.wakeLanes()
    this.interrupt()
    await Promise.all(this.lanes)
    this.lanes = []
    if (!this.abandonedChecks.size) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all([...this.abandonedChecks]),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, CHECKS_STOP_WAIT_MS)))
    ])
    clearTimeout(timer)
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
    this.wakeLanes()
    return batches
  }

  private wakeLanes(): void {
    for (const wake of [...this.idle]) wake()
  }

  /** Something that can end a run changed (halted()): every wait looks whether it is meant. */
  private interrupt(): void {
    for (const look of [...this.waits]) look()
  }

  /**
   * Whether the run of `batch` has to end now: the app closes, the user cancelled the batch or paused the queue,
   * or the batch's lane is blocked.
   */
  private halted(batch: TransferBatch): boolean {
    return this.stopping || this.state.paused || !!this.state.blocked[batch.direction] || this.cancelling.has(batch.id)
  }

  private get quotaWaitMs(): number {
    return this.deps.quotaWaitMs ?? QUOTA_WAIT_MS
  }

  /**
   * Lanes stop for an error only time or the user can fix (blocks.ts), and the runs in them end at their next
   * look. The caller saves the state.
   */
  private block(blocker: 'login' | 'quota'): void {
    if (blocker === 'login') {
      this.state.blocked = { up: 'needs-login', down: 'needs-login' }
      delete this.state.quotaRetryAt
    } else if (this.state.blocked.up !== 'needs-login') {
      this.state.blocked.up = 'waiting-quota'
      this.state.quotaRetryAt = Date.now() + this.quotaWaitMs
    }
    this.armQuotaRetry()
    this.interrupt()
  }

  /** While the upload lane waits for the daily limit, a timer lifts the wait at quotaRetryAt. */
  private armQuotaRetry(): void {
    clearTimeout(this.quotaTimer)
    this.quotaTimer = undefined
    if (this.state.blocked.up !== 'waiting-quota') return
    // A time further away than one wait (a state file written under another clock) counts as one wait.
    const ms = Math.min(Math.max(0, (this.state.quotaRetryAt ?? 0) - Date.now()), this.quotaWaitMs)
    this.quotaTimer = setTimeout(() => this.liftQuota(), ms)
  }

  private liftQuota(): void {
    this.quotaTimer = undefined
    if (this.state.blocked.up !== 'waiting-quota') return
    delete this.state.blocked.up
    delete this.state.quotaRetryAt
    this.wakeLanes()
    try {
      this.changed()
    } catch {
      /* the next status change saves it */
    }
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

  /** A line for app.log. */
  private log(line: string): void {
    try {
      this.deps.log?.(line)
    } catch {
      /* logging never stops a transfer */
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
        } finally {
          this.cancelling.delete(batch.id)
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
      // Its run ended otherwise than by rclone going away: after [다시 시작], a loss counts from 1 again.
      this.lostRuns.delete(batch.id)
      batch.status = 'failed'
      batch.error = errorText(e)
      batch.failed = Math.max(0, batch.plannedFiles - batch.doneFiles - batch.skipped)
      batch.speed = 0
      batch.eta = null
      batch.finishedAt = Date.now()
      delete batch.checking
      notSending(batch)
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

  /** Sleep that ends early when the run of `batch` has to end. */
  private nap(ms: number, batch: TransferBatch): Promise<void> {
    return this.sleepUntil(ms, () => this.halted(batch))
  }

  /** Sleep that ends early once `over` holds: it looks whenever interrupt() is called. */
  private sleepUntil(ms: number, over: () => boolean): Promise<void> {
    if (over()) return Promise.resolve()
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        this.waits.delete(look)
        resolve()
      }
      const look = (): void => {
        if (over()) wake()
      }
      const timer = setTimeout(wake, ms)
      this.waits.add(look)
    })
  }

  /**
   * The work's result, or undefined as soon as the run of `batch` has to end. Work that can not be cancelled at
   * once (a pre-check: its content comparison stops only at its next look) is then abandoned: whatever it ends
   * with is ignored, including a failure because rclone went away while the app quits.
   */
  private unlessHalted<T>(batch: TransferBatch, work: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const look = (): void => {
        if (!this.halted(batch)) return
        this.waits.delete(look)
        resolve(undefined)
      }
      work.then(
        (value) => {
          this.waits.delete(look)
          resolve(value)
        },
        (e) => {
          this.waits.delete(look)
          reject(e)
        }
      )
      this.waits.add(look)
      look()
    })
  }

  /**
   * The process number of the rclone that answers, asked again every rcloneWaitMs until one does. Undefined as soon as
   * `over` holds, which ends the wait at once (interrupt() makes it look): at the start of a run when the run has to
   * end, after a run's error only when the app quits.
   */
  private async answeringPid(over: () => boolean): Promise<number | undefined> {
    while (!over()) {
      const pid = await this.rc<{ pid: number }>('core/pid').then(
        (r) => r.pid,
        () => undefined
      )
      if (over()) break
      if (pid !== undefined) return pid
      await this.sleepUntil(this.deps.rcloneWaitMs ?? RCLONE_WAIT_MS, over)
    }
    return undefined
  }

  /** Keeps a pre-check that its run left behind until it has settled (stop() waits for it a little). */
  private abandon(check: Promise<unknown>): void {
    const settled: Promise<void> = check
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => this.abandonedChecks.delete(settled))
    this.abandonedChecks.add(settled)
  }

  /**
   * One run of a batch: the pre-check, then sending what it found new. Returns at once when stopping. A run
   * that has to end early (halted()) ends at its next look: the batch is then cancelled, or waits again.
   */
  private async run(batch: TransferBatch): Promise<void> {
    batch.status = 'scanning'
    batch.startedAt ??= Date.now()
    delete batch.error
    this.changed()
    // The run's rclone process. Nothing starts before it is known: only a different process answering after an error
    // shows that rclone went away, rather than that the run's job may still be running. Nothing has been sent yet, so
    // the wait ends as soon as the run has to end (halted()).
    const pid = await this.answeringPid(() => this.halted(batch))
    // The app quits: the batch keeps its status, as on any stop.
    if (this.stopping) return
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
    /**
     * The pre-check is no longer wanted: the run has to end, or has left it behind. halted() alone can be over before
     * the content check looks again: a cancelled batch leaves `cancelling` as soon as its run has ended.
     */
    const unwanted = (): boolean => abandoned || this.halted(batch)
    /** Conflicts the run ends up asking about. */
    let ask: string[] = []
    try {
      // A run that has to end before its pre-check starts is cut without one.
      const check =
        pid === undefined || this.halted(batch)
          ? undefined
          : this.preCheck(
              batch,
              (done, total) => {
                if (unwanted()) return
                batch.checking = { done, total }
                this.progressed()
              },
              unwanted
            )
      const scan = check && (await this.unlessHalted(batch, check))
      if (!scan || this.halted(batch)) {
        abandoned = true
        run.cut = true
        if (check && !scan) this.abandon(check)
      } else {
        delete batch.checking
        this.plan(batch, scan)
        if (scan.conflicts.length && !batch.policy) {
          // Nothing of the batch is sent until the user answers (answer()).
          ask = scan.conflicts
        } else {
          const routed = await this.route(batch, scan)
          await this.send(batch, scan, run, routed)
          // Everything else has been sent; what the answer does not cover is asked about now.
          ask = routed.ask.map((f) => f.rel)
        }
      }
    } catch (e) {
      run.error = errorText(e)
      run.blocker ??= blockerOf(batch.direction, run.error)
    } finally {
      for (const file of run.listFiles) {
        try {
          rmSync(file, { force: true })
        } catch {
          /* still held open (antivirus, the indexer): it does no harm, and the next start() removes it */
        }
      }
    }
    if (this.cancelling.has(batch.id)) return this.cancelled(batch, run)
    if (this.stopping) return
    // Whichever step failed: if a different rclone process answers now than at the start, rclone went away during the
    // run. No answer is not enough to tell, since the same rclone may still be running the run's job: until one
    // answers, the run is not over and its lane waits with it.
    if (run.error && !run.cut && !run.lost) {
      // Meanwhile the batch shows no speed, time left or files of a transfer that may no longer be moving.
      batch.speed = 0
      batch.eta = null
      notSending(batch)
      this.progressed()
      const now = await this.answeringPid(() => this.stopping)
      // [취소] pressed during the wait stands, also when the app quits before rclone answers (rclone goes with it).
      if (this.cancelling.has(batch.id)) return this.cancelled(batch, run)
      // The app quits: the batch keeps its status, as on any stop.
      if (now === undefined) return
      if (now !== pid) run.lost = true
    }
    if (run.lost) {
      const lost = (this.lostRuns.get(batch.id) ?? 0) + 1
      if (lost < MAX_LOST_RUNS) {
        this.lostRuns.set(batch.id, lost)
        this.log(`전송 묶음 ‘${batch.name}’: rclone 이 다시 시작되어 이어서 보냅니다 (${lost}번째)`)
        // The next run sends what this one did not.
        return this.requeue(batch)
      }
      // rclone keeps going away during this batch: it fails rather than running again without end.
      this.lostRuns.delete(batch.id)
      run.error = LOST_TOO_OFTEN
      run.blocker = undefined
      return this.finish(batch, run)
    }
    this.lostRuns.delete(batch.id)
    // The next run sends what this one did not.
    if (run.cut) return this.requeue(batch)
    if (run.blocker === 'login' || run.blocker === 'quota') {
      this.block(run.blocker)
      return this.requeue(batch)
    }
    if (run.blocker === 'full') run.error = FULL_MESSAGE
    if (!ask.length) return this.finish(batch, run)
    batch.conflicts = ask
    delete batch.policy
    // As finish() does: a run that sent the rest leaves its counts in the group.
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    this.settle(batch, 'asking')
  }

  /**
   * The pre-check, with the batch's own vault folder strings when there are any (a failure to get them fails nothing).
   * Its content comparison stops once `shouldStop` holds.
   */
  private async preCheck(
    batch: TransferBatch,
    onChecking: (done: number, total: number) => void,
    shouldStop: () => boolean
  ): Promise<ScanResult> {
    const folderFs = this.deps.folderFs ? await this.deps.folderFs().catch(() => undefined) : undefined
    return scanBatch(this.rc, this.deps.vaultRemote, batch, this.deps.check, onChecking, folderFs, shouldStop)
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

  /**
   * What this run does with each file. New files go to their receiving path and overwrite nothing. Conflicts
   * go as the user chose, and for 'skip' and 'keepBoth' the same choice holds for a conflict the pre-check
   * finds only now. 'replace' overwrites only the files of the list that was answered: any other conflict is
   * left as it is and asked about once the rest is sent. 'skip' counts each file it skips once, however often
   * the batch runs. 'keepBoth' sends each conflict under a free name, recorded before anything is sent.
   * `unsent`: files that had to be sent and will not be; `ask`: conflicts to ask about (again).
   */
  private async route(batch: TransferBatch, scan: ScanResult): Promise<Routed> {
    const byRel = new Map<string, { g: ScanGroup; f: ScanFile }>()
    for (const g of scan.groups) for (const f of g.files) byRel.set(f.rel, { g, f })
    // The files 'skip' has skipped stay skipped, even one that is no longer a conflict.
    const skipped = new Set(batch.policy === 'skip' ? batch.conflicts : [])
    const sends: Send[] = []
    for (const rel of scan.newFiles) {
      const { g, f } = byRel.get(rel)!
      if (!skipped.has(rel)) sends.push({ g, f, to: f.dstRel, overwrite: false })
    }
    const unsent: ScanFile[] = []
    const ask: ScanFile[] = []
    const conflicts = scan.conflicts.map((rel) => byRel.get(rel)!)
    switch (batch.policy) {
      case 'skip':
        for (const { f } of conflicts) {
          if (skipped.has(f.rel)) continue
          ;(batch.conflicts ??= []).push(f.rel)
          batch.skipped++
          batch.plannedBytes = Math.max(0, batch.plannedBytes - f.size)
        }
        break
      case 'replace': {
        const answered = new Set(batch.conflicts)
        for (const { g, f } of conflicts) {
          if (answered.has(f.rel)) sends.push({ g, f, to: f.dstRel, overwrite: true })
          else ask.push(f)
        }
        break
      }
      case 'keepBoth':
        await this.keepBoth(batch, scan, conflicts, sends, unsent)
        break
      default:
        // No answer this queue knows (a state file from elsewhere): nothing is decided for the conflicts.
        for (const { f } of conflicts) ask.push(f)
    }
    return { sends, unsent, ask }
  }

  /**
   * 'keepBoth': each conflicting file goes beside the file it conflicts with, under the first free name
   * "name (n).ext", n = 2, 3 ... Free means that by the pairing rule nothing on the receiving side, no file of
   * this batch and no name the batch chose before has it. A later run uses the recorded names as they are.
   * A file whose recorded name holds a file of its size was sent by an earlier run; one whose recorded name
   * holds anything else is unsent (no third name is made up for it).
   */
  private async keepBoth(
    batch: TransferBatch,
    scan: ScanResult,
    conflicts: { g: ScanGroup; f: ScanFile }[],
    sends: Send[],
    unsent: ScanFile[]
  ): Promise<void> {
    const exactly = new Set(scan.existing)
    const existing = new NameSet(scan.existing)
    const taken = new NameSet(scan.existing)
    for (const g of scan.groups) for (const f of g.files) taken.add(f.dstRel ?? f.rel)
    // Names recorded by this batch and by every other batch sending into the same folder, sent or not yet:
    // two batches with one name would each count the other's file as their own.
    for (const other of this.state.batches) {
      if (other !== batch && (other.direction !== batch.direction || !sameTarget(other.target, batch.target))) continue
      for (const name of Object.values(other.keepBothNames ?? {})) taken.add(name)
    }
    for (const { g, f } of conflicts) {
      const at = f.dstRel ?? f.rel
      // The pre-check listed every folder in which it found a file. Another folder (one where only a file of
      // this batch goes) is asked.
      const listed = existing.has(at)
      const recorded = batch.keepBothNames ?? {}
      let name = Object.hasOwn(recorded, f.rel) ? recorded[f.rel] : undefined
      if (name === undefined) {
        name = await freeName(at, taken, async (n) => !listed && !!(await this.stat(g.dstFs, n)))
        taken.add(name)
        // A computed key: a file named "__proto__" is recorded like any other.
        batch.keepBothNames = { ...batch.keepBothNames, [f.rel]: name }
      } else if (!listed || exactly.has(name)) {
        // stat reads the vault's plain size, not the encrypted one.
        const item = await this.stat(g.dstFs, name)
        if (item) {
          if (item.IsDir || item.Size !== f.size) unsent.push(f)
          continue
        }
      } else if (existing.has(name)) {
        // Another spelling of the name is there: not what this batch wrote.
        unsent.push(f)
        continue
      }
      sends.push({ g, f, to: name, overwrite: false })
    }
  }

  /** The receiving side's item at `remote`, or null. */
  private async stat(fs: string, remote: string): Promise<{ Size: number; IsDir: boolean } | null> {
    const r = await this.rc<{ item?: { Size: number; IsDir: boolean } | null }>('operations/stat', {
      fs,
      remote,
      opt: { noMimeType: true }
    })
    return r.item ?? null
  }

  private async send(batch: TransferBatch, scan: ScanResult, run: Run, { sends, unsent, ask }: Routed): Promise<void> {
    let bytes = 0
    let counted = 0
    for (const { f } of sends) {
      bytes += f.size
      counted += batch.direction === 'up' ? encryptedSize(f.size) : f.size
    }
    const held = [...unsent, ...ask]
    const heldBytes = held.reduce((n, f) => n + f.size, 0)
    run.sendBytes = bytes
    run.countedBytes = counted
    // What is neither skipped, missing, still to send nor held back was sent by an earlier run: it is
    // identical now, or, for 'keepBoth', on the receiving side under its recorded name.
    run.baseFiles = Math.max(0, batch.plannedFiles - batch.skipped - scan.missing.length - sends.length - held.length)
    run.baseBytes = Math.max(0, batch.plannedBytes - bytes - heldBytes)
    batch.doneFiles = run.baseFiles
    batch.doneBytes = run.baseBytes
    for (const name of scan.missing) this.failedName(run, name)
    for (const f of unsent) this.failedName(run, f.rel)
    if (scan.missing.length) run.error = missingError(scan.missing)
    if (!sends.length && !scan.groups.some((g) => g.emptyDirs.length)) return

    batch.status = 'running'
    // Saved before anything is sent, with the names 'keepBoth' chose.
    this.changed()
    const protectedRemotes = await this.deps.protectedRemotes()
    // A run stopped earlier on this daemon left its counts and failures in the group.
    await this.rc('core/stats-delete', { group: run.group })
    // New files first, and they never overwrite: a file that turned up on the receiving side since the
    // pre-check (which can be hours old by the time the copy reaches it) is left alone and counts as not
    // sent. Then the files the user chose to replace.
    for (const overwrite of [false, true]) {
      for (const g of scan.groups) {
        const mine = sends.filter((s) => s.g === g && s.overwrite === overwrite)
        // A list copy writes every file under its sending-side name.
        const listed = mine.filter((s) => s.to === undefined)
        if (listed.length) {
          // Named as OWN_TEMP_FILE expects, so start() can remove it after a crash.
          const list = path.join(this.deps.tmpDir, `${run.group}-${run.listFiles.length}.txt`)
          mkdirSync(this.deps.tmpDir, { recursive: true })
          run.listFiles.push(list)
          writeFileSync(list, listed.map((s) => s.f.rel).join('\n'), 'utf8')
          const cmd = buildCopy({
            srcFs: g.srcFs,
            dstFs: g.dstFs,
            filesFromRaw: list,
            group: run.group,
            ignoreExisting: !overwrite,
            protectedRemotes
          })
          if ((await this.follow(batch, run, cmd, overwrite)) === 'stopped') return
        }
        for (const { f, to } of mine) {
          if (to === undefined) continue
          const cmd = buildCopyFile({
            srcFs: g.srcFs,
            srcRemote: f.rel,
            dstFs: g.dstFs,
            dstRemote: to,
            group: run.group,
            ignoreExisting: !overwrite,
            protectedRemotes
          })
          const before = run.transfers
          const result = await this.follow(batch, run, cmd, overwrite)
          if (result === 'stopped') return
          // A file that can not be read fails, and one that is already there (or unchanged) is skipped, both
          // without an entry in core/transferred.
          if (result === 'failed' || run.transfers === before) this.failedName(run, f.rel)
        }
      }
    }
    for (const g of scan.groups) {
      for (const dir of g.emptyDirs) {
        if (this.halted(batch)) {
          run.cut = true
          return
        }
        const cmd = buildMkdir({ fs: g.dstFs, remote: dir, protectedRemotes })
        await this.rc(cmd.path, cmd.params)
      }
    }
  }

  /**
   * Starts one job and follows it until it ends, as the migration's copyJob does: a few failed status reads
   * are tolerated, the batch's numbers come from the group's stats, and a job that succeeded with new errors
   * in its stats has failed. Whatever ends the following early, the job is stopped first: it never runs on
   * unwatched. 'stopped': the run sends nothing more (it has to end, met an error that blocks, or rclone lost
   * the job; see run).
   */
  private async follow(
    batch: TransferBatch,
    run: Run,
    cmd: RcCommand,
    overwriting = false
  ): Promise<'ok' | 'failed' | 'stopped'> {
    if (this.halted(batch)) {
      run.cut = true
      return 'stopped'
    }
    const job = await this.rc<Job>(cmd.path, cmd.params)
    let result: 'ok' | 'failed' | 'stopped' | 'halted'
    try {
      result = await this.watch(batch, run, job, overwriting)
    } catch (e) {
      // Its status can not be read any more. The batch runs again if rclone shows it no longer has the job; otherwise
      // the run ends with the error, and run() tells by the rclone that answers whether rclone went away.
      if ((await this.stopJob(job)) === 'gone') {
        run.lost = true
        return 'stopped'
      }
      throw e
    }
    if (result !== 'halted') return result
    const end = await this.stopJob(job)
    // A job that may still be sending: the run ends with an error rather than waiting to run again beside it. Its batch
    // fails, unless a different rclone process answers by then (run).
    if (end === 'unknown' && !this.stopping) throw new Error(STOP_UNCONFIRMED)
    // A cancelled batch keeps the numbers of what it sent: they are read once more now the job has stopped.
    if (end === 'ended' && !this.stopping) {
      const stats = await this.rc<RcStats>('core/stats', { group: run.group }).catch(() => undefined)
      if (stats) this.progress(batch, run, stats)
    }
    run.cut = true
    return 'stopped'
  }

  /** 'halted': the run has to end (halted()); follow() stops the job. */
  private async watch(
    batch: TransferBatch,
    run: Run,
    job: Job,
    overwriting: boolean
  ): Promise<'ok' | 'failed' | 'stopped' | 'halted'> {
    const pollMs = this.deps.pollMs ?? 1000
    const errorsBefore = run.errors
    let failures = 0
    for (;;) {
      if (this.halted(batch)) return 'halted'
      // The stats decide what was sent, so a round whose stats can not be read is read again: after the job
      // has ended, a missed read would show files that did arrive as not sent.
      let st: JobStatus | 'gone'
      let stats: RcStats
      try {
        st = await this.jobStatus(job)
        if (st === 'gone') {
          // rclone went away and came back without the job. Its number may be another job's now: that is neither
          // read nor stopped. The batch runs again, and its next run sends what did not arrive.
          run.lost = true
          return 'stopped'
        }
        stats = await this.rc<RcStats>('core/stats', { group: run.group })
        failures = 0
      } catch (e) {
        if (++failures < MAX_POLL_FAILURES) {
          await this.nap(pollMs, batch)
          continue
        }
        throw e
      }
      this.progress(batch, run, stats)
      // rclone keeps only the latest finished transfers of a group: read them on every round. A new file that
      // rclone only checked was already there and was skipped. A copy that overwrites checks each file before
      // it replaces it, so there only errors count (its checks of the new files were read when those ran).
      const done = await this.rc<{ transferred?: { name: string; error?: string; checked?: boolean }[] }>(
        'core/transferred',
        { group: run.group }
      ).catch(() => undefined)
      for (const t of done?.transferred ?? []) if (t.error || (t.checked && !overwriting)) this.failedName(run, t.name)
      if (st.finished) {
        const error = !st.success
          ? st.error || stats.lastError
          : run.errors > errorsBefore
            ? (stats.lastError ?? `오류 ${run.errors - errorsBefore}개`)
            : undefined
        if (!error) return 'ok'
        run.error = String(error)
        // Every further job would meet an error that blocks too.
        run.blocker = blockerOf(batch.direction, st.error, stats.lastError)
        return run.blocker ? 'stopped' : 'failed'
      }
      await this.nap(pollMs, batch)
    }
  }

  /**
   * The job's status, or 'gone' when the rclone that answers does not have it: it says there is no such job, or
   * the job under that number belongs to another rclone process. A read that simply fails throws: rclone may
   * still be running the job.
   */
  private async jobStatus(job: Job): Promise<JobStatus | 'gone'> {
    let st: JobStatus
    try {
      st = await this.rc<JobStatus>('job/status', { jobid: job.jobid })
    } catch (e) {
      if (e instanceof RcError && /job not found/i.test(e.message)) return 'gone'
      throw e
    }
    return job.executeId !== undefined && st.executeId !== job.executeId ? 'gone' : st
  }

  /**
   * Stops the job and waits until it has ended. job/stop is sent only once a status read shows the job is this
   * rclone process's. 'ended': it has finished. 'gone': the rclone that answers does not have it. 'unknown':
   * its end could not be confirmed (no answer, or it kept running), so it may still be sending.
   */
  private async stopJob(job: Job): Promise<'ended' | 'gone' | 'unknown'> {
    const deadline = Date.now() + STOP_WAIT_MS
    let stopSent = false
    for (;;) {
      const st = await this.jobStatus(job).catch(() => undefined)
      if (st === 'gone') return 'gone'
      if (st?.finished) return 'ended'
      if (st && !stopSent) {
        stopSent = await this.rc('job/stop', { jobid: job.jobid }).then(
          () => true,
          () => false
        )
      }
      if (Date.now() >= deadline) return 'unknown'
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
    // rclone names a file by its path below the group's sending folder ('folder/file.bin'); the file's own
    // name is shown.
    const moving = transferringOf(stats)
    batch.current = moving
      .slice(0, MAX_CURRENT)
      .map((t) => ({ name: path.posix.basename(t.name), percent: Math.floor(t.percentage) }))
    if (moving.length > MAX_CURRENT) batch.currentMore = moving.length - MAX_CURRENT
    else delete batch.currentMore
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

  /** The user cancelled the running batch: it ends here, and what it sent stays sent and counted. */
  private async cancelled(batch: TransferBatch, run: Run): Promise<void> {
    this.lostRuns.delete(batch.id)
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    batch.finishedAt = Date.now()
    this.settle(batch, 'cancelled')
  }

  /** The run ended before the batch did: it waits again, and its next run sends what is still missing. */
  private requeue(batch: TransferBatch): void {
    batch.status = 'waiting'
    batch.speed = 0
    batch.eta = null
    delete batch.checking
    notSending(batch)
    this.changed()
  }

  /**
   * The batch reaches a status the user is told about. They are told even when the state can not be saved or
   * a listener fails (the failure then goes on to the lane, which saves again: runFailed).
   */
  private settle(batch: TransferBatch, status: 'done' | 'failed' | 'asking' | 'cancelled'): void {
    batch.status = status
    batch.speed = 0
    batch.eta = null
    delete batch.checking
    notSending(batch)
    try {
      this.changed()
    } finally {
      this.deps.notify?.(batch)
    }
  }
}
