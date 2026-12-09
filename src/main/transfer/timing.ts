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
  /**
   * v13 B1: the time left the batch showed when its progress first reached 25, 50 and 75 percent, with the moment
   * (ms of a monotonic clock). When the batch is done, the line says how far each was from the time it really took.
   * Only of the batch's last run: a run that was cut (a pause, a restart of rclone) starts them anew.
   */
  marks?: EtaMark[]
}

export type EtaMark = { percent: 25 | 50 | 75; shown: number; at: number }

const MARKS = [25, 50, 75] as const

export function newTiming(): BatchTiming {
  return { verdicts: new Map(), checkMs: 0, sendMs: 0, transfers: 0 }
}

/** A run starts to send: the marks of an earlier run say nothing about this one. */
export function clearMarks(t: BatchTiming): void {
  delete t.marks
}

/**
 * A progress read of a running batch: `percent` (0..100) of it is sent and `shown` seconds are shown as left (null:
 * none) at `now`. Each of 25, 50 and 75 is noted once, at the first read at or past it that shows a value.
 */
export function noteProgress(t: BatchTiming, percent: number, shown: number | null, now: number): void {
  if (shown === null || !Number.isFinite(shown) || !Number.isFinite(percent)) return
  for (const mark of MARKS) {
    if (percent < mark) break
    const marks = (t.marks ??= [])
    // Past the next mark already (a batch of one small file): the read says nothing about the earlier one.
    if (!marks.some((m) => m.percent === mark) && percent < mark + 25) marks.push({ percent: mark, shown, at: now })
  }
}

/**
 * ' · 남은 시간 오차 25% +12% · 50% -3% · 75% +40%': for each noted mark, how far the shown time left was from the
 * time the batch then really took to its end (`endedAt`, same clock), in percent of that time; + is too long. ''
 * without marks. A real rest of under 2 seconds is left out: a percentage of it says nothing.
 */
export function etaErrorText(t: BatchTiming, endedAt: number): string {
  const parts: string[] = []
  for (const m of t.marks ?? []) {
    const real = (endedAt - m.at) / 1000
    if (!(real >= 2)) continue
    const off = Math.round(((m.shown - real) / real) * 100)
    parts.push(`${m.percent}% ${off >= 0 ? '+' : ''}${off}%`)
  }
  return parts.length ? ` · 남은 시간 오차 ${parts.join(' · ')}` : ''
}

const DIRECTION = { up: '올리기', down: '내려받기' } as const
const STATUS: Partial<Record<TransferBatch['status'], string>> = { done: '완료', failed: '실패', cancelled: '취소' }

const seconds = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1)

/**
 * The app.log line of a batch that ended (done, failed or cancelled). Numbers only: it names neither the batch nor
 * any file or folder. The files are those sent of those there were to send, as the transfer screens count them.
 * `endedAt` (ms of the clock the marks were noted with): a batch that is done also says how far its time left was off.
 */
export function batchEndLine(b: TransferBatch, t: BatchTiming, endedAt?: number): string {
  const toSend = Math.max(0, b.plannedFiles - b.skipped)
  return (
    `전송 묶음 끝: ${DIRECTION[b.direction]} ${STATUS[b.status] ?? b.status} 파일 ${b.doneFiles}/${toSend}개 · ${formatBytes(b.doneBytes)}` +
    ` · 확인 ${seconds(t.checkMs)}초 · 보내기 ${seconds(t.sendMs)}초 · 동시 ${t.transfers}` +
    // v13 B1: only of a batch that was sent to its end (of one that failed or was cancelled the real time left is not known).
    (b.status === 'done' && endedAt !== undefined ? etaErrorText(t, endedAt) : '')
  )
}
