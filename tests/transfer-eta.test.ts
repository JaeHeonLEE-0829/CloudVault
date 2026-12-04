// Time left of a running batch: what is left of the whole batch over the rate of the last two minutes; first value
// after 5 s, held 30 s while more than 2 minutes are left, 5 s within 2 minutes.
import { describe, expect, it } from 'vitest'
import {
  ETA_HOLD_MS,
  ETA_NEAR_HOLD_MS,
  ETA_NEAR_S,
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
  })

  it('shows the first value 5 s after sending starts, at the rate so far', () => {
    const s = newEta()
    expect(nextEta(s, 0, 0, 1000)).toBeNull()
    expect(nextEta(s, 4_999, 400, 1000)).toBeNull()
    expect(nextEta(s, 5_000, 500, 1000)).toBe(5) // 500 B in 5 s -> 100 B/s, 500 B left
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

  it('holds a value 30 s while more than 2 minutes are left', () => {
    const st = newEta()
    nextEta(st, 0, 0, 60_500)
    // Shown 600 at t = 5 s (500 B in 5 s, 100 B/s, 60_000 B left).
    expect(nextEta(st, 5_000, 500, 60_500)).toBe(600)
    // A new estimate of 500 s (3_500 B done, 50_000 B left, about 100 B/s) 29.999 s later: still 600; at 30 s: 500.
    expect(nextEta(st, 5_000 + 29_999, 3_500, 53_500)).toBe(600)
    expect(nextEta(st, 5_000 + 30_000, 3_500, 53_500)).toBe(500)
  })

  it('lets a value within 2 minutes change every 5 s', () => {
    const st = newEta()
    nextEta(st, 0, 0, 10_500)
    // Shown 100 at t = 5 s: 500 B in 5 s, 100 B/s, 10_000 B left.
    expect(nextEta(st, 5_000, 500, 10_500)).toBe(100)
    // A new estimate of 80 (8_000 B left at about the same rate) 4.999 s later: still 100.
    expect(nextEta(st, 9_999, 1_000, 9_000)).toBe(100)
    expect(nextEta(st, 10_000, 1_000, 9_000)).toBe(80)
  })

  it('lets a far value that falls under 2 minutes change after 5 s', () => {
    const st = newEta()
    nextEta(st, 0, 0, 60_500)
    // Shown 600 at t = 5 s (60_000 B left at 100 B/s).
    expect(nextEta(st, 5_000, 500, 60_500)).toBe(600)
    expect(nextEta(st, 9_999, 1_000, 60_500)).toBe(600)
    // At 10 s: 1_000 B done, 100 B/s; planned drops so 110 s is left.
    expect(nextEta(st, 10_000, 1_000, 12_000)).toBe(110)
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
})
