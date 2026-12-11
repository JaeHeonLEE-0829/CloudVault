// v13.7: what the screens say about extracting archives, as pure functions: the window `압축 풀기` (its choices, checks
// and the request it sends), the rows of the extract jobs in the transfer list, the password window, the settings
// section and the order of the list. The screens (ExtractDialog, ArchivePasswordDialog, TransfersScreen, SettingsScreen)
// only draw. A password never passes through anything here except `passwordAnswer`, which builds the call's argument.
import type {
  ArchivePassword,
  ExtractAfterwards,
  ExtractCheck,
  ExtractCodepage,
  ExtractJob,
  ExtractPasswordAnswer,
  ExtractPasswordResult,
  ExtractSaveNote,
  ExtractRequest,
  ExtractWrap,
  TransferBatch,
  VaultItem,
  VaultJob
} from '../../../shared/types'
import { wrapNameProblem } from '../../../shared/archiveNames'
import { FOCUS_MAX, batchTops, extractTops } from '../../../shared/landed'
import { formatBytes, formatCount, formatDateTime, formatSpeed } from '../format'
import { folderLabel } from './browserView'
import { batchPercent, formatElapsed, type LinePiece } from './transferView'
import type { Tone } from '../ui'

// ---------------------------------------------------------------------------
// The window `압축 풀기`
// ---------------------------------------------------------------------------

export const EXTRACT_TITLE = '압축 풀기'
export const EXTRACT_START = '풀기'
export const EXTRACT_CANCEL = '취소'
export const EXTRACT_MENU = '압축 풀기…'
export const TEMP_NOTE = '받아서 풀고 다시 올립니다. 임시 공간이 압축 파일 크기와 풀린 크기만큼 필요합니다.'
export const TRASH_NOTE = '모든 파일이 올라간 것을 확인한 뒤에만 보냅니다. 휴지통에서 되돌릴 수 있습니다.'
export const WRAP_NOTE = '압축 안은 받아 봐야 알 수 있어 미리 정합니다.'
export const AFTERWARDS_LEGEND = '푼 뒤 압축 파일'
export const WRAP_LEGEND = '압축 안 맨 위가 폴더 하나가 아닐 때'
export const CODEPAGE_LEGEND = '파일 이름 글자 (zip)'
export const DETAILS_LABEL = '자세히'
export const CHECKING = '확인하는 중…'
export const STARTING = '시작하는 중…'

export const AFTERWARDS_CHOICES: readonly { value: ExtractAfterwards; label: string }[] = [
  { value: 'keep', label: '남겨 두기' },
  { value: 'trash', label: '휴지통으로 보내기' }
]

export const WRAP_CHOICES: readonly { value: ExtractWrap; label: string }[] = [
  { value: 'archive', label: '압축 파일 이름으로 폴더를 만들어 풀기' },
  { value: 'typed', label: '이름을 정해 폴더를 만들어 풀기' },
  { value: 'none', label: '그대로 풀기 (이 폴더에 바로)' }
]

export const CODEPAGE_CHOICES: readonly { value: ExtractCodepage; label: string }[] = [
  { value: 'auto', label: '자동' },
  { value: 'ko', label: '한국어' },
  { value: 'ja', label: '일본어' },
  { value: 'utf8', label: 'UTF-8' }
]

/** The wrap choices the window offers: the typed name only for one archive. */
export function wrapChoices(archives: number): readonly { value: ExtractWrap; label: string }[] {
  return archives === 1 ? WRAP_CHOICES : WRAP_CHOICES.filter((c) => c.value !== 'typed')
}

/**
 * The choices the window keeps for next time: the wrap mode and the code page. `afterwards` is never remembered (review
 * S3): the window always opens on 남겨 두기, so 휴지통으로 보내기 is a choice made each time. Never anything about passwords.
 */
export type ExtractChoices = { afterwards: ExtractAfterwards; wrap: ExtractWrap; codepage: ExtractCodepage }

export const DEFAULT_CHOICES: ExtractChoices = { afterwards: 'keep', wrap: 'archive', codepage: 'auto' }

/** Where the renderer keeps the last choices (localStorage, as the menu's group state is kept). */
export const CHOICES_KEY = 'cloudvault.extract.choices'

const oneOf = <T extends string>(list: readonly { value: T }[], v: unknown, fallback: T): T =>
  list.some((c) => c.value === v) ? (v as T) : fallback

/** The remembered choices from the stored text (a stored `afterwards` of an older version is ignored); anything unknown or damaged is the default. */
export function parseChoices(raw: string | null | undefined): ExtractChoices {
  if (!raw) return { ...DEFAULT_CHOICES }
  try {
    const o = JSON.parse(raw) as Record<string, unknown> | null
    if (o === null || typeof o !== 'object') return { ...DEFAULT_CHOICES }
    return {
      afterwards: DEFAULT_CHOICES.afterwards,
      wrap: oneOf(WRAP_CHOICES, o.wrap, DEFAULT_CHOICES.wrap),
      codepage: oneOf(CODEPAGE_CHOICES, o.codepage, DEFAULT_CHOICES.codepage)
    }
  } catch {
    return { ...DEFAULT_CHOICES }
  }
}

/** What is stored: the wrap mode and the code page, nothing else. */
export function serializeChoices(c: ExtractChoices): string {
  return JSON.stringify({ wrap: c.wrap, codepage: c.codepage })
}

/** `이 폴더에 풉니다: 사진/2024` ('보관함 맨 위' for the top). */
export function whereText(folder: string): string {
  return `이 폴더에 풉니다: ${folderLabel(folder)}`
}

/** `압축 파일 2개 · 합계 1.20 GB` (the count is of the picked archives, a split set once). */
export function archivesLine(check: Pick<ExtractCheck, 'archives' | 'bytes'>): string {
  return `압축 파일 ${formatCount(check.archives.length)}개 · 합계 ${formatBytes(check.bytes)}`
}

/** `임시 공간 C: 남은 공간 120 GB` (the free space is not always known). */
export function tempLine(temp: ExtractCheck['temp']): string {
  return temp.free === null ? `임시 공간 ${temp.drive}` : `임시 공간 ${temp.drive} 남은 공간 ${formatBytes(temp.free)}`
}

/**
 * Why a typed folder name can not be used, or null. One rule for both sides (shared/archiveNames wrapNameProblem), so
 * the field says before [풀기] exactly what archive:start would refuse: also what this PC's drive can not show
 * (`: * ? " < > |`, a dot or space at the end, device names).
 */
export function wrapNameError(name: string): string | null {
  return wrapNameProblem(name)
}

/** The wrap the request carries: 'typed' only with one archive (else the default way, by the archive's name). */
export function effectiveWrap(wrap: ExtractWrap, archives: number): ExtractWrap {
  return wrap === 'typed' && archives !== 1 ? 'archive' : wrap
}

/**
 * Whether [풀기] can be pressed, and why not: the check has not come, main refuses now (its sentence), or the typed
 * folder name is not usable.
 */
export function startState(check: ExtractCheck | null, choices: ExtractChoices, typedName: string): { enabled: boolean; reason: string | null } {
  if (check === null) return { enabled: false, reason: null }
  if (check.refusal !== null) return { enabled: false, reason: check.refusal }
  if (effectiveWrap(choices.wrap, check.archives.length) === 'typed') {
    const bad = wrapNameError(typedName)
    if (bad !== null) return { enabled: false, reason: bad }
  }
  return { enabled: true, reason: null }
}

/** The argument of `archive:start`. */
export function buildRequest(items: readonly VaultItem[], choices: ExtractChoices, typedName: string, archives: number): ExtractRequest {
  const wrap = effectiveWrap(choices.wrap, archives)
  const req: ExtractRequest = {
    items: items.map((i) => ({ path: i.path, isDir: i.isDir })),
    afterwards: choices.afterwards,
    wrap,
    codepage: choices.codepage
  }
  if (wrap === 'typed') req.wrapName = typedName.trim()
  return req
}

/** The line of the context menu when the selection is archives but can not be extracted as picked. */
export function menuLabel(enabled: boolean, reason?: string): string {
  if (enabled) return EXTRACT_MENU
  return `${EXTRACT_MENU} (${reason && reason.includes('분할') ? '첫 번째 파일을 골라 주세요' : '한 폴더 안의 파일만 가능'})`
}

// ---------------------------------------------------------------------------
// The rows of the extract jobs
// ---------------------------------------------------------------------------

/** The name of the mark and its label (the mark is the archive icon). */
export const EXTRACT_MARK_LABEL = '압축 풀기'
export const EXTRACT_STOP_LABEL = '멈추기'
export const PASSWORD_BUTTON = '암호 입력'

/** The job is not over: it waits, goes, asks or is being stopped. */
export function extractActive(j: Pick<ExtractJob, 'status'>): boolean {
  return j.status === 'waiting' || j.status === 'running' || j.status === 'asking' || j.status === 'stopping'
}

const PHASE_TEXT: Record<ExtractJob['phase'], string> = {
  receive: '받는 중',
  check: '확인 중',
  password: '암호 확인 중',
  extract: '푸는 중',
  tidy: '정리하는 중',
  upload: '올리는 중'
}

/**
 * The status piece: one text per step while it goes, and the job's own sentence (`summary`, as main wrote it) once it
 * has ended; an ended job without one says the plain word.
 */
export function extractStatusText(j: Pick<ExtractJob, 'status' | 'phase' | 'summary'>): string {
  switch (j.status) {
    case 'waiting':
      return '기다리는 중'
    case 'asking':
      return '암호가 필요합니다'
    case 'stopping':
      return '멈추는 중…'
    case 'running':
      return PHASE_TEXT[j.phase]
    case 'done':
      return j.summary || '풀었습니다'
    case 'kept':
      return j.summary || '풀었습니다 · 압축 파일은 남겨 두었습니다'
    case 'failed':
      return j.summary || '실패'
    case 'stopped':
      return j.summary || '멈췄습니다'
  }
}

const TONE: Record<ExtractJob['status'], Tone> = {
  waiting: 'neutral',
  running: 'info',
  asking: 'warn',
  stopping: 'info',
  done: 'ok',
  kept: 'warn',
  failed: 'danger',
  stopped: 'neutral'
}

export function extractTone(j: Pick<ExtractJob, 'status'>): Tone {
  return TONE[j.status]
}

/**
 * The share of the job's upload that is done, 0..100: the mean of its batches that are in the list; null when none of
 * them is there (yet), so the bar shows moving stripes.
 */
export function uploadPercent(j: Pick<ExtractJob, 'batches'>, batches: readonly TransferBatch[]): number | null {
  const mine = (j.batches ?? []).map((id) => batches.find((b) => b.id === id)).filter((b): b is TransferBatch => b !== undefined)
  if (mine.length === 0) return null
  return mine.reduce((n, b) => n + batchPercent(b), 0) / mine.length
}

/**
 * Line 2: from the step's own progress (receive: bytes; extract: 7-Zip's percent; upload: its batches), moving stripes
 * where there is none; no bar while it waits or asks, nor once it ended.
 */
export function extractBar(
  j: Pick<ExtractJob, 'status' | 'phase' | 'received' | 'bytes' | 'percent' | 'batches'>,
  batches: readonly TransferBatch[] = []
): { value?: number; indeterminate?: boolean; percent?: string } | null {
  if (j.status !== 'running' && j.status !== 'stopping') return null
  const shown = (v: number): { value: number; percent: string } => {
    const value = Math.min(100, Math.max(0, v))
    return { value, percent: `${Math.floor(value)}%` }
  }
  if (j.phase === 'receive' && j.bytes > 0 && j.received !== undefined) return shown((j.received / j.bytes) * 100)
  if (j.phase === 'extract' && j.percent !== undefined) return shown(j.percent)
  if (j.phase === 'upload') {
    const p = uploadPercent(j, batches)
    if (p !== null) return shown(p)
  }
  return { indeterminate: true }
}

/**
 * Line 3 after the status: while receiving the bytes and the speed; the files once they are known; a split set says
 * how many parts; the time so far while it goes, the time taken once it ended. `now`: the clock.
 */
export function extractPieces(j: ExtractJob, now: number = Date.now()): LinePiece[] {
  const out: LinePiece[] = [{ key: 'status', text: extractStatusText(j), tone: extractTone(j) }]
  const going = j.status === 'running' || j.status === 'stopping'
  if (going && j.phase === 'receive' && j.received !== undefined && j.bytes > 0) {
    out.push({ key: 'bytes', text: `${formatBytes(Math.min(j.received, j.bytes))} / ${formatBytes(j.bytes)}` })
    if (j.speed !== undefined && j.speed > 0) out.push({ key: 'speed', text: formatSpeed(j.speed) })
  } else if (going && j.files !== undefined) {
    out.push({ key: 'files', text: `파일 ${formatCount(j.files)}개` })
  }
  if (extractActive(j) && j.volumes > 1) out.push({ key: 'detail', text: `${formatCount(j.volumes)}개로 나뉜 압축` })
  if (going && j.startedAt !== undefined) out.push({ key: 'left', text: `${formatElapsed(now - j.startedAt)}째` })
  else if (!extractActive(j) && j.startedAt !== undefined && j.endedAt !== undefined) {
    out.push({ key: 'left', text: `${formatElapsed(j.endedAt - j.startedAt)} 걸림` })
  }
  return out
}

/** Which buttons the row has: [멈추기] while it waits, goes or asks (off while stopping); [암호 입력] while it asks. */
export function extractButtons(j: Pick<ExtractJob, 'status'>): { stop: null | { disabled: boolean }; password: boolean } {
  switch (j.status) {
    case 'waiting':
    case 'running':
    case 'asking':
      return { stop: { disabled: false }, password: j.status === 'asking' }
    case 'stopping':
      return { stop: { disabled: true }, password: false }
    default:
      return { stop: null, password: false }
  }
}

/** '‘a.zip’ 멈추기': every row has the button, so each says whose it is. */
export function extractStopAriaLabel(j: Pick<ExtractJob, 'name'>): string {
  return `‘${j.name}’ ${EXTRACT_STOP_LABEL}`
}

export function passwordAriaLabel(j: Pick<ExtractJob, 'name'>): string {
  return `‘${j.name}’ ${PASSWORD_BUTTON}`
}

/** The row's name: the archive. */
export function extractWhere(j: Pick<ExtractJob, 'folder'>): string {
  return folderLabel(j.folder)
}

/** What the row says of `이 암호 저장` after the password was tried (never blocks anything). */
export function saveNoteText(note: ExtractSaveNote | undefined): string | null {
  switch (note) {
    case 'saved':
      return '암호를 저장했습니다'
    case 'alreadySaved':
      return '이미 저장된 암호입니다'
    case 'full':
      return '저장할 수 있는 수 (50개) 를 넘어 저장하지 못했습니다'
    case 'unavailable':
      return '이 PC에서는 암호를 저장할 수 없어 저장하지 않았습니다'
    default:
      return null
  }
}

/** The extract jobs that asked for a password now and did not at the last look, for bringing their row into view. */
export function newlyAskingJob(before: ReadonlySet<string>, jobs: readonly Pick<ExtractJob, 'id' | 'status'>[]): { show: string | null; asking: ReadonlySet<string> } {
  const asking = new Set(jobs.filter((j) => j.status === 'asking').map((j) => j.id))
  let show: string | null = null
  for (const id of asking) {
    if (!before.has(id)) {
      show = id
      break
    }
  }
  return { show, asking }
}

// ---------------------------------------------------------------------------
// The list: batches, move jobs and extract jobs
// ---------------------------------------------------------------------------

export type JobRowRef = { kind: 'move'; job: VaultJob } | { kind: 'extract'; job: ExtractJob }

/**
 * The rows above the batches: extract jobs that ask for a password first (the user's eye is wanted), then the other
 * extract jobs that are not over, then the moves that are going; each as the API gives them.
 */
export function topJobRows(moves: readonly VaultJob[], extracts: readonly ExtractJob[]): JobRowRef[] {
  const act = extracts.filter(extractActive)
  const rows: JobRowRef[] = [
    ...act.filter((j) => j.status === 'asking'),
    ...act.filter((j) => j.status !== 'asking')
  ].map((job) => ({ kind: 'extract' as const, job }))
  for (const job of moves) if (job.status === 'running' || job.status === 'stopping') rows.push({ kind: 'move', job })
  return rows
}

/** The rows under the batches: the ended moves and the ended extract jobs together, the newest end first. */
export function finishedJobRows(moves: readonly VaultJob[], extracts: readonly ExtractJob[]): JobRowRef[] {
  const rows: JobRowRef[] = [
    ...moves.filter((j) => j.status !== 'running' && j.status !== 'stopping').map((job) => ({ kind: 'move' as const, job })),
    ...extracts.filter((j) => !extractActive(j)).map((job) => ({ kind: 'extract' as const, job }))
  ]
  const at = (r: JobRowRef): number => r.job.endedAt ?? (r.kind === 'move' ? r.job.startedAt : r.job.createdAt)
  // A stable sort: rows of one time keep the order given.
  return rows.map((r, i) => ({ r, i })).sort((a, b) => at(b.r) - at(a.r) || a.i - b.i).map((x) => x.r)
}

/**
 * v13.11: one line of the transfer list. An extract job is followed directly by the upload batches it queued (`joined`:
 * how many; each such batch names its job in `under`, `last` on the last of them), wherever the queue's order would put
 * them; the other batches stay between the rows above and below as before.
 */
export type ListRow =
  | { kind: 'move'; job: VaultJob }
  | { kind: 'extract'; job: ExtractJob; joined: number }
  | { kind: 'batch'; batch: TransferBatch; under: string | null; last: boolean }

/**
 * v13.11: the whole list in order: the rows above (topJobRows), the batches no extract job owns (in the queue's order), the
 * ended jobs (finishedJobRows); every extract job with its own batches right under it. Which batch is a job's comes from
 * the job's `batches` (the ids it queued), never from names; a batch is joined to one job only.
 */
export function transferRows(batches: readonly TransferBatch[], moves: readonly VaultJob[], extracts: readonly ExtractJob[]): ListRow[] {
  const top = topJobRows(moves, extracts)
  const end = finishedJobRows(moves, extracts)
  const byId = new Map(batches.map((b) => [b.id, b] as const))
  const owner = new Map<string, string>()
  for (const r of [...top, ...end]) {
    if (r.kind !== 'extract') continue
    for (const id of r.job.batches ?? []) if (byId.has(id) && !owner.has(id)) owner.set(id, r.job.id)
  }
  const rows: ListRow[] = []
  const put = (r: JobRowRef): void => {
    if (r.kind === 'move') {
      rows.push(r)
      return
    }
    const own = [...new Set(r.job.batches ?? [])].filter((id) => owner.get(id) === r.job.id).map((id) => byId.get(id)!)
    rows.push({ kind: 'extract', job: r.job, joined: own.length })
    own.forEach((batch, i) => rows.push({ kind: 'batch', batch, under: r.job.id, last: i === own.length - 1 }))
  }
  top.forEach(put)
  for (const b of batches) if (!owner.has(b.id)) rows.push({ kind: 'batch', batch: b, under: null, last: false })
  end.forEach(put)
  return rows
}

/**
 * v13.11: what an extract job's 앱에서 열기 selects in its folder: its batches' top items as they landed when it went up
 * loose (each may have been kept both), else what the job recorded (its folder, or the wrap folder).
 */
export function extractFocus(j: Pick<ExtractJob, 'folder' | 'upload' | 'tops' | 'batches'>, batches: readonly TransferBatch[]): string[] {
  if (j.upload?.shape === 'loose') {
    const own = (j.batches ?? []).map((id) => batches.find((b) => b.id === id)).filter((b): b is TransferBatch => b !== undefined)
    const tops = own.flatMap((b) => batchTops(b))
    if (tops.length > 0) return [...new Set(tops)].slice(0, FOCUS_MAX)
  }
  return extractTops(j)
}

/** The ended extract jobs, which [끝난 항목 지우기] clears. */
export function finishedExtractJobs(extracts: readonly Pick<ExtractJob, 'status'>[]): number {
  return extracts.filter((j) => !extractActive(j)).length
}

/**
 * [끝난 항목 지우기]: on when the queue, the move jobs or the extract jobs have something ended; it calls each clear
 * only for what has something (a queue that could not be read refuses every change).
 */
export function clearPlanAll(
  queueHasFinished: boolean,
  moves: readonly Pick<VaultJob, 'status'>[],
  extracts: readonly Pick<ExtractJob, 'status'>[]
): { enabled: boolean; queue: boolean; moves: boolean; extracts: boolean } {
  const m = moves.some((j) => j.status !== 'running' && j.status !== 'stopping')
  const e = finishedExtractJobs(extracts) > 0
  return { enabled: queueHasFinished || m || e, queue: queueHasFinished, moves: m, extracts: e }
}

/** The count beside the card's heading. */
export function itemCountAll(batches: number, moves: number, extracts: number): number {
  return batches + moves + extracts
}

/** 'asking' counts as a question for the user, the rest that is not over as work going on. */
export function extractNoteState(extracts: readonly Pick<ExtractJob, 'status'>[]): { asking: boolean; going: boolean } {
  return { asking: extracts.some((j) => j.status === 'asking'), going: extracts.some(extractActive) }
}

// ---------------------------------------------------------------------------
// The password window
// ---------------------------------------------------------------------------

export const PASSWORD_TITLE = '압축 파일 암호'
export const PASSWORD_WRONG = '암호가 맞지 않습니다.'
export const PASSWORD_FIELD = '암호'
export const PASSWORD_SHOW = '암호 보기'
export const PASSWORD_SAVE = '이 암호 저장'
export const PASSWORD_LABEL = '이름 (선택)'
export const PASSWORD_LABEL_MAX = 60
export const PASSWORD_OK = '확인'
export const PASSWORD_SKIP = '이 압축은 건너뛰기'
export const PASSWORD_TRYING = '확인 중…'
export const PASSWORD_NO_SAVE = '이 PC에서는 암호를 저장할 수 없습니다.'
export const PASSWORD_SAVE_NOTE = '저장한 암호는 이 PC 의 Windows 계정으로만 풀 수 있게 암호화되어 이 PC 에만 보관됩니다.'

/** `‘a.zip’ 은(는) 암호로 잠겨 있습니다.` */
export function passwordLead(name: string): string {
  return `‘${name}’ 파일은 암호로 잠겨 있습니다. 암호를 넣어 주세요.`
}

/** The argument of `archive:password` for [확인]; the label only when the password is to be saved. */
export function passwordAnswer(id: string, password: string, save: boolean, label: string): ExtractPasswordAnswer {
  const a: ExtractPasswordAnswer = { id, password }
  if (save) {
    a.save = true
    const l = label.trim()
    if (l !== '') a.label = l
  }
  return a
}

/** The argument of `archive:password` for [이 압축은 건너뛰기]. */
export function skipAnswer(id: string): ExtractPasswordAnswer {
  return { id, skip: true }
}

/**
 * What the window does with the answer of `archive:password` (it comes after the password was tried): close on success, a
 * skip or when the job no longer asks; on a wrong one stay open, say so, and keep the save tick and the label; on 'busy'
 * (a password of this job is being tried already) stay open and say nothing.
 */
export function passwordOutcome(res: ExtractPasswordResult): { close: boolean; error: string | null } {
  if (res.ok) return { close: true, error: null }
  if (res.reason === 'wrong') return { close: false, error: PASSWORD_WRONG }
  if (res.reason === 'busy') return { close: false, error: null }
  return { close: true, error: null }
}

/** The password window is trying a password: its own call is pending, or main says so (`ask.checking`). */
export function passwordChecking(pending: boolean, ask: ExtractJob['ask']): boolean {
  return pending || ask?.checking === true
}

/** [확인] needs a password. */
export function passwordReady(password: string): boolean {
  return password !== ''
}

// ---------------------------------------------------------------------------
// Settings: 압축 파일 암호
// ---------------------------------------------------------------------------

export const SAVED_TITLE = '압축 파일 암호'
export const SAVED_LEAD = '암호가 걸린 압축 파일을 풀 때 먼저 써 보는 암호입니다. 이 PC 에만, Windows 계정으로 암호화해 보관하며 값은 어디서도 볼 수 없습니다.'
export const SAVED_NONE = '저장한 암호가 없습니다.'
export const SAVED_OFF = '이 PC 에서는 암호를 저장할 수 없습니다 (Windows 계정 암호화를 쓸 수 없습니다). 암호는 풀 때마다 입력해야 합니다.'
export const SAVED_ADD = '암호 추가'
export const SAVED_REMOVE = '지우기'

/** `회사 압축 · 2026-12-10 16:12 추가` (+ the last use). */
export function savedLine(p: Pick<ArchivePassword, 'label' | 'addedAt' | 'usedAt'>): string {
  const added = formatDateTime(p.addedAt)
  const used = p.usedAt !== undefined ? formatDateTime(p.usedAt) : ''
  return `${p.label}${added ? ` · ${added} 추가` : ''}${used ? ` · ${used} 사용` : ''}`
}

/** The question before a saved password is deleted. */
export function removeQuestion(label: string): string {
  return `‘${label}’ 암호를 지울까요? 지운 암호는 되돌릴 수 없습니다.`
}

/** [암호 추가] of the form needs a password (the label may stay empty: main names it `암호 N`). */
export function addReady(password: string): boolean {
  return password !== ''
}

// ---------------------------------------------------------------------------
// Settings: what the app ships
// ---------------------------------------------------------------------------

export const TOOLS_TITLE = '사용한 도구'
export const SEVENZIP_CREDIT =
  '압축 풀기는 7-Zip 26.06 (www.7-zip.org) 으로 합니다. 7-Zip 은 GNU LGPL 을 따르고, unRAR 제한이 있습니다: RAR 코드는 RAR 압축 알고리즘을 다시 만드는 데 쓸 수 없습니다. 라이선스 문서(License.txt)는 앱의 resources\\7zip 폴더에 들어 있습니다.'
