// v13 B3: how many files go at once, which files go with the large ones, and the seconds a file takes (pace.ts).
import { describe, expect, it } from 'vitest'
import { BIG_TRANSFERS, SECONDS_PER_BYTE, SECONDS_PER_FILE, SMALL_FILE_BYTES, isBigFile, secondsPerFile, smallTransfers } from '../src/main/transfer/pace'

const MiB = 1024 * 1024

describe('pace', () => {
  it('small files at once, by level and direction: 8 / 16 / 32 up, 8 / 16 / 16 down', () => {
    expect((['normal', 'fast', 'max'] as const).map((l) => smallTransfers(l, 'up'))).toEqual([8, 16, 32])
    expect((['normal', 'fast', 'max'] as const).map((l) => smallTransfers(l, 'down'))).toEqual([8, 16, 16])
    // A level this version does not know (a settings file from elsewhere) is 빠르게.
    expect(smallTransfers('turbo' as never, 'up')).toBe(16)
  })

  it('large files go 4 at once at every level', () => {
    expect(BIG_TRANSFERS).toBe(4)
  })

  it('a file of 8 MiB or more goes with the large ones (rclone sends it in chunks, with a 128 MiB buffer); a size that is none does too', () => {
    expect(SMALL_FILE_BYTES).toBe(8 * MiB)
    expect([0, 1, 70 * 1024, 8 * MiB - 1].map(isBigFile)).toEqual([false, false, false, false])
    expect([8 * MiB, 16 * MiB, 5 * 1024 * MiB].map(isBigFile)).toEqual([true, true, true])
    expect([Number.NaN, -1, Number.POSITIVE_INFINITY].map(isBigFile)).toEqual([true, true, true])
  })

  it('the seconds a small upload takes are 1 / the files a second measured: 0.26 at 8, 0.14 at 16, 0.08 at 32', () => {
    expect([8, 16, 32].map((n) => secondsPerFile('up', n))).toEqual([0.26, 0.14, 0.08])
    expect(1 / SECONDS_PER_FILE.up[8]).toBeCloseTo(3.85, 1)
    expect(1 / SECONDS_PER_FILE.up[16]).toBeCloseTo(7.14, 1)
    expect(1 / SECONDS_PER_FILE.up[32]).toBeCloseTo(12.5, 1)
    // Downloads: 6.57 and 13.05 files a second.
    expect(1 / secondsPerFile('down', 8)).toBeCloseTo(6.57, 1)
    expect(1 / secondsPerFile('down', 16)).toBeCloseTo(13.05, 0)
  })

  it('a number at once that was not measured counts as the next measured one below it; a file copied alone pays for its own job', () => {
    expect(secondsPerFile('up', 4)).toBe(0.42)
    expect(secondsPerFile('up', 12)).toBe(0.26)
    expect(secondsPerFile('up', 24)).toBe(0.14)
    expect(secondsPerFile('up', 64)).toBe(0.08)
    expect(secondsPerFile('up', 1)).toBe(2)
    expect(secondsPerFile('up', 3)).toBe(2)
    expect(secondsPerFile('down', 1)).toBe(1.2)
  })

  it('the line before anything is known: 9.15 MiB/s up, 30 MiB/s down', () => {
    expect(1 / SECONDS_PER_BYTE.up / MiB).toBeCloseTo(9.15, 6)
    expect(1 / SECONDS_PER_BYTE.down / MiB).toBeCloseTo(30, 6)
  })
})
