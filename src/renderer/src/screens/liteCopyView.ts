// v13.20: what the lightweight copy card (설정 › 영상 경량 사본) says. Pure, so it can be tested without a window;
// LiteCopyCard.tsx draws it.
import { formatBytes } from '../../../shared/formatBytes'
import { parseCompanionName, type LiteBatchState, type LiteCleanupPreview, type LiteCleanupState, type LiteQuality } from '../../../shared/liteCopy'
import { middlePath } from './cacheView'
import type { ChoiceItem } from './settingsView'

export const LITE_CARD_TITLE = '영상 경량 사본'
export const LITE_CARD_HELP =
  '보관함의 동영상을 480p 또는 720p H.264 MP4 로 다시 만들어 원본 옆에 암호화해 둡니다. 변환하는 동안 원본과 사본은 이 PC 에 파일로 남지 않습니다. 이미 사본이 있는 영상은 건너뜁니다.'

export type LiteScopeChoice = 'all' | 'folder'
export const LITE_SCOPE_LABEL = '대상 범위'
export const LITE_SCOPE_CHOICES: readonly ChoiceItem<LiteScopeChoice>[] = [
  { value: 'all', label: '보관함 전체' },
  { value: 'folder', label: '폴더별 선택' }
]
export const LITE_QUALITY_LABEL = '화질'
export const LITE_QUALITY_CHOICES: readonly ChoiceItem<LiteQuality>[] = [
  { value: '480p', label: '480p — 가볍게' },
  { value: '720p', label: '720p — 더 선명하게' }
]

export const LITE_FOLDER_LABEL = '폴더'
export const LITE_FOLDER_PICK_BUTTON = '폴더 고르기'
export const LITE_FOLDER_PICK_TITLE = '경량 사본을 만들 폴더 고르기'
export const LITE_FOLDER_PICK_OK = '이 폴더로 정하기'
export const LITE_FOLDER_PICKED = '고른 폴더:'
export const LITE_FOLDER_NONE = '고른 폴더가 없습니다'
export const LITE_FOLDER_ROOT = '보관함 맨 위 (전체)'
/** Shown beside [폴더 고르기] when 폴더별 선택 is chosen but no folder was picked yet. */
export const LITE_FOLDER_NEEDED = '사본을 만들 폴더를 먼저 고르세요.'

export const LITE_START_BUTTON = '경량 사본 만들기'
export const LITE_PAUSE_BUTTON = '일시정지'
export const LITE_RESUME_BUTTON = '계속'
export const LITE_STOP_BUTTON = '중지'
export const LITE_RUNNING_NOTE = '영상에 따라 몇 분 걸릴 수 있습니다. 설정 화면을 옮겨도 작업은 계속됩니다.'
export const LITE_PAUSED_NOTE = '일시정지 중에는 다음 영상을 시작하지 않습니다. [계속]을 누르면 남은 영상부터 이어서 만듭니다.'
export const LITE_FAILURES_TITLE = '사본을 만들지 못한 영상'

/** The folder line: the picked folder (shortened in the middle when long), or what to pick. `null`: not picked yet. */
export function liteFolderLine(path: string | null): string {
  if (path === null) return LITE_FOLDER_NONE
  return path === '' ? LITE_FOLDER_ROOT : middlePath(path)
}

/** True while the batch scans, converts, pauses or stops (paused included: its queue and lock are kept). */
export function liteBatchActive(s: LiteBatchState | null): boolean {
  return (
    s !== null &&
    (s.phase === 'scanning' ||
      s.phase === 'running' ||
      s.phase === 'pausing' ||
      s.phase === 'paused' ||
      s.phase === 'stopping')
  )
}

/** Videos still without a copy (paused queue size, or what a stop left undone). */
export function liteBatchRemaining(s: LiteBatchState): number {
  return Math.max(0, s.total - s.handled)
}

/** 0..100: the share of the videos handled (done, skipped and failed count). */
export function liteBatchPercent(s: LiteBatchState): number {
  if (!(s.total > 0)) return 0
  return Math.min(100, Math.max(0, Math.floor((s.handled / s.total) * 100)))
}

/**
 * v13.24: why videos were skipped, e.g. `이미 있음 9 · 이름 너무 김 3`; '' when none has been counted. Only the reasons
 * with a count are named, so the skipped total reads `건너뜀 12 (이미 있음 9 · 이름 너무 김 3)`.
 */
export function liteSkippedDetail(s: Pick<LiteBatchState, 'skippedExisting' | 'skippedTooLong' | 'skippedEmpty'>): string {
  const parts: string[] = []
  if ((s.skippedExisting ?? 0) > 0) parts.push(`이미 있음 ${s.skippedExisting}`)
  if ((s.skippedTooLong ?? 0) > 0) parts.push(`이름 너무 김 ${s.skippedTooLong}`)
  if ((s.skippedEmpty ?? 0) > 0) parts.push(`빈 파일 ${s.skippedEmpty}`)
  return parts.join(' · ')
}

export function liteBatchCounts(s: LiteBatchState): string {
  const detail = liteSkippedDetail(s)
  return `완료 ${s.done} · 건너뜀 ${s.skipped}${detail === '' ? '' : ` (${detail})`} · 실패 ${s.failed}`
}

/** The line under the bar (or beside the button when nothing runs now). */
export function liteBatchStatusLine(s: LiteBatchState): string {
  switch (s.phase) {
    case 'scanning':
      return '보관함에서 영상을 찾는 중…'
    case 'running':
      return `${s.handled} / ${s.total} (${liteBatchPercent(s)}%) · ${liteBatchCounts(s)}`
    case 'pausing':
      return `일시정지하는 중… ${s.handled} / ${s.total} · ${liteBatchCounts(s)}`
    case 'paused':
      return `일시정지됨 · 이미 만든 ${s.done}개는 Drive에 저장됨 · 남은 ${liteBatchRemaining(s)}개 대기 중`
    case 'stopping':
      return `멈추는 중… ${s.handled} / ${s.total} · ${liteBatchCounts(s)}`
    case 'done':
      return s.total === 0 ? '경량 사본을 만들 영상이 없습니다.' : `마쳤습니다. ${liteBatchCounts(s)}`
    case 'cancelled':
      // v13.22: what stopping left behind, in plain words: copies on Drive stay, the one under way was not saved, the
      // rest did not start.
      if (s.total === 0) return '중지했습니다. 영상을 찾는 중이어서 변환은 시작하지 않았습니다.'
      return `중지했습니다. 완료된 ${s.done}개는 Drive에 그대로 유지되고, 지금 변환 중이던 파일은 저장되지 않았으며, 남은 ${liteBatchRemaining(s)}개는 시작하지 않았습니다. (${liteBatchCounts(s)})`
    case 'failed':
      return `시작하지 못했습니다${s.error ? `: ${s.error}` : '.'}`
    default:
      return ''
  }
}

const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

/** The video(s) being converted right now, with the bytes of each copy streamed so far; '' when none is. */
export function liteBatchCurrentLine(s: LiteBatchState): string {
  if (s.phase === 'pausing') return '변환을 일시정지하는 중…'
  if (s.phase === 'stopping') return '변환을 멈추는 중…'
  if (s.phase !== 'running') return ''
  const active = s.active ?? (s.current !== null ? [{ path: s.current, bytes: s.currentBytes }] : [])
  if (active.length === 0) return ''
  const parts = active.map((a) => (a.bytes > 0 ? `${baseName(a.path)} · ${formatBytes(a.bytes)}` : baseName(a.path)))
  return `지금 변환 중: ${parts.join(' · ')}`
}

/** The last few single-video failures as lines for the card (newest last). */
export function liteBatchFailureLines(s: LiteBatchState): string[] {
  return s.failures.slice(-3).map((f) => `${baseName(f.path)} — ${f.reason}`)
}

// ---------------------------------------------------------------------------------------------------------------------
// v13.21: 설정 › 영상 경량 사본 › 경량 사본 정리
// ---------------------------------------------------------------------------------------------------------------------

export const LITE_CLEAN_BUTTON = '경량 사본 정리'
export const LITE_CLEAN_HELP =
  '선택한 범위의 경량 사본(480p · 720p)을 모두 찾아 Google Drive 휴지통으로 보냅니다. 원본 동영상은 그대로 둡니다.'
export const LITE_CLEAN_RUNNING_NOTE = '지우는 동안 설정 화면을 옮겨도 작업은 계속됩니다.'
export const LITE_CLEAN_FAILURES_TITLE = '지우지 못한 경량 사본'

export const LITE_CLEAN_CONFIRM_TITLE = '경량 사본을 정리할까요?'
export const LITE_CLEAN_CONFIRM_OK = '휴지통으로 보내기'
export const LITE_CLEAN_CONFIRM_LOOKING = '지울 경량 사본을 찾는 중… (보관함이 크면 시간이 걸릴 수 있습니다)'

/** The question before a cleanup: what goes and how much, that the originals stay, and the copies without an original. */
export function liteCleanConfirm(p: LiteCleanupPreview): { lines: string[]; warning: string | null } {
  if (p.count === 0) return { lines: ['정리할 경량 사본이 없습니다.'], warning: null }
  return {
    lines: [
      `경량 사본 ${p.count}개(합계 ${formatBytes(p.bytes)})를 Google Drive 휴지통으로 보냅니다.`,
      '원본 동영상은 지우지 않습니다. 휴지통으로 보낸 사본은 30일 뒤 완전히 지워집니다.'
    ],
    warning: p.orphan > 0 ? `이 중 ${p.orphan}개는 같은 폴더에 원본이 없습니다. 지우면 다시 만들 수 없을 수 있습니다.` : null
  }
}

/** True while the cleanup scans, removes, pauses or stops (paused included: its queue and lock are kept). */
export function liteCleanupActive(s: LiteCleanupState | null): boolean {
  return (
    s !== null &&
    (s.phase === 'scanning' ||
      s.phase === 'running' ||
      s.phase === 'pausing' ||
      s.phase === 'paused' ||
      s.phase === 'stopping')
  )
}

/** Copies still to remove (paused queue size, or what a stop left undone). */
export function liteCleanupRemaining(s: LiteCleanupState): number {
  return Math.max(0, s.total - s.handled)
}

/** 0..100: the share of the copies handled (deleted and failed count). */
export function liteCleanupPercent(s: LiteCleanupState): number {
  if (!(s.total > 0)) return 0
  return Math.min(100, Math.max(0, Math.floor((s.handled / s.total) * 100)))
}

/** The counts of a cleanup: what was deleted, how many of those had no original any more (원본 없음), and failures. */
export function liteCleanupCounts(s: LiteCleanupState): string {
  return `삭제됨 ${s.deleted} · 원본 없음 ${s.orphan} · 실패 ${s.failed}`
}

/** The line under the cleanup's bar (or its result when it ended). */
export function liteCleanupStatusLine(s: LiteCleanupState): string {
  switch (s.phase) {
    case 'scanning':
      return '보관함에서 경량 사본을 찾는 중…'
    case 'running':
      return `${s.handled} / ${s.total} (${liteCleanupPercent(s)}%) · ${liteCleanupCounts(s)}`
    case 'pausing':
      return `일시정지하는 중… ${s.handled} / ${s.total} · ${liteCleanupCounts(s)}`
    case 'paused':
      return `일시정지됨 · 지운 ${s.deleted}개는 Drive 휴지통으로 옮김 · 남은 ${liteCleanupRemaining(s)}개 대기 중`
    case 'stopping':
      return `멈추는 중… ${s.handled} / ${s.total} · ${liteCleanupCounts(s)}`
    case 'done':
      return s.total === 0 ? '정리할 경량 사본이 없습니다.' : `정리 완료. ${liteCleanupCounts(s)}`
    case 'cancelled':
      if (s.total === 0) return '중지했습니다. 경량 사본을 찾는 중이어서 지운 것이 없습니다.'
      return `중지했습니다. 지운 ${s.deleted}개는 Drive 휴지통으로 옮겨졌고, 남은 ${liteCleanupRemaining(s)}개는 지우지 않았습니다. (삭제됨 ${s.deleted} · 원본 없음 ${s.orphan} · 실패 ${s.failed})`
    case 'failed':
      return `시작하지 못했습니다${s.error ? `: ${s.error}` : '.'}`
    default:
      return ''
  }
}

/** The copy's original name (from the copy's own name), or the file name when it does not parse. */
function companionSourceName(path: string): string {
  const name = baseName(path)
  return parseCompanionName(name)?.sourceName ?? name
}

/** The copy being removed right now; '' when none is. */
export function liteCleanupCurrentLine(s: LiteCleanupState): string {
  if (s.phase === 'pausing') return '정리를 일시정지하는 중…'
  if (s.phase === 'stopping') return '정리를 멈추는 중…'
  if (s.phase !== 'running' || s.current === null) return ''
  return `지우는 중: ${companionSourceName(s.current)}의 경량 사본`
}

/** The last few single-copy failures as lines for the card (newest last). */
export function liteCleanupFailureLines(s: LiteCleanupState): string[] {
  return s.failures.slice(-3).map((f) => `${companionSourceName(f.path)} — ${f.reason}`)
}
