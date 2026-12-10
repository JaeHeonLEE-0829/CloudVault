// v13.6 T2: what the transfer list says about the moves and merges inside the vault (the main process's `VaultJob`s):
// the row's name, place, status line, bar, notes and buttons, and the rule of [끝난 항목 지우기]. Pure functions, so they
// can be tested without a window; TransfersScreen.tsx draws them with TransferBlock.
import type { MoveReport, VaultJob } from '../../../shared/types'
import { formatCount } from '../format'
import type { Tone } from '../ui'
import { folderLabel } from './browserView'
import { formatElapsed, type LinePiece } from './transferView'

/** The mark of a job's row, and its accessible name. */
export const JOB_MARK = '⇄'
export const JOB_MARK_LABEL = '보관함 안에서 옮기기'

/** The button that stops a running job. */
export const JOB_STOP_LABEL = '멈추기'

/** One muted line in the move dialog and the drag status of the vault screen while a move runs. */
export const MOVE_SEEN_IN_TRANSFERS = '전송 탭에서도 진행을 볼 수 있습니다.'

/** A job that is still going (a stop was asked for, and it has not ended yet, counts). */
export function jobActive(j: Pick<VaultJob, 'status'>): boolean {
  return j.status === 'running' || j.status === 'stopping'
}

/** '‘여행’' for one picked item, '‘여행’ 외 3개' for more. */
export function jobTitle(j: Pick<VaultJob, 'name' | 'count'>): string {
  const n = Math.max(0, j.count - 1)
  return n > 0 ? `‘${j.name}’ 외 ${formatCount(n)}개` : `‘${j.name}’`
}

/** Where it moves to, as the vault screen writes a folder ('보관함 맨 위' for the top). */
export function jobWhere(j: Pick<VaultJob, 'target'>): string {
  return folderLabel(j.target)
}

/** '옮기는 중' / '합치는 중' / '멈추는 중…' / '옮김' / '합침' / '멈춤' / '실패', and '(이어서)' behind it for a resumed one. */
export function jobStatusText(j: Pick<VaultJob, 'kind' | 'status' | 'resumed'>): string {
  const merge = j.kind === 'merge'
  let text: string
  switch (j.status) {
    case 'running':
      text = merge ? '합치는 중' : '옮기는 중'
      break
    case 'stopping':
      text = '멈추는 중…'
      break
    case 'done':
      text = merge ? '합침' : '옮김'
      break
    case 'stopped':
      text = '멈춤'
      break
    case 'failed':
      text = '실패'
      break
  }
  return j.resumed ? `${text} (이어서)` : text
}

const TONE: Record<VaultJob['status'], Tone> = { running: 'info', stopping: 'info', done: 'ok', failed: 'danger', stopped: 'neutral' }

/** The tone of the status and of the bar, as the batches use them. */
export function jobTone(j: Pick<VaultJob, 'status'>): Tone {
  return TONE[j.status]
}

/** '3.4' -> '초당 3.4개'. */
export function jobRateText(rate: number): string {
  return `초당 ${rate.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}개`
}

/**
 * Line 3: status · picked items done (two or more) · items that went (when it differs from the picked ones that went
 * all the way, and for a merge) · rate · the time so far ('1분 50초째', while it goes) or taken ('12초 걸림').
 * `now`: the clock, ticking each second while the job is active.
 */
export function jobPieces(j: VaultJob, now: number = Date.now()): LinePiece[] {
  const out: LinePiece[] = [{ key: 'status', text: jobStatusText(j), tone: jobTone(j) }]
  if (j.count >= 2) out.push({ key: 'files', text: `${formatCount(j.done)} / ${formatCount(j.count)}개` })
  if (j.moved !== j.done || j.kind === 'merge') out.push({ key: 'detail', text: `${formatCount(j.moved)}개 옮김` })
  if (j.rate !== undefined && j.rate > 0) out.push({ key: 'speed', text: jobRateText(j.rate) })
  if (jobActive(j)) {
    out.push({ key: 'left', text: `${formatElapsed(now - j.startedAt)}째` })
  } else if (j.endedAt !== undefined) {
    out.push({ key: 'left', text: `${formatElapsed(j.endedAt - j.startedAt)} 걸림` })
  }
  return out
}

/**
 * Line 2: `done / count` for two or more picked items; moving stripes while one item is being moved; none once that one
 * has ended (the status says how it went). `percent` is whole, 0..100.
 */
export function jobBar(j: Pick<VaultJob, 'count' | 'done' | 'status'>): { value?: number; indeterminate?: boolean; percent?: string } | null {
  if (j.count >= 2) {
    const value = Math.min(100, Math.max(0, (j.done / j.count) * 100))
    return { value, percent: `${Math.floor(value)}%` }
  }
  return jobActive(j) ? { indeterminate: true } : null
}

/** Under line 3: where a failed job stopped and why, the folders it could not empty, and what a stop leaves. */
export function jobNotes(j: Pick<VaultJob, 'status' | 'failedName' | 'error' | 'kept'>): string[] {
  const out: string[] = []
  if (j.status === 'failed') {
    if (j.failedName) out.push(j.error ? `‘${j.failedName}’에서 멈췄습니다: ${j.error}` : `‘${j.failedName}’에서 멈췄습니다`)
    else if (j.error) out.push(j.error)
  }
  if (j.kept !== undefined && j.kept > 0) out.push(`비우지 못해 남겨 둔 폴더 ${formatCount(j.kept)}개`)
  if (j.status === 'stopped') out.push('멈추기 전에 옮긴 것은 그대로 있습니다.')
  return out
}

/** The stop button: shown while the job is active, switched off (busy) once the stop was asked for. */
export function jobStopButton(j: Pick<VaultJob, 'status'>): { disabled: boolean } | null {
  if (j.status === 'running') return { disabled: false }
  if (j.status === 'stopping') return { disabled: true }
  return null
}

/** '‘여행’ 외 3개 멈추기': every row has the button, so each one says whose it is. */
export function jobStopAriaLabel(j: Pick<VaultJob, 'name' | 'count'>): string {
  return `${jobTitle(j)} ${JOB_STOP_LABEL}`
}

/** The jobs in the order of the list: those still going first (as given), then the finished ones (as given). */
export function jobsSplit(jobs: readonly VaultJob[]): { active: VaultJob[]; finished: VaultJob[] } {
  return { active: jobs.filter(jobActive), finished: jobs.filter((j) => !jobActive(j)) }
}

/** The jobs that ended and can be cleared. */
export function finishedJobs(jobs: readonly VaultJob[]): number {
  return jobs.filter((j) => !jobActive(j)).length
}

/**
 * [끝난 항목 지우기]: enabled when the queue has a finished batch or there is a finished job; it asks the queue to clear
 * only when it has something finished (a queue that could not be read refuses every change), and the jobs likewise.
 */
export function clearPlan(queueHasFinished: boolean, jobs: readonly VaultJob[]): { enabled: boolean; queue: boolean; jobs: boolean } {
  const j = finishedJobs(jobs) > 0
  return { enabled: queueHasFinished || j, queue: queueHasFinished, jobs: j }
}

/** The count beside the card's heading: batches and jobs. */
export function itemCount(batches: number, jobs: number): number {
  return batches + jobs
}

/** Beside the heading of the card that holds batches and jobs. */
export const CARD_TITLE = '앱으로 올리기·내려받기·옮기기'

/** What the vault screen says when a move was stopped by [멈추기]: the items that went (a merge's children included) stay where they went. */
export function stoppedMoveLine(r: Pick<MoveReport, 'moved' | 'done'>): string {
  return `멈췄습니다. ${formatCount(r.done ? r.done.items : r.moved)}개를 옮겼습니다.`
}

/** The move that is going now (one runs at a time): the first job that is running or being stopped. */
export function runningJob<T extends Pick<VaultJob, 'status'>>(jobs: readonly T[] | null | undefined): T | null {
  return (jobs ?? []).find(jobActive) ?? null
}

/** The label of the stop button of a move dialog or status line: '멈추기', and '멈추는 중…' once the stop was asked for. */
export function jobStopText(status: VaultJob['status']): string {
  return status === 'stopping' ? '멈추는 중…' : JOB_STOP_LABEL
}

/** A stopped move with a choice: the line of what was done already counts the items, so the count is said once. */
export function stoppedChoiceLine(said: string): string {
  return `멈췄습니다. ${said}`
}

/** 앱에서 열기 found its folder gone: the parent is shown instead, and the screen says so once. */
export const FOLDER_GONE_NOTE = '그 폴더가 지금은 없습니다. 위 폴더를 보여 드립니다.'
