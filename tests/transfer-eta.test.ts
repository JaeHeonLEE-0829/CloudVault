// Time left of a running batch: what is left of the whole batch over the rate of the last two minutes, held 30 s.
import { describe, expect, it } from 'vitest'
import { ETA_HOLD_MS, ETA_WARMUP_MS, ETA_WINDOW_MS, newEta, nextEta, type EtaState } from '../src/main/transfer/eta'

const SECOND = 1000

/** One reading per second from `from` to `to` seconds (both included); returns what each reading gave, by second. */
function feed(st: EtaState, from: number, to: number, bytesAt: (s: number) => number, planned: number): (number | null)[] {
  const seen: (number | null)[] = []
  for (let s = from; s <= to; s++) seen[s] = nextEta(st, s * SECOND, bytesAt(s), planned)
  return seen
}

describe('eta', () => {
  it('uses the values of the design', () => {
    expect([ETA_WINDOW_MS, ETA_WARMUP_MS, ETA_HOLD_MS]).toEqual([120_000, 30_000, 30_000])
  })

  it('shows nothing during the first 30 seconds of sending, even at a steady rate', () => {
    const seen = feed(newEta(), 0, 29, (s) => s * 10, 1000)
    expect(seen.every((v) => v === null)).toBe(true)
  })

  it('then shows what is left of the whole batch over the rate so far', () => {
    const st = newEta()
    feed(st, 0, 29, (s) => s * 10, 1000)
    expect(nextEta(st, 30 * SECOND, 300, 1000)).toBe(70)
  })

  it('counts what earlier items of the batch sent: one item ending does not bring the time left near 0', () => {
    // Items of 100, 100 and 800 bytes at 10 bytes/s: the first two end at 10 s and 20 s.
    const seen = feed(newEta(), 0, 60, (s) => s * 10, 1000)
    expect(seen[30]).toBe(70)
    expect(seen[60]).toBe(40)
  })

  it('reads the rate over the last two minutes only', () => {
    // 1 byte/s for two minutes, then 10 bytes/s: at 300 s the window (180..300 s) is all at 10 bytes/s.
    const bytes = (s: number): number => (s <= 120 ? s : 120 + (s - 120) * 10)
    const seen = feed(newEta(), 0, 300, bytes, 1_000_000)
    expect(seen[300]).toBe((1_000_000 - bytes(300)) / 10)
  })

  it('changes the shown value at most every 30 seconds', () => {
    const seen = feed(newEta(), 0, 90, (s) => s * s, 1_000_000)
    expect(new Set(seen.slice(30, 60)).size).toBe(1)
    expect(seen[60]).not.toBe(seen[59])
    expect(new Set(seen.slice(60, 90)).size).toBe(1)
    expect(seen[90]).not.toBe(seen[89])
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

  it('gives 0 at once when nothing is left, even in the first 30 seconds', () => {
    expect(nextEta(newEta(), 0, 500, 500)).toBe(0)
  })

  it('never gives a negative or endless value when bytes go back or stand still at the start', () => {
    const st = newEta()
    feed(st, 0, 40, () => 100, 1000)
    expect(nextEta(st, 41 * SECOND, 50, 1000)).toBeNull()
  })
})
