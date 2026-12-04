// Time left of a running batch, as the transfer screens show it: what is left of the whole batch over the rate of
// the last two minutes. The first value shows 5 seconds after sending starts; a shown value then changes at most every
// 30 seconds while more than 2 minutes are left, and every 5 seconds once the shown or the new value is within 2
// minutes. rclone's own eta only knows the copy that runs now (one item of the batch) and divides by a 16-second
// average, so it fell toward 0 at the end of every item and jumped.

/** The rate is read over this much of the latest sending. */
export const ETA_WINDOW_MS = 120_000
/** Nothing is shown for this long after sending starts. */
export const ETA_WARMUP_MS = 5_000
/** A shown value stays at least this long while more than ETA_NEAR_S seconds are left. */
export const ETA_HOLD_MS = 30_000
/** Within this many seconds left (the shown value or the new one) the shorter hold applies. */
export const ETA_NEAR_S = 120
/** A shown value within ETA_NEAR_S stays at least this long. */
export const ETA_NEAR_HOLD_MS = 5_000

export type EtaState = {
  /** When this run first read its progress. */
  since?: number
  /** Done bytes by time; the oldest kept is the latest one at or before the start of the window. */
  samples: { t: number; bytes: number }[]
  /** The value handed out last, and when. */
  shown?: { at: number; eta: number | null }
}

export function newEta(): EtaState {
  return { samples: [] }
}

/**
 * Records the batch's done bytes at `now` (ms of a monotonic clock) and returns the time left to show, in seconds,
 * or null while it is not known.
 */
export function nextEta(state: EtaState, now: number, doneBytes: number, plannedBytes: number): number | null {
  if (state.since === undefined) state.since = now
  const samples = state.samples
  samples.push({ t: now, bytes: doneBytes })
  while (samples.length > 2 && samples[1].t <= now - ETA_WINDOW_MS) samples.shift()
  const value = estimate(state, now, doneBytes, plannedBytes)
  const shown = state.shown
  // A value replaces 'not known' at once; a shown value changes only once it has stood for the hold, which is short
  // when the shown or the new value is within two minutes.
  let due: boolean
  if (shown === undefined || shown.eta === null) due = value !== null
  else {
    const near = shown.eta <= ETA_NEAR_S || (value !== null && value <= ETA_NEAR_S)
    due = now - shown.at >= (near ? ETA_NEAR_HOLD_MS : ETA_HOLD_MS)
  }
  if (due) state.shown = { at: now, eta: value }
  return state.shown?.eta ?? null
}

function estimate(state: EtaState, now: number, doneBytes: number, plannedBytes: number): number | null {
  const left = Math.max(0, plannedBytes - doneBytes)
  if (left === 0) return 0
  if (now - (state.since ?? now) < ETA_WARMUP_MS) return null
  const first = state.samples[0]
  const seconds = (now - first.t) / 1000
  const rate = seconds > 0 ? (doneBytes - first.bytes) / seconds : 0
  return rate > 0 ? left / rate : null
}
