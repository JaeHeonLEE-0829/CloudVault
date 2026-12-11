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
// itself; the MAX_LOST_RUNS-th such run in a row fails it. A run that ends with a network error while Google Drive
// can not be reached does not fail its batch: the batch waits again and no batch starts until Google Drive answers
// (offline.ts). A state file that is there but can not be read is never written over: the queue then shows an empty
// list, refuses every change and reads the file again now and then ('unreadable').
// What a batch carries from run to run in memory only (timing.ts): the verdicts of its content comparisons, which its
// next pre-check uses for the pairs that did not change, and its times, written to app.log in one line when it ends.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { rmSync } from 'node:fs'
import path from 'node:path'
import type { RcCaller } from '../rclone/client'
import { rcloneIdentity } from '../rclone/job'
import { FULL_MESSAGE, LaneBlocks, blockerOf } from './blocks'
import { applyBwLimit, effectiveLimits } from './bwlimit'
import { failedCount, notSending, plan, type Run, type RunPace } from './counting'
import { formBatches } from './batches'
import { fromLocalName } from '../vault/rcloneNames'
import { landedPath } from '../../shared/landed'
import type { VerdictStore } from './compared'
import { learned, newCheckEta, nextCheckTimeLeft, type CheckEtaState } from './estimator'
import { loadPace, paceSecondsPerFile, priorsOf, savePace, withLearned, type Pace } from './paceStore'
import { shownError } from './errorText'
import { OfflineRest, type Reach } from './offline'
import { route, statItem, type Routed } from './route'
import { scanBatch, type ContentChecker, type DateOnlyQuestion, type ScanResult } from './scan'
import { sendRouted } from './send'
import { clearOwnTempFiles } from './tempfiles'
import { batchEndLine, clearMarks, newTiming, noteProgress, type BatchTiming } from './timing'
import { Waits } from './waits'
import {
  clearFinished,
  emptyTransferState,
  loadTransferState,
  moveToFront,
  nextWaiting,
  resetInterrupted,
  saveTransferState
} from './state'
import type { ConflictPolicy, TransferBatch, TransferDirection, TransferState } from '../../shared/types'
import type { PerfLevel } from '../../shared/uiPrefs'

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
   * Called when a run's check is over and it goes on to send (not when it asks first): how long that check took and
   * how many files are sent now (0: everything was already there). What it throws is ignored.
   */
  checked?: (b: TransferBatch, info: { checkMs: number; toSend: number }) => void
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
  /**
   * Whether Google Drive can be reached, asked once when a run ended with a network error and then by the rest's clock
   * (offline.ts; an answer later than 15 s counts as 'no'). Without it a network error is the batch's own failure, as
   * any other error.
   */
  reachable?: () => Promise<Reach>
  /** v13.2 T4: a file of an upload batch arrived on the vault (its PC path and vault path). Never awaited, never throws into the queue. */
  uploaded?: (f: { local: string; vault: string; size: number }) => void
  /** How long the queue rests before it asks again (default 1 minute), and from the 6th rest in a row (default 5 minutes). */
  offlineWaitMs?: number
  offlineLongWaitMs?: number
  /** How often a state file that could not be read is read again (default 30 seconds). */
  rereadMs?: number
  /**
   * The state file was read after all: the queue is as after any start. The saved speed limit, which was not applied
   * while the file could not be read, is to be applied now.
   */
  onReadable?: () => void
  /** The performance level (v13 B3), read whenever a run plans its jobs. Without it: 보통 (v12's numbers). */
  perf?: () => PerfLevel
  /**
   * What a pre-check does with files that have the name and size of their counterpart and another date, once it knows
   * how many are left to compare (v13 B3; the app decides by its setting: perf.ts dateOnlyDecision). A batch that the
   * user has answered is not asked again. Without it every such file is compared, as before v13.
   */
  dateOnly?: (found: { pairs: number; bytes: number }) => 'compare' | 'same' | { ask: DateOnlyQuestion }
  /** The verdicts of content comparisons kept across batches and restarts (compared.ts). */
  compared?: VerdictStore
  /** Pairs a second a comparison of this many pairs is expected to make: where the time left of a check starts. */
  checkRate?: (pairs: number) => number
  /** pace.json: what earlier batches learned about the time per file and per byte (paceStore.ts). Without it the measured defaults, and nothing is kept. */
  pacePath?: string
  /**
   * v13.4 S5: asked right before a download run sends, with the bytes it is about to write to `batch.target`: the
   * sentence the batch fails with when they can not fit there (it would certainly fail half-way), else null. Never
   * asked for uploads (they write nothing on this PC). What it throws counts as null.
   */
  roomFor?: (batch: TransferBatch, bytes: number) => string | null
}

/** What every change of the queue is refused with while transfers.json could not be read. */
export const STATE_UNREADABLE = '전송 목록 파일을 읽지 못해 받을 수 없습니다. 앱을 다시 켜 주세요.'

/** Progress numbers are saved at most this often; status changes are saved at once. */
const PROGRESS_SAVE_MS = 5000
/** A step's count (files found, entries read) reaches the window at most this often; a change of step at once (P2). */
export const STAGE_EMIT_MS = 500
/** How often a state file that could not be read is read again. */
const REREAD_MS = 30_000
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
const DATE_ANSWERS: readonly string[] = ['compare', 'same']
/** rclone's 'M' of a speed limit. */
const LIMIT_UNIT = 1024 * 1024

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
  /** When a batch's step count was last shown (P2: thinned to STAGE_EMIT_MS). */
  private stageShown = new WeakMap<TransferBatch, number>()
  /**
   * How many runs in a row of each batch rclone's going away cut off. A run of the batch that ends any other way (done,
   * failed, asking, cancelled, cut) clears it. Kept in memory only.
   */
  private lostRuns = new Map<string, number>()
  /**
   * What each batch that has run since the app started carries from run to run, until it ends (timing.ts): the verdicts
   * of its content comparisons, so that the pre-check after an answer (or a pause) compares only what changed, and the
   * times for its line in app.log. Kept in memory only: after a restart every batch compares afresh.
   */
  private timings = new Map<string, BatchTiming>()
  /** pace.json as it was read (once, at the first run that sends) and as the batches since have taught it. */
  private pace?: Pace
  /** The lane blocks and the timer that lifts the daily-limit wait. */
  private blocks: LaneBlocks
  /** The rest while Google Drive can not be reached, and its clock. Kept in memory only. */
  private rest: OfflineRest
  /**
   * The state file is there but could not be read: `state` is an empty list that is never saved, and every change is
   * refused, until a later read works (reread()).
   */
  private unread = false
  private rereadTimer?: ReturnType<typeof setTimeout>
  /** When the state file was last written. */
  private savedAt = 0
  /**
   * v13.4: batches safe mode did not resume (holdWaiting). A lane passes them by until releaseHeld(), or until the
   * user acts on one (answer, retry, to the front). Kept in memory only: the next start does not know them.
   */
  private heldIds = new Set<string>()
  /** Every call asks for the current caller: the daemon can be started again. */
  private rc: RcCaller = (p, params) => this.deps.rc()(p, params)

  constructor(private deps: TransferDeps) {
    super()
    // One read here: the screens ask for the state before start(), which reads again with its tries.
    this.state = this.loaded({ tries: 1 })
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
    this.rest = new OfflineRest({
      // Without a way to ask, nothing ever rests (run() does not ask either).
      reachable: () => (deps.reachable ? deps.reachable() : Promise.resolve<Reach>('yes')),
      waitMs: deps.offlineWaitMs,
      longWaitMs: deps.offlineLongWaitMs,
      onChange: () => this.show(),
      onReachable: (r) => this.reachableAgain(r)
    })
  }

  /** Whether transfers.json is there but could not be read: nothing can be queued or changed until it reads. */
  get unreadable(): boolean {
    return this.unread
  }

  /**
   * `holdWaiting` (v13.4 safe mode): every batch that waits once the interrupted ones wait again is held back before
   * any lane looks (holdWaiting()).
   */
  start(o: { holdWaiting?: boolean } = {}): void {
    if (this.lanes.length) return
    this.stopping = false
    this.state = resetInterrupted(this.loaded())
    if (o.holdWaiting === true) for (const b of this.state.batches) if (b.status === 'waiting') this.heldIds.add(b.id)
    clearOwnTempFiles(this.deps.tmpDir)
    if (this.unread) {
      // Nothing is written: the file holds the real list. It is read again every rereadMs.
      this.log('전송 목록 파일을 읽지 못함: 전송을 받지 않고 다시 읽기를 기다립니다')
      this.show()
      this.armReread()
    } else {
      try {
        this.changed()
      } catch {
        /* antivirus or the indexer holding the file: the next status change saves it, and the lanes start anyway */
      }
    }
    this.blocks.arm()
    this.lanes = DIRECTIONS.map((dir) => this.lane(dir))
  }

  /** v13.4: how many batches safe mode holds back now (start({ holdWaiting: true })). Nothing of it is saved. */
  get heldCount(): number {
    return this.heldIds.size
  }

  /** The held batches run (the user started them by hand). */
  releaseHeld(): void {
    if (!this.heldIds.size) return
    this.heldIds.clear()
    this.wakeLanes()
    this.show()
  }

  /** The user acted on this batch by hand: it is no longer held. */
  private unhold(id: string): void {
    this.heldIds.delete(id)
  }

  /**
   * [지금 다시 확인] while the queue rests for a lost connection: Google Drive is asked at once. When it answers the
   * waiting batches run; when not, the rest goes on with a new time. Nothing while the queue does not rest.
   */
  retryOfflineNow(): void {
    void this.rest.retry()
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
    this.refuseUnread()
    const batch = this.state.batches.find((b) => b.id === id)
    // A batch that asks about dates is answered by answerDates(): its files have not been sorted yet.
    if (batch?.status !== 'asking' || batch.dateOnly || !POLICIES.includes(policy)) return
    this.unhold(id)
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
   * The user's answer to a batch's question about files that differ from their counterpart in the date only (v13 B3):
   * 'compare' compares their content, 'same' takes them for files that are already there and skips them (nothing is
   * overwritten or deleted either way). The answer is kept with the batch, which waits again, ahead of the other
   * waiting batches of its lane. A batch that does not ask that, or another value, changes nothing.
   */
  answerDates(id: string, choice: 'compare' | 'same'): void {
    this.refuseUnread()
    const batch = this.state.batches.find((b) => b.id === id)
    if (batch?.status !== 'asking' || !batch.dateOnly || !DATE_ANSWERS.includes(choice)) return
    this.unhold(id)
    batch.dateOnlyAnswer = choice
    delete batch.dateOnly
    batch.status = 'waiting'
    this.state = moveToFront(this.state, id)
    this.changed()
    this.wakeLanes()
  }

  /**
   * [취소]. A waiting batch leaves the list. A batch that asks ends as cancelled at once; one that runs ends as
   * cancelled once its job has stopped, with the numbers of what it sent. Until then it is marked `stopping`, which
   * the screens show at once (stopping a job can take seconds) and which is never saved. Nothing it sent is removed.
   */
  cancel(id: string): void {
    this.refuseUnread()
    const batch = this.state.batches.find((b) => b.id === id)
    if (!batch) return
    switch (batch.status) {
      case 'waiting':
        this.state.batches = this.state.batches.filter((b) => b !== batch)
        // It leaves the list without an end of its own: what an earlier run of it left in memory goes with it.
        this.timings.delete(id)
        this.unhold(id)
        this.changed()
        break
      case 'asking':
        batch.finishedAt = Date.now()
        this.settle(batch, 'cancelled')
        break
      case 'scanning':
      case 'running':
        batch.stopping = true
        this.cancelling.add(id)
        this.waits.interrupt()
        this.show()
    }
  }

  /**
   * [다시 시도] on a failed batch: it waits again. A 'skip' or 'keepBoth' answer (with keepBothNames) stays, as
   * neither overwrites anything. A 'replace' answer is forgotten: a file it named may have changed since (the
   * retry can come days later), so the next pre-check asks again about whatever still conflicts. Its failure
   * numbers start from zero; the next run counts what earlier runs sent as sent, and sends only the rest.
   */
  retry(id: string): void {
    this.refuseUnread()
    const batch = this.state.batches.find((b) => b.id === id)
    if (batch?.status !== 'failed') return
    this.unhold(id)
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
    this.refuseUnread()
    // [맨 앞으로] on a held batch is the user's hand: it runs next.
    if (this.heldIds.has(id)) {
      this.unhold(id)
      this.wakeLanes()
      this.show()
    }
    const state = moveToFront(this.state, id)
    if (state === this.state) return
    this.state = state
    this.changed()
  }

  /** [끝난 항목 지우기]: done, failed and cancelled batches leave the list. Their files stay where they are. */
  clearFinished(): void {
    this.refuseUnread()
    const state = clearFinished(this.state)
    if (state.batches.length === this.state.batches.length) return
    this.state = state
    this.changed()
  }

  /**
   * [일시정지]: both lanes stop. Running batches stop their jobs and wait again. A rest for a lost connection ends:
   * the pause is what holds the queue now, and after [계속] the batches simply try.
   */
  pause(): void {
    this.refuseUnread()
    if (this.state.paused) return
    this.state.paused = true
    this.rest.end()
    this.waits.interrupt()
    this.changed()
  }

  /** [계속]: lifts the pause and every lane block (sign-in, daily limit), and tries again at once. */
  resume(): void {
    this.refuseUnread()
    this.state.paused = false
    this.state.blocked = {}
    delete this.state.quotaRetryAt
    this.blocks.arm()
    this.wakeLanes()
    this.changed()
  }

  /** The Google sign-in works again: the lanes that waited for it go on. A pause or the daily limit stays. */
  loginRestored(): void {
    // Nothing waits for a sign-in in a list that could not be read (and nothing may be saved).
    if (this.unread) return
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
    this.refuseUnread()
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
    this.rest.end()
    clearTimeout(this.rereadTimer)
    this.rereadTimer = undefined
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
    this.refuseUnread()
    const batches = formBatches(direction, sources, target, nameOf, Date.now(), randomUUID)
    // v13.11: where an upload's top-level items land (the vault name of each local name), for the row's 앱에서 열기.
    if (direction === 'up') for (const b of batches) b.tops = b.sources.map((s) => landedPath(target, fromLocalName(path.basename(s))))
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

  /** Every change of the queue is refused while the state file could not be read: nothing is changed in memory alone. */
  private refuseUnread(): void {
    if (this.unread) throw new Error(STATE_UNREADABLE)
  }

  /**
   * Reads the state file. Sets `unread` and gives the state to go on with: the saved one, or, when the file is there
   * but can not be read, an empty list marked unreadable.
   */
  private loaded(o?: { tries?: number }): TransferState {
    const r = loadTransferState(this.deps.statePath, o)
    this.unread = 'unreadable' in r
    return 'state' in r ? r.state : { ...emptyTransferState(), unreadable: true }
  }

  private armReread(): void {
    clearTimeout(this.rereadTimer)
    this.rereadTimer = setTimeout(() => this.reread(), this.deps.rereadMs ?? REREAD_MS)
  }

  /**
   * The unreadable state file is read once more. When it reads, the queue goes on as after any start: the batches are
   * back, the waiting ones run, and the saved speed limit is applied (onReadable).
   */
  private reread(): void {
    this.rereadTimer = undefined
    if (this.stopping || !this.unread) return
    const state = this.loaded({ tries: 1 })
    if (this.unread) return this.armReread()
    this.state = resetInterrupted(state)
    this.log('전송 목록 파일을 다시 읽음: 전송을 이어 갑니다')
    try {
      this.changed()
    } catch {
      // The next status change saves it; the screens are told now all the same.
      this.show()
    }
    this.blocks.arm()
    this.wakeLanes()
    try {
      this.deps.onReadable?.()
    } catch {
      /* the limit is applied again whenever rclone starts */
    }
  }

  /** What is kept in memory only, written into the state the screens get (saveTransferState leaves it out). */
  private mirror(): void {
    const retryAt = this.rest.retryAt
    if (retryAt === undefined) delete this.state.offline
    else this.state.offline = { retryAt }
    if (this.unread) this.state.unreadable = true
    else delete this.state.unreadable
    // Ids that no longer name a waiting batch are not held any more.
    for (const id of [...this.heldIds]) if (!this.state.batches.some((b) => b.id === id && b.status === 'waiting')) this.heldIds.delete(id)
    if (this.heldIds.size) this.state.held = [...this.heldIds]
    else delete this.state.held
  }

  /** Shows the state without saving it: for what is never saved. Nothing may throw out of here. */
  private show(): void {
    this.mirror()
    try {
      this.emit('update', this.state)
    } catch {
      /* a listener's failure is not the queue's */
    }
  }

  /**
   * A question of the rest was answered otherwise than 'no' (the rest has ended): the waiting batches run. An answer
   * that says the sign-in has expired blocks the lanes for it, as the same error from a batch would.
   */
  private reachableAgain(r: Exclude<Reach, 'no'>): void {
    if (this.stopping) return
    this.log('인터넷 연결이 돌아옴: 전송을 이어 갑니다')
    if (r !== 'yes' && blockerOf('up', r.other) === 'login') {
      this.blocks.block('login')
      try {
        this.changed()
        return
      } catch {
        /* the next status change saves it; shown below */
      }
    }
    this.wakeLanes()
    this.show()
  }

  /**
   * Google Drive could not be reached after a run's network error: the queue rests, unless a pause or an expired
   * sign-in already holds it (those win, and the batches simply wait).
   */
  private beginRest(): void {
    const { blocked } = this.state
    if (this.state.paused || blocked.up === 'needs-login' || blocked.down === 'needs-login') return
    if (!this.rest.resting) this.log('인터넷 연결이 끊김: 전송을 쉽니다')
    this.rest.begin()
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
    this.mirror()
    // A state file that could not be read is never written over: only the screens are told.
    if (!this.unread) {
      try {
        saveTransferState(this.deps.statePath, this.state)
      } catch (e) {
        undoUnsaved?.()
        throw e
      }
      this.savedAt = Date.now()
    }
    this.emit('update', this.state)
  }

  /**
   * New progress numbers: shown at once, saved now and then. Neither a failed save (antivirus or the indexer
   * holding the file) nor a failing listener stops a transfer; the next save writes the same numbers.
   */
  private progressed(): void {
    this.mirror()
    try {
      if (!this.unread && Date.now() - this.savedAt >= PROGRESS_SAVE_MS) {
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

  /**
   * P2: the batch is in step `kind` of its pre-check, with `count` found so far (absent: nothing counted yet, the row
   * shows the seconds). A new step is shown at once; a new count at most every STAGE_EMIT_MS, and the one that
   * was held back is shown with the next.
   */
  private setStage(batch: TransferBatch, kind: 'target' | 'source', count?: number): void {
    const now = Date.now()
    const was = batch.stage
    if (was && was.kind === kind) {
      if (count === undefined || count === was.count) return
      was.count = count
      if (now - (this.stageShown.get(batch) ?? 0) < STAGE_EMIT_MS) return
    } else {
      batch.stage = { kind, since: now, ...(count !== undefined ? { count } : {}) }
    }
    this.stageShown.set(batch, now)
    this.progressed()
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
      // While the queue rests for a lost connection no batch starts, in either lane. One that already runs in the
      // other lane is not cut: if the connection is gone for it too, it comes here by its own error.
      const held = this.state.paused || !!this.state.blocked[dir] || this.rest.resting
      // v13.4: a batch safe mode held back is passed by (one queued since runs).
      const batch = held
        ? undefined
        : this.heldIds.size
          ? this.state.batches.find((b) => b.direction === dir && b.status === 'waiting' && !this.heldIds.has(b.id))
          : nextWaiting(this.state, dir)
      if (batch) {
        try {
          await this.run(batch)
        } catch (e) {
          this.runFailed(batch, e)
        } finally {
          this.cancelling.delete(batch.id)
          delete batch.stopping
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
      batch.error = shownError(errorText(e))
      batch.failed = failedCount(batch)
      batch.speed = 0
      batch.eta = null
      batch.finishedAt = Date.now()
      delete batch.checking
      delete batch.stage
      delete batch.stopping
      notSending(batch)
      this.ended(batch)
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
    batch.stage = { kind: 'prepare', since: Date.now() }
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
      heldBytes: 0,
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
    /** The pre-check stopped to ask about files that differ in the date only. */
    let askDates: DateOnlyQuestion | undefined
    /** The time left of the content comparison, made at its first progress. */
    let checkEta: CheckEtaState | undefined
    // What the batch carries from its earlier runs since the app started; this run adds its own.
    const timing = this.timings.get(batch.id) ?? newTiming()
    this.timings.set(batch.id, timing)
    try {
      // A run that has to end before its pre-check starts is cut without one.
      const checkStarted = performance.now()
      const check =
        identity === undefined || this.halted(batch)
          ? undefined
          : this.preCheck(
              batch,
              (done, total) => {
                if (unwanted()) return
                checkEta ??= newCheckEta(this.checkRate(total))
                batch.checking = { done, total, eta: nextCheckTimeLeft(checkEta, performance.now(), done, total) }
                this.progressed()
              },
              unwanted,
              timing,
              (kind, count) => {
                if (!unwanted()) this.setStage(batch, kind, count)
              }
            )
      const scan = check && (await this.waits.unlessHalted(check, () => this.halted(batch)))
      // This run's check alone (the batch's earlier runs are in timing.checkMs with it).
      const checkMs = performance.now() - checkStarted
      if (check) timing.checkMs += checkMs
      if (!scan || this.halted(batch)) {
        abandoned = true
        run.cut = true
        if (check && !scan) this.abandon(check)
      } else if (scan.dateOnlyAsk) {
        // Nothing is sorted, planned or sent until the user answers (answerDates()).
        delete batch.checking
        delete batch.stage
        askDates = scan.dateOnlyAsk
      } else {
        delete batch.checking
        delete batch.stage
        plan(batch, scan)
        if (scan.conflicts.length && !batch.policy) {
          // Nothing of the batch is sent until the user answers (answer()).
          ask = scan.conflicts
        } else {
          const routed = await route(batch, scan, {
            others: () => this.state.batches,
            stat: (fs, remote) => statItem(this.rc, fs, remote)
          })
          // The check is over and nothing is asked first: whoever listens may tell the user (a long check).
          try {
            this.deps.checked?.(batch, { checkMs, toSend: routed.sends.length })
          } catch {
            /* telling is not part of the transfer */
          }
          // v13.4 S5: a download that can not fit where it goes fails now, with the reason, not half-way.
          const short = this.roomShort(batch, routed)
          if (short !== null) throw new Error(short)
          const sendStarted = performance.now()
          // The marks of the time left are this run's: an earlier run of the batch was cut.
          clearMarks(timing)
          try {
            await this.send(batch, scan, run, routed, timing)
          } finally {
            timing.sendMs += performance.now() - sendStarted
            timing.transfers = Math.max(timing.transfers, run.maxTransfers ?? 0)
          }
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
      // P2: waiting for rclone is shown as such, whatever step the error came in; the step is put back once it answers.
      const stageWas = batch.stage
      batch.stage = { kind: 'prepare', since: Date.now() }
      this.progressed()
      const now = await this.answeringRclone(() => this.stopping)
      // [취소] pressed during the wait stands, also when the app quits before rclone answers (rclone goes with it).
      if (this.cancelling.has(batch.id)) return this.cancelled(batch, run)
      // The app quits: the batch keeps its status, as on any stop.
      if (now === undefined) return
      if (stageWas) batch.stage = stageWas
      else delete batch.stage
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
    if (run.blocker === 'offline') {
      // A network error, and the same rclone still answers: is it the connection, or this batch? Google Drive is asked
      // once. While the queue already rests it is not asked again: the rest's own clock does that.
      // A job that met the error has asked already (send.ts): its answer is used.
      const reach: Reach = run.reach ?? (this.rest.resting ? 'no' : this.deps.reachable ? await this.rest.ask() : 'yes')
      // [취소] pressed during the question stands; the app quitting leaves the batch as it was, as on any stop.
      if (this.cancelling.has(batch.id)) return this.cancelled(batch, run)
      if (this.stopping) return
      if (reach === 'no') {
        // Not the batch's failure: it waits again, and nothing starts until Google Drive answers. The batch is put back
        // first, so that no update shows a resting queue with this batch still running; the rest begins even when that
        // could not be saved.
        try {
          return this.requeue(batch)
        } finally {
          this.beginRest()
        }
      }
      // Google Drive answers: the error is the batch's own, and it fails with it below. Another failure of the question
      // (an expired sign-in) is handled by its own rule.
      const other = reach === 'yes' ? undefined : blockerOf(batch.direction, reach.other)
      run.blocker = other === 'offline' ? undefined : other
    }
    if (run.blocker === 'login' || run.blocker === 'quota') {
      this.blocks.block(run.blocker)
      // An expired sign-in holds both lanes by itself: a rest for the connection ends (its clock stops).
      if (run.blocker === 'login') this.rest.end()
      return this.requeue(batch)
    }
    if (run.blocker === 'full') run.error = FULL_MESSAGE
    if (askDates && !run.error) {
      batch.dateOnly = askDates
      return this.settle(batch, 'asking')
    }
    if (!ask.length) return this.finish(batch, run)
    batch.conflicts = ask
    delete batch.policy
    // As finish() does: a run that sent the rest leaves its counts in the group.
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    this.settle(batch, 'asking')
  }

  /**
   * The pre-check, with the batch's own vault folder strings when there are any (a failure to get them fails nothing).
   * Once `shouldStop` holds it starts no further group of picked items, and its content comparison stops.
   */
  private async preCheck(
    batch: TransferBatch,
    onChecking: (done: number, total: number) => void,
    shouldStop: () => boolean,
    timing: BatchTiming,
    onStage: (kind: 'target' | 'source', count?: number) => void
  ): Promise<ScanResult> {
    const folderFs = this.deps.folderFs ? await this.deps.folderFs().catch(() => undefined) : undefined
    // With the batch's verdicts: everything is listed and stat-ed again, and only a pair whose sizes or times differ
    // from those its verdict was made for is compared again (scan.ts).
    return scanBatch(this.rc, this.deps.vaultRemote, batch, this.deps.check, onChecking, folderFs, shouldStop, timing.verdicts, {
      stage: onStage,
      store: this.deps.compared,
      // The batch's own answer holds for all its runs; without one the app's setting decides (and may ask).
      dateOnly: (found) => batch.dateOnlyAnswer ?? this.dateOnlyOf(found)
    })
  }

  /** The app's decision about files that differ in the date only; a failure to decide compares, as before v13. */
  private dateOnlyOf(found: { pairs: number; bytes: number }): 'compare' | 'same' | { ask: DateOnlyQuestion } {
    try {
      return this.deps.dateOnly?.(found) ?? 'compare'
    } catch {
      return 'compare'
    }
  }

  /** Why a download run's files can not fit where they go (deps.roomFor), or null; uploads and failures to ask are null. */
  private roomShort(batch: TransferBatch, routed: Routed): string | null {
    if (batch.direction !== 'down' || !this.deps.roomFor) return null
    const bytes = routed.sends.reduce((n, s) => n + (Number.isFinite(s.f.size) && s.f.size > 0 ? s.f.size : 0), 0)
    if (bytes <= 0) return null
    try {
      return this.deps.roomFor(batch, bytes)
    } catch {
      return null
    }
  }

  private checkRate(pairs: number): number {
    try {
      const rate = this.deps.checkRate?.(pairs)
      return typeof rate === 'number' && rate > 0 ? rate : 8
    } catch {
      return 8
    }
  }

  private perf(): PerfLevel {
    try {
      return this.deps.perf?.() ?? 'normal'
    } catch {
      return 'normal'
    }
  }

  /** What a run's time left starts from: what earlier batches learned (pace.json), and the speed limit that is on. */
  private paceOf(direction: TransferDirection): RunPace {
    if (!this.pace && this.deps.pacePath) this.pace = loadPace(this.deps.pacePath)
    const pace = this.pace
    const limits = effectiveLimits(this.state)
    const mbps = direction === 'up' ? limits.uploadMBps : limits.downloadMBps
    const out: RunPace = { priors: priorsOf(pace, direction), secondsPerFile: (n) => paceSecondsPerFile(pace, direction, n) }
    if (typeof mbps === 'number' && mbps > 0) out.limit = mbps * LIMIT_UNIT
    return out
  }

  /** A batch was sent to its end: what its last run learned about the two costs is kept for the next batches. Never the batch's failure. */
  private keepLearned(batch: TransferBatch, run: Run): void {
    try {
      if (!this.deps.pacePath || !run.eta) return
      const before = this.pace ?? loadPace(this.deps.pacePath)
      const after = withLearned(before, batch.direction, learned(run.eta))
      this.pace = after
      if (after !== before) savePace(this.deps.pacePath, after)
    } catch {
      /* the next batch starts from what was kept before */
    }
  }

  private send(batch: TransferBatch, scan: ScanResult, run: Run, routed: Routed, timing: BatchTiming): Promise<void> {
    return sendRouted(batch, scan, run, routed, {
      perf: () => this.perf(),
      ...(this.deps.uploaded ? { uploaded: this.deps.uploaded } : {}),
      pace: () => this.paceOf(batch.direction),
      rc: this.rc,
      tmpDir: this.deps.tmpDir,
      pollMs: this.deps.pollMs ?? 1000,
      protectedRemotes: () => this.deps.protectedRemotes(),
      halted: () => this.halted(batch),
      stopping: () => this.stopping,
      nap: (ms) => this.nap(ms, batch),
      changed: () => this.changed(),
      progressed: () => {
        // For the batch's line in app.log: what was shown as left at 25, 50 and 75 percent (timing.ts).
        if (batch.status === 'running') noteProgress(timing, percentOf(batch), batch.eta, performance.now())
        this.progressed()
      },
      reach: () => (this.rest.resting ? Promise.resolve<Reach>('no') : this.deps.reachable ? this.rest.ask() : Promise.resolve<Reach>('yes'))
    })
  }

  /** Ends a run: whatever had to be sent and was not counts as failed. */
  private async finish(batch: TransferBatch, run: Run): Promise<void> {
    await this.rc('core/stats-delete', { group: run.group }).catch(() => undefined)
    batch.failed = failedCount(batch)
    batch.failedNames = [...run.failedNames]
    if (batch.failed && !run.error) run.error = `${batch.failed}개 파일을 보내지 못했습니다.`
    // rclone's text is kept without the long-path head and the app's own connection-string piece (errorText.ts).
    if (run.error) batch.error = shownError(run.error)
    batch.finishedAt = Date.now()
    if (!run.error) this.keepLearned(batch, run)
    // A batch that got through while the queue rests shows that Google Drive is reachable: the rest is over.
    if (!run.error && this.rest.end()) {
      this.log('인터넷 연결이 돌아옴: 전송을 이어 갑니다')
      this.wakeLanes()
    }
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
    delete batch.stage
    delete batch.stopping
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
    delete batch.stage
    delete batch.stopping
    notSending(batch)
    // Only a batch that asks about dates carries that question.
    if (status !== 'asking') delete batch.dateOnly
    // A batch that asks has not ended: it keeps what it carries for its next run.
    if (status !== 'asking') this.ended(batch)
    try {
      this.changed()
    } finally {
      this.deps.notify?.(batch)
    }
  }

  /**
   * The batch ended (done, failed or cancelled): one line in app.log says how long it took, without a name, and what
   * the batch carried in memory is dropped. A [다시 시도] later starts with nothing: it compares afresh.
   */
  private ended(batch: TransferBatch): void {
    const timing = this.timings.get(batch.id) ?? newTiming()
    this.timings.delete(batch.id)
    this.log(batchEndLine(batch, timing, performance.now()))
  }
}

/** How far a batch is, 0..100, as its row shows it: the sent share of its bytes, or of its files when it has no bytes. */
function percentOf(b: TransferBatch): number {
  const toSend = Math.max(0, b.plannedFiles - b.skipped)
  const share = b.plannedBytes > 0 ? b.doneBytes / b.plannedBytes : toSend > 0 ? b.doneFiles / toSend : 1
  return Math.min(100, Math.max(0, share * 100))
}
