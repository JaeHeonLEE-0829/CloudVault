// What the queue remembers about a batch while the app runs, beside its saved state (v12.2 C, E): the verdicts of its
// content comparisons, how long its pre-checks and its sending took, and the most files it sent at once. Kept in
// memory only and dropped when the batch ends; after a restart a batch starts with none of it.
import { formatBytes } from '../../shared/formatBytes'
import type { TransferBatch } from '../../shared/types'
import type { Verdicts } from './scan'

export type BatchTiming = {
  /** The content verdicts of the batch's latest pre-check (scan.ts): the next pre-check compares only what changed. */
  verdicts: Verdicts
  /** The time of every pre-check of the batch, added up. */
  checkMs: number
  /** The time of every send of the batch, added up. */
  sendMs: number
  /** The most files a copy job of the batch sent at once (1: files copied alone; 0: nothing was copied). */
  transfers: number
}

export function newTiming(): BatchTiming {
  return { verdicts: new Map(), checkMs: 0, sendMs: 0, transfers: 0 }
}

const DIRECTION = { up: '올리기', down: '내려받기' } as const
const STATUS: Partial<Record<TransferBatch['status'], string>> = { done: '완료', failed: '실패', cancelled: '취소' }

const seconds = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1)

/**
 * The app.log line of a batch that ended (done, failed or cancelled). Numbers only: it names neither the batch nor
 * any file or folder. The files are those sent of those there were to send, as the transfer screens count them.
 */
export function batchEndLine(b: TransferBatch, t: BatchTiming): string {
  const toSend = Math.max(0, b.plannedFiles - b.skipped)
  return (
    `전송 묶음 끝: ${DIRECTION[b.direction]} ${STATUS[b.status] ?? b.status} 파일 ${b.doneFiles}/${toSend}개 · ${formatBytes(b.doneBytes)}` +
    ` · 확인 ${seconds(t.checkMs)}초 · 보내기 ${seconds(t.sendMs)}초 · 동시 ${t.transfers}`
  )
}
