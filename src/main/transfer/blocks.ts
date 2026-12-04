// How the transfer queue meets an rclone error that sending again at once can not fix. The texts are read with
// the migration's classifyError, from both places rclone puts them (as the migration's copyJob reads them).
import { classifyError } from '../migration/queue'
import { isHardAuthError, isNetworkError } from './offline'
import type { TransferDirection, TransferState } from '../../shared/types'

/** The error a batch fails with when Google Drive is full. */
export const FULL_MESSAGE = 'Google Drive 저장 공간이 부족합니다.'

/**
 * Google's reason codes for its daily limit. classifyError's quota pattern also knows bare words ("over quota",
 * "upload limit"), and rclone's per-file errors carry the file's path: a name alone must not stop the lane.
 */
const DAILY_LIMIT_REASON = /\b(userRateLimitExceeded|dailyLimitExceeded)\b/

/**
 * What an rclone error means beyond the run that met it:
 * - 'login': the Google sign-in has expired. Only the user can fix that: both lanes wait, the batch waits again.
 * - 'quota': Google's daily upload limit. The upload lane waits and tries again later; the batch waits again.
 * - 'full': Google Drive is full. Waiting does not help: the batch fails with FULL_MESSAGE and the lane goes on.
 * - 'offline': the text says the network could not be reached (offline.ts). The queue then asks Google Drive once:
 *   only when that fails too does the batch wait again and the queue rest; otherwise the error is the batch's own.
 * Any other error is the batch's own: it fails with it, and the user can try it again.
 */
export type Blocker = 'login' | 'quota' | 'full' | 'offline'

/**
 * The blocker in a job's error, a failed call's message, or core/stats' lastError. lastError is read first: a
 * job's own error can just say that something failed.
 *
 * The sign-in, a full drive and the daily limit are read as ever and come first, from either text. One exception: a
 * token that could not be renewed because the network is down reads like an expired sign-in ("couldn't fetch token:
 * … no such host"). A text with a network marker and none of the sure signs of an expired sign-in (isHardAuthError) is
 * the network's, not the sign-in's.
 */
export function blockerOf(direction: TransferDirection, error: string | undefined, lastError?: string): Blocker | undefined {
  let offline = false
  for (const text of [lastError, error]) {
    if (!text) continue
    const kind = classifyError(text)
    const network = isNetworkError(text)
    if (kind === 'auth') {
      if (!network || isHardAuthError(text)) return 'login'
      offline = true
      continue
    }
    if (kind === 'full') return 'full'
    // The daily limit is a limit on uploads: a download that meets a quota error fails like any other.
    if (kind === 'quota' && direction === 'up' && DAILY_LIMIT_REASON.test(text)) return 'quota'
    if (network) offline = true
  }
  return offline ? 'offline' : undefined
}

/**
 * The lane blocks (sign-in, daily limit) in the transfer state, and the timer that lifts the daily-limit wait.
 * The state is replaced wholesale by the queue: it is read through `state()` on every use, never kept.
 */
export class LaneBlocks {
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private o: {
      state: () => TransferState
      quotaWaitMs: number
      /** The daily-limit wait is over: wake the lanes and show it (a failing save is ignored). */
      onLifted: () => void
      /** Every waiting look checks again. */
      interrupt: () => void
    }
  ) {}

  /**
   * Lanes stop for an error only time or the user can fix, and the runs in them end at their next look. The caller
   * saves the state.
   */
  block(blocker: 'login' | 'quota'): void {
    const state = this.o.state()
    if (blocker === 'login') {
      state.blocked = { up: 'needs-login', down: 'needs-login' }
      delete state.quotaRetryAt
    } else if (state.blocked.up !== 'needs-login') {
      state.blocked.up = 'waiting-quota'
      state.quotaRetryAt = Date.now() + this.o.quotaWaitMs
    }
    this.arm()
    this.o.interrupt()
  }

  /** While the upload lane waits for the daily limit, a timer lifts the wait at quotaRetryAt. */
  arm(): void {
    this.clear()
    const state = this.o.state()
    if (state.blocked.up !== 'waiting-quota') return
    // A time further away than one wait (a state file written under another clock) counts as one wait.
    const ms = Math.min(Math.max(0, (state.quotaRetryAt ?? 0) - Date.now()), this.o.quotaWaitMs)
    this.timer = setTimeout(() => this.lift(), ms)
  }

  /** Stops the timer. */
  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private lift(): void {
    this.timer = undefined
    const state = this.o.state()
    if (state.blocked.up !== 'waiting-quota') return
    delete state.blocked.up
    delete state.quotaRetryAt
    this.o.onLifted()
  }
}
