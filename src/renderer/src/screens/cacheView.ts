// v13.9 A: what the playback cache card (설정 › 재생 캐시) says. Pure, so it can be tested without a window;
// PlaybackCacheCard.tsx draws it.
import { formatBytes } from '../../../shared/formatBytes'
import type { CacheMaxAge, PlaybackCacheUsage, PlaybackCacheView } from '../../../shared/types'
import type { ChoiceItem } from './settingsView'

export const CACHE_TITLE = '재생 캐시'

/** `letter`: the vault's drive ('X:'), null while it is not known. */
export function cacheHelp(letter: string | null): string {
  return (
    `${letter ?? '드라이브'} 에서 연 파일의 사본을 이 PC 에 잠시 두어, 다시 열 때 바로 엽니다. ` +
    '보관함과 달리 암호화되지 않은 채로 저장됩니다.'
  )
}

export const CACHE_PLACE_LABEL = '위치'
export const CACHE_PICK_BUTTON = '바꾸기…'
export const CACHE_DEFAULT_BUTTON = '기본 위치로'
export const CACHE_MAX_LABEL = '최대 크기'
export const CACHE_AGE_LABEL = '보관 기간'
export const CACHE_SIZE_LABEL = '지금 크기'
export const CACHE_CLEAR_BUTTON = '캐시 비우기'

export const CACHE_MAX_CHOICES: readonly ChoiceItem<number>[] = [
  { value: 5, label: '5GB' },
  { value: 10, label: '10GB' },
  { value: 20, label: '20GB' },
  { value: 50, label: '50GB' },
  { value: 0, label: '제한 없음' }
]

export const CACHE_AGE_CHOICES: readonly ChoiceItem<CacheMaxAge>[] = [
  { value: '1h', label: '1시간' },
  { value: '1d', label: '1일' },
  { value: '7d', label: '7일' }
]

export const CACHE_LIMIT_NOTE =
  '한도를 넘거나 기간이 지나면 오래 쓰지 않은 사본부터 지웁니다. 쓰는 중이거나 올라가기를 기다리는 파일은 지우지 않습니다.'

/** Why the drive goes away: every change here restarts rclone or lets go of the drive for a moment. */
export function restartHelp(letter: string | null): string {
  return `바꾸거나 비우는 동안 ${letter ?? '드라이브'} 가 잠깐 끊겼다가 다시 연결됩니다.`
}

export function pickConfirm(letter: string | null): string {
  return `폴더를 고르면 rclone 이 다시 시작되어 ${letter ?? '드라이브'} 가 잠깐 끊깁니다. 예전 위치의 캐시는 지웁니다. 고를까요?`
}

export function defaultConfirm(letter: string | null): string {
  return `rclone 이 다시 시작되어 ${letter ?? '드라이브'} 가 잠깐 끊깁니다. 고른 위치의 캐시는 지웁니다. 되돌릴까요?`
}

export function clearConfirm(letter: string | null): string {
  const l = letter ?? '드라이브'
  return `${l} 가 잠깐 끊겼다가 다시 연결됩니다. ${l} 에서 열어 둔 파일(재생 중인 동영상 등)은 닫힙니다. 비울까요?`
}

/**
 * A long path shortened in the middle: the start (drive and first folders) and the end (the last folders) stay, '…'
 * between. The card's CSS also cuts at the end, so nothing can widen the card whatever the width; the tooltip has it whole.
 */
export function middlePath(p: string, max = 56): string {
  if (p.length <= max) return p
  const keep = max - 1
  const head = Math.ceil(keep * 0.4)
  return `${p.slice(0, head)}…${p.slice(p.length - (keep - head))}`
}

/** The folder line: the folder in use (shortened in the middle), marked when it is rclone's own place. */
export function placeLine(v: PlaybackCacheView | null): string {
  if (!v) return ''
  if (!v.root) return '확인하지 못했습니다'
  return v.chosen ? middlePath(v.root) : `${middlePath(v.root)} (기본 위치)`
}

/** 'C: 남은 공간 120 GB'; '' when not known. */
export function freeLine(v: PlaybackCacheView | null): string {
  if (!v || v.freeBytes === null || !v.root) return ''
  const m = /^(?:\\\\\?\\)?([A-Za-z]:)/.exec(v.root)
  return `${m ? `${m[1].toUpperCase()} ` : ''}남은 공간 ${formatBytes(v.freeBytes)}`
}

/** [기본 위치로] does something: a chosen place is in use, or one is saved that could not be used at this start. */
export const canUseDefault = (v: PlaybackCacheView | null): boolean => !!v && (v.chosen || v.fellBack !== null)

/** The size line beside [캐시 비우기]. `null`: not counted yet. */
export function usageLine(u: PlaybackCacheUsage | null): string {
  if (!u) return '세는 중…'
  if (u.bytes === null) return '크기를 확인하지 못했습니다'
  if (u.files === 0) return '비어 있음'
  return `${formatBytes(u.bytes)} (파일 ${u.files ?? 0}개)`
}
