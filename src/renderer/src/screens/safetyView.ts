// v13.4: the rules of the troubleshooting screen (문제 해결) and of the safety banners, as plain functions: a check line's
// verdict -> words, tone and button; which banner wins; the sentences before a restart; what the restore list says; why a
// button is disabled. Pure, so it is tested without a window; SafetyBanner.tsx and TroubleshootScreen.tsx draw it.
// The wording is short Korean in 합니다체: 창, 앱, 드라이브 — no 프로세스, no 렌더러.
import { formatBytes } from '../../../shared/formatBytes'
import type {
  BackupFileView,
  BackupSetView,
  CheckLine,
  CheckReport,
  HeldWork,
  MoveNotice,
  SafeModeReason,
  SafetyAction,
  SafetyNotice,
  SafetyState,
  Verdict
} from '../../../shared/safety'
import { stoppedChoiceLine, stoppedMoveLine } from './jobView'
import type { MoveReport } from '../../../shared/types'
import { UNTICKED_FILES, WORK_FILES } from '../../../shared/safety'
import { choiceLine } from './moveChoiceView'

export type SafetyTone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger'

// ---------------------------------------------------------------------------
// the check's lines
// ---------------------------------------------------------------------------

export const VERDICT_TEXT: Record<Verdict, string> = { ok: '정상', warn: '주의', problem: '문제' }

export function verdictTone(v: Verdict): SafetyTone {
  return v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'danger'
}

const VERDICT_ORDER: Record<Verdict, number> = { problem: 0, warn: 1, ok: 2 }

/** Problems first, then cautions, then what is fine; each group keeps main's order. */
export function orderedLines(lines: readonly CheckLine[]): CheckLine[] {
  return lines.map((l, i) => ({ l, i })).sort((a, b) => VERDICT_ORDER[a.l.verdict] - VERDICT_ORDER[b.l.verdict] || a.i - b.i).map((x) => x.l)
}

export function countOf(check: CheckReport | null, v: Verdict): number {
  return check ? check.lines.filter((l) => l.verdict === v).length : 0
}

/** The one line over the list ('문제 2건 · 주의 1건', or that everything is fine). */
export function checkSummary(check: CheckReport | null): { text: string; tone: SafetyTone } {
  if (!check) return { text: '아직 점검하지 않았습니다.', tone: 'neutral' }
  const problems = countOf(check, 'problem')
  const warns = countOf(check, 'warn')
  if (problems === 0 && warns === 0) return { text: '모두 정상입니다.', tone: 'ok' }
  const parts: string[] = []
  if (problems > 0) parts.push(`문제 ${problems}건`)
  if (warns > 0) parts.push(`주의 ${warns}건`)
  return { text: parts.join(' · '), tone: problems > 0 ? 'danger' : 'warn' }
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Local 'YYYY-MM-DD HH:mm'. */
export function formatWhen(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 'Last checked' under the list: the time, and whether Google Drive was asked too. */
export function lastCheckText(check: CheckReport | null): string {
  if (!check) return ''
  return `마지막 점검 ${formatWhen(check.at)}${check.withDrive ? ' · Google Drive 확인 포함' : ''}`
}

/** The note beside 문제 해결 in the side menu: only when something needs a look. */
export function navNote(s: SafetyState | null): { text: string; tone: 'warn' | 'info' } | null {
  if (!s) return null
  if (s.safeMode.on) return { text: '안전 모드', tone: 'warn' }
  const problems = countOf(s.check, 'problem')
  if (problems > 0) return { text: `문제 ${problems}`, tone: 'warn' }
  if (s.disk.level === 'critical') return { text: '공간 부족', tone: 'warn' }
  return null
}

// ---------------------------------------------------------------------------
// buttons
// ---------------------------------------------------------------------------

export const HEAL_CONFIRM = '백업에서 되살리고 앱을 다시 시작합니다. 망가진 파일은 따로 남겨 둡니다. 계속할까요?'
export const RECONNECT_CONFIRM = '드라이브를 분리했다가 다시 연결합니다. 열어 둔 폴더 창은 닫힐 수 있습니다. 계속할까요?'
export const RESTART_RCLONE_CONFIRM = 'rclone 을 껐다가 다시 켭니다. 그동안 드라이브가 잠깐 끊깁니다. 계속할까요?'
export const RESTART_SAFE_CONFIRM = '앱을 안전 모드로 다시 시작합니다. 자동으로 하던 일은 멈춘 채 열립니다. 계속할까요?'
export const RESTART_NORMAL_CONFIRM = '앱을 다시 시작합니다. 계속할까요?'
export const RESTORE_CONFIRM = '고른 파일을 이 백업 내용으로 바꾸고 앱을 다시 시작합니다. 지금 파일은 먼저 따로 저장해 둡니다. 계속할까요?'
export const RESTARTING = '앱을 다시 시작하는 중입니다. 잠시 뒤 창이 다시 열립니다.'
export const CONFIRM_CANCEL = '취소'

/** What a check line's repair button does: which call (or which screen), the question first (null: none), and the busy rule. */
export type RepairPlan = {
  kind:
    | 'heal'
    | 'open-restore'
    | 'backup'
    | 'reconnect'
    | 'restart-rclone'
    | 'resume-move'
    | 'go-transfers'
    | 'recovery-kit'
    | 'go-bin'
    | 'start-held'
    | 'restart-normal'
  confirm: string | null
  guard: SafetyAction | null
}

export function repairPlan(r: NonNullable<CheckLine['repair']>): RepairPlan {
  switch (r.id) {
    case 'heal-file':
      return { kind: 'heal', confirm: HEAL_CONFIRM, guard: 'restore' }
    case 'open-restore':
      return { kind: 'open-restore', confirm: null, guard: null }
    case 'backup-now':
      return { kind: 'backup', confirm: null, guard: null }
    case 'reconnect-drive':
      return { kind: 'reconnect', confirm: RECONNECT_CONFIRM, guard: 'reconnect-drive' }
    case 'restart-rclone':
      return { kind: 'restart-rclone', confirm: RESTART_RCLONE_CONFIRM, guard: 'restart-rclone' }
    case 'resume-move':
      return { kind: 'resume-move', confirm: null, guard: 'resume-move' }
    case 'show-interrupted':
      return { kind: 'go-transfers', confirm: null, guard: null }
    case 'export-recovery-kit':
      return { kind: 'recovery-kit', confirm: null, guard: null }
    case 'open-bin':
      return { kind: 'go-bin', confirm: null, guard: null }
    case 'start-held':
      return { kind: 'start-held', confirm: null, guard: null }
    case 'restart-normal':
      return { kind: 'restart-normal', confirm: RESTART_NORMAL_CONFIRM, guard: 'restart-app' }
  }
}

export type CanRun = { ok: boolean; reason?: string }
export type CanRunMap = Partial<Record<SafetyAction, CanRun>>

/** Why a button is shown disabled (main's own sentence); null when it may run, or when main has not answered yet. */
export function disabledReason(map: CanRunMap, guard: SafetyAction | null): string | null {
  if (guard === null) return null
  const r = map[guard]
  if (!r || r.ok) return null
  return r.reason && r.reason.trim() ? r.reason : '지금은 할 수 없습니다.'
}

export const ACTIONS: readonly SafetyAction[] = ['reconnect-drive', 'restart-rclone', 'restore', 'restart-app', 'resume-move']

/** Main is asked what it would refuse at most this often (review S5: progress can come several times a second). */
export const CAN_RUN_MIN_MS = 2000

/** How long to wait before asking main again after a change, given when it was last asked (never sooner than 300 ms). */
export function canRunWait(lastAt: number, now: number): number {
  return Math.max(300, CAN_RUN_MIN_MS - (now - lastAt))
}

/** The tools of the screen (the ones that are plain buttons of one row). */
export const TOOL_RECONNECT = {
  label: '드라이브 다시 연결',
  help: '드라이브가 보이지 않거나 열리지 않을 때 누릅니다.',
  confirm: RECONNECT_CONFIRM,
  guard: 'reconnect-drive' as SafetyAction,
  done: '드라이브를 다시 연결했습니다.'
}
export const TOOL_RESTART_RCLONE = {
  label: 'rclone 다시 시작',
  help: '드라이브와 Google Drive 를 이어 주는 부분이 멈춘 것 같을 때 누릅니다.',
  confirm: RESTART_RCLONE_CONFIRM,
  guard: 'restart-rclone' as SafetyAction,
  done: 'rclone 을 다시 시작했습니다.'
}
export const TOOL_REBUILD_INDEX = {
  label: '검색 색인 다시 만들기',
  help: '찾기 결과가 이상할 때, 보관함의 이름 목록을 처음부터 다시 읽습니다.',
  done: '색인을 다시 만들기 시작했습니다.'
}
export const TOOL_BACKUP = {
  label: '지금 백업',
  help: '앱의 설정과 기록, rclone 설정을 이 PC 안에 복사해 둡니다.'
}
export const TOOL_RESTORE = {
  label: '백업에서 되돌리기',
  help: '백업해 둔 설정과 기록으로 되돌립니다. 지금 파일은 먼저 따로 저장해 둡니다.'
}
export const TOOL_SAFE = {
  label: '안전 모드로 다시 시작',
  help: '드라이브 자동 연결, 전송 이어 하기, 썸네일, 색인 갱신을 멈춘 채 한 번만 엽니다. 필요한 것은 직접 시작할 수 있습니다.',
  confirm: RESTART_SAFE_CONFIRM
}
export const TOOL_NORMAL = {
  label: '보통으로 다시 시작',
  help: '멈춰 둔 일을 모두 되살려 앱을 다시 시작합니다.',
  confirm: RESTART_NORMAL_CONFIRM
}
export const TOOL_DIAGNOSTICS = {
  label: '진단 파일 저장',
  help: '버전, 점검 결과, 설정(비밀번호와 경로는 뺌), 개수, 최근 기록을 글 파일로 저장합니다. 어디로도 보내지 않습니다.',
  rcloneLog: '파일 이름이 들어 있는 rclone 기록도 포함',
  rcloneLogHint: '켜면 파일과 폴더 이름이 파일에 들어갑니다 (사진 이름은 빼고). 남에게 보낼 거라면 끄세요.',
  saved: '진단 파일을 저장했습니다.'
}

export const TROUBLE_TITLE = '문제 해결'
export const TROUBLE_LEAD = '앱이 시작될 때 한 점검의 결과와, 문제가 생겼을 때 쓰는 단추를 모았습니다.'
export const RECHECK_BUTTON = '다시 점검'
export const DRIVE_CHECK_LABEL = 'Google Drive 에 닿는지도 확인'
export const DRIVE_CHECK_HINT = '한 번 물어봅니다. 15초까지 걸릴 수 있습니다.'
export const BACK_TO_SETTINGS = '설정으로 돌아가기'
export const SETTINGS_CARD_TITLE = '문제 해결'
export const SETTINGS_CARD_HELP = '앱이 이상할 때 점검 결과를 보고, 백업에서 되돌리고, 진단 파일을 저장합니다.'
export const SETTINGS_CARD_OPEN = '문제 해결 열기'

/** The tools' own sentence for a check done: what it found, in one line. */
export function checkDoneText(check: CheckReport): string {
  const s = checkSummary(check)
  return s.tone === 'ok' ? '점검했습니다. 모두 정상입니다.' : `점검했습니다. ${s.text}`
}

// ---------------------------------------------------------------------------
// safe mode
// ---------------------------------------------------------------------------

export const SAFE_REASON_TEXT: Record<SafeModeReason, string> = {
  arg: '안전 모드로 시작하라는 요청이 있었습니다.',
  crashes: '10분 안에 앱이 갑자기 꺼진 채 시작된 일이 세 번 있었습니다.',
  dialog: '시작하는 중에 문제가 생겨 안전 모드를 골랐습니다.'
}
export const SAFE_TITLE = '안전 모드로 열렸습니다'
export const SAFE_BODY = '드라이브 자동 연결과 전송 이어 하기, 썸네일, 색인 갱신은 멈춰 있습니다. 필요한 것은 직접 시작할 수 있습니다.'
export const SAFE_LEAVE = '보통으로 다시 시작'

export const HELD_TEXT: Record<HeldWork, { label: string; start: string }> = {
  transfers: { label: '전송 이어 하기', start: '지금 시작' },
  drive: { label: '드라이브 자동 연결', start: '지금 연결' },
  index: { label: '검색 색인 갱신', start: '지금 시작' },
  thumbs: { label: '썸네일 만들기', start: '지금 시작' }
}

export function heldLine(w: HeldWork): string {
  return `${HELD_TEXT[w].label} — 멈춰 있습니다`
}

// ---------------------------------------------------------------------------
// banners
// ---------------------------------------------------------------------------

export type BannerActionId = 'open-screen' | 'restart-normal' | 'resume-move' | 'dismiss-move' | 'dismiss-notice' | 'later'
export type BannerAction = { id: BannerActionId; label: string; primary?: boolean }
export type Banner = {
  /** Changes when the banner's meaning changes (a key for the window, and what [나중에] remembers). */
  key: string
  tone: SafetyTone
  title: string
  body: string[]
  actions: BannerAction[]
  /** The notice this banner shows (for [닫기]). */
  noticeId?: string
  /** A quiet one-line notice (files put back by themselves). */
  quiet?: boolean
}

export const OPEN_SCREEN: BannerAction = { id: 'open-screen', label: '문제 해결 열기' }
const CLOSE: BannerAction = { id: 'dismiss-notice', label: '닫기' }

export const MOVE_TITLE = (m: Pick<MoveNotice, 'total' | 'done'>): string => `지난번 옮기기가 도중에 끊겼습니다: ${m.total}개 중 ${m.done}개 완료`
export const MOVE_BODY = '남은 것은 원래 자리에 그대로 있습니다. [이어서 하기] 를 누르기 전에는 아무것도 옮기지 않습니다.'
export const MOVE_WHY: Record<MoveNotice['cut'], string> = { crash: '앱이 꺼져 멈췄습니다.', rclone: '드라이브 연결이 끊겨 멈췄습니다.' }

/** The banner for a free-space level of 'critical'; the drive as the user knows it ('C:'). */
export function diskBanner(s: SafetyState['disk']): Banner {
  const drive = s.drive ? `${s.drive} 드라이브` : '저장 공간'
  return {
    key: 'disk-critical',
    tone: 'danger',
    title: `${drive}의 빈 공간이 거의 없습니다`,
    body: [
      `${s.freeBytes !== null ? `남은 공간 ${formatBytes(s.freeBytes)}. ` : ''}썸네일 저장은 멈췄고, 내려받기처럼 공간이 필요한 일은 실패할 수 있습니다. 파일을 지워 공간을 만들어 주세요.`
    ],
    actions: []
  }
}

/** The banner for start-check problems; leads to the screen. A file that needs the user's click is named first. */
export function checkBanner(check: CheckReport): Banner | null {
  const problems = check.lines.filter((l) => l.verdict === 'problem')
  if (problems.length === 0) return null
  const heal = problems.find((l) => l.repair?.id === 'heal-file')
  return {
    key: `check:${check.at}`,
    tone: 'danger',
    title: `점검에서 문제 ${problems.length}건을 찾았습니다`,
    body: [heal ? '백업에서 되살려야 하는 파일이 있습니다. 문제 해결 화면에서 눌러 주세요.' : problems[0].text],
    actions: [{ ...OPEN_SCREEN, primary: true }, { id: 'later', label: '나중에' }]
  }
}

const NOTICE_ORDER: Record<SafetyNotice['kind'], number> = { 'restore-failed': 0, unexpected: 1, 'disk-low': 2, healed: 3, restored: 4 }

export function noticeBanner(n: SafetyNotice): Banner {
  const quiet = n.kind === 'healed' || n.kind === 'restored'
  const tone: SafetyTone = n.kind === 'restored' ? 'ok' : quiet ? 'info' : 'warn'
  const actions: BannerAction[] = n.kind === 'restore-failed' || n.kind === 'unexpected' ? [OPEN_SCREEN, CLOSE] : [CLOSE]
  return { key: `notice:${n.id}`, tone, title: '', body: [n.text], actions, noticeId: n.id, ...(quiet ? { quiet: true } : {}) }
}

/**
 * Which one banner shows now (one at a time), highest first: safe mode, a cut-off move (it waits for the user's click),
 * a nearly full disk (standing), start-check problems, then the one-time notices. On the troubleshooting screen itself the
 * banners that only lead there are left out, as are their buttons. `laterOf`: the check's time at which the user said
 * [나중에]; that check's banner stays away until a newer check.
 */
export function pickBanner(s: SafetyState | null, o: { onScreen: boolean; laterOf: number | null }): Banner | null {
  if (!s) return null
  if (s.safeMode.on && !o.onScreen) {
    return {
      key: `safe:${s.safeMode.reason}`,
      tone: 'warn',
      title: SAFE_TITLE,
      body: [SAFE_REASON_TEXT[s.safeMode.reason], SAFE_BODY],
      actions: [{ id: 'restart-normal', label: SAFE_LEAVE, primary: true }, OPEN_SCREEN]
    }
  }
  if (s.move) {
    return {
      key: `move:${s.move.startedAt}`,
      tone: 'warn',
      title: MOVE_TITLE(s.move),
      body: [MOVE_WHY[s.move.cut], MOVE_BODY],
      actions: [
        { id: 'resume-move', label: '이어서 하기', primary: true },
        { id: 'dismiss-move', label: '그대로 두기' }
      ]
    }
  }
  if (s.disk.level === 'critical') return diskBanner(s.disk)
  if (s.check && !o.onScreen && s.check.at !== o.laterOf) {
    const b = checkBanner(s.check)
    if (b) return b
  }
  const notices = [...s.notices].sort((a, b) => NOTICE_ORDER[a.kind] - NOTICE_ORDER[b.kind] || b.at - a.at)
  if (notices.length === 0) return null
  const b = noticeBanner(notices[0])
  if (o.onScreen) b.actions = b.actions.filter((a) => a.id !== 'open-screen')
  return b
}

/** Progress text of a resumed move. */
export function resumeProgress(m: { done: number; total: number; moved?: number }): string {
  return `옮기는 중… ${m.total}개 중 ${m.done}개 완료`
}

/** What a resumed move did, for the banner that replaces the question. */
export function resumeResult(r: MoveReport, target: string): { tone: SafetyTone; text: string } {
  if (r.total === 0 && r.moved === 0) return { tone: 'info', text: '옮길 것이 남아 있지 않았습니다. 이미 모두 옮겨졌습니다.' }
  const line = choiceLine(r, target)
  // [멈추기] ended it: said as the vault screen says it; the main process has settled the journal, so it is not offered again.
  if (r.stopped) return { tone: 'info', text: line ? stoppedChoiceLine(line) : stoppedMoveLine(r) }
  if (r.failed) {
    return {
      tone: 'warn',
      text: line ?? `${r.moved}개를 옮기고 멈췄습니다: ${r.failed.name} — ${r.failed.error} (남은 것은 원래 자리에 있습니다)`
    }
  }
  return { tone: 'ok', text: line ?? `이어서 옮겼습니다: ${r.total}개 중 ${r.moved}개 완료` }
}

// ---------------------------------------------------------------------------
// the list of backups (백업에서 되돌리기)
// ---------------------------------------------------------------------------

export const RESTORE_TITLE = '백업에서 되돌리기'
export const RESTORE_LEAD = '날짜를 고르고, 되돌릴 파일을 고릅니다. 지금 파일은 먼저 따로 저장해 두고, 앱을 다시 시작하면 바뀝니다.'
export const RESTORE_NONE = '아직 백업이 없습니다. [지금 백업] 을 눌러 만들 수 있습니다.'
export const RESTORE_BUTTON = '고른 것 되돌리기'
export const RESTORE_CLOSE = '닫기'
export const PICK_ALL = '모두 고르기'
export const PICK_NONE = '모두 빼기'
export const SET_SAME = '지금과 같습니다.'
export const BAD_COPY_NOTE = '읽을 수 없는 사본은 되돌릴 수 없습니다.'
export const RCLONE_CONF_LABEL = 'rclone 설정(rclone.conf)도 되돌리기'
export const RCLONE_CONF_WARNING = '보관함 열쇠와 Google 로그인이 들어 있습니다. 되돌리면 지금의 로그인이 이 백업 때의 것으로 바뀝니다.'

export function setTitle(s: Pick<BackupSetView, 'at' | 'reasonText'>): string {
  return `${formatWhen(s.at)} · ${s.reasonText}`
}

/** What differs from now, in plain words (the files that are the same are left out by main). */
export function setSummary(s: Pick<BackupSetView, 'changes' | 'allParsed'>): string {
  const base = s.changes.length > 0 ? s.changes.join(' · ') : SET_SAME
  return s.allParsed ? base : `${base} (읽을 수 없는 사본이 있습니다)`
}

/** The state files of a set that can be restored (the rclone.conf row has its own check box). */
export function stateRows(s: Pick<BackupSetView, 'files'>): BackupFileView[] {
  return s.files.filter((f) => f.rcloneConf !== true)
}

export function confRow(s: Pick<BackupSetView, 'files'>): BackupFileView | null {
  return s.files.find((f) => f.rcloneConf === true) ?? null
}

/**
 * Ticked when a set is opened: every readable file that differs from now — but never the transfer list, the MEGA
 * migration's record or the drive's record (UNTICKED_FILES): they hold work in progress (review M2).
 */
export function defaultPick(s: Pick<BackupSetView, 'files'>): string[] {
  return stateRows(s)
    .filter((f) => f.parsed && f.change !== '같음' && !UNTICKED_FILES.includes(f.name))
    .map((f) => f.name)
}

/** The one line under the file list when the set holds a work file (shown whether it is ticked or not). */
export const RESTORE_WORK_NOTE =
  '전송 목록이나 MEGA 옮기기 기록을 되돌리면 그때의 끝나지 않은 전송이 다시 생깁니다. 되돌린 뒤에는 저절로 시작하지 않고, 문제 해결에서 [전송 이어 하기] 를 누를 때 시작합니다.'

export function hasWorkFile(s: Pick<BackupSetView, 'files'>): boolean {
  return stateRows(s).some((f) => f.parsed && WORK_FILES.includes(f.name))
}

export function pickAll(s: Pick<BackupSetView, 'files'>): string[] {
  return stateRows(s)
    .filter((f) => f.parsed)
    .map((f) => f.name)
}

export function fileChange(f: BackupFileView): string {
  return f.change ?? ''
}

export function canRestore(picked: readonly string[], rcloneConf: boolean): boolean {
  return picked.length > 0 || rcloneConf
}

/** The arguments of safety:restore. Only readable files are sent; rclone.conf only when its own box is ticked. */
export function restoreArgs(
  s: Pick<BackupSetView, 'id' | 'files'>,
  picked: readonly string[],
  rcloneConf: boolean
): { id: string; files: string[]; rcloneConf?: true } {
  const readable = new Set(pickAll(s))
  const conf = confRow(s)
  return {
    id: s.id,
    files: picked.filter((n) => readable.has(n)),
    ...(rcloneConf && conf !== null && conf.parsed ? { rcloneConf: true as const } : {})
  }
}

/** The line over the buttons of the backup row: how many sets, and how new the newest is. */
export function backupLine(b: SafetyState['backups']): string {
  if (b.count === 0 || b.newestAt === null) return '백업이 아직 없습니다.'
  return `백업 ${b.count}개 · 가장 최근 ${formatWhen(b.newestAt)}`
}
