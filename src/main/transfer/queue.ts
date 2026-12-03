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
import { rmSync } from 'node:fs'
import path from 'node:path'
import type { RcCaller } from '../rclone/client'
import { rcloneIdentity } from '../rclone/job'
import { FULL_MESSAGE, LaneBlocks, blockerOf } from './blocks'
import { applyBwLimit, effectiveLimits } from './bwlimit'
import { failedCount, notSending, plan, type Run } from './counting'
import { formBatches } from './batches'
import { route, statItem, type Routed } from './route'
import { scanBatch, type ContentChecker, type ScanResult } from './scan'
import { sendRouted } from './send'
import { clearOwnTempFiles } from './tempfiles'
import { Waits } from './waits'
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

/** Progress numbers are saved at most this often; status changes are saved at once. */
const PROGRESS_SAVE_MS = 5000
/** As the migration queue: the daily limit is tried again every hour until it has passed. */
const QUOTA_WAIT_MS = 60 * 60 * 1000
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

const DIRECTIONS: TransferDirection[] = ['up', 'down']
const POLICIES: readonly ConflictPolicy[] = ['replace', 'skip', 'keepBoth']

const errorText = (e: unknown): string => String((e as Error)?.message ?? e)

/** Last component of a '/'-separated vault path. */
function vaultName(p: string): string {
  const clean = p.replace(/^\/+|\/+$/g, '')
  return clean.slice(clean.lastIndexOf('/') + 1)
}

export class TransferQueue extends EventEmitter {
  state: TransferState
  private lanes: Promise<void>[] = []
  private stopping = false
  /** Lanes waiting for a batch. */
  private idle = new Set<() => void>()
  /** Waits that end early: pauses between status reads, pre-checks, the waits for rclone. */
  private waits = new Waits()
  /** Pre-checks that runs left behind, until they have settled: their content check may still be stopping its job. */
  private abandonedChecks = new Set<Promise<void>>()
  /** Running batches the user cancelled; their runs end at their next look. */
  private cancelling = new Set<string>()
  /**
   * How many runs in a row of each batch rclone's going away cut off. A run of the batch that ends any other way (done,
   * failed, asking, cancelled, cut) clears it. Kept in memory only.
   */
  private lostRuns = new Map<string, number>()
  /** The lane blocks and the timer that lifts the daily-limit wait. */
  private blocks: LaneBlocks
  /** When the state file was last written. */
  private savedAt = 0
  /** Every call asks for the current caller: the daemon can be started again. */
  private rc: RcCaller = (p, params) => this.deps.rc()(p, params)

  constructor(private deps: TransferDeps) {
    super()
    this.state = loadTransferState(deps.statePath)
    this.blocks = new LaneBlocks({
      state: () => this.state,
      quotaWaitMs: deps.quotaWaitMs ?? QUOTA_WAIT_MS,
      onLifted: () => {
        this.wakeLanes()
        try {
          this.changed()
        } catch {
          /* the next status change saves it */
        }
      },
      interrupt: () => this.waits.interrupt()
    })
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
    this.blocks.arm()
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
        this.waits.interrupt()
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
    this.waits.interrupt()
    this.changed()
  }

  /** [계속]: lifts the pause and every lane block (sign-in, daily limit), and tries again at once. */
  resume(): void {
    this.state.paused = false
    this.state.blocked = {}
    delete this.state.quotaRetryAt
    this.blocks.arm()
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
   * not a positive number (null for a blank field, or undefined) means no limit. The numbers are replaced only when the call names one of them (even as
   * undefined); `on: false` keeps them but applies none, and `{ on: true }` alone applies the kept ones again.
   */
  async setLimits(l: { uploadMBps?: number | null; downloadMBps?: number | null; on?: boolean }): Promise<void> {
    const limiting = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    if ('uploadMBps' in l || 'downloadMBps' in l) {
      const limits: TransferState['limits'] = {}
      if (limiting(l.uploadMBps)) limits.uploadMBps = l.uploadMBps
      if (limiting(l.downloadMBps)) limits.downloadMBps = l.downloadMBps
      this.state.limits = limits
    }
    if (typeof l.on === 'boolean') this.state.limitsOn = l.on
    this.changed()
    await applyBwLimit(this.rc, effectiveLimits(this.state))
  }

  /**
   * For closing the app: stops the running jobs and the lanes. A pre-check still running is abandoned; its content
   * check gets up to CHECKS_STOP_WAIT_MS to stop its job, so that job/stop reaches rclone before the app stops it (a
   * cryptcheck is rclone's child, and ends neither with rclone nor with the app). Batches keep their status, except one
   * that the user cancelled while its run waited for rclone; the next start() runs the interrupted ones again.
   */
  async stop(): Promise<void> {
    this.stopping = true
    this.blocks.clear()
    this.wakeLanes()
    this.waits.interrupt()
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
   * Batches are formed by formBatches (one per drop, paired names apart); this queues them. All or nothing: when the
   * state can not be saved, exactly these batches are taken out again before the error goes on, and no lane is woken,
   * so nothing of the call runs and trying again can not queue it twice.
   */
  private enqueue(direction: TransferDirection, sources: string[], target: string, nameOf: (p: string) => string): TransferBatch[] {
    const batches = formBatches(direction, sources, target, nameOf, Date.now(), randomUUID)
    this.state.batches.push(...batches)
    this.changed(() => {
      for (const b of batches) {
        const i = this.state.batches.indexOf(b)
        if (i >= 0) this.state.batches.splice(i, 1)
      }
    })
    this.wakeLanes()
    return batches
  }

  private wakeLanes(): void {
    for (const wake of [...this.idle]) wake()
  }

  /**
   * Whether the run of `batch` has to end now: the app closes, the user cancelled the batch or paused the queue,
   * or the batch's lane is blocked.
   */
  private halted(batch: TransferBatch): boolean {
    return this.stopping || this.state.paused || !!this.state.blocked[batch.direction] || this.cancelling.has(batch.id)
  }

  /**
   * A status change: saved at once and shown. A failure here ends the run; the lane survives it. `undoUnsaved` runs
   * when the save fails, before the error goes on (nothing has been shown of the change then).
   */
  private changed(undoUnsaved?: () => void): void {
    try {
      saveTransferState(this.deps.statePath, this.state)
    } catch (e) {
      undoUnsaved?.()
      throw e
    }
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
      batch.failed = failedCount(batch)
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
    return this.waits.sleepUntil(ms, () => this.halted(batch))
  }

  /**
   * The identity of the rclone that answers, asked again every rcloneWaitMs until one does. Undefined as soon as
   * `over` holds, which ends the wait at once (interrupt() makes it look): at the start of a run when the run has to
   * end, after a run's error only when the app quits.
   */
  private async answeringRclone(over: () => boolean): Promise<string | undefined> {
    while (!over()) {
      // A slow answer does not hold the wait back: when `over` wins, the late answer (or failure) is ignored.
      const asking = rcloneIdentity(this.rc).catch(() => undefined)
      const identity = await this.waits.unlessHalted(asking, over)
      if (over()) break
      if (identity !== undefined) return identity
      await this.waits.sleepUntil(this.deps.rcloneWaitMs ?? RCLONE_WAIT_MS, over)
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
    // The run's rclone identity. Nothing starts before it is known: only a different process answering after an error
    // shows that rclone went away, rather than that the run's job may still be running. Nothing has been sent yet, so
    // the wait ends as soon as the run has to end (halted()).
    const identity = await this.answeringRclone(() => this.halted(batch))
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
        identity === undefined || this.halted(batch)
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
      const scan = check && (await this.waits.unlessHalted(check, () => this.halted(batch)))
      if (!scan || this.halted(batch)) {
        abandoned = true
        run.cut = true
        if (check && !scan) this.abandon(check)
      } else {
        delete batch.checking
        plan(batch, scan)
        if (scan.conflicts.length && !batch.policy) {
          // Nothing of the batch is sent until the user answers (answer()).
          ask = scan.conflicts
        } else {
          const routed = await route(batch, scan, { others: () => this.state.batches, stat: (fs, remote) => statItem(this.rc, fs, remote) })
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
      const now = await this.answeringRclone(() => this.stopping)
      // [취소] pressed during the wait stands, also when the app quits before rclone answers (rclone goes with it).
      if (this.cancelling.has(batch.id)) return this.cancelled(batch, run)
      // The app quits: the batch keeps its status, as on any stop.
      if (now === undefined) return
      if (now !== identity) run.lost = true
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
      this.blocks.block(run.blocker)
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

  private send(batch: TransferBatch, scan: ScanResult, run: Run, routed: Routed): Promise<void> {
    return sendRouted(batch, scan, run, routed, {
      rc: this.rc,
      tmpDir: this.deps.tmpDir,
      pollMs: this.deps.pollMs ?? 1000,
      protectedRemotes: () => this.deps.protectedRemotes(),
      halted: () => this.halted(batch),
      stopping: () => this.stopping,
      nap: (ms) => this.nap(ms, batch),
      changed: () => this.changed(),
      progressed: () => this.progressed()
    })
  }

  /** Ends a run: whatever had to be sent and was not counts as failed. */
  private async finish(batch: TransferBatch, run: Run): Promise<void> {
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    batch.failed = failedCount(batch)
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
