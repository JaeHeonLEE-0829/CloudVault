// v12.2 F / D: how many files one list copy sends at once, and the least time the files left of an upload take.
import { describe, expect, it } from 'vitest'
import { SECONDS_PER_FILE, SMALL_AVERAGE_BYTES, secondsPerFile, timeLeftWithFiles, transfersFor } from '../src/main/transfer/pace'

const MiB = 1024 * 1024

describe('transfersFor (F)', () => {
  it('uses the values of the design', () => {
    expect(SMALL_AVERAGE_BYTES).toBe(16 * MiB)
  })

  it('sends 8 at once when the average file is under 16 MB, 4 otherwise', () => {
    expect(transfersFor([50_000, 70_000, 30_000])).toBe(8)
    expect(transfersFor([100 * MiB, 200 * MiB])).toBe(4)
  })

  it('the boundary: an average of exactly 16 MB is not small', () => {
    expect(transfersFor([16 * MiB])).toBe(4)
    expect(transfersFor([16 * MiB - 1])).toBe(8)
    // Two files whose sizes add up to one byte under 2 x 16 MB, and to exactly that.
    expect(transfersFor([32 * MiB - 1, 0])).toBe(8)
    expect(transfersFor([32 * MiB, 0])).toBe(4)
    expect(transfersFor([16 * MiB + 1])).toBe(4)
  })

  it('is decided by the average, not by the largest or the smallest file', () => {
    // 2,530 pictures of 1.5 MB with a few films between them (the 12-05 batch): small on average.
    const pictures = Array.from({ length: 2530 }, () => 1.5 * MiB)
    expect(transfersFor([...pictures, 274 * MiB, 200 * MiB])).toBe(8)
    // One small note beside films: large on average.
    expect(transfersFor([1000, 700 * MiB, 900 * MiB])).toBe(4)
  })

  it('a job without files, or with sizes that are no sizes, stays at 4', () => {
    expect(transfersFor([])).toBe(4)
    expect(transfersFor([Number.NaN])).toBe(4)
    expect(transfersFor([-1])).toBe(4)
  })
})

describe('secondsPerFile (D)', () => {
  it('is what the real Drive gave on 12-05: 2.35 files/s at 4 transfers, 4.19 at 8', () => {
    expect(SECONDS_PER_FILE).toEqual({ 4: 0.42, 8: 0.24 })
    expect(secondsPerFile(4)).toBe(0.42)
    expect(secondsPerFile(8)).toBe(0.24)
  })
  it('a file copied alone counts as at 4', () => {
    expect(secondsPerFile(1)).toBe(0.42)
  })
})

describe('timeLeftWithFiles (D): an upload has at least the files left times the time Google Drive takes for each', () => {
  const up = (filesLeft: number, transfers: number) => ({ direction: 'up' as const, filesLeft, transfers })

  it('many small files left: the files decide (2,530 at 4 transfers against 300 s by the bytes: 1063 s)', () => {
    const left = timeLeftWithFiles(300, up(2530, 4))
    expect(left).toBeCloseTo(1062.6, 6)
    expect(Math.round(left as number)).toBe(1063)
  })
  it('one file left: the bytes decide', () => {
    expect(timeLeftWithFiles(93, up(1, 4))).toBe(93)
    expect(timeLeftWithFiles(93, up(1, 8))).toBe(93)
  })
  it('100 small files left after the big ones, 5 s by the bytes: 42 s at 4 transfers, 24 s at 8', () => {
    expect(timeLeftWithFiles(5, up(100, 4))).toBeCloseTo(42, 9)
    expect(timeLeftWithFiles(5, up(100, 8))).toBeCloseTo(24, 9)
  })
  it('a slow or limited line (the bytes say more than the files): the bytes value, untouched', () => {
    // 300 files of 4 KiB and one of 30 MiB under a 0.3 MB/s limit: the files would say about a minute, then nothing.
    expect(timeLeftWithFiles(104, up(301, 8))).toBe(104)
    expect(timeLeftWithFiles(60, up(1, 8))).toBe(60)
  })
  it('a download is its bytes value, untouched, however many files are left', () => {
    expect(timeLeftWithFiles(300, { direction: 'down', filesLeft: 2530, transfers: 4 })).toBe(300)
    expect(timeLeftWithFiles(5, { direction: 'down', filesLeft: 100, transfers: 8 })).toBe(5)
    expect(timeLeftWithFiles(null, { direction: 'down', filesLeft: 100, transfers: 8 })).toBeNull()
  })
  it('no bytes value yet: none (the files never show on their own)', () => {
    expect(timeLeftWithFiles(null, up(2530, 4))).toBeNull()
    expect(timeLeftWithFiles(null, up(0, 8))).toBeNull()
  })
  it('nothing left by the bytes while files are still being made: the files’ time', () => {
    expect(timeLeftWithFiles(0, up(10, 8))).toBeCloseTo(2.4, 9)
    expect(timeLeftWithFiles(0, up(0, 8))).toBe(0)
  })
  it('a count that is no count adds nothing', () => {
    expect(timeLeftWithFiles(30, up(-5, 4))).toBe(30)
    expect(timeLeftWithFiles(30, up(Number.NaN, 4))).toBe(30)
  })
})
