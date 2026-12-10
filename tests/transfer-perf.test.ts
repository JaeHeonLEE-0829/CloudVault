// v13 B3: what each performance level gives rclone (perf.ts). The numbers are those of the measurement of 2026-12-08.
import { describe, expect, it } from 'vitest'
import {
  ASK_ABOVE_PAIRS,
  BURST_MAX_PAIRS,
  BURST_WINDOW_MS,
  comparePairsPerSecond,
  compareSeconds,
  cryptcheckFlags,
  daemonPacerEnv,
  dateOnlyDecision,
  downloadStreams,
  isLongCompare,
  newBurstBudget
} from '../src/main/transfer/perf'

const NORMAL = ['--checkers', '16', '--drive-pacer-min-sleep', '100ms', '--drive-pacer-burst', '100']
const FAST = ['--checkers', '32', '--drive-pacer-min-sleep', '50ms', '--drive-pacer-burst', '100']
const BURST = ['--checkers', '128', '--drive-pacer-min-sleep', '1ms', '--drive-pacer-burst', '400']

describe('the Drive pacer of the transfer daemon', () => {
  it("보통 is rclone's own; 빠르게 and 최대 are 10 ms with a burst of 200, as environment variables", () => {
    expect(daemonPacerEnv('normal')).toEqual({})
    const fast = { RCLONE_DRIVE_PACER_MIN_SLEEP: '10ms', RCLONE_DRIVE_PACER_BURST: '200' }
    expect(daemonPacerEnv('fast')).toEqual(fast)
    expect(daemonPacerEnv('max')).toEqual(fast)
  })
})

describe('the flags of a content comparison', () => {
  it('보통: 16 checkers at the default pacer, named (the process inherits the daemon’s environment)', () => {
    expect(cryptcheckFlags('normal', 5000)).toEqual(['--checkers', '16', '--drive-pacer-min-sleep', '100ms', '--drive-pacer-burst', '100'])
  })

  it('빠르게: 32 checkers, 50 ms, burst 100 - the fastest setting that stayed clean when held', () => {
    expect(cryptcheckFlags('fast', 10)).toEqual(FAST)
    expect(cryptcheckFlags('fast', 100_000)).toEqual(FAST)
  })

  it('최대: the burst setting for a list of at most 1,000 pairs, the 빠르게 flags for a longer one', () => {
    expect(BURST_MAX_PAIRS).toBe(1000)
    expect(cryptcheckFlags('max', 1000, newBurstBudget(), 0)).toEqual(BURST)
    expect(cryptcheckFlags('max', 1001, newBurstBudget(), 0)).toEqual(FAST)
    expect(cryptcheckFlags('max', 0, newBurstBudget(), 0)).toEqual(FAST)
  })

  it('최대: lists that follow one another share the 1,000 pairs of a minute and a half (Google refuses late)', () => {
    const budget = newBurstBudget()
    expect(cryptcheckFlags('max', 600, budget, 0)).toEqual(BURST)
    // 600 + 600 would be 1,200 burst downloads within the minute: at 보통's pace while the burst still counts.
    expect(cryptcheckFlags('max', 600, budget, 20_000)).toEqual(NORMAL)
    // A short one still fits.
    expect(cryptcheckFlags('max', 400, budget, 30_000)).toEqual(BURST)
    expect(cryptcheckFlags('max', 1, budget, 40_000)).toEqual(NORMAL)
    expect(cryptcheckFlags('max', 5000, budget, 40_000)).toEqual(NORMAL)
    // The first 600 are forgotten 90 s after they ran.
    expect(cryptcheckFlags('max', 600, budget, BURST_WINDOW_MS + 1)).toEqual(BURST)
    // Other levels neither ask the budget nor draw from it.
    const untouched = newBurstBudget()
    cryptcheckFlags('fast', 500, untouched, 0)
    cryptcheckFlags('normal', 500, untouched, 0)
    expect(untouched.used).toEqual([])
  })

  it('no setting can average more than about 27 comparisons a second over a minute', () => {
    // 빠르게 and 보통 make 19 and 11 a second (measured). 최대: at most 1,000 burst pairs per 90 s, the rest at 19.
    const budget = newBurstBudget()
    let burstPairs = 0
    for (let t = 0; t < 60_000; t += 5_000) if (cryptcheckFlags('max', 500, budget, t)[1] === '128') burstPairs += 500
    expect(burstPairs).toBeLessThanOrEqual(1000)
    // The burst pairs and, for the rest of the minute, 보통's 11 a second: under Google's 1,625 downloads a minute.
    expect(comparePairsPerSecond('max', 5000, budget, 59_000)).toBe(11)
    expect(burstPairs + 11 * (60 - burstPairs / 63)).toBeLessThan(1625)
  })
})

describe('how long a comparison is expected to take', () => {
  it('pairs ÷ 11 at 보통, ÷ 19 at 빠르게, ÷ 19 at 최대 for a long list (÷ 63 for one of up to 1,000)', () => {
    expect(comparePairsPerSecond('normal', 5000)).toBe(11)
    expect(comparePairsPerSecond('fast', 5000)).toBe(19)
    expect(comparePairsPerSecond('max', 5000)).toBe(19)
    expect(comparePairsPerSecond('max', 800)).toBe(63)
    expect(compareSeconds('fast', 1900, 0)).toBeCloseTo(100, 6)
    expect(compareSeconds('normal', 1100, 0)).toBeCloseTo(100, 6)
    expect(compareSeconds('fast', 0, 0)).toBe(0)
  })

  it('asking for the estimate draws nothing from the burst allowance', () => {
    const budget = newBurstBudget()
    comparePairsPerSecond('max', 900, budget, 0)
    compareSeconds('max', 900, 0, budget, 0)
    expect(budget.used).toEqual([])
    // Once a burst has run, the next list is expected at 보통's rate, until the burst is a minute and a half old.
    cryptcheckFlags('max', 900, budget, 0)
    expect(comparePairsPerSecond('max', 900, budget, 1000)).toBe(11)
    expect(comparePairsPerSecond('max', 5000, budget, 91_000)).toBe(19)
  })

  it('large files add the time to read them', () => {
    const GiB = 1024 * 1024 * 1024
    expect(compareSeconds('fast', 19, 10 * GiB)).toBeGreaterThan(1 + 60)
  })
})

describe('날짜만 다른 파일', () => {
  it('a check is long from 201 pairs, or from an expected minute', () => {
    expect(ASK_ABOVE_PAIRS).toBe(200)
    expect([isLongCompare(200, 10), isLongCompare(201, 10), isLongCompare(50, 60), isLongCompare(50, 61)]).toEqual([false, true, false, true])
  })

  it('물어보기 compares a short list and asks about a long one, with the count and the expected seconds', () => {
    expect(dateOnlyDecision('ask', 'fast', { pairs: 200, bytes: 0 })).toBe('compare')
    expect(dateOnlyDecision('ask', 'fast', { pairs: 3800, bytes: 0 })).toEqual({ ask: { count: 3800, seconds: 200 } })
    // Few pairs of very large files are long too.
    const asked = dateOnlyDecision('ask', 'fast', { pairs: 3, bytes: 50 * 1024 * 1024 * 1024 })
    expect(asked).toMatchObject({ ask: { count: 3 } })
  })

  it('항상 내용 비교 and 항상 같은 파일로 보기 never ask, whatever the count', () => {
    for (const pairs of [1, 200, 50_000]) {
      expect(dateOnlyDecision('compare', 'fast', { pairs, bytes: 0 })).toBe('compare')
      expect(dateOnlyDecision('same', 'fast', { pairs, bytes: 0 })).toBe('same')
    }
  })
})

describe('download streams', () => {
  it('빠르게 and 최대: 4 streams from 64 MiB, downloads only; 보통 and uploads are rclone’s own', () => {
    const four = { streams: 4, cutoffBytes: 64 * 1024 * 1024 }
    expect(downloadStreams('fast', 'down')).toEqual(four)
    expect(downloadStreams('max', 'down')).toEqual(four)
    expect(downloadStreams('normal', 'down')).toBeUndefined()
    expect(downloadStreams('fast', 'up')).toBeUndefined()
    expect(downloadStreams('max', 'up')).toBeUndefined()
  })
})

describe('how fast thumbnails read from Drive (v13.2 T1)', () => {
  it('보통 16 at a time; 빠르게 32, 10 a second, burst 60; 최대 48, 14 a second, burst 80', async () => {
    const { thumbRate } = await import('../src/main/transfer/perf')
    expect(thumbRate('normal').atOnce).toBe(16)
    expect(thumbRate('fast')).toEqual({ atOnce: 32, perSecond: 10, burst: 60 })
    expect(thumbRate('max')).toEqual({ atOnce: 48, perSecond: 14, burst: 80 })
    expect(thumbRate('other' as never)).toEqual(thumbRate('normal'))
  })
  it('never lets the sustained rate reach the ~16 a second Google allowed over minutes', async () => {
    const { THUMB_RATE_BY_LEVEL } = await import('../src/main/transfer/perf')
    for (const r of Object.values(THUMB_RATE_BY_LEVEL)) expect(r.perSecond).toBeLessThanOrEqual(15)
  })
})

describe('how many files of a folder a move sends at once (v13.6 M2)', () => {
  it('보통 4, 빠르게 6, 최대 8; an unknown level is 보통', async () => {
    const { movePool, MOVE_POOL_BY_LEVEL } = await import('../src/main/transfer/perf')
    expect(MOVE_POOL_BY_LEVEL).toEqual({ normal: 4, fast: 6, max: 8 })
    expect(movePool('normal')).toBe(4)
    expect(movePool('fast')).toBe(6)
    expect(movePool('max')).toBe(8)
    expect(movePool('other' as never)).toBe(4)
  })
})
