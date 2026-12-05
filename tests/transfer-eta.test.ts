// Time left of a running batch: what is left of the whole batch over the rate of the last two minutes (without what
// the first 3 s sent); first value after 5 s, held 30 s while more than 2 minutes are left, 5 s within 2 minutes.
import { describe, expect, it } from 'vitest'
import {
  ETA_HOLD_MS,
  ETA_NEAR_HOLD_MS,
  ETA_NEAR_S,
  ETA_SKIP_MS,
  ETA_WARMUP_MS,
  ETA_WINDOW_MS,
  newEta,
  nextEta,
  type EtaState
} from '../src/main/transfer/eta'

const SECOND = 1000

/** One reading per second from `from` to `to` seconds (both included); returns what each reading gave, by second. */
function feed(st: EtaState, from: number, to: number, bytesAt: (s: number) => number, planned: number): (number | null)[] {
  const seen: (number | null)[] = []
  for (let s = from; s <= to; s++) seen[s] = nextEta(st, s * SECOND, bytesAt(s), planned)
  return seen
}

describe('eta', () => {
  it('uses the values of the design', () => {
    expect([ETA_WINDOW_MS, ETA_WARMUP_MS, ETA_HOLD_MS, ETA_NEAR_S, ETA_NEAR_HOLD_MS]).toEqual([120_000, 5_000, 30_000, 120, 5_000])
    expect(ETA_SKIP_MS).toBe(3_000)
  })

  it('shows the first value 5 s after sending starts, at the rate since the first 3 seconds', () => {
    const s = newEta()
    expect(nextEta(s, 0, 0, 1000)).toBeNull()
    expect(nextEta(s, 3_000, 300, 1000)).toBeNull()
    expect(nextEta(s, 4_999, 400, 1000)).toBeNull()
    expect(nextEta(s, 5_000, 500, 1000)).toBe(5) // 200 B in the 2 s after the first 3 s -> 100 B/s, 500 B left
  })

  it('R8 ETA_SKIP_MS: what the first 3 seconds sent is left out of the rate, so a fast start does not shorten the first values', () => {
    // As measured (12-04): 4.2 MB in the first second, then a steady 0.2 MB/s; 60 MB to send.
    const MB = 1_000_000
    const bytes = (s: number): number => (s === 0 ? 0 : 4.2 * MB + (s - 1) * 0.2 * MB)
    const seen = feed(newEta(), 0, 40, bytes, 60 * MB)
    expect(seen.slice(0, 5).every((v) => v === null)).toBe(true)
    // At 5 s: 5.0 MB done, 55 MB left. Over all 5 s the rate would read 1 MB/s (55 s left); since 3 s it is 0.2 MB/s.
    expect(seen[5]).toBeCloseTo(275, 3)
    // And the value 30 s later is the steady rate's too: nothing of the burst is in it.
    expect(seen[35]).toBeCloseTo((60 * MB - bytes(35)) / (0.2 * MB), 3)
  })

  it('R8: the rate starts at the first reading at least 3 s after the start; with none before now, nothing is shown yet', () => {
    const st = newEta()
    nextEta(st, 0, 0, 10_000)
    // Readings at 2.9 s and 5 s only: the one at 5 s is the first that counts, and it has no time behind it yet.
    expect(nextEta(st, 2_900, 290, 10_000)).toBeNull()
    expect(nextEta(st, 5_000, 500, 10_000)).toBeNull()
    expect(nextEta(st, 6_000, 600, 10_000)).toBe(94) // 100 B in 1 s, 9_400 B left
    // A reading at exactly 3 s counts.
    const exact = newEta()
    nextEta(exact, 1_000, 0, 10_000)
    nextEta(exact, 4_000, 300, 10_000)
    expect(nextEta(exact, 6_000, 500, 10_000)).toBe(95) // since the reading at 4 s (3 s after the start at 1 s): 100 B/s
  })

  it('shows nothing during the first 5 seconds of sending, even at a steady rate', () => {
    const seen = feed(newEta(), 0, 4, (s) => s * 10, 1000)
    expect(seen.every((v) => v === null)).toBe(true)
  })

  it('counts what earlier items of the batch sent: one item ending does not bring the time left near 0', () => {
    // Items of 100, 100 and 800 bytes at 10 bytes/s: the first two end at 10 s and 20 s.
    const seen = feed(newEta(), 0, 60, (s) => s * 10, 1000)
    expect(seen[30]).toBe(70)
    expect(seen[60]).toBe(40)
  })

  it('reads the rate over the last two minutes only', () => {
    // 1 byte/s for two minutes, then 10 bytes/s: at 305 s the window (185..305 s) is all at 10 bytes/s.
    const bytes = (s: number): number => (s <= 120 ? s : 120 + (s - 120) * 10)
    const seen = feed(newEta(), 0, 305, bytes, 1_000_000)
    expect(seen[305]).toBe((1_000_000 - bytes(305)) / 10)
  })

  it('changes the shown value at most every 30 seconds while more than 2 minutes are left', () => {
    const seen = feed(newEta(), 0, 95, (s) => s * s, 1_000_000)
    expect(new Set(seen.slice(5, 35)).size).toBe(1)
    expect(seen[35]).not.toBe(seen[34])
    expect(new Set(seen.slice(35, 65)).size).toBe(1)
    expect(seen[65]).not.toBe(seen[64])
  })

  it('counts what earlier items sent across the pauses between items: the time left neither drops toward 0 nor vanishes there', () => {
    // Items of 100 bytes at 10 bytes/s, and 3 s between two items in which nothing moves (rclone starts the next job).
    const bytes = (s: number): number => Math.floor(s / 13) * 100 + Math.min(100, (s % 13) * 10)
    const planned = 1000
    const seen = feed(newEta(), 0, 100, bytes, planned)
    // At 25 s two items are done and the second pause is nearly over: 170 bytes in the 22 s since the reading at 3 s.
    expect([bytes(3), bytes(25), bytes(26)]).toEqual([30, 200, 200])
    expect(seen[25]).toBeCloseTo(800 / (170 / 22), 6)
    for (let s = 5; s <= 100; s++) {
      expect(seen[s], `at ${s} s`).not.toBeNull()
      // Never shorter than what is left would take at full speed, less the hold of a shown value (5 s within 2 minutes).
      expect(seen[s]!, `at ${s} s`).toBeGreaterThanOrEqual((planned - bytes(s)) / 10 - 0.5)
    }
    // The end of an item (10 s, 23 s, 36 s ...) leaves the value where the whole batch is, not near 0.
    expect(seen[23]!).toBeGreaterThan(70)
    expect(seen[36]!).toBeGreaterThan(60)
  })

  it('holds a value 30 s while more than 2 minutes are left', () => {
    const st = newEta()
    nextEta(st, 0, 0, 60_500)
    nextEta(st, 3_000, 300, 60_500)
    // Shown 600 at t = 5 s (200 B in the 2 s since 3 s, 100 B/s, 60_000 B left).
    expect(nextEta(st, 5_000, 500, 60_500)).toBe(600)
    // A new estimate of 500 s (3_500 B done, 50_000 B left, about 100 B/s) 29.999 s later: still 600; at 30 s: 500.
    expect(nextEta(st, 5_000 + 29_999, 3_500, 53_500)).toBe(600)
    expect(nextEta(st, 5_000 + 30_000, 3_500, 53_500)).toBe(500)
  })

  it('lets a value within 2 minutes change every 5 s', () => {
    const st = newEta()
    nextEta(st, 0, 0, 10_500)
    nextEta(st, 3_000, 300, 10_500)
    // Shown 100 at t = 5 s: 100 B/s, 10_000 B left.
    expect(nextEta(st, 5_000, 500, 10_500)).toBe(100)
    // A new estimate of 80 (8_000 B left at about the same rate) 4.999 s later: still 100.
    expect(nextEta(st, 9_999, 1_000, 9_000)).toBe(100)
    expect(nextEta(st, 10_000, 1_000, 9_000)).toBe(80)
  })

  it('lets a far value that falls under 2 minutes change after 5 s', () => {
    const st = newEta()
    nextEta(st, 0, 0, 60_500)
    nextEta(st, 3_000, 300, 60_500)
    // Shown 600 at t = 5 s (60_000 B left at 100 B/s).
    expect(nextEta(st, 5_000, 500, 60_500)).toBe(600)
    expect(nextEta(st, 9_999, 1_000, 60_500)).toBe(600)
    // At 10 s: 1_000 B done, 100 B/s; planned drops so 110 s is left.
    expect(nextEta(st, 10_000, 1_000, 12_000)).toBe(110)
  })

  /** A state that shows `shown` seconds at t = 5 s: 100 B/s since the reading at 3 s. */
  function showing(shown: number): EtaState {
    const st = newEta()
    const planned = 500 + shown * 100
    nextEta(st, 0, 0, planned)
    nextEta(st, 3_000, 300, planned)
    expect(nextEta(st, 5_000, 500, planned)).toBe(shown)
    return st
  }

  it('lets a shown value within 2 minutes change after 5 s also when the new value is far over 2 minutes', () => {
    const st = showing(100)
    // The batch turns out bigger (planned grows): the new estimate is 600 s. 4.999 s later still 100, at 5 s it changes.
    expect(nextEta(st, 9_999, 1_000, 61_000)).toBe(100)
    expect(nextEta(st, 10_000, 1_000, 61_000)).toBe(600)
    // From there on the far hold applies: the next change comes 30 s later, not 5.
    expect(nextEta(st, 15_000, 1_500, 91_500)).toBe(600)
    expect(nextEta(st, 39_999, 4_000, 94_000)).toBe(600)
    expect(nextEta(st, 40_000, 4_000, 94_000)).toBe(900)
  })

  it('exactly 120 seconds counts as within 2 minutes, for the shown value and for the new one', () => {
    // Shown exactly 120: the short hold.
    const shown120 = showing(120)
    expect(nextEta(shown120, 9_999, 1_000, 61_000)).toBe(120)
    expect(nextEta(shown120, 10_000, 1_000, 61_000)).toBe(600)
    // Shown 600, new exactly 120: the short hold.
    const new120 = showing(600)
    expect(nextEta(new120, 10_000, 1_000, 13_000)).toBe(120)
    // Shown 121 and new 121: neither is within 2 minutes, so the value stands for 30 s.
    const far = showing(121)
    expect(nextEta(far, 10_000, 1_000, 13_200)).toBe(121) // the new estimate is 122
    expect(nextEta(far, 34_999, 3_500, 15_700)).toBe(121)
    expect(nextEta(far, 35_000, 3_500, 15_700)).toBe(122)
  })

  it('shows nothing once nothing moved for two minutes, and a value as soon as bytes move again', () => {
    const st = newEta()
    feed(st, 0, 60, (s) => s * 10, 10_000)
    const stalled = feed(st, 61, 300, () => 600, 10_000)
    expect(stalled[300]).toBeNull()
    const again = nextEta(st, 301 * SECOND, 610, 10_000)
    expect(again).not.toBeNull()
    expect(Number.isFinite(again)).toBe(true)
  })

  it('gives 0 at once when nothing is left, even in the first 5 seconds', () => {
    expect(nextEta(newEta(), 0, 500, 500)).toBe(0)
  })

  it('never gives a negative or endless value when bytes go back or stand still at the start', () => {
    const st = newEta()
    feed(st, 0, 40, () => 100, 1000)
    expect(nextEta(st, 41 * SECOND, 50, 1000)).toBeNull()
  })

  // v12.2 D: an upload shapes the value of the bytes (it has at least the time its files left take) before it is shown.
  describe('a value shaped by the caller (v12.2 D)', () => {
    it('is asked with the value of the bytes, null included, and what it answers is what shows', () => {
      const st = newEta()
      const asked: (number | null)[] = []
      const shape = (s: number | null): number | null => {
        asked.push(s)
        return s === null ? null : Math.max(s, 400)
      }
      expect(nextEta(st, 0, 0, 1000, shape)).toBeNull()
      expect(nextEta(st, 3_000, 300, 1000, shape)).toBeNull()
      // 500 B left at 100 B/s: 5 s by the bytes, 400 s as shaped.
      expect(nextEta(st, 5_000, 500, 1000, shape)).toBe(400)
      expect(asked).toEqual([null, null, 5])
    })

    it('shows nothing while the bytes have no value, whatever the caller would add', () => {
      const st = newEta()
      const shape = (s: number | null): number | null => (s === null ? null : s + 100)
      for (const [t, bytes] of [[0, 0], [1_000, 100], [2_000, 200], [4_000, 400]]) expect(nextEta(st, t, bytes, 10_000, shape)).toBeNull()
    })

    it('a shaped value that changes at every reading still shows at the rhythm of the holds: 30 s far away, 5 s within 2 minutes', () => {
      const st = newEta()
      // The shaped value falls by 1 s every second from 600 s on (as files left times their time would).
      let now = 0
      const shape = (s: number | null): number | null => (s === null ? null : 600 - now)
      const seen: (number | null)[] = []
      for (now = 0; now <= 600; now++) seen[now] = nextEta(st, now * SECOND, now, 1_000_000, shape)
      expect(seen[5]).toBe(595)
      // Held for 30 s, then the value of that moment.
      expect(seen[34]).toBe(595)
      expect(seen[35]).toBe(565)
      expect(seen[64]).toBe(565)
      // Within 2 minutes it follows every 5 s.
      const near = seen.slice(500, 520)
      expect(new Set(near).size).toBe(4)
    })

    it('without one the value is the bytes’, as before', () => {
      const a = newEta()
      const b = newEta()
      for (let s = 0; s <= 200; s++) {
        expect(nextEta(a, s * SECOND, s * 10, 10_000, (v) => v)).toBe(nextEta(b, s * SECOND, s * 10, 10_000))
      }
    })
  })
})
