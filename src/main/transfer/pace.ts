// How fast a batch can go (v12.2 D, F). Google Drive takes a new file in about 1.7 s whatever its size, so a list of
// small files is limited by how many are on their way at once, not by the line: measured on the real vault (240 files
// of 30-70 KB, 2026-12-05), 4 at once gave 2.35 files/s, 8 gave 4.19, and 16 began to draw Google's rate-limit answers.
// Large files are limited by the line, and more of them at once only takes more memory. So a list copy sends 8 at once
// when its files are small on average and 4 otherwise, and the time left of an upload is never less than its files
// left take at those rates.
import type { TransferDirection } from '../../shared/types'

const MiB = 1024 * 1024

/** A list copy whose files are smaller than this on average sends 8 at once. */
export const SMALL_AVERAGE_BYTES = 16 * MiB

/** The seconds one uploaded file takes however small it is, by the number of files on their way at once (1 / the files a second above). */
export const SECONDS_PER_FILE = { 4: 0.42, 8: 0.24 } as const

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

/** SECONDS_PER_FILE for a job that sends `transfers` files at once (1: a file copied alone, which counts as at 4). */
export function secondsPerFile(transfers: number): number {
  return transfers >= 8 ? SECONDS_PER_FILE[8] : SECONDS_PER_FILE[4]
}

/**
 * The time left of a batch to show, in seconds: `bytesSeconds` is what its bytes say (eta.ts; null while that is not
 * known). An upload to the vault takes at least its files left times the seconds Google Drive takes for each, so many
 * small files after a few large ones no longer show seconds for minutes. The files never show on their own: without a
 * value of the bytes there is none. A slow or limited line (the bytes say more) and a download are the bytes' value.
 */
export function timeLeftWithFiles(
  bytesSeconds: number | null,
  at: { direction: TransferDirection; filesLeft: number; transfers: number }
): number | null {
  if (bytesSeconds === null || at.direction !== 'up') return bytesSeconds
  const files = Number.isFinite(at.filesLeft) ? Math.max(0, at.filesLeft) : 0
  return Math.max(bytesSeconds, files * secondsPerFile(at.transfers))
}
