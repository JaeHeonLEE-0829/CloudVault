// How fast a batch can go, and how its files are grouped into jobs (v12.2 D, F; v13 B3). Google Drive takes a new file
// in about 2 s whatever its size, so a list of small files is limited by how many are on their way at once, not by the
// line. Large files are limited by the line, and each one sent in chunks holds a 128 MiB buffer.
//
// Measured on the real vault (2026-12-08, raw\2026-12-08-v13\measure-report.md): small uploads 8 at once 3.80 files/s;
// 16 at once with the faster Drive pacer 7.26; 32 at once 12.43. Small downloads 8 at once 6.57 files/s, 16 at once
// 13.05. Large uploads 4 at once 9.15 MiB/s (nothing faster was measured).
//
// So a batch's files go in two kinds of list copy (send.ts): files under SMALL_FILE_BYTES many at once, by the
// performance level; the others 4 at once at every level. The split is by each file, not by the average of a list
// (as it was in v12.2): at 16 or 32 at once a list that is small on average could otherwise hold 16 or 32 large files,
// each with its 128 MiB buffer (2-4 GiB). With the split the buffers are 4 x 128 MiB at every level.
import type { TransferDirection } from '../../shared/types'
import type { PerfLevel } from '../../shared/uiPrefs'

const MiB = 1024 * 1024

/**
 * A file of at least this size is sent with the large files, 4 at once. It is rclone's own limit above which an upload
 * to Google Drive goes in chunks (`--drive-upload-cutoff`, 8 MiB), which is what takes the 128 MiB buffer.
 */
export const SMALL_FILE_BYTES = 8 * MiB

/** How many large files go at once, at every level. */
export const BIG_TRANSFERS = 4

/** How many small files go at once, by level and direction (downloads stay at 16: 32 could pass Google's 27 downloads a second). */
const SMALL_TRANSFERS: Record<PerfLevel, Record<TransferDirection, number>> = {
  normal: { up: 8, down: 8 },
  fast: { up: 16, down: 16 },
  max: { up: 32, down: 16 }
}

export function smallTransfers(level: PerfLevel, direction: TransferDirection): number {
  return (SMALL_TRANSFERS[level] ?? SMALL_TRANSFERS.fast)[direction]
}

/** Whether a file goes with the large ones. A size that is none does too (it is sent the careful way). */
export function isBigFile(size: number): boolean {
  return !Number.isFinite(size) || size < 0 || size >= SMALL_FILE_BYTES
}

/**
 * The seconds one file takes however small it is, by direction and by the number of files on their way at once
 * (1 / the files a second measured). 4 at once is the 12-05 value; a file copied alone (1) also pays for its own job.
 */
export const SECONDS_PER_FILE: Record<TransferDirection, Record<number, number>> = {
  up: { 1: 2, 4: 0.42, 8: 0.26, 16: 0.14, 32: 0.08 },
  down: { 1: 1.2, 4: 0.3, 8: 0.152, 16: 0.077, 32: 0.077 }
}

/** SECONDS_PER_FILE for a job that sends `transfers` files at once; a number that was not measured counts as the next measured one below it. */
export function secondsPerFile(direction: TransferDirection, transfers: number): number {
  const table = SECONDS_PER_FILE[direction]
  let best = table[1]
  for (const n of [4, 8, 16, 32]) if (transfers >= n) best = table[n]
  return best
}

/** Seconds per byte before anything is known of the line: 9.15 MiB/s up (4 large files at once), 30 MiB/s down. */
export const SECONDS_PER_BYTE: Record<TransferDirection, number> = {
  up: 1 / (9.15 * MiB),
  down: 1 / (30 * MiB)
}
