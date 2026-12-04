// Counting rules of a batch: what a run plans, what it counts as already sent, how rclone's stats turn into
// the batch's progress, which names are shown as failed. Pure functions over a batch and its run.
import path from 'node:path'
import { transferringOf } from '../rclone/stats'
import type { Blocker } from './blocks'
import { newEta, nextEta, type EtaState } from './eta'
import type { Reach } from './offline'
import type { Routed } from './route'
import type { ScanResult } from './scan'
import type { TransferBatch } from '../../shared/types'

/** The parts of core/stats the queue reads. */
export type RcStats = {
  bytes?: number
  transfers?: number
  speed?: number
  eta?: number | null
  errors?: number
  lastError?: string
  transferring?: unknown[]
}

/** One run of a batch. */
export type Run = {
  /** Stats group of every job of the run. */
  group: string
  /** What earlier runs of the batch sent. */
  baseFiles: number
  baseBytes: number
  /** Errors and transfers in the group's stats at the last read. */
  errors: number
  transfers: number
  /** Bytes of the files this run sends, as they are and as rclone counts them (encrypted, for uploads). */
  sendBytes: number
  countedBytes: number
  /**
   * Bytes of the files this run holds back (a conflict it asks about, a 'keepBoth' file whose name was taken): they
   * stay in the batch's plannedBytes, but this run does not send them, so they are not part of its time left.
   */
  heldBytes: number
  failedNames: Set<string>
  error?: string
  /** An error that reaches beyond this run (blocks.ts). */
  blocker?: Blocker
  /** Google Drive's answer to the question a job asked when it ended with a network error; the queue does not ask again. */
  reach?: Reach
  /** The run ended before its batch did: the batch was cancelled, the queue paused or the lane blocked. */
  cut?: boolean
  /**
   * rclone went away during the run: a job of the run could no longer be followed, or the run ended with an error and
   * another rclone process answers now.
   */
  lost?: boolean
  listFiles: string[]
  /** The batch's time left as this run measures it (eta.ts); made at the run's first progress, so every run starts afresh. */
  eta?: EtaState
}

/** Most names of failed files a batch keeps. */
export const MAX_FAILED_NAMES = 20
/** Most files a running batch shows as being sent now; the others are only counted (currentMore). */
export const MAX_CURRENT = 4

/** rclone crypt: a 32-byte header, then the data in blocks of up to 64 KiB, each with a 16-byte tag. */
export function encryptedSize(size: number): number {
  return 32 + size + 16 * Math.ceil(size / 65536)
}

export function missingError(names: string[]): string {
  return names.length === 1
    ? `보낼 항목을 찾을 수 없습니다: ${names[0]}`
    : `보낼 항목 ${names.length}개를 찾을 수 없습니다: ${names[0]} 외`
}

/** The first pre-check fixes what the batch is about; later runs (after a restart) keep those numbers. */
export function plan(batch: TransferBatch, scan: ScanResult): void {
  if (batch.scannedAt !== undefined) return
  const identical = new Set(scan.identical)
  let bytes = 0
  for (const g of scan.groups) for (const f of g.files) if (!identical.has(f.rel)) bytes += f.size
  batch.scannedAt = Date.now()
  // A picked item that is gone counts as one file that could not be sent.
  batch.plannedFiles = scan.totalFiles + scan.missing.length
  batch.plannedBytes = bytes
  batch.skipped = scan.identical.length
}

/** The numbers a run starts from, and the names it already knows to have failed. */
export function beginSend(batch: TransferBatch, scan: ScanResult, run: Run, { sends, unsent, ask }: Routed): void {
  let bytes = 0
  let counted = 0
  for (const { f } of sends) {
    bytes += f.size
    counted += batch.direction === 'up' ? encryptedSize(f.size) : f.size
  }
  const held = [...unsent, ...ask]
  const heldBytes = held.reduce((n, f) => n + f.size, 0)
  run.sendBytes = bytes
  run.countedBytes = counted
  run.heldBytes = heldBytes
  // What is neither skipped, missing, still to send nor held back was sent by an earlier run: it is
  // identical now, or, for 'keepBoth', on the receiving side under its recorded name.
  run.baseFiles = Math.max(0, batch.plannedFiles - batch.skipped - scan.missing.length - sends.length - held.length)
  run.baseBytes = Math.max(0, batch.plannedBytes - bytes - heldBytes)
  batch.doneFiles = run.baseFiles
  batch.doneBytes = run.baseBytes
  for (const name of scan.missing) addFailedName(run, name)
  for (const f of unsent) addFailedName(run, f.rel)
  if (scan.missing.length) run.error = missingError(scan.missing)
}

/**
 * rclone's stats of the run's group, as the batch's numbers (the caller announces the change). `now` is a monotonic
 * clock in ms. The time left is the batch's own (eta.ts), not rclone's eta, which only knows the item it copies now.
 */
export function applyProgress(batch: TransferBatch, run: Run, stats: RcStats, now: number = performance.now()): void {
  batch.doneFiles = run.baseFiles + (stats.transfers ?? 0)
  // rclone counts an upload's encrypted bytes: shown as the same share of the files' own bytes. When
  // everything has gone the share is exactly 1.
  const share = run.countedBytes ? (stats.bytes ?? 0) / run.countedBytes : 0
  batch.doneBytes = Math.min(batch.plannedBytes, run.baseBytes + Math.floor(share * run.sendBytes))
  batch.speed = stats.speed ?? 0
  run.eta ??= newEta()
  // What this run holds back is not on its way: the time left is that of what the run sends.
  batch.eta = nextEta(run.eta, now, batch.doneBytes, Math.max(0, batch.plannedBytes - run.heldBytes))
  // rclone names a file by its path below the group's sending folder ('folder/file.bin'); the file's own
  // name is shown.
  const moving = transferringOf(stats)
  batch.current = moving
    .slice(0, MAX_CURRENT)
    .map((t) => ({ name: path.posix.basename(t.name), percent: Math.floor(t.percentage) }))
  if (moving.length > MAX_CURRENT) batch.currentMore = moving.length - MAX_CURRENT
  else delete batch.currentMore
  run.errors = stats.errors ?? 0
  run.transfers = stats.transfers ?? 0
}

export function addFailedName(run: Run, name: string): void {
  if (run.failedNames.size < MAX_FAILED_NAMES) run.failedNames.add(name)
}

/** The batch leaves 'running': the files it was sending at the moment (applyProgress) go with it. */
export function notSending(batch: TransferBatch): void {
  delete batch.current
  delete batch.currentMore
}

/** What had to be sent and was not counted. */
export function failedCount(batch: TransferBatch): number {
  return Math.max(0, batch.plannedFiles - batch.doneFiles - batch.skipped)
}
