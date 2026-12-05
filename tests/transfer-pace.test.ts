// v12.2 F / D: how many files one list copy sends at once, and what one file weighs in the time left.
import { describe, expect, it } from 'vitest'
import { FILE_WORK_BYTES, SMALL_AVERAGE_BYTES, fileWorkBytes, transfersFor } from '../src/main/transfer/pace'

const MiB = 1024 * 1024

describe('transfersFor (F)', () => {
  it('uses the values of the design', () => {
    expect(SMALL_AVERAGE_BYTES).toBe(16 * MiB)
    expect(FILE_WORK_BYTES).toEqual({ 4: 5 * MiB, 8: 3 * MiB })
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

describe('fileWorkBytes (D)', () => {
  it('an uploaded file weighs 5 MB at 4 transfers and 3 MB at 8', () => {
    expect(fileWorkBytes('up', 4)).toBe(5 * MiB)
    expect(fileWorkBytes('up', 8)).toBe(3 * MiB)
  })
  it('a file copied alone weighs as at 4', () => {
    expect(fileWorkBytes('up', 1)).toBe(5 * MiB)
  })
  it('a downloaded file weighs nothing: the time left of a download is its bytes, as before', () => {
    expect(fileWorkBytes('down', 4)).toBe(0)
    expect(fileWorkBytes('down', 8)).toBe(0)
  })
})
