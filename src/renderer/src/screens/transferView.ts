// What the transfers screen shows: the text and numbers of a batch's row (and the files it sends right now), its
// buttons, the notices above the list, the menu note and the check of the speed-limit fields. Pure functions, so
// they can be tested without a window; TransfersScreen.tsx draws them. The X: section has its own: xdriveView.ts.
import type { TransferBatch, TransferState } from '../../../shared/types'
import { formatCount } from '../format'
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

export function statusText(b: TransferBatch): string {
  // [취소] was pressed and the job has not stopped yet: said at once, as stopping can take seconds.
  if (b.stopping && (b.status === 'scanning' || b.status === 'running')) return '취소하는 중…'
  switch (b.status) {
    case 'waiting':
      return '대기 중'
    case 'scanning':
      return b.checking ? `같은 파일인지 확인하는 중 (${formatCount(b.checking.done)}/${formatCount(b.checking.total)})` : '확인 중…'
    case 'asking':
      return `답 필요: 같은 이름 ${formatCount(b.conflicts?.length ?? 0)}개`
    case 'running':
      return '진행 중'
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

/**
 * '지금 옮기는 파일: IMG_0412.jpg 80% · IMG_0413.jpg 10% · 외 2개' — under a running batch. Null when it sends
 * nothing right now (also between two of its jobs, when the list is empty).
 */
export function currentFilesText(b: TransferBatch): string | null {
  if (!b.current?.length) return null
  const parts = b.current.map((f) => `${f.name} ${f.percent}%`)
  if (b.currentMore) parts.push(`외 ${formatCount(b.currentMore)}개`)
  return `지금 옮기는 파일: ${parts.join(' · ')}`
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
export function navNote(s: TransferState | null): { text: string; tone: Exclude<Tone, 'danger'> } | null {
  if (!s) return null
  const has = (status: TransferBatch['status']): boolean => s.batches.some((b) => b.status === status)
  const { up, down } = s.blocked
  if (has('asking')) return { text: '답 필요', tone: 'warn' }
  if (up === 'needs-login' || down === 'needs-login') return { text: '로그인 필요', tone: 'warn' }
  // Both lanes rest until Google Drive can be reached again.
  if (s.offline) return { text: '연결 대기', tone: 'warn' }
  if (up === 'waiting-quota') return { text: '한도 대기', tone: 'warn' }
  if (has('failed')) return { text: '실패 있음', tone: 'warn' }
  if (s.paused) return { text: '일시정지', tone: 'neutral' }
  if (has('running') || has('scanning')) return { text: '진행 중', tone: 'info' }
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
