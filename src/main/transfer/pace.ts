// How fast a batch can go (v12.2 D, F). Google Drive takes a new file in about 1.7 s whatever its size, so a list of
// small files is limited by how many are on their way at once, not by the line: measured on the real vault (240 files
// of 30-70 KB, 2026-12-05), 4 at once gave 2.35 files/s, 8 gave 4.19, and 16 began to draw Google's rate-limit answers.
// Large files are limited by the line, and more of them at once only takes more memory. So a list copy sends 8 at once
// when its files are small on average and 4 otherwise, and the time left of an upload counts each file as a piece of
// work of its own beside its bytes.
import type { TransferDirection } from '../../shared/types'

const MiB = 1024 * 1024

/** A list copy whose files are smaller than this on average sends 8 at once. */
export const SMALL_AVERAGE_BYTES = 16 * MiB

/**
 * What one uploaded file counts for in the time left, as bytes, by the number of files on their way at once: the fixed
 * time Google Drive takes per file (0.40 s at 4, about 0.23 s at 8) at the 13 MB/s the line gives.
 */
export const FILE_WORK_BYTES = { 4: 5 * MiB, 8: 3 * MiB } as const

/**
 * How many files a list copy sends at once: 8 when the files it sends are under SMALL_AVERAGE_BYTES on average, else 4.
 * A list with no file, or with a size that is none, stays at 4.
 */
export function transfersFor(sizes: readonly number[]): 4 | 8 {
  if (sizes.length === 0) return 4
  let total = 0
  for (const size of sizes) {
    if (!Number.isFinite(size) || size < 0) return 4
    total += size
  }
  return total / sizes.length < SMALL_AVERAGE_BYTES ? 8 : 4
}

/**
 * The work one file adds to its bytes in the time left of a batch (eta.ts), for a job that sends `transfers` files at
 * once (1: a file copied alone, which weighs as at 4). Only an upload to the vault has it: a download's time left is
 * its bytes alone.
 */
export function fileWorkBytes(direction: TransferDirection, transfers: number): number {
  if (direction !== 'up') return 0
  return transfers >= 8 ? FILE_WORK_BYTES[8] : FILE_WORK_BYTES[4]
}
