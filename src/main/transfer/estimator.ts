// Time left of a running batch (v13 B1): two costs learned from the run itself, seconds per file and seconds per
// byte, so that `time left = a × files left + b × bytes left`.
//
// Why two costs: Google Drive takes its time for every new file whatever its size, and the line takes its time for
// every byte. A value made of the bytes alone (v12.1) showed hours while small files went and seconds while they were
// still to come; the larger of two values (v12.2) was right only in the two pure cases.
//
// How the two are told apart: every progress read also says how many of the files on their way are moving bytes right
// now (0 < sent < size) and how many only wait for Google (nothing sent yet, or everything sent and not yet confirmed).
// The time between two reads is split by that share: the moving share is the bytes' time, the rest the files' time.
// So a list of small files teaches the cost of a file and leaves the cost of a byte alone, and a film teaches the cost
// of a byte. Nothing is fitted, so a stretch of equal files (where a fit can not tell the two costs apart) does no harm.
//
// The costs are kept per kind of job (send.ts sends small files many at once and large ones 4 at once, in jobs of
// their own): what many small files say about a byte says nothing about a film on a full line. Each cost remembers
// about a minute of its own evidence, starts from a prior (pace.ts, or what earlier batches learned: paceStore.ts)
// and lets go of the prior as its own evidence comes in. A speed limit is known: no byte goes faster than it.
//
// What is shown is counted down every second and pulled toward the newest value with a time constant of 15 seconds:
// it neither jumps nor stands still for half a minute.

/** The kind of a copy job: 'big' sends files of SMALL_FILE_BYTES and more, 4 at once; 'small' everything else. */
export type JobKind = 'small' | 'big'

/** Nothing is shown for this long after the first progress read of a run. */
export const WARMUP_MS = 5_000
/** A cost remembers this much of its own evidence (seconds of the files' time, or of the bytes' time). */
export const MEMORY_S = 60
/**
 * The shown value follows the newest one with this time constant - sooner while it is young: the first values rest on
 * a few seconds of evidence and are corrected fast (3 s at first, a third of the value's age, 15 s from 45 s on).
 */
export const SMOOTH_S = 15
const SMOOTH_YOUNG_S = 3
/** And it never moves by more than this share of itself in a second (or by MAX_STEP_S seconds, near the end). */
export const MAX_STEP_SHARE = 0.2
const MAX_STEP_S = 2

/** The next shown value: counted down by the time that passed, pulled toward the newest value, and never a jump. */
function follow(shown: { at: number; value: number; since?: number }, raw: number, now: number): number {
  const dt = Math.max(0, (now - shown.at) / 1000)
  const age = Math.max(0, (now - (shown.since ?? shown.at)) / 1000)
  const tau = Math.min(SMOOTH_S, Math.max(SMOOTH_YOUNG_S, age / 3))
  const counted = Math.max(0, shown.value - dt)
  const pulled = counted + (raw - counted) * (1 - Math.exp(-dt / tau))
  const most = Math.max(MAX_STEP_S, MAX_STEP_SHARE * shown.value) * Math.max(dt, 0.001) * 0.95
  return Math.max(0, Math.min(shown.value + most, Math.max(shown.value - most, pulled)))
}
/** What a prior is worth, in seconds of evidence, before the run has any of its own. */
const PRIOR_FILE_S = 10
const PRIOR_BYTE_S = 1
/** A prior has lost about two thirds of its weight after this much evidence. */
const PRIOR_FADE_S = 30
/** No line is taken to be faster or slower than this (bytes a second). */
const MAX_RATE = 1024 * 1024 * 1024
const MIN_RATE = 4 * 1024
/** How far the cost of a file may move from its prior. */
const MIN_FILE_FACTOR = 0.05
const MAX_FILE_FACTOR = 20

export type Priors = {
  /** Seconds per byte of each kind of job. */
  perByte: Record<JobKind, number>
}

/** One progress read. */
export type Sample = {
  /** A monotonic clock, ms. */
  now: number
  /** Files finished and bytes sent by the run so far (the bytes as the batch counts them). */
  files: number
  bytes: number
  /** The files on their way at this moment, and how many of them are moving bytes. */
  inFlight: number
  moving: number
  /** The job that runs now: its kind, how many files it sends at once, and the prior seconds one of its files costs (pace.ts). */
  kind: JobKind
  transfers: number
  secondsPerFile: number
}

/** What is still to send, by kind: `fileSeconds` is the files left times their prior seconds per file. */
export type Left = Record<JobKind, { fileSeconds: number; bytes: number }>

type Cost = {
  /** The files' time and what it bought, in prior seconds (so the factor is their ratio); the bytes' time and the bytes. */
  fileTime: number
  fileWork: number
  byteTime: number
  bytes: number
  /** All the evidence so far, never forgotten: the priors fade by it. */
  fileEvidence: number
  byteEvidence: number
  /**
   * Time that has bought nothing yet (no file finished, no byte sent since): it is counted with the next file or byte.
   * A stall alone says nothing about a cost, so the value stands still while nothing moves and rises when it goes on.
   */
  waitingFileTime: number
  waitingByteTime: number
  /**
   * Bytes sent while no file was seen moving (small files send theirs between two reads): they belong to the bytes'
   * time the reads do catch. About a minute of them is kept.
   */
  waitingBytes: number
}

export type EstimatorState = {
  priors: Priors
  /** Bytes a second of a speed limit that is on; no byte goes faster. */
  limit?: number
  cost: Record<JobKind, Cost>
  since?: number
  last?: { now: number; files: number; bytes: number; share: number }
  /** Whether anything has moved since the run began: without it there is no value. */
  moved: boolean
  shown?: { at: number; value: number; since: number }
  /** By how many files at once: the files' time and the files it bought, for what the next batches start from. */
  byTransfers: Map<number, { time: number; files: number }>
}

const newCost = (): Cost => ({
  fileTime: 0,
  fileWork: 0,
  byteTime: 0,
  bytes: 0,
  fileEvidence: 0,
  byteEvidence: 0,
  waitingFileTime: 0,
  waitingByteTime: 0,
  waitingBytes: 0
})

export function newEstimator(priors: Priors, limit?: number): EstimatorState {
  return {
    priors,
    limit: limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : undefined,
    cost: { small: newCost(), big: newCost() },
    moved: false,
    byTransfers: new Map()
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** The factor on the prior seconds per file of a kind: 1 until the run has evidence of its own. */
export function fileFactor(s: EstimatorState, kind: JobKind): number {
  const c = s.cost[kind]
  const prior = PRIOR_FILE_S * Math.exp(-c.fileEvidence / PRIOR_FADE_S)
  const k = (c.fileTime + prior) / (c.fileWork + prior)
  return clamp(k, MIN_FILE_FACTOR, MAX_FILE_FACTOR)
}

/** Seconds per byte of a kind: the prior and the run's own evidence, by their weights, in the log (a line can be 30 times slower than the prior). */
export function secondsPerByte(s: EstimatorState, kind: JobKind): number {
  const c = s.cost[kind]
  const lo = 1 / MAX_RATE
  const hi = 1 / MIN_RATE
  const prior = clamp(s.priors.perByte[kind], lo, hi)
  const priorWeight = PRIOR_BYTE_S * Math.exp(-c.byteEvidence / PRIOR_FADE_S)
  let b = prior
  if (c.byteTime > 0) {
    const own = clamp(c.byteTime / Math.max(1, c.bytes), lo, hi)
    b = Math.exp((c.byteTime * Math.log(own) + priorWeight * Math.log(prior)) / (c.byteTime + priorWeight))
  }
  if (s.limit !== undefined) b = Math.max(b, 1 / s.limit)
  return clamp(b, lo, hi)
}

/** Takes one progress read into the costs. */
export function learn(s: EstimatorState, x: Sample): void {
  const share = x.inFlight > 0 ? clamp(x.moving / x.inFlight, 0, 1) : 0
  if (s.since === undefined) s.since = x.now
  const last = s.last
  s.last = { now: x.now, files: x.files, bytes: x.bytes, share }
  if (!last) return
  const dt = (x.now - last.now) / 1000
  if (!(dt > 0)) return
  const files = Math.max(0, x.files - last.files)
  const bytes = Math.max(0, x.bytes - last.bytes)
  if (files > 0 || bytes > 0) s.moved = true
  // The share over the interval: the mean of what its two ends saw.
  const moving = (last.share + share) / 2
  const c = s.cost[x.kind]
  c.waitingByteTime += dt * moving
  c.waitingFileTime += dt - dt * moving
  if (files > 0) {
    const fileTime = c.waitingFileTime
    c.waitingFileTime = 0
    const keep = Math.exp(-fileTime / MEMORY_S)
    c.fileTime = c.fileTime * keep + fileTime
    c.fileWork = c.fileWork * keep + files * x.secondsPerFile
    c.fileEvidence += fileTime
    // What a file cost at this many at once, for the next batches (paceStore.ts): only while files are what takes the time.
    if (x.kind === 'small' && moving < 0.25) {
      const t = s.byTransfers.get(x.transfers) ?? { time: 0, files: 0 }
      t.time += fileTime
      t.files += files
      s.byTransfers.set(x.transfers, t)
    }
  }
  c.waitingBytes = c.waitingBytes * Math.exp(-dt / MEMORY_S) + bytes
  if (c.waitingBytes > 0 && c.waitingByteTime > 0) {
    const byteTime = c.waitingByteTime
    c.waitingByteTime = 0
    const keep = Math.exp(-byteTime / MEMORY_S)
    c.byteTime = c.byteTime * keep + byteTime
    c.bytes = c.bytes * keep + c.waitingBytes
    c.waitingBytes = 0
    c.byteEvidence += byteTime
  }
}

/** The time left by the costs as they are now, in seconds. */
export function rawTimeLeft(s: EstimatorState, left: Left): number {
  let seconds = 0
  for (const kind of ['small', 'big'] as const) {
    const l = left[kind]
    seconds += fileFactor(s, kind) * Math.max(0, l.fileSeconds) + secondsPerByte(s, kind) * Math.max(0, l.bytes)
  }
  return seconds
}

/**
 * One progress read: learns from it and returns the time left to show, in seconds, or null while it is not known
 * (the first WARMUP_MS of a run, and as long as nothing has moved). `done`: nothing is left to send.
 */
export function nextTimeLeft(s: EstimatorState, x: Sample, left: Left, done: boolean): number | null {
  learn(s, x)
  if (done) {
    s.shown = { at: x.now, value: 0, since: s.shown?.since ?? x.now }
    return 0
  }
  if (!s.moved || x.now - (s.since ?? x.now) < WARMUP_MS) return null
  const raw = rawTimeLeft(s, left)
  const shown = s.shown
  if (!shown) {
    s.shown = { at: x.now, value: raw, since: x.now }
    return raw
  }
  const value = follow(shown, raw, x.now)
  s.shown = { at: x.now, value, since: shown.since }
  return value
}

/** Evidence a run needs before what it learned is kept for the next batches, in seconds. */
export const LEARNED_MIN_S = 20

export type Learned = { perFile: { transfers: number; seconds: number }[]; perByte?: number }

/**
 * What the run learned, for the next batches: seconds per small file by how many went at once, and the seconds per
 * byte of the large files, which is the line's. Only what has LEARNED_MIN_S of evidence; nothing of the bytes under a
 * speed limit.
 */
export function learned(s: EstimatorState): Learned {
  const perFile: Learned['perFile'] = []
  for (const [transfers, t] of s.byTransfers) {
    if (t.time >= LEARNED_MIN_S && t.files >= 20) perFile.push({ transfers, seconds: t.time / t.files })
  }
  const big = s.cost.big
  const out: Learned = { perFile }
  if (s.limit === undefined && big.byteEvidence >= LEARNED_MIN_S && big.bytes > 0) out.perByte = secondsPerByte(s, 'big')
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// The check before sending: pairs compared, pairs left.
// ---------------------------------------------------------------------------------------------------------------------

/** The rate of a comparison is read over this much of its latest progress. */
export const CHECK_WINDOW_MS = 30_000

export type CheckEtaState = {
  /** Pairs a second expected before the comparison has shown a rate of its own. */
  prior: number
  samples: { t: number; done: number }[]
  shown?: { at: number; value: number; since: number }
}

export function newCheckEta(priorPairsPerSecond: number): CheckEtaState {
  return { prior: priorPairsPerSecond > 0 ? priorPairsPerSecond : 1, samples: [] }
}

/** The time left of a comparison that has done `done` of `total` pairs at `now` (ms), in seconds. */
export function nextCheckTimeLeft(s: CheckEtaState, now: number, done: number, total: number): number {
  s.samples.push({ t: now, done })
  while (s.samples.length > 2 && s.samples[1].t <= now - CHECK_WINDOW_MS) s.samples.shift()
  const left = Math.max(0, total - done)
  if (left === 0) {
    s.shown = { at: now, value: 0, since: s.shown?.since ?? now }
    return 0
  }
  const first = s.samples[0]
  const seconds = (now - first.t) / 1000
  const pairs = done - first.done
  // Its own rate once it has compared for 5 seconds and something; until then what the setting is known to give.
  // Between the two the prior counts as 5 seconds of comparing at its rate.
  const rate = seconds >= 5 && pairs > 0 ? (pairs + s.prior * 5) / (seconds + 5) : s.prior
  const raw = left / rate
  const shown = s.shown
  if (!shown) {
    s.shown = { at: now, value: raw, since: now }
    return raw
  }
  const value = follow(shown, raw, now)
  s.shown = { at: now, value, since: shown.since }
  return value
}
