// The thumbnail progress of the vault screen (v13.1 A3): what was asked for and what has been answered, and the small
// log of finished ones. Pure; counted in the renderer from the requests it sent and the results that arrived. Kept in
// the window only (never written to app.log).
import type { ThumbOutcome } from '../../../shared/types'

export const THUMB_LOG_MAX = 30

export type ThumbLogLine = { id: number; name: string; outcome: ThumbOutcome; ms?: number }

export type ThumbProgress = {
  /** Keys asked for in the latest request and not answered yet. */
  pending: ReadonlySet<string>
  /** Answered since the round began (a round ends when nothing is pending). */
  done: number
  log: readonly ThumbLogLine[]
  nextId: number
  /**
   * v13.2 T3: the rest of the folder made in the background: how many were asked for and how many of them answered.
   * Counts only (the list can hold 20,000 files); 0 / 0 when no background round is under way.
   */
  bgTotal: number
  bgDone: number
}

export const NO_PROGRESS: ThumbProgress = { pending: new Set(), done: 0, log: [], nextId: 1, bgTotal: 0, bgDone: 0 }

/**
 * A request naming `keys` (every row in view still without an answer) replaces what was waiting: what the main process
 * dropped is no longer counted. An empty request ends the round.
 */
export function progressAsk(p: ThumbProgress, keys: readonly string[]): ThumbProgress {
  if (keys.length === 0 && p.pending.size === 0 && p.done === 0) return p
  return { ...p, pending: new Set(keys), done: keys.length === 0 ? 0 : p.done }
}

/** Forgets the round (another folder, another tile size, switched off); the log stays. */
export const progressReset = (p: ThumbProgress): ThumbProgress =>
  p.pending.size === 0 && p.done === 0 && p.bgTotal === 0 ? p : { ...p, pending: new Set(), done: 0, bgTotal: 0, bgDone: 0 }

/** v13.2 T3: a background list of `total` files was sent (it replaces the one before); 0 ends the background round. */
export const progressBgAsk = (p: ThumbProgress, total: number): ThumbProgress =>
  p.bgTotal === total && p.bgDone === 0 ? p : { ...p, bgTotal: Math.max(0, total), bgDone: 0 }

/** `background`: the answer is for the background list (counted there, logged like the others). */
export type ThumbAnswer = { key: string; name: string; outcome: ThumbOutcome | undefined; ms?: number; background?: boolean }

/**
 * Results that arrived (events and the immediate answers alike). One without an outcome counts but has no log line.
 * The log is added to once per call, with the last THUMB_LOG_MAX lines only (review S1: never copied per answer).
 */
export function progressAnswer(p: ThumbProgress, answers: readonly ThumbAnswer[]): ThumbProgress {
  if (answers.length === 0) return p
  const pending = new Set(p.pending)
  let done = p.done
  let bgDone = p.bgDone
  const lines: { name: string; outcome: ThumbOutcome; ms?: number }[] = []
  for (const a of answers) {
    if (a.background) {
      if (p.bgTotal > 0) bgDone++
    } else if (pending.delete(a.key)) done++
    if (a.outcome !== undefined) lines.push({ name: a.name, outcome: a.outcome, ...(a.ms === undefined ? {} : { ms: a.ms }) })
  }
  const { log, nextId } = appendLog(p, lines)
  // The background round ends when every file of its list has answered.
  const bgOver = p.bgTotal > 0 && bgDone >= p.bgTotal
  return { pending, done: pending.size === 0 ? 0 : done, log, nextId, bgTotal: bgOver ? 0 : p.bgTotal, bgDone: bgOver ? 0 : bgDone }
}

/**
 * v13.2 (review S1): `done` background answers counted in main, with the last few of them for the log (no pictures,
 * no per-file events). Ignored while no background round is under way.
 */
export function progressBgAnswer(p: ThumbProgress, done: number, lines: readonly { name: string; outcome: ThumbOutcome; ms?: number }[]): ThumbProgress {
  if (p.bgTotal === 0 || !(done > 0)) return p
  const { log, nextId } = appendLog(p, lines)
  const bgDone = p.bgDone + done
  const bgOver = bgDone >= p.bgTotal
  return { ...p, log, nextId, bgTotal: bgOver ? 0 : p.bgTotal, bgDone: bgOver ? 0 : bgDone }
}

/** The log with `lines` added at its end, kept to THUMB_LOG_MAX: one copy, whatever the number of lines. */
function appendLog(p: ThumbProgress, lines: readonly { name: string; outcome: ThumbOutcome; ms?: number }[]): { log: readonly ThumbLogLine[]; nextId: number } {
  if (lines.length === 0) return { log: p.log, nextId: p.nextId }
  const skipped = Math.max(0, lines.length - THUMB_LOG_MAX)
  const fresh = lines.slice(skipped).map((l, i) => ({ id: p.nextId + skipped + i, ...l }))
  const log = [...p.log.slice(Math.max(0, p.log.length + fresh.length - THUMB_LOG_MAX)), ...fresh]
  return { log, nextId: p.nextId + lines.length }
}

export const progressTotal = (p: ThumbProgress): number => p.done + p.pending.size
/** What the line counts: the rows in view first; only while none is left, the background list (quieter). */
export const progressMode = (p: ThumbProgress): 'view' | 'background' | null =>
  p.pending.size > 0 ? 'view' : p.bgTotal > 0 ? 'background' : null
export const progressVisible = (p: ThumbProgress): boolean => progressMode(p) !== null
/** 0…1 */
export const progressRatio = (p: ThumbProgress): number => {
  if (progressMode(p) === 'background') return p.bgDone / p.bgTotal
  return progressTotal(p) === 0 ? 0 : p.done / progressTotal(p)
}
export const progressText = (p: ThumbProgress): string =>
  progressMode(p) === 'background' ? `미리 만드는 중 ${p.bgDone} / ${p.bgTotal}` : `썸네일 ${p.done} / ${progressTotal(p)}`

/** v13.2: Google refused thumbnail reads three times in a row and none are read for a minute (vault:thumbPause). */
export const PAUSE_TEXT = 'Google 이 요청을 잠시 막아 1분 뒤 이어 만듭니다.'
/** Whether the pause sentence shows: reads are stopped (`until` still ahead) while thumbnails are being waited for. */
export const pauseShown = (p: ThumbProgress, until: number | null, now: number): boolean => progressVisible(p) && until !== null && until > now

export const OUTCOME_TEXT: Record<ThumbOutcome, string> = {
  made: '만듦',
  stored: '저장된 것',
  none: '없음',
  timeout: '시간 초과',
  failed: '만들지 못함'
}

/** One line of the log: the name, what came of it and, when it was made or given up on, how long it took. */
export function logLineText(l: ThumbLogLine): string {
  const time = l.ms === undefined ? '' : ` · ${l.ms < 100 ? '0.1초 미만' : `${(l.ms / 1000).toFixed(1)}초`}`
  return `${l.name} — ${OUTCOME_TEXT[l.outcome]}${time}`
}

/** The last piece of a vault path. */
export const thumbName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
