// A simulator of a batch being sent, for the time-left tests (v13 B1): jobs that follow one another, each with N slots;
// every file first waits for Google (part of its overhead), then sends its bytes on a line the moving files share,
// then waits for Google's answer (the rest of the overhead). The progress is read once a second, as the queue reads it.
import { nextTimeLeft, newEstimator, type EstimatorState, type JobKind, type Left, type Priors } from '../src/main/transfer/estimator'
import { secondsPerFile } from '../src/main/transfer/pace'

export const MiB = 1024 * 1024
export const KiB = 1024

export type SimJob = { kind: JobKind; transfers: number; sizes: number[] }

export type SimOptions = {
  jobs: SimJob[]
  /** Seconds of one slot a file costs beside its bytes. Default: what pace.ts expects of an upload at that many at once. */
  overhead?: (transfers: number) => number
  /** Bytes a second of the whole line at second `t`. */
  line: (t: number) => number
  /** Bytes a second one file can reach alone (default: no bound but the line). */
  stream?: number
  /** A speed limit the estimator is told about (the line is the caller's to bound). */
  limit?: number
  priors?: Priors
  /** Seconds between two jobs (rclone starts the next list copy). */
  gap?: number
}

export type SimPoint = { t: number; shown: number | null; real: number }

type Slot = { size: number; pre: number; sent: number; post: number } | null

const STEP = 0.05

export const defaultOverhead = (transfers: number): number => secondsPerFile('up', transfers) * transfers

/** Runs the batch to its end and returns what was shown and what was really left at every second, with the estimator's state. */
export function simulate(o: SimOptions): { points: SimPoint[]; total: number; state: EstimatorState } {
  const overhead = o.overhead ?? defaultOverhead
  const priors: Priors = o.priors ?? { perByte: { small: 1 / (9.15 * MiB), big: 1 / (9.15 * MiB) } }
  const est = newEstimator(priors, o.limit)
  const gap = o.gap ?? 1
  const reads: { t: number; shown: number | null }[] = []

  let t = 0
  let files = 0
  let bytes = 0
  let nextRead = 0
  const read = (job: SimJob | null, slots: Slot[], jobIndex: number, queued: number, sentOfJob: number): void => {
    const left: Left = { small: { fileSeconds: 0, bytes: 0 }, big: { fileSeconds: 0, bytes: 0 } }
    if (job) {
      const inJob = slots.filter((s) => s !== null).length + (job.sizes.length - queued)
      left[job.kind].fileSeconds += inJob * secondsPerFile('up', job.transfers)
      left[job.kind].bytes += job.sizes.reduce((n, s) => n + s, 0) - sentOfJob
    }
    for (const later of o.jobs.slice(jobIndex + 1)) {
      left[later.kind].fileSeconds += later.sizes.length * secondsPerFile('up', later.transfers)
      left[later.kind].bytes += later.sizes.reduce((n, s) => n + s, 0)
    }
    const flying = slots.filter((s): s is NonNullable<Slot> => s !== null)
    const moving = flying.filter((s) => s.sent > 0 && s.sent < s.size).length
    const current = job ?? o.jobs[Math.min(jobIndex + 1, o.jobs.length - 1)]
    const done = jobIndex >= o.jobs.length - 1 && job === null
    const shown = nextTimeLeft(
      est,
      {
        now: t * 1000,
        files,
        bytes,
        inFlight: flying.length,
        moving,
        kind: current.kind,
        transfers: current.transfers,
        secondsPerFile: secondsPerFile('up', current.transfers)
      },
      left,
      done
    )
    reads.push({ t, shown })
  }

  for (const [jobIndex, job] of o.jobs.entries()) {
    const slots: Slot[] = Array.from({ length: job.transfers }, () => null)
    let queued = 0
    let sentOfJob = 0
    const cost = overhead(job.transfers)
    for (;;) {
      for (let i = 0; i < slots.length; i++) {
        if (slots[i] === null && queued < job.sizes.length) slots[i] = { size: job.sizes[queued++], pre: cost * 0.6, sent: 0, post: cost * 0.4 }
      }
      if (slots.every((s) => s === null)) break
      if (t >= nextRead - 1e-9) {
        read(job, slots, jobIndex, queued, sentOfJob)
        nextRead += 1
      }
      const movers = slots.filter((s) => s !== null && s.pre <= 0 && s.sent < s.size).length
      const each = movers ? Math.min(o.stream ?? Infinity, o.line(t) / movers) : 0
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i]
        if (!s) continue
        if (s.pre > 0) s.pre -= STEP
        else if (s.sent < s.size) {
          const add = Math.min(s.size - s.sent, each * STEP)
          s.sent += add
          bytes += add
          sentOfJob += add
        } else if (s.post > 0) s.post -= STEP
        if (s.pre <= 0 && s.sent >= s.size && s.post <= 0) {
          files++
          slots[i] = null
        }
      }
      t += STEP
    }
    // Between two jobs nothing is on its way.
    const until = t + (jobIndex < o.jobs.length - 1 ? gap : 0)
    while (t < until) {
      if (t >= nextRead - 1e-9) {
        read(null, [], jobIndex, 0, 0)
        nextRead += 1
      }
      t += STEP
    }
  }
  const total = t
  read(null, [], o.jobs.length - 1, 0, 0)
  return { points: reads.map((r) => ({ t: r.t, shown: r.shown, real: Math.max(0, total - r.t) })), total, state: est }
}

export type Verdict = {
  /** Seconds the batch took. */
  total: number
  /** Share of the judged seconds whose shown value was within the tolerance of the real time left. */
  within: number
  /** The largest change of the shown value from one second to the next, as a share of the earlier value (seconds whose change is within `stepFloor` do not count). */
  worstStep: number
  /** The worst shown / real among the judged seconds. */
  lowest: number
  highest: number
  judged: number
}

/**
 * Judges a run by the design's rule: after `from` seconds (60) the shown value is within `tolerance` (25 %) of the real
 * time left, or within `floor` seconds of it (the last seconds of a batch can not be told to a quarter); the seconds in
 * `excused` (after a change of the line) are not judged for that. The change from one second to the next is judged
 * everywhere.
 */
export function judge(
  points: SimPoint[],
  o: { from?: number; tolerance?: number; floor?: number; stepFloor?: number; excused?: [number, number] } = {}
): Verdict {
  const from = o.from ?? 60
  const tolerance = o.tolerance ?? 0.25
  const floor = o.floor ?? 5
  const stepFloor = o.stepFloor ?? 2
  let judged = 0
  let ok = 0
  let lowest = Infinity
  let highest = 0
  let worstStep = 0
  let before: number | null = null
  for (const p of points) {
    // The end itself is not a change of the value: the batch is done and shows none.
    if (p.shown !== null && before !== null && p.real > 0) {
      const change = Math.abs(p.shown - before)
      if (change > stepFloor && before > 0) worstStep = Math.max(worstStep, change / before)
    }
    before = p.shown
    if (p.t < from || p.real <= 0) continue
    if (o.excused && p.t >= o.excused[0] && p.t < o.excused[1]) continue
    judged++
    if (p.shown === null) continue
    const off = Math.abs(p.shown - p.real)
    if (off <= tolerance * p.real || off <= floor) ok++
    if (p.real > 4 * floor) {
      lowest = Math.min(lowest, p.shown / p.real)
      highest = Math.max(highest, p.shown / p.real)
    }
  }
  return { total: points.length ? points[points.length - 1].t : 0, within: judged ? ok / judged : 1, worstStep, lowest, highest, judged }
}
