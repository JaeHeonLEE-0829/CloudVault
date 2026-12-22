// Sequential migration queue: one item (folder) at a time, resumable across restarts.
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildCopy, joinFs } from '../rclone/commands'
import { sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { transferringOf } from '../rclone/stats'
import { meansOffline } from '../transfer/offline'
import { BIG_FILE_MIN, type FastProgress } from './fast'
import type { MigrationItem, MigrationState, TransferStats } from '../../shared/types'

export type QueueDeps = {
  rc: () => RcCaller
  statePath: string
  sourceRemote: string
  destRemote: string
  protectedRemotes: () => Promise<string[]> | string[]
  /** Files copied at the same time. Read at the start of every item, so it can be tuned mid-migration. */
  transfers?: () => number
  /**
   * Optional accelerator for the big files of each item (see migration/fast.ts). It runs side by side with
   * an ordinary copy of the small files; whatever it returns, a final ordinary copy of the whole item runs
   * afterwards and decides whether the item is done.
   */
  fast?: FastRunner
  /** Whether the accelerator will really run (fast mode on and usable). Asked at the start of every item; default yes. */
  fastEnabled?: () => boolean
  /** Files from this size on belong to the accelerator; the copy running next to it takes the smaller ones. */
  fastMinSize?: number
  /** Parallel transfers of the small-file copy that runs next to the accelerator. Read at the start of every item. */
  smallTransfers?: () => number
  /** Compare by size only in the ordinary copy (required once the fast path has stored files). */
  sizeOnly?: boolean
  pollMs?: number
  retryDelayMs?: number
  quotaWaitMs?: number
  maxAttempts?: number
}

export type FastRunner = (
  item: MigrationItem,
  ctl: { shouldStop: () => boolean; onProgress: (p: FastProgress) => void }
) => Promise<{
  stopped: boolean
  error?: string
  /** big files it left for the ordinary copy */ left?: number
}>

/** Daily upload cap on Google Drive or transfer quota on MEGA: wait, do not count as a failure. */
const QUOTA_RE = /userRateLimitExceeded|dailyLimitExceeded|upload limit|over ?quota|EOVERQUOTA|bandwidth limit/i
/** Destination is simply full: waiting will not help. */
const FULL_RE = /storageQuotaExceeded|quota has been exceeded.*storage/i

/** Google Drive's exact wording for the daily upload limit (case matters: the per-minute limit is capitalised). */
const DAILY_CAP_RE = /User rate limit exceeded\., userRateLimitExceeded/
/**
 * Google's per-minute request limit. It shares the reason code with the daily upload limit but passes after
 * a short back-off, so it must not send the queue into an hour-long wait. Matched only on Google's own
 * phrasing, never on bare words or numbers that could just as well come from a file name in the message.
 */
const TRANSIENT_RE =
  /Rate of requests for user exceed|User Rate Limit Exceeded|Rate Limit Exceeded, rateLimitExceeded|Quota exceeded for quota metric '[^']*' and limit '[^']*per minute|HTTP response code 429|Error 429:/

/** Consecutive failed status reads after which a copy is stopped instead of being followed any longer. */
const MAX_POLL_FAILURES = 5

/** The Google sign-in is gone (a test-mode app loses it every 7 days): only the user can fix it. */
const AUTH_RE =
  /invalid_grant|empty token found|token (has been )?expired or revoked|couldn't fetch token|cannot fetch token|unauthorized_client|invalid_client/i

export const AUTH_MESSAGE =
  'Google 로그인이 만료되었습니다. ‘연결 설정’에서 Google 다시 로그인을 한 뒤 ‘이어서 시작’을 누르세요. 지금까지 옮긴 파일은 그대로입니다.'

const FULL_MESSAGE = 'Google Drive 저장 공간이 부족합니다. 공간을 늘린 뒤 ‘실패 항목 다시 시도’를 누르세요.'

/** The network itself is gone (no name lookup, no route): no file or folder causes these, so an item is not to blame. */
const NO_NETWORK_RE = /no such host|getaddrinfow|network is unreachable|unreachable (network|host)|no route to host/i

export function classifyError(msg: string): 'quota' | 'full' | 'auth' | 'other' {
  // A token that could not be renewed because the network is down also reads "couldn't fetch token".
  if (AUTH_RE.test(msg) && !meansOffline(msg)) return 'auth'
  if (FULL_RE.test(msg)) return 'full'
  if (DAILY_CAP_RE.test(msg)) return 'quota'
  if (TRANSIENT_RE.test(msg)) return 'other'
  if (QUOTA_RE.test(msg)) return 'quota'
  return 'other'
}

/** A limit that passes within minutes (Google's per-minute request limit): try again, do not count it. */
export function isTransient(msg: string): boolean {
  return classifyError(msg) === 'other' && TRANSIENT_RE.test(msg)
}

type ItemResult = JobStatus & { stopped: boolean }
const STOPPED: ItemResult = {
  finished: true,
  success: false,
  error: 'stopped',
  stopped: true
}

/** Bytes of the files that went all the way: the part of a file under way is sent again when the copy is stopped. */
function wholeBytes(s: TransferStats): number {
  const partial = s.transferring.reduce((n, t) => n + (Math.max(0, t.size) * t.percentage) / 100, 0)
  return Math.max(0, Math.round(s.bytes - partial))
}

/** Progress of two transfers running side by side, shown as one. */
function combineStats(a?: TransferStats, b?: TransferStats): TransferStats | undefined {
  if (!a || !b) return a ?? b
  const bytes = a.bytes + b.bytes
  const totalBytes = a.totalBytes + b.totalBytes
  const speed = a.speed + b.speed
  return {
    bytes,
    totalBytes,
    speed,
    eta: speed > 0 ? Math.round(Math.max(0, totalBytes - bytes) / speed) : null,
    transfers: a.transfers + b.transfers,
    totalTransfers: a.totalTransfers + b.totalTransfers,
    errors: a.errors + b.errors,
    transferring: [...b.transferring, ...a.transferring]
  }
}

export function toStats(s: any): TransferStats {
  return {
    bytes: s?.bytes ?? 0,
    totalBytes: s?.totalBytes ?? 0,
    speed: s?.speed ?? 0,
    eta: s?.eta ?? null,
    transfers: s?.transfers ?? 0,
    totalTransfers: s?.totalTransfers ?? 0,
    errors: s?.errors ?? 0,
    transferring: transferringOf(s)
  }
}

export class MigrationQueue extends EventEmitter {
  state: MigrationState = { phase: 'idle', items: [] }
  private looping = false
  private pauseRequested = false
  private wake?: () => void

  constructor(private deps: QueueDeps) {
    super()
    this.load()
  }

  private load(): void {
    if (!existsSync(this.deps.statePath)) return
    try {
      const saved = JSON.parse(readFileSync(this.deps.statePath, 'utf8')) as MigrationState | null
      if (!Array.isArray(saved?.items)) return
      this.state = {
        ...saved,
        stats: undefined,
        fast: undefined,
        currentId: undefined
      }
      // The rclone daemon dies with the app, so nothing can still be running.
      for (const it of this.state.items) if (it.status === 'running') it.status = 'pending'
    } catch {
      /* corrupt state file: start clean, the copy itself is idempotent */
    }
  }

  /** True when the app was closed mid-migration and should continue on launch. */
  get shouldAutoResume(): boolean {
    return this.state.phase === 'running' || this.state.phase === 'waiting-quota'
  }

  private save(): void {
    mkdirSync(path.dirname(this.deps.statePath), { recursive: true })
    const tmp = this.deps.statePath + '.tmp'
    const { stats, fast, ...persisted } = this.state
    writeFileSync(tmp, JSON.stringify(persisted, null, 2))
    renameSync(tmp, this.deps.statePath)
  }

  private emitUpdate(persist = true): void {
    try {
      if (persist) this.save()
    } catch {
      /* antivirus or the indexer holding the file: the next change saves it, and the loop must not die of it */
    }
    this.emit('update', this.state)
  }

  /** Replaces the selection. Items already finished keep their status. */
  setItems(items: { src: string; rootFilesOnly?: boolean }[]): MigrationState {
    if (this.looping) throw new Error('이전이 진행 중일 때는 목록을 바꿀 수 없습니다. 먼저 일시정지하세요.')
    const old = new Map(this.state.items.map((i) => [i.id, i]))
    this.state.items = items.map((i) => {
      const rootFilesOnly = !!i.rootFilesOnly
      const id = `${rootFilesOnly ? 'files' : 'tree'}:${i.src}`
      const prev = old.get(id)
      if (prev && prev.status === 'done') return prev
      return {
        id,
        src: i.src,
        rootFilesOnly,
        status: 'pending',
        attempts: 0,
        ...(prev?.bytes !== undefined ? { bytes: prev.bytes } : {}),
        ...(prev?.movedBefore !== undefined ? { movedBefore: prev.movedBefore } : {})
      } satisfies MigrationItem
    })
    this.state.phase = 'idle'
    this.emitUpdate()
    return this.state
  }

  retryFailed(): MigrationState {
    for (const it of this.state.items) {
      if (it.status === 'error') {
        it.status = 'pending'
        it.attempts = 0
        it.lastError = undefined
      }
    }
    if (this.state.phase === 'finished') this.state.phase = 'idle'
    this.emitUpdate()
    return this.state
  }

  /**
   * Queues finished items again so files added to the source after their run are picked up.
   * The copy skips everything already in the vault, so this only transfers what is missing.
   */
  recheck(): MigrationState {
    if (this.looping) throw new Error('이전이 진행 중일 때는 다시 확인할 수 없습니다. 먼저 일시정지하세요.')
    for (const it of this.state.items) {
      if (it.status === 'done') {
        it.status = 'pending'
        it.attempts = 0
        it.finishedAt = undefined
      }
    }
    this.state.phase = 'idle'
    this.emitUpdate()
    return this.state
  }

  start(): MigrationState {
    if (this.looping) {
      // Running, or sitting in a quota wait: skip the wait and try now.
      this.pauseRequested = false
      this.wake?.()
      return this.state
    }
    this.pauseRequested = false
    this.state.phase = 'running'
    this.state.resumeAt = undefined
    this.state.waitReason = undefined
    this.emitUpdate()
    this.looping = true
    void this.loop().finally(() => {
      this.looping = false
    })
    return this.state
  }

  async pause(): Promise<MigrationState> {
    if (!this.looping) {
      if (this.state.phase !== 'finished') this.state.phase = this.state.items.length ? 'paused' : 'idle'
      this.emitUpdate()
      return this.state
    }
    this.pauseRequested = true
    this.wake?.()
    while (this.looping) await sleep(20)
    return this.state
  }

  /** Sleep that pause() or start() can cut short. */
  private nap(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms)
      const self = this
      function done(): void {
        clearTimeout(t)
        self.wake = undefined
        resolve()
      }
      this.wake = done
    })
  }

  private async loop(): Promise<void> {
    const maxAttempts = this.deps.maxAttempts ?? 10
    for (;;) {
      if (this.pauseRequested) return this.finish('paused')
      const item = this.state.items.find((i) => i.status === 'pending')
      if (!item) return this.finish('finished')

      item.status = 'running'
      // Each run counts only what it moves itself; what the runs before it moved is kept apart, added once.
      item.movedBefore = (item.movedBefore ?? 0) + (item.bytes ?? 0)
      item.bytes = 0
      this.state.phase = 'running'
      this.state.currentId = item.id
      this.emitUpdate()

      let result: (JobStatus & { stopped: boolean }) | { error: string; success: false; stopped: false }
      try {
        result = await this.runItem(item)
      } catch (e: any) {
        result = {
          error: String(e?.message ?? e),
          success: false,
          stopped: false
        }
      }
      this.state.currentId = undefined
      this.state.stats = undefined
      this.state.fast = undefined

      if (result.stopped) {
        item.status = 'pending'
        return this.finish('paused')
      }
      if (result.success) {
        item.status = 'done'
        item.lastError = undefined
        item.finishedAt = Date.now()
        this.emitUpdate()
        continue
      }

      item.lastError = result.error
      const kind = classifyError(result.error)
      if (kind === 'auth') {
        // Retrying can not help and would only burn the attempt budget.
        item.status = 'pending'
        item.lastError = AUTH_MESSAGE
        return this.finish('paused')
      }
      if (kind === 'quota') {
        item.status = 'pending'
        this.state.phase = 'waiting-quota'
        this.state.waitReason = result.error
        this.state.resumeAt = Date.now() + (this.deps.quotaWaitMs ?? 60 * 60 * 1000)
        this.emitUpdate()
        await this.nap(this.state.resumeAt - Date.now())
        this.state.resumeAt = undefined
        this.state.waitReason = undefined
        continue
      }
      if (!NO_NETWORK_RE.test(result.error)) item.attempts += 1
      if (kind === 'full' || item.attempts >= maxAttempts) {
        item.status = 'error'
        if (kind === 'full') item.lastError = FULL_MESSAGE
        this.emitUpdate()
        if (kind === 'full') return this.finish('paused')
        continue
      }
      item.status = 'pending'
      this.emitUpdate()
      await this.nap(this.deps.retryDelayMs ?? 30000)
    }
  }

  private finish(phase: 'paused' | 'finished'): void {
    this.state.phase = phase
    this.state.currentId = undefined
    this.state.stats = undefined
    this.state.fast = undefined
    // The loop returns right after this; listeners reacting to the final state must already see it stopped.
    this.looping = false
    this.emitUpdate()
  }

  private async runItem(item: MigrationItem): Promise<ItemResult> {
    const twoLanes = !!this.deps.fast && (this.deps.fastEnabled?.() ?? true)
    let base = 0
    if (twoLanes) {
      const early = await this.runLanes(item)
      if (early) return early
      base = item.bytes ?? 0
    }
    if (this.pauseRequested) return STOPPED
    // The final word: an ordinary copy of the whole item. It moves whatever the lanes left behind
    // and only succeeds when nothing of the item is missing from the vault. It lists folder by folder
    // on purpose: listing in one go would count files sitting in a duplicate folder on Drive as present,
    // although nothing that opens folders by path (the vault screen, the mounted drive) can see them.
    return this.copyJob(
      item,
      { transfers: this.deps.transfers?.() },
      () => this.pauseRequested,
      (s) => {
        this.state.stats = s
        item.bytes = base + wholeBytes(s)
        this.emitUpdate(false)
      }
    )
  }

  /**
   * Big files through the accelerator and small ones through an ordinary copy, at the same time: Google
   * limits both the bytes per day and the new files per second, and one lane alone leaves the other limit
   * unused. Returns a result when the item has to end here (paused, or an error the queue must react to),
   * nothing when the final ordinary copy should run.
   */
  private async runLanes(item: MigrationItem): Promise<ItemResult | undefined> {
    const minSize = this.deps.fastMinSize ?? BIG_FILE_MIN
    let abort: string | undefined
    let laneFailure: string | undefined
    // A lane that can no longer be followed (e.g. rclone restarted) ends the whole attempt at once, so the
    // item is tried again with every lane on the current daemon instead of one lane running on for hours.
    const stop = (): boolean => this.pauseRequested || abort !== undefined || laneFailure !== undefined
    const mustReact = (error?: string): boolean => !!error && error !== 'stopped' && classifyError(error) !== 'other'
    let fastStats: TransferStats | undefined
    let smallStats: TransferStats | undefined
    let bigStats: TransferStats | undefined
    const publish = (): void => {
      this.state.stats = combineStats(combineStats(smallStats, fastStats), bigStats)
      if (this.state.stats) item.bytes = wholeBytes(this.state.stats)
      this.emitUpdate(false)
    }
    // A lane that has ended keeps counting with what it moved, but no longer with a speed of its own.
    const ended = (s?: TransferStats): TransferStats | undefined => s && { ...s, bytes: wholeBytes(s), speed: 0, eta: null, transferring: [] }

    /** An ordinary copy limited to some files, side by side with the others. */
    const copyLane = async (
      o: { maxSize?: number; minSize?: number; transfers?: number },
      onStats: (s: TransferStats) => void
    ): Promise<void> => {
      let last: TransferStats | undefined
      try {
        const r = await this.copyJob(item, { ...o, fastList: true }, stop, (s) => onStats((last = s)))
        if (!r.stopped && mustReact(r.error)) abort ??= r.error
      } catch (e: any) {
        // copyJob has stopped its job before giving up. Running the final copy now would mean doing so
        // without knowing what this lane left behind: end the item and let the queue try it again.
        laneFailure ??= String(e?.message ?? e)
      }
      const done = ended(last)
      if (done) onStats(done)
    }

    let smallDone = false
    const smallLane = copyLane(
      {
        maxSize: minSize - 1,
        transfers: this.deps.smallTransfers?.() ?? this.deps.transfers?.()
      },
      (s) => {
        smallStats = s
        publish()
      }
    ).finally(() => (smallDone = true))

    // Big files the accelerator could not take (it failed, or left some) are copied the ordinary way right
    // away instead of waiting until the small files - possibly a day of them - are all done.
    let bigLane: Promise<void> | undefined
    const fastLane = (async (): Promise<void> => {
      let r: { stopped: boolean; error?: string; left?: number }
      try {
        r = await this.deps.fast!(item, {
          shouldStop: stop,
          onProgress: (p) => {
            const { stats, ...rest } = p
            this.state.fast = rest
            fastStats = stats
            publish()
          }
        })
      } catch (e: any) {
        r = { stopped: false, error: String(e?.message ?? e) }
      }
      this.state.fast = undefined
      fastStats = ended(fastStats)
      publish()
      if (mustReact(r.error)) {
        abort ??= r.error
        return
      }
      if (!stop() && !smallDone && (r.error || (r.left ?? 0) > 0)) {
        bigLane = copyLane({ minSize, transfers: this.deps.transfers?.() }, (s) => {
          bigStats = s
          publish()
        })
      }
    })()

    await Promise.all([fastLane, smallLane])
    if (bigLane) await bigLane
    this.state.fast = undefined
    this.state.stats = undefined
    if (this.pauseRequested) return STOPPED
    if (abort) return { finished: true, success: false, error: abort, stopped: false }
    if (laneFailure)
      return {
        finished: true,
        success: false,
        error: laneFailure,
        stopped: false
      }
    return undefined
  }

  /**
   * One ordinary copy of the item, followed until it ends. If it can not be followed any more, it is stopped
   * before this throws, so it never runs on unwatched next to the next copy.
   */
  private async copyJob(
    item: MigrationItem,
    o: {
      maxSize?: number
      minSize?: number
      fastList?: boolean
      transfers?: number
    },
    shouldStop: () => boolean,
    onStats: (s: TransferStats) => void
  ): Promise<ItemResult> {
    const rc = this.deps.rc()
    const cmd = buildCopy({
      srcFs: joinFs(this.deps.sourceRemote, item.src),
      dstFs: joinFs(this.deps.destRemote, item.src),
      protectedRemotes: await this.deps.protectedRemotes(),
      rootFilesOnly: item.rootFilesOnly,
      sizeOnly: this.deps.sizeOnly,
      transfers: o.transfers,
      checkers: o.transfers ? o.transfers * 2 : undefined,
      maxSize: o.maxSize,
      minSize: o.minSize,
      fastList: o.fastList
    })
    const { jobid } = await rc<{ jobid: number }>(cmd.path, cmd.params)
    const group = `job/${jobid}`
    const pollMs = this.deps.pollMs ?? 2000
    const stopJob = async (): Promise<void> => {
      await rc('job/stop', { jobid }).catch(() => undefined)
      for (let i = 0; i < 25; i++) {
        const st = await rc<JobStatus>('job/status', { jobid }).catch(() => undefined)
        if (!st || st.finished) return
        await sleep(200)
      }
    }
    let failures = 0
    for (;;) {
      if (shouldStop()) {
        await stopJob()
        return STOPPED
      }
      let st: JobStatus
      try {
        st = await rc<JobStatus>('job/status', { jobid })
        failures = 0
      } catch (e) {
        if (++failures < MAX_POLL_FAILURES) {
          await this.nap(pollMs)
          continue
        }
        await stopJob()
        throw e
      }
      const stats = await rc('core/stats', { group }).catch(() => undefined)
      if (stats) onStats(toStats(stats))
      if (st.finished) {
        let error = st.error
        if (st.success && stats?.errors > 0) {
          return {
            ...st,
            success: false,
            error: String(stats.lastError ?? `${stats.errors} errors`),
            stopped: false
          }
        }
        if (!st.success && stats?.lastError && classifyError(String(stats.lastError)) !== 'other') {
          error = String(stats.lastError)
        }
        return { ...st, error, stopped: false }
      }
      await this.nap(pollMs)
    }
  }
}
