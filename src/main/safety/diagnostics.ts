// The diagnostics file (v13.4 S4): one text file the user saves where they choose — never sent anywhere. Versions, the
// start check, the settings without secrets and paths, counts (never names) of what the stores hold, and the last lines
// of app.log and crash.log, masked (mask.ts). rclone.log only when the user ticked it (it holds file names; secrets and
// paths of this PC are still masked). Never rclone.conf, never a backup set, never the recovery kit.
import type { CheckReport, SafeMode } from '../../shared/safety'
import { maskText, type MaskOptions } from './mask'
import type { RunEntry } from './runMarker'
import type { FileScan } from './stateFiles'
import { stateFile } from './stateFiles'
import { shortDate } from './startCheck'

export const APP_LOG_LINES = 300
export const CRASH_LOG_LINES = 200
export const RCLONE_LOG_LINES = 200

/** The last `n` lines of a text (a log's tail). */
export function tailLines(text: string, n: number): string {
  const lines = text.split(/\r?\n/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(-n).join('\n')
}

type Shown = 'as-is' | 'set' | 'count'

/**
 * How each setting shows: 'as-is' (numbers, flags, remote names, the drive letter), 'set' (paths and folder names:
 * 정해짐 / 없음), 'count' (lists). A key not named here shows its kind only.
 */
const SETTINGS_SHOWN: Record<string, Shown> = {
  transfers: 'as-is',
  smallTransfers: 'as-is',
  fastMode: 'as-is',
  stagingDir: 'set',
  stagingCapGb: 'as-is',
  stagingBigDir: 'set',
  subscriptionEndsOn: 'as-is',
  subscriptionSnoozedUntil: 'as-is',
  lastKnownTotal: 'as-is',
  quotaShrunkFrom: 'as-is',
  lastBackupAt: 'as-is',
  lastBackupDir: 'set',
  driveLoggedInAt: 'as-is',
  transferWindow: 'as-is',
  showTransferWindow: 'as-is',
  lastUploadFolder: 'set',
  lastUploadSourceDir: 'set',
  lastDownloadFolder: 'set',
  pickerWindow: 'as-is',
  sourceRemote: 'as-is',
  driveRemote: 'as-is',
  vaultRemote: 'as-is',
  vaultFolder: 'set',
  mountPoint: 'as-is',
  autoMount: 'as-is',
  recoveryKitSaved: 'as-is',
  extraProtected: 'count',
  // v13.9: the playback cache's place is a path (정해짐 / 없음 only); its limits are plain values.
  playbackCacheDir: 'set',
  playbackCacheMaxGB: 'as-is',
  playbackCacheMaxAge: 'as-is'
}

/** A bare drive letter ('X:') is no path. */
const looksLikePath = (s: string): boolean => /[\\/]|^[A-Za-z]:./.test(s)

/** A value shown as it is only when it is a number, a flag, or a short word without a path in it. */
function plainValue(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v)
  if (typeof v === 'string') return looksLikePath(v) || v.length > 40 ? '(정해짐)' : v
  if (Array.isArray(v)) return `(${v.length}개)`
  if (typeof v === 'object') {
    // Only numbers and flags of a small object (a window's place).
    const parts = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => typeof x === 'number' || typeof x === 'boolean')
      .map(([k, x]) => `${k}=${x}`)
    return parts.length ? `{${parts.join(', ')}}` : '(있음)'
  }
  return `(${typeof v})`
}

/** The settings as lines `key: value`, without secrets, paths or names. The UI preferences one by one. */
export function settingsLines(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['(읽지 못함)']
  const out: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (/pass|token|secret|key/i.test(k)) {
      out.push(`${k}: (숨김)`)
      continue
    }
    if (k === 'ui' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [uk, uv] of Object.entries(v as Record<string, unknown>)) {
        out.push(`ui.${uk}: ${/dir|folder|path/i.test(uk) ? (uv ? '(정해짐)' : '(없음)') : plainValue(uv)}`)
      }
      continue
    }
    const how = SETTINGS_SHOWN[k]
    if (how === 'set') out.push(`${k}: ${v === undefined || v === null || v === '' ? '(없음)' : '(정해짐)'}`)
    else if (how === 'count') out.push(`${k}: ${Array.isArray(v) ? `${v.length}개` : '(없음)'}`)
    else if (how === 'as-is') out.push(`${k}: ${plainValue(v)}`)
    else out.push(`${k}: (${Array.isArray(v) ? 'list' : typeof v})`)
  }
  return out
}

export type DiagnosticsInput = {
  at: number
  /** Label and value: app, build, Electron, Chromium, Node, Windows, rclone. */
  versions: readonly [string, string][]
  safeMode: SafeMode
  runs: readonly RunEntry[]
  check: CheckReport | null
  settings: unknown
  files: readonly FileScan[]
  /** Label and text of numbers only (what the stores hold). */
  counts: readonly [string, string][]
  appLog: string
  crashLog: string
  /** Only when the user ticked it. */
  rcloneLog?: string
  mask: MaskOptions
}

const VERDICT: Record<'ok' | 'warn' | 'problem', string> = { ok: '정상', warn: '주의', problem: '문제' }

export function diagnosticsText(d: DiagnosticsInput): string {
  const out: string[] = []
  const section = (title: string): void => {
    out.push('', `[${title}]`)
  }
  out.push('CloudVault 진단 파일')
  out.push(`만든 때: ${shortDate(d.at)}`)
  out.push('이 파일에는 비밀번호·토큰·이 PC의 경로·보관함의 파일과 폴더 이름을 넣지 않았습니다 (가린 곳은 <이름>, <경로> 처럼 보입니다).')
  if (d.rcloneLog !== undefined) out.push('rclone 기록을 넣었습니다: 그 부분에는 보관함의 파일 이름이 들어 있습니다 (사진 이름은 뺐습니다).')

  section('판')
  for (const [k, v] of d.versions) out.push(`${k}: ${maskText(v, { ...d.mask, keepNames: true })}`)
  out.push(`안전 모드: ${d.safeMode.on ? `예 (${d.safeMode.reason})` : '아니오'}`)
  out.push(`최근 시작 ${d.runs.length}번:`)
  for (const r of d.runs.slice(-10)) out.push(`  ${shortDate(r.at)} ${r.ok ? '정상 시작' : '제대로 시작 못 함'}${r.clean ? ', 정상 종료' : ''}${r.safe ? ', 안전 모드' : ''}`)

  section(d.check ? `시작 점검 (${shortDate(d.check.at)}${d.check.withDrive ? ', Google Drive 포함' : ''})` : '시작 점검')
  if (!d.check) out.push('(아직 하지 않음)')
  // The check's own sentences: they hold no names (counts, the drive letter, labels), masked all the same.
  else for (const l of d.check.lines) out.push(`${VERDICT[l.verdict]} | ${maskText(l.text, d.mask)}`)

  section('설정')
  out.push(...settingsLines(d.settings))

  section('기록 파일')
  for (const f of d.files) out.push(`${stateFile(f.name)?.label ?? f.name} (${f.name}): ${{ ok: '읽음', missing: '없음', unreadable: '열지 못함', bad: '깨짐', other: '다른 판의 형식' }[f.state]}, ${f.bytes}바이트`)

  section('개수')
  for (const [k, v] of d.counts) out.push(`${k}: ${v}`)

  section(`app.log 마지막 ${APP_LOG_LINES}줄`)
  out.push(maskText(tailLines(d.appLog, APP_LOG_LINES), d.mask) || '(없음)')

  section(`crash.log 마지막 ${CRASH_LOG_LINES}줄`)
  out.push(maskText(tailLines(d.crashLog, CRASH_LOG_LINES), d.mask) || '(없음)')

  if (d.rcloneLog !== undefined) {
    section(`rclone.log 마지막 ${RCLONE_LOG_LINES}줄 (파일 이름 포함)`)
    out.push(maskText(tailLines(d.rcloneLog, RCLONE_LOG_LINES), { ...d.mask, keepNames: true }) || '(없음)')
  }
  // Windows line ends throughout (Notepad), the masked logs' included.
  return `${out.join('\n').split('\n').join('\r\n')}\r\n`
}
