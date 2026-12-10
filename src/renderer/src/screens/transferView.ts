// What the transfers screen shows: the text and numbers of a batch's row (and the files it sends right now), its
// buttons, the notices above the list, the menu note and the check of the speed-limit fields. Pure functions, so
// they can be tested without a window; TransfersScreen.tsx draws them. The X: section has its own: xdriveView.ts.
import type { ExtractJob, TransferBatch, TransferState, VaultJob } from '../../../shared/types'
import { formatBytes, formatCount, formatSpeed, formatTimeLeft } from '../format'
import type { Tone } from '../ui'

export type BatchAction = 'moveToFront' | 'cancel' | 'choose' | 'retry'

export const ACTION_LABEL: Record<BatchAction, string> = {
  moveToFront: '맨 앞으로',
  cancel: '취소',
  choose: '선택하기',
  retry: '다시 시도'
}

/** Shown under a failed batch: a 'keepBoth' file whose new name another file took is not fixed by a retry. */
export const RETRY_HINT = '다시 시도해도 같은 파일이 남으면 그 파일을 다시 넣어 주세요.'

/** Names shown in the conflict dialog and next to [다시 시도]. */
const CONFLICT_NAMES = 10
const FAILED_NAMES = 5

/** The files the batch has to send: what it picked, less what it skipped. */
function filesToSend(b: TransferBatch): number {
  return Math.max(0, b.plannedFiles - b.skipped)
}

/**
 * How far the batch is, 0..100: the sent share of the planned bytes, or of the files to send when there are no bytes
 * to send (only empty files). A batch with nothing to send is complete. A batch that still has a file to send never
 * shows more than 99, whatever its status: its bytes can all be there while a file is not (a picked item that is
 * gone, an empty file that failed).
 */
export function batchPercent(b: TransferBatch): number {
  const toSend = filesToSend(b)
  const share = b.plannedBytes > 0 ? b.doneBytes / b.plannedBytes : toSend > 0 ? b.doneFiles / toSend : 1
  const percent = Math.min(100, Math.max(0, share * 100))
  return b.doneFiles < toSend ? Math.min(percent, 99) : percent
}

/** '120/193개': files sent / files the batch has to send (what it picked, less what it skipped). */
export function filesText(b: TransferBatch): string {
  return `${formatCount(b.doneFiles)}/${formatCount(filesToSend(b))}개`
}

/** The numbers mean something once the first pre-check has fixed them. */
export function showsProgress(b: TransferBatch): boolean {
  return b.scannedAt !== undefined
}

/** Every file the batch picked was already there. */
function allSkipped(b: TransferBatch): boolean {
  return b.plannedFiles > 0 && b.skipped === b.plannedFiles
}

/**
 * Whether the row draws its progress bar, percentage and file count: once the pre-check has fixed the numbers, but not
 * for a finished batch that skipped every file (its status line says so; '100% 0/0개' would say nothing).
 */
export function showsBar(b: TransferBatch): boolean {
  return showsProgress(b) && !(b.status === 'done' && allSkipped(b))
}

/** The reason the queue itself gives a batch whose files did not all arrive and that has no other reason. */
const ONLY_COUNT = /^(\d+)개 파일을 보내지 못했습니다\.$/

/**
 * A time left between two reads of the main process (v13 B1): the value it gave, less the time since. Without news
 * for COUNTDOWN_MAX_MS the value stands: a transfer that has stopped moving does not count itself down to nothing.
 */
export const COUNTDOWN_MAX_MS = 5000
export function countedDown(value: number | null | undefined, elapsedMs: number): number | null {
  if (value == null || !Number.isFinite(value) || value < 0) return null
  const passed = Math.min(COUNTDOWN_MAX_MS, Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0))
  return Math.max(0, value - passed / 1000)
}

/** How long a step has lasted, as the row says it: '5초', '1분 5초'. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}

/**
 * A step's name with what it counted ('PC 파일 세는 중 1,240개') and, from 2 s on, the seconds it has taken. The
 * seconds stay beside a count: one listing call answers at its end, so a count can stand still for a long while
 * ('보관함 목록 읽는 중 11개 · 4초') and the row must still be seen to move.
 */
function stepText(name: string, stage: NonNullable<TransferBatch['stage']>, now: number, unit = '개'): string {
  const ms = now - stage.since
  const took = ms >= 2000 ? ` · ${formatElapsed(ms)}` : ''
  if (stage.count !== undefined && stage.count > 0) return `${name} ${formatCount(stage.count)}${unit}${took}`
  return took ? `${name}${took}` : `${name}…`
}

/** 'scanning' without a comparison: the step the queue is in (P2). No step (restored, or not set yet): the plain text. */
function scanStageText(b: TransferBatch, now: number): string {
  const stage = b.stage
  if (!stage) return '확인 중…'
  const up = b.direction === 'up'
  switch (stage.kind) {
    case 'prepare':
      return stepText('준비 중', stage, now)
    case 'source':
      return stepText(up ? 'PC 파일 세는 중' : '보관함 목록 읽는 중', stage, now)
    case 'target':
      return stepText(up ? '보관함 목록 읽는 중' : 'PC 목록 읽는 중', stage, now)
    default:
      return '확인 중…'
  }
}

/** 'running': where the vault's encryption is in the path (every file of a batch goes through it), and the closing step. */
function sendStageText(b: TransferBatch, now: number): string {
  const stage = b.stage
  if (stage?.kind === 'send') return b.direction === 'up' ? '암호화하며 올리는 중' : '받으며 복호화하는 중'
  if (stage?.kind === 'folders') {
    return stage.total
      ? `빈 폴더 만드는 중 ${formatCount(stage.count ?? 0)} / ${formatCount(stage.total)}`
      : stepText('빈 폴더 만드는 중', stage, now)
  }
  return '진행 중'
}

/**
 * `checkLeft`: the seconds left of the content comparison as the row counts them down (the batch's own value when
 * none is given).
 */
export function statusText(
  b: TransferBatch,
  checkLeft: number | null | undefined = b.checking?.eta,
  now: number = Date.now()
): string {
  // [취소] was pressed and the job has not stopped yet: said at once, as stopping can take seconds.
  if (b.stopping && (b.status === 'scanning' || b.status === 'running')) return '취소하는 중…'
  switch (b.status) {
    case 'waiting':
      return '대기 중'
    case 'scanning':
      // v13 B1: the comparison shows its own time left ('비교 중 1,200 / 3,400 · 약 2분 10초').
      if (b.checking) {
        return (
          `비교 중 ${formatCount(b.checking.done)} / ${formatCount(b.checking.total)}` +
          (checkLeft != null && b.checking.done < b.checking.total ? ` · ${formatTimeLeft(checkLeft)}` : '')
        )
      }
      return scanStageText(b, now)
    case 'asking':
      if (b.dateOnly) return `답 필요: 날짜만 다른 파일 ${formatCount(b.dateOnly.count)}개`
      return `답 필요: 같은 이름 ${formatCount(b.conflicts?.length ?? 0)}개`
    case 'running':
      return sendStageText(b, now)
    case 'done':
      return allSkipped(b) ? `${formatCount(b.skipped)}개 모두 이미 있어 건너뜀` : '완료'
    case 'failed': {
      // The queue's own reason already counts the files: the count is said once.
      const counted = b.error ? ONLY_COUNT.exec(b.error) : null
      if (counted) return `실패: ${formatCount(Number(counted[1]))}개 파일을 보내지 못했습니다.`
      const head = b.failed > 0 ? `실패 ${formatCount(b.failed)}개` : '실패'
      const why = b.error || b.failedNames[0]
      return why ? `${head}: ${why}` : head
    }
    case 'cancelled':
      return '취소됨'
  }
}

const STATUS_TONE: Record<TransferBatch['status'], Tone> = {
  waiting: 'neutral',
  scanning: 'info',
  asking: 'warn',
  running: 'info',
  done: 'ok',
  failed: 'danger',
  cancelled: 'neutral'
}

export function statusTone(b: TransferBatch): Tone {
  return STATUS_TONE[b.status]
}

export function batchActions(b: TransferBatch): BatchAction[] {
  switch (b.status) {
    case 'waiting':
      return ['moveToFront', 'cancel']
    case 'scanning':
    case 'running':
      return ['cancel']
    case 'asking':
      return ['choose', 'cancel']
    case 'failed':
      return ['retry']
    default:
      return []
  }
}

/**
 * Whether a row's button is there but switched off: [취소] while the batch is already being cancelled (its job is
 * stopping), [맨 앞으로] for the batch that runs next in its lane anyway (`isFront`).
 */
export function actionDisabled(b: TransferBatch, action: BatchAction, isFront: boolean): boolean {
  if (action === 'cancel') return b.stopping === true && (b.status === 'scanning' || b.status === 'running')
  return action === 'moveToFront' && isFront
}

/** Every row has the same buttons, so each one says whose it is: '‘2024 여행’ 취소'. */
export function actionAriaLabel(b: TransferBatch, action: BatchAction): string {
  return `‘${b.name}’ ${ACTION_LABEL[action]}`
}

/** The waiting batch that runs next in each lane: [맨 앞으로] has nothing to do for it. */
export function frontIds(s: TransferState): Set<string> {
  const out = new Set<string>()
  for (const dir of ['up', 'down'] as const) {
    const next = s.batches.find((b) => b.direction === dir && b.status === 'waiting')
    if (next) out.add(next.id)
  }
  return out
}

/** The first names of a list and how many more there are. */
function preview(names: readonly string[], max: number, total = names.length): { names: string[]; more: number } {
  const shown = names.slice(0, max)
  return { names: shown, more: Math.max(0, total - shown.length) }
}

/** 'a, b, c, d, e 외 25개' — the failed files next to [다시 시도]; null when no name is known. */
export function failedNamesText(b: TransferBatch): string | null {
  if (b.failedNames.length === 0) return null
  // The batch keeps only some names; `failed` is the true count when it is the larger one.
  const p = preview(b.failedNames, FAILED_NAMES, Math.max(b.failed, b.failedNames.length))
  return `실패한 파일: ${p.names.join(', ')}${p.more > 0 ? ` 외 ${formatCount(p.more)}개` : ''}`
}

/** Files named in the one-line summary of a running batch; the unfolded list shows every one. */
export const CURRENT_SUMMARY = 4

/**
 * '지금 옮기는 파일: IMG_0412.jpg 80% · IMG_0413.jpg 10% · 외 2개' — under a running batch, while its files are
 * folded: the first CURRENT_SUMMARY of the files on their way and how many more there are. Null when it sends nothing
 * right now (also between two of its jobs, when the list is empty).
 */
export function currentFilesText(b: TransferBatch): string | null {
  if (!b.current?.length) return null
  const parts = b.current.slice(0, CURRENT_SUMMARY).map((f) => `${f.name} ${f.percent}%`)
  const more = Math.max(0, b.current.length - CURRENT_SUMMARY) + (b.currentMore ?? 0)
  if (more > 0) parts.push(`외 ${formatCount(more)}개`)
  return `지금 옮기는 파일: ${parts.join(' · ')}`
}

/** One file on its way, as the unfolded list of a running batch draws it (v13 B2). */
export type FileLine = {
  /** Its place and name: two files of one name can be on their way at once (from two folders). */
  key: string
  name: string
  percent: number
  /** '12.3 MB / 40.0 MB': sent of the size; null when rclone gave no size. */
  amount: string | null
  /** '3.2 MB/초', or '-' while it has none. */
  speed: string
}

/** Every file the batch is sending right now, each with its own numbers. Empty when it sends nothing right now. */
export function currentFileLines(b: Pick<TransferBatch, 'current'>): FileLine[] {
  return (b.current ?? []).map((f, i) => {
    const percent = Math.min(100, Math.max(0, Number.isFinite(f.percent) ? f.percent : 0))
    const sized = typeof f.size === 'number' && f.size > 0
    const sent = sized ? Math.min(f.size as number, Math.max(0, f.bytes ?? 0)) : 0
    return {
      key: `${i}:${f.name}`,
      name: f.name,
      percent,
      amount: sized ? `${formatBytes(sent)} / ${formatBytes(f.size as number)}` : null,
      speed: formatSpeed(f.speed)
    }
  })
}

/** How many files the batch has on their way in all (those listed and those only counted). */
export function currentCount(b: Pick<TransferBatch, 'current' | 'currentMore'>): number {
  return (b.current?.length ?? 0) + (b.currentMore ?? 0)
}

// ---------------------------------------------------------------------------
// v13.6 U: the compact block of a batch (and of a job, and of an X: file) and the table of its files
// ---------------------------------------------------------------------------

/** One piece of the muted third line of a block: 'status · files · bytes · speed · time left'. */
export type LinePiece = {
  key: 'status' | 'files' | 'bytes' | 'speed' | 'left' | 'detail'
  text: string
  /** Only the status piece has a tone of its own; the others are muted. */
  tone?: Tone
}

/**
 * Whether the block draws its thin bar and percentage. `showsBar` says whether the numbers are fixed; a batch that is
 * being checked (status 'scanning') shows none either: its status line says what is going on, and the numbers of an
 * earlier run would only mislead.
 */
export function blockBar(b: TransferBatch): boolean {
  return showsBar(b) && b.status !== 'scanning'
}

/**
 * The queue is paused and this batch has not finished: its row says so at once (TransferState.paused is set by [일시정지]
 * the moment it is pressed, while the batch itself goes back to 'waiting' only when its job has stopped, queue.ts pause()).
 * A batch that asks for the user's answer keeps its own words, and so does one being cancelled.
 */
export function heldByPause(b: Pick<TransferBatch, 'status' | 'stopping'>, paused: boolean | undefined): boolean {
  return paused === true && !b.stopping && (b.status === 'waiting' || b.status === 'scanning' || b.status === 'running')
}

/** What the status piece says of a batch held by the pause. */
export const PAUSED_TEXT = '일시정지됨'

/** The tone of the batch's bar (not an animated one while the queue is paused: it is neutral then). */
export function barTone(b: Pick<TransferBatch, 'status' | 'stopping'>, paused?: boolean): Tone {
  if (heldByPause(b, paused)) return 'neutral'
  return b.status === 'failed' ? 'danger' : b.status === 'done' ? 'ok' : b.status === 'running' ? 'info' : 'neutral'
}

/** '62%'. */
export function percentText(b: TransferBatch): string {
  return `${Math.floor(batchPercent(b))}%`
}

/** '120 / 193개': files sent / files the batch has to send. */
export function filesPieceText(b: TransferBatch): string {
  return `${formatCount(b.doneFiles)} / ${formatCount(filesToSend(b))}개`
}

/**
 * '1.2 GB / 3.4 GB': the bytes sent of the bytes planned. Null when no bytes were planned. A finished batch that sent
 * everything says the total once ('3.4 GB').
 */
export function bytesPieceText(b: TransferBatch): string | null {
  if (!(b.plannedBytes > 0)) return null
  const done = Math.min(b.plannedBytes, Math.max(0, b.doneBytes))
  if (b.status === 'done' && done >= b.plannedBytes) return formatBytes(b.plannedBytes)
  return `${formatBytes(done)} / ${formatBytes(b.plannedBytes)}`
}

/**
 * The pieces of a batch's third line, in order: the status (in its tone), the files, the bytes, the speed and the
 * time left. What does not apply is left out: files and bytes only where the bar is drawn, speed only while sending
 * and above 0, the time left only while sending (with `left` as the row counts it down; '계산 중' while unknown).
 */
export function batchPieces(
  b: TransferBatch,
  opts: { left?: number | null; checkLeft?: number | null; now?: number; paused?: boolean; hiddenFiles?: number } = {}
): LinePiece[] {
  const held = heldByPause(b, opts.paused)
  const out: LinePiece[] = [
    held
      ? { key: 'status', text: PAUSED_TEXT, tone: 'neutral' }
      : { key: 'status', text: statusText(b, opts.checkLeft === undefined ? b.checking?.eta : opts.checkLeft, opts.now), tone: statusTone(b) }
  ]
  if (blockBar(b)) {
    out.push({ key: 'files', text: filesPieceText(b) })
    const bytes = bytesPieceText(b)
    if (bytes !== null) out.push({ key: 'bytes', text: bytes })
  }
  if (b.status === 'running' && !held) {
    if (b.speed > 0) out.push({ key: 'speed', text: formatSpeed(b.speed) })
    out.push({ key: 'left', text: formatTimeLeft(opts.left === undefined ? b.eta : opts.left) })
    // The table of the files is hidden: the line says how many are on their way.
    if (opts.hiddenFiles !== undefined && opts.hiddenFiles > 0) out.push({ key: 'detail', text: `지금 ${formatCount(opts.hiddenFiles)}개 전송 중` })
  }
  return out
}

/** Rows the table of a running batch shows before the rest is folded behind its link. */
export const TABLE_ROWS = 4

/** The table of the files on their way (U2): the rows, how it scrolls and its closing line. */
export type FileTable = {
  rows: FileLine[]
  /** Unfolded with more than TABLE_ROWS files listed: the table scrolls inside its own height. */
  scrolls: boolean
  /** The link under the rows: '외 5개 모두 보기' (mode 'all') or '접기' (mode 'fold'). Null when nothing is folded. */
  link: { mode: 'all' | 'fold'; text: string } | null
  /** '외 3개 전송 중': plain text for the files on their way that the table can not show. Null when there are none. */
  note: string | null
}

/**
 * At most TABLE_ROWS rows; `all` (the link was used) shows every file listed. The files beyond the rows, those only
 * counted (`currentMore`) included, are told as '외 N개'; when more than TABLE_ROWS are listed that is a link that
 * shows them all, and once shown it is '접기' (the files only counted stay in the plain note).
 */
export function fileTable(b: Pick<TransferBatch, 'current' | 'currentMore'>, all: boolean): FileTable {
  const lines = currentFileLines(b)
  const counted = Math.max(0, b.currentMore ?? 0)
  const canUnfold = lines.length > TABLE_ROWS
  const rows = canUnfold && !all ? lines.slice(0, TABLE_ROWS) : lines
  const beyond = lines.length - rows.length + counted
  const moreText = (n: number): string => `외 ${formatCount(n)}개 전송 중`
  if (canUnfold && !all) return { rows, scrolls: false, link: { mode: 'all', text: `외 ${formatCount(beyond)}개 모두 보기` }, note: null }
  if (canUnfold) return { rows, scrolls: true, link: { mode: 'fold', text: '접기' }, note: counted > 0 ? moreText(counted) : null }
  return { rows, scrolls: false, link: null, note: beyond > 0 ? moreText(beyond) : null }
}

/** The tooltip of a row of the table: every number of the file, also those the narrow window has no column for. */
export function fileRowTitle(f: FileLine): string {
  return [f.name, `${Math.floor(f.percent)}%`, f.amount, f.speed === '-' ? null : f.speed].filter((p): p is string => !!p).join(' · ')
}

/** The button that folds and unfolds the files of a running batch. */
export function foldLabel(open: boolean, count: number): string {
  return open ? '파일별 진행 접기' : `파일별 진행 펼치기 (${formatCount(count)}개)`
}

/** '외 3개 전송 중' under the unfolded list: the files on their way beyond those it can show. Null when there are none. */
export function moreFilesText(b: Pick<TransferBatch, 'currentMore'>): string | null {
  return b.currentMore ? `외 ${formatCount(b.currentMore)}개 전송 중` : null
}

/**
 * The question of a long content comparison (v13 B3), in the words of the design. 'same' never overwrites or deletes
 * anything: those files are only not sent, which the dialog says.
 */
export function dateOnlyTexts(q: { count: number; seconds: number }): {
  title: string
  body: string
  compare: string
  same: string
  remember: string
  note: string
} {
  const minutes = Math.max(1, Math.round((Number.isFinite(q.seconds) ? q.seconds : 0) / 60))
  return {
    title: `날짜만 다른 파일 ${formatCount(q.count)}개`,
    body: `이름과 크기가 같고 날짜만 다른 파일이 ${formatCount(q.count)}개 있습니다. 내용까지 비교하면 약 ${formatCount(minutes)}분 걸립니다.`,
    compare: '내용까지 비교',
    same: '같은 파일로 보고 건너뛰기',
    remember: '앞으로 묻지 않기',
    note: '건너뛰면 그 파일들만 보내지 않습니다. 보관함과 PC 의 파일은 바뀌거나 지워지지 않습니다. ‘앞으로 묻지 않기’는 설정 > 전송 > 날짜만 다른 파일에서 되돌릴 수 있습니다.'
  }
}

/** The names the conflict dialog lists. */
export function conflictPreview(conflicts: readonly string[] | undefined): { names: string[]; more: number } {
  return preview(conflicts ?? [], CONFLICT_NAMES)
}

/** Where the batch sends to. */
export function destination(b: TransferBatch): string {
  if (b.direction === 'down') return b.target
  return b.target === '' ? '보관함 맨 위' : `보관함/${b.target}`
}

/**
 * The conflict dialog's words for its only destructive choice. 'replace' always overwrites the receiving side's
 * file with the sending side's, whichever of the two is newer, so they say which side that is.
 */
export function conflictTexts(b: TransferBatch): { replace: string; explanation: string; destination: string } {
  const where = `받는 곳: ${destination(b)}`
  if (b.direction === 'up') {
    return {
      replace: '보관함 파일을 PC 파일로 바꾸기',
      explanation: '‘바꾸기’를 고르면 보관함에 있는 파일이 PC의 파일로 바뀝니다. 바뀐 파일은 되돌릴 수 없습니다.',
      destination: where
    }
  }
  return {
    replace: 'PC 파일을 보관함 파일로 바꾸기',
    explanation: '‘바꾸기’를 고르면 PC에 있는 파일이 보관함의 파일로 바뀝니다. 바뀐 파일은 되돌릴 수 없습니다.',
    destination: where
  }
}

/** Shown at the top while a limit is set and on: '속도 제한 중: 올리기 5MB/s · 내려받기 10MB/s' (only the limited sides). */
export function limitText(limits: TransferState['limits'], on: boolean = true): string | null {
  if (!on) return null
  const parts: string[] = []
  if (limits.uploadMBps) parts.push(`올리기 ${limits.uploadMBps}MB/s`)
  if (limits.downloadMBps) parts.push(`내려받기 ${limits.downloadMBps}MB/s`)
  return parts.length ? `속도 제한 중: ${parts.join(' · ')}` : null
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Epoch ms -> 'HH:MM', local time. */
function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Why the lanes stand still, shown above the list. */
export function laneNotices(s: TransferState): { tone: Tone; text: string }[] {
  const out: { tone: Tone; text: string }[] = []
  const { up, down } = s.blocked
  if (up === 'needs-login' || down === 'needs-login') {
    out.push({
      tone: 'warn',
      text: 'Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [계속]을 누르세요.'
    })
  }
  if (up === 'waiting-quota') {
    const next = s.quotaRetryAt !== undefined ? ` (다음 시도 ${clock(s.quotaRetryAt)})` : ''
    out.push({ tone: 'warn', text: `오늘 올릴 수 있는 양을 다 썼습니다. 한도가 풀리면 저절로 이어집니다${next}.` })
  }
  if (s.paused) out.push({ tone: 'neutral', text: '일시정지됨' })
  return out
}

/** The button of the notice about a lost connection. */
export const RETRY_OFFLINE_LABEL = '지금 다시 확인'

/**
 * What holds the whole queue, shown at the very top of the transfers screen and the transfer window: the state file
 * could not be read (nothing can be queued or changed), or the transfers rest because Google Drive can not be reached
 * (with the time of the next question, and `action` for the button that asks now).
 */
export function topNotices(s: TransferState): { tone: Tone; text: string; action?: 'retryOffline' }[] {
  const out: { tone: Tone; text: string; action?: 'retryOffline' }[] = []
  if (s.unreadable) {
    out.push({
      tone: 'warn',
      text: '전송 목록 파일(transfers.json)을 읽지 못했습니다. 다른 프로그램이 쓰고 있을 수 있습니다. 앱을 다시 켜 주세요.'
    })
  }
  if (s.offline) {
    out.push({
      tone: 'warn',
      text: `인터넷 연결이 끊겨 전송을 쉬고 있습니다. ${clock(s.offline.retryAt)}에 다시 확인합니다.`,
      action: 'retryOffline'
    })
  }
  return out
}

/**
 * The buttons at the top. [계속] lifts a pause and a blocked lane alike (it tries again at once), so it shows
 * for either; [일시정지] shows whenever the queue is not paused. None while the state file could not be read: the
 * queue refuses every change then.
 */
export function queueButtons(s: TransferState): { pause: boolean; resume: boolean; clear: boolean } {
  if (s.unreadable) return { pause: false, resume: false, clear: false }
  const finished = s.batches.some((b) => b.status === 'done' || b.status === 'failed' || b.status === 'cancelled')
  return {
    pause: !s.paused,
    resume: s.paused || !!s.blocked.up || !!s.blocked.down,
    clear: finished
  }
}

export type LimitInput = { ok: true; value: number | null } | { ok: false; error: string }

const MIN_MBPS = 0.1
const MAX_MBPS = 1000

/** A speed-limit field: empty means no limit; anything else has to be a plain number of MB/s in range. */
export function parseLimit(text: string): LimitInput {
  const t = text.trim()
  if (t === '') return { ok: true, value: null }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) {
    return { ok: false, error: '숫자로 적어 주세요. 제한하지 않으려면 칸을 비워 두세요.' }
  }
  const value = Number(t)
  if (value < MIN_MBPS || value > MAX_MBPS) {
    return { ok: false, error: '0.1에서 1000 사이로 적어 주세요. 제한하지 않으려면 칸을 비워 두세요.' }
  }
  return { ok: true, value }
}

/**
 * Which row the list brings into view: the first batch that asks now and did not at the last look (`before`), or none.
 * `asking` is who asks now, for the next look. A batch that was answered and asks again counts as new.
 */
export function newlyAsking(before: ReadonlySet<string>, batches: readonly TransferBatch[]): { show: string | null; asking: ReadonlySet<string> } {
  const asking = new Set(batches.filter((b) => b.status === 'asking').map((b) => b.id))
  let show: string | null = null
  for (const id of asking) {
    if (!before.has(id)) {
      show = id
      break
    }
  }
  return { show, asking }
}

/** The note beside '전송' in the menu: what needs the user comes first. */
export function navNote(
  s: TransferState | null,
  jobs: readonly Pick<VaultJob, 'status'>[] = [],
  extracts: readonly Pick<ExtractJob, 'status'>[] = []
): { text: string; tone: Exclude<Tone, 'danger'> } | null {
  // v13.6: a move or merge that goes (or is being stopped) counts like a running batch.
  // v13.7: so does an extract job that is not over (waiting, going, being stopped); one that asks for a password is a question.
  const jobGoes =
    jobs.some((j) => j.status === 'running' || j.status === 'stopping') ||
    extracts.some((j) => j.status === 'waiting' || j.status === 'running' || j.status === 'stopping')
  const extractAsks = extracts.some((j) => j.status === 'asking')
  if (!s) return extractAsks ? { text: '답 필요', tone: 'warn' } : jobGoes ? { text: '진행 중', tone: 'info' } : null
  const has = (status: TransferBatch['status']): boolean => s.batches.some((b) => b.status === status)
  const { up, down } = s.blocked
  if (has('asking') || extractAsks) return { text: '답 필요', tone: 'warn' }
  if (up === 'needs-login' || down === 'needs-login') return { text: '로그인 필요', tone: 'warn' }
  // Both lanes rest until Google Drive can be reached again.
  if (s.offline) return { text: '연결 대기', tone: 'warn' }
  if (up === 'waiting-quota') return { text: '한도 대기', tone: 'warn' }
  if (has('failed')) return { text: '실패 있음', tone: 'warn' }
  if (s.paused) return { text: '일시정지', tone: 'neutral' }
  if (has('running') || has('scanning') || jobGoes) return { text: '진행 중', tone: 'info' }
  return null
}

export const OPEN_UPLOADED = '올린 곳 열기'
export const OPEN_RECEIVED = '받은 폴더 열기'

/**
 * The folder button of a batch that is running or has ended (v13 A2): an upload opens the vault folder it went into
 * (on the drive), a download the folder on this PC it went to. Null while there is nothing there to look at yet.
 */
export function openTargetLabel(b: Pick<TransferBatch, 'direction' | 'status'>): string | null {
  if (b.status !== 'running' && b.status !== 'done' && b.status !== 'failed') return null
  return b.direction === 'up' ? OPEN_UPLOADED : OPEN_RECEIVED
}

// ---------------------------------------------------------------------------
// v13.8 B: two ways to open where an upload went
// ---------------------------------------------------------------------------

export const OPEN_IN_APP = '앱에서 열기'
export const OPEN_IN_EXPLORER = '탐색기에서 열기'

/** `앱에서 열기 (보관함 화면)`. */
export const OPEN_IN_APP_LABEL = `${OPEN_IN_APP} (보관함 화면)`

/** `탐색기에서 열기 (X: 드라이브)`; without the letter (not known yet) the plain words. */
export function openInExplorerLabel(letter: string | null): string {
  return letter === null ? OPEN_IN_EXPLORER : `${OPEN_IN_EXPLORER} (${letter} 드라이브)`
}

export type OpenButton = { key: 'app' | 'explorer' | 'received'; label: string }

/** The two buttons that open a vault folder: in the app's vault screen, and in Explorer through the drive. */
export function folderOpenButtons(letter: string | null): OpenButton[] {
  return [
    { key: 'app', label: OPEN_IN_APP_LABEL },
    { key: 'explorer', label: openInExplorerLabel(letter) }
  ]
}

/**
 * The folder buttons of a batch that is running or has ended: an upload has the pair (in the app, in Explorer), a
 * download the folder on this PC it went to (unchanged). None while there is nothing there to look at yet.
 */
export function openButtons(b: Pick<TransferBatch, 'direction' | 'status'>, letter: string | null): OpenButton[] {
  if (openTargetLabel(b) === null) return []
  return b.direction === 'up' ? folderOpenButtons(letter) : [{ key: 'received', label: OPEN_RECEIVED }]
}

/** A move job's target folder can be opened once the job is over; an extract job's folder once its files went up. */
export function jobOpensFolder(kind: 'move' | 'extract', status: string): boolean {
  return kind === 'move' ? status === 'done' || status === 'stopped' || status === 'failed' : status === 'done' || status === 'kept'
}
