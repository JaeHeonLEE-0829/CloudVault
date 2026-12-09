// v13 B1: the time left of a batch, by two costs learned from the run (estimator.ts), judged on simulated batches.
import { describe, expect, it } from 'vitest'
import {
  LEARNED_MIN_S,
  WARMUP_MS,
  fileFactor,
  learned,
  newCheckEta,
  newEstimator,
  nextCheckTimeLeft,
  nextTimeLeft,
  secondsPerByte,
  type Left,
  type Priors,
  type Sample
} from '../src/main/transfer/estimator'
import { KiB, MiB, defaultOverhead, judge, simulate, type SimJob, type SimOptions } from './transfer-sim'

const LINE = 9.15 * MiB
const priors: Priors = { perByte: { small: 1 / LINE, big: 1 / LINE } }

const small = (count: number, size: (i: number) => number = () => 50 * KiB, transfers = 16): SimJob => ({
  kind: 'small',
  transfers,
  sizes: Array.from({ length: count }, (_, i) => size(i))
})
const big = (count: number, mib = 300): SimJob => ({ kind: 'big', transfers: 4, sizes: Array.from({ length: count }, () => mib * MiB) })

/** The six batches of the design, as send.ts would send them at 빠르게 (small files 16 at once, large ones 4). */
const SCENARIOS: Record<string, SimOptions & { excused?: [number, number] }> = {
  'small only': { jobs: [small(3000)], line: () => LINE },
  'big only': { jobs: [big(12)], line: () => LINE },
  'small then big': { jobs: [small(2000), big(8)], line: () => LINE },
  'big then small': { jobs: [big(8), small(2000)], line: () => LINE },
  'interleaved (jobs)': { jobs: [small(700), big(3), small(700), big(3), small(700)], line: () => LINE },
  'interleaved (sizes in one list)': { jobs: [small(1500, (i) => (i % 3 === 0 ? 6 * MiB : 40 * KiB))], line: () => LINE },
  'line halves midway': { jobs: [big(14)], line: (t) => (t < 200 ? LINE : LINE / 2), excused: [200, 320] }
}

describe('time left: the simulated batches of the design', () => {
  for (const [name, o] of Object.entries(SCENARIOS)) {
    it(`${name}: after the first minute within 25 % for at least 90 % of the seconds, and no jump of more than 20 %`, () => {
      const { points: seen, total } = simulate(o)
      // Before the line changes nobody can know that it will: until then the value is judged by the time that would
      // be left on the line as it is. From 120 s after the change it is judged by what is really left.
      const steady = o.excused ? simulate({ ...o, line: () => o.line(0) }).total : 0
      const points = o.excused ? seen.map((p) => (p.t < o.excused![0] ? { ...p, real: steady - p.t } : p)) : seen
      const v = judge(points, { excused: o.excused })
      // Long enough to judge.
      expect(total).toBeGreaterThan(240)
      expect(v.judged).toBeGreaterThan(150)
      expect(v.within).toBeGreaterThanOrEqual(0.9)
      expect(v.worstStep).toBeLessThanOrEqual(0.2)
    })
  }

  it('a line that halves: 120 s later the value is within 25 % again', () => {
    const o = SCENARIOS['line halves midway']
    const { points } = simulate(o)
    const after = points.filter((p) => p.t >= 320 && p.real > 20)
    expect(after.length).toBeGreaterThan(50)
    for (const p of after) expect(Math.abs((p.shown as number) - p.real) / p.real).toBeLessThanOrEqual(0.25)
  })

  it('nothing is shown in the first 5 seconds, then a value every second to the end, which is 0', () => {
    const { points } = simulate(SCENARIOS['small then big'])
    expect(points.filter((p) => p.t * 1000 < WARMUP_MS).every((p) => p.shown === null)).toBe(true)
    expect(points.filter((p) => p.t * 1000 >= WARMUP_MS).every((p) => p.shown !== null)).toBe(true)
    expect(points[points.length - 1].shown).toBe(0)
  })

  it('the value does not stand still: with no news it falls by a second every second', () => {
    const { points } = simulate(SCENARIOS['big only'])
    const mid = points.filter((p) => p.t >= 100 && p.t < 300)
    const falls = mid.slice(1).map((p, i) => (mid[i].shown as number) - (p.shown as number))
    // No 30-second holds: every second the value is another one, and on a steady line it falls by about a second.
    expect(falls.every((d) => d !== 0)).toBe(true)
    const mean = falls.reduce((n, d) => n + d, 0) / falls.length
    expect(mean).toBeGreaterThan(0.8)
    expect(mean).toBeLessThan(1.2)
  })

  it('small files first do not show hours for the films behind them (the bytes of small files say nothing about the line)', () => {
    const { points, total } = simulate(SCENARIOS['small then big'])
    // While the small files go, 8 films of 300 MiB are still to come: about 4.4 minutes of line.
    for (const p of points.filter((x) => x.t >= 10 && x.t < 200)) expect(p.shown as number).toBeLessThan(total * 1.4)
  })

  it('films first do not show seconds for the small files behind them', () => {
    const { points } = simulate(SCENARIOS['big then small'])
    // 2,000 small files are about 280 s whatever the films say.
    for (const p of points.filter((x) => x.t >= 10 && x.real > 280)) expect(p.shown as number).toBeGreaterThan(280 * 0.75)
  })
})

describe('time left: priors that are wrong', () => {
  it('a line 40 % slower than expected and files 50 % dearer: each is learned once its kind of job runs', () => {
    const slowLine = 0.6 * LINE
    const o: SimOptions = { jobs: [big(10)], line: () => slowLine }
    const v = judge(simulate(o).points)
    expect(v.within).toBeGreaterThanOrEqual(0.9)
    const dear: SimOptions = { jobs: [small(2500)], line: () => LINE, overhead: (n) => 1.5 * defaultOverhead(n) }
    const w = judge(simulate(dear).points)
    expect(w.within).toBeGreaterThanOrEqual(0.9)
  })

  it('what was not learned yet is as wrong as its prior, and no more: small files, then films on a line half as fast', () => {
    const o: SimOptions = { jobs: [small(1500), big(8)], line: () => LINE / 2 }
    const { points, total } = simulate(o)
    // While only small files go, nothing tells the line: the films are counted at the prior (twice too fast).
    const early = points.filter((p) => p.t >= 60 && p.t < 180)
    for (const p of early) {
      expect((p.shown as number) / p.real).toBeGreaterThan(0.5)
      expect((p.shown as number) / p.real).toBeLessThan(1.05)
    }
    // Two minutes into the films it is right.
    const smallEnd = points.find((p) => p.real < total - 1500 * 0.14 - 2)!.t
    for (const p of points.filter((x) => x.t > smallEnd + 120 && x.real > 20)) {
      expect(Math.abs((p.shown as number) - p.real) / p.real).toBeLessThan(0.25)
    }
  })

  it('a speed limit is known: tiny files and one larger one under 0.3 MB/s show the time of the bytes from the first value', () => {
    const limit = 0.3 * MiB
    const o: SimOptions = { jobs: [small(301, (i) => (i === 0 ? 7 * MiB : 4 * KiB), 8)], line: () => limit, limit }
    const { points } = simulate(o)
    for (const p of points.filter((x) => x.shown !== null && x.real > 8)) {
      expect((p.shown as number) / p.real).toBeGreaterThan(0.7)
      expect((p.shown as number) / p.real).toBeLessThan(1.6)
    }
  })
})

describe('time left: the estimator alone', () => {
  const left = (fileSeconds: number, bytes: number): Left => ({ small: { fileSeconds, bytes }, big: { fileSeconds: 0, bytes: 0 } })
  const at = (now: number, files: number, bytes: number, moving = 0, inFlight = 8): Sample => ({
    now,
    files,
    bytes,
    inFlight,
    moving,
    kind: 'small',
    transfers: 8,
    secondsPerFile: 0.26
  })

  it('no value while nothing has moved, however long', () => {
    const s = newEstimator(priors)
    for (const t of [0, 3000, 10_000, 60_000]) expect(nextTimeLeft(s, at(t, 0, 0), left(100, 1000), false)).toBeNull()
    // The first file: now there is one.
    expect(nextTimeLeft(s, at(61_000, 1, 10), left(99, 990), false)).not.toBeNull()
  })

  it('a stall changes no cost; the time it took is counted with the next file', () => {
    const s = newEstimator(priors)
    let files = 0
    for (let t = 0; t <= 30; t++) nextTimeLeft(s, at(t * 1000, (files = t * 4), 0), left(1000, 0), false)
    const before = fileFactor(s, 'small')
    // 0.25 s a file against the expected 0.26.
    expect(before).toBeGreaterThan(0.9)
    expect(before).toBeLessThan(1.05)
    for (let t = 31; t <= 50; t++) nextTimeLeft(s, at(t * 1000, files, 0), left(1000, 0), false)
    expect(fileFactor(s, 'small')).toBe(before)
    nextTimeLeft(s, at(51_000, files + 4, 0), left(1000, 0), false)
    expect(fileFactor(s, 'small')).toBeGreaterThan(before * 1.2)
  })

  it('the bytes of files that only wait teach nothing about a byte; a file seen moving does', () => {
    const s = newEstimator(priors)
    // Small files: bytes rise, but no file is ever seen part-sent.
    for (let t = 0; t <= 40; t++) nextTimeLeft(s, at(t * 1000, t * 4, t * 200 * KiB, 0), left(1000, 0), false)
    expect(secondsPerByte(s, 'small')).toBe(priors.perByte.small)
    // One file alone, moving at 1 MiB/s.
    for (let t = 41; t <= 80; t++) nextTimeLeft(s, at(t * 1000, 160, 40 * 200 * KiB + (t - 40) * MiB, 1, 1), left(0, 100 * MiB), false)
    expect(1 / secondsPerByte(s, 'small') / MiB).toBeGreaterThan(0.9)
    expect(1 / secondsPerByte(s, 'small') / MiB).toBeLessThan(1.3)
  })

  it('a speed limit bounds the bytes at once, and is not kept as the line for the next batches', () => {
    const s = newEstimator(priors, 0.5 * MiB)
    expect(secondsPerByte(s, 'big')).toBe(1 / (0.5 * MiB))
    for (let t = 0; t <= 60; t++) {
      nextTimeLeft(s, { ...at(t * 1000, 0, t * 0.5 * MiB, 4, 4), kind: 'big', transfers: 4, secondsPerFile: 0.42 }, left(0, 0), false)
    }
    expect(learned(s).perByte).toBeUndefined()
  })

  it('learned(): the cost of a small file by how many went at once and the line of the large files, only with enough evidence', () => {
    const { state } = simulate({ jobs: [small(600, () => 50 * KiB, 16), big(4)], line: () => 0.8 * LINE, overhead: (n) => 1.3 * defaultOverhead(n) })
    const l = learned(state)
    expect(l.perFile).toHaveLength(1)
    expect(l.perFile[0].transfers).toBe(16)
    expect(l.perFile[0].seconds).toBeGreaterThan(0.14 * 1.3 * 0.9)
    expect(l.perFile[0].seconds).toBeLessThan(0.14 * 1.3 * 1.15)
    expect(1 / (l.perByte as number) / MiB).toBeGreaterThan(0.8 * 9.15 * 0.9)
    expect(1 / (l.perByte as number) / MiB).toBeLessThan(0.8 * 9.15 * 1.1)
    // A run of a few seconds has learned nothing worth keeping.
    const short = simulate({ jobs: [small(40)], line: () => LINE }).state
    expect(short.cost.small.fileEvidence).toBeLessThan(LEARNED_MIN_S)
    expect(learned(short)).toEqual({ perFile: [] })
  })

  it('done is 0 at once', () => {
    const s = newEstimator(priors)
    expect(nextTimeLeft(s, at(0, 0, 0), left(0, 0), true)).toBe(0)
  })
})

describe('time left of the check before sending', () => {
  it('starts from the rate the setting is known to give and follows the comparison’s own', () => {
    const s = newCheckEta(19)
    expect(nextCheckTimeLeft(s, 0, 0, 1900)).toBeCloseTo(100, 6)
    // It really makes 9.5 a second: after a while the value is the pairs left at that rate.
    let shown = 0
    for (let t = 1; t <= 90; t++) shown = nextCheckTimeLeft(s, t * 1000, Math.floor(9.5 * t), 1900)
    const real = (1900 - Math.floor(9.5 * 90)) / 9.5
    expect(Math.abs(shown - real) / real).toBeLessThan(0.2)
    expect(nextCheckTimeLeft(s, 300_000, 1900, 1900)).toBe(0)
  })

  it('never jumps: the change from one second to the next stays small', () => {
    const s = newCheckEta(19)
    let before = nextCheckTimeLeft(s, 0, 0, 5000)
    for (let t = 1; t <= 120; t++) {
      // Nothing for 10 seconds, then 40 a second.
      const now = nextCheckTimeLeft(s, t * 1000, t < 10 ? 0 : (t - 10) * 40, 5000)
      expect(Math.abs(now - before)).toBeLessThanOrEqual(Math.max(2, before * 0.2))
      before = now
    }
  })
})
