// What the X: section of the transfers screen shows: the drive's summary line, its warnings, the words of each
// file's stage and the lines about interrupted copies and files a previous run left. Pure functions, so they can
// be tested without a window; TransfersScreen.tsx draws them.
import type { XDriveFile, XDriveInterrupted, XDriveRecent, XDriveState } from '../../../shared/types'
import { formatBytes, formatCount, formatEta, formatSpeed } from '../format'
import type { Tone } from '../ui'
import type { LinePiece } from './transferView'

// Every text that names the drive takes its letter as the user knows it ('X:', from `driveLetter(mountPoint)`); there is
// no default, so that a caller cannot forget it.

/** The section's heading. */
export const xdriveTitle = (letter: string): string => `${letter} 드라이브`

/** The button that connects the drive again. */
export const xdriveConnectLabel = (letter: string): string => `${letter} 연결`

export const xdriveHint = (letter: string): string =>
  `탐색기로 ${letter} 에 넣은 파일입니다. 같은 이름이 있으면 탐색기가 묻고, 바꾸면 통째로 다시 올립니다. ‘같으면 건너뛰기’와 내용 비교는 보관함 화면에 끌어다 놓을 때만 됩니다. ${letter} 올리기는 일시정지할 수 없습니다 (속도 제한은 함께 걸립니다).`

/** Under the speed limit boxes of the transfers screen: what else the limit holds for. */
export const limitAlsoNote = (letter: string): string => `이 제한은 ${letter} 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다.`

export const XDRIVE_COPYING = '탐색기에서 복사 중'
export const AUTO_SHOW_LABEL = '전송이 시작되면 전송 창 띄우기'

/** Interrupted files named before '외 n개'. */
const INTERRUPTED_NAMES = 5

const pad = (n: number): string => String(n).padStart(2, '0')

/** Epoch ms -> 'HH:MM', local time. */
function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Epoch ms -> 'MM-DD HH:MM', local time. */
function dayAndClock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(ms)}`
}

/** The section shows while the drive is connected, or while there is still something to tell about it. */
export function showsXDrive(s: XDriveState | null): boolean {
  if (!s) return false
  return (
    s.mounted || s.copying.length > 0 || s.recent.length > 0 || s.interrupted.length > 0 || (s.leftover ?? 0) > 0
  )
}

/** '복사 중 1 · 올리는 중 1 · 대기 3 · 임시 보관 27.4 MB'; '복사 중' only while Explorer is writing a file. */
export function xdriveSummary(s: XDriveState): string {
  const copying = s.copying.length + s.copyingMore
  const parts = [
    `올리는 중 ${formatCount(s.uploading)}`,
    `대기 ${formatCount(s.waiting)}`,
    `임시 보관 ${formatBytes(s.cacheBytes)}`
  ]
  if (copying > 0) parts.unshift(`복사 중 ${formatCount(copying)}`)
  return parts.join(' · ')
}

/** Shown in the warning colour in the section's head. */
export function xdriveWarnings(s: XDriveState): string[] {
  const out: string[] = []
  const retrying = s.files.filter((f) => f.phase === 'retrying').length
  // The list holds at most 100 files; rclone's own count is the true one when it is the larger.
  const failing = Math.max(retrying, s.errored)
  if (failing > 0) out.push(`올리지 못한 파일 ${formatCount(failing)}개 (다시 시도 중)`)
  if (s.outOfSpace) out.push('임시 보관 공간 부족')
  return out
}

export function xdriveFileStatus(f: XDriveFile): string {
  switch (f.phase) {
    case 'uploading':
      return '올리는 중'
    case 'waiting':
      return f.startsInSec !== undefined ? `대기 (${f.startsInSec}초 뒤 시작)` : '대기'
    case 'retrying': {
      // rclone's `tries` counts the tries already started: the next one is tries + 1.
      const next = `${f.tries + 1}번째`
      return f.startsInSec !== undefined ? `다시 시도 대기 (${next}, ${f.startsInSec}초 뒤)` : `다시 시도 대기 (${next})`
    }
  }
}

const FILE_TONE: Record<XDriveFile['phase'], Tone> = { uploading: 'info', waiting: 'neutral', retrying: 'warn' }

/**
 * The pieces of an X: file's third line (U3), the same kind as a batch's: the stage (in its tone), and while rclone's
 * stats name the file its speed and time left. Without a percentage it is just '올리는 중'.
 */
export function xdriveFilePieces(f: XDriveFile): LinePiece[] {
  const out: LinePiece[] = [{ key: 'status', text: xdriveFileStatus(f), tone: FILE_TONE[f.phase] }]
  if (xdriveFilePercent(f) !== null) {
    if (f.speed !== undefined && f.speed > 0) out.push({ key: 'speed', text: formatSpeed(f.speed) })
    if (f.etaSec !== undefined) out.push({ key: 'left', text: formatEta(f.etaSec) })
  }
  return out
}

/** How far the file's upload is (0..100), or null while there is no number to show (not uploading, or not named by rclone). */
export function xdriveFilePercent(f: XDriveFile): number | null {
  if (f.phase !== 'uploading' || f.percent === undefined || !Number.isFinite(f.percent)) return null
  return Math.min(100, Math.max(0, f.percent))
}

/** '올라감 09:21' |'올리기 전에 지워짐 09:07' (local time). */
export function xdriveRecentText(r: XDriveRecent): string {
  return `${r.result === 'uploaded' ? '올라감' : '올리기 전에 지워짐'} ${clock(r.at)}`
}

/**
 * The line about copies that were cut short; null when there are none. Each name carries when it was cut. It ends by
 * saying that the half files set aside stay on C: until [목록 지우기] (the same sentence ends the notification,
 * xdriveNotice.ts).
 */
export function interruptedText(list: XDriveInterrupted[]): string | null {
  if (list.length === 0) return null
  const names = list.slice(0, INTERRUPTED_NAMES).map((f) => `${f.path} (${dayAndClock(f.at)})`)
  const more = list.length - names.length
  return (
    `복사가 끊겨 올리지 않은 파일 ${formatCount(list.length)}개: ${names.join(', ')}` +
    (more > 0 ? ` 외 ${formatCount(more)}개` : '') +
    ' — 탐색기에서 다시 넣어 주세요. 따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 디스크 공간을 차지합니다.'
  )
}

/**
 * Shown in place of the drive's section when its state could not be read at all (with [다시 시도]). `letter`: the
 * drive letter as the user knows it ('X:').
 */
export function xdriveLoadFailed(letter: string, reason: string): string {
  return `${letter} 드라이브 상태를 읽지 못했습니다: ${reason}`
}

/** Shown while the drive is not connected and a previous run left files that were not uploaded. */
export function leftoverText(letter: string, n: number): string {
  return `${letter} 가 연결되어 있지 않습니다. 지난번에 넣은 파일 ${formatCount(n)}개가 아직 올라가지 않았습니다.`
}
