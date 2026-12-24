// v13.20: 설정 > 업데이트 카드의 문구와 상태 고르기. 순수(React·Electron 없음), tests/update-view.test.ts 가 본다.
import { formatBytes } from '../../../shared/formatBytes'
import { formatDateTime } from '../format'
import {
  compareVersions,
  isNewer,
  releaseName,
  type UpdateChannel,
  type UpdatePhase,
  type UpdateProgress,
  type UpdateRelease,
  type UpdateState
} from '../../../shared/update'

export const UPDATE_TITLE = '업데이트'
export const UPDATE_LEAD =
  'GitHub 릴리즈의 최신 설치본을 확인해 내려받습니다. 새 버전은 지금 다시 시작하거나 앱을 끌 때 설치되며, 설정과 보관함 데이터는 그대로 유지됩니다.'
export const UPDATE_CURRENT_LABEL = '지금 버전'
export const UPDATE_AUTO_LABEL = '자동 업데이트'
export const UPDATE_AUTO_HELP =
  '앱을 켤 때와 6시간마다 GitHub의 최신 릴리즈를 확인해 새 버전을 내려받고, 앱을 끌 때 설치합니다.'
export const UPDATE_STATUS_LABEL = '업데이트 확인'
export const UPDATE_CHECK_BUTTON = '업데이트 확인'
export const UPDATE_DOWNLOAD_BUTTON = '지금 업데이트'
export const UPDATE_RESTART_BUTTON = '지금 다시 시작해 업데이트'
export const UPDATE_RETRY_BUTTON = '다시 시도'
export const UPDATE_ON_OFF: readonly { value: 'on' | 'off'; label: string }[] = [
  { value: 'on', label: '켜기' },
  { value: 'off', label: '끄기' }
]
export const UPDATE_CHANNEL_LABEL = '받는 방식'
export const UPDATE_CHANNEL_HELP = '시험판은 커밋마다 만들어져 새 기능을 먼저 쓸 수 있지만, 문제가 있을 수 있습니다.'
export const UPDATE_CHANNELS: readonly { value: UpdateChannel; label: string }[] = [
  { value: 'stable', label: '정식만' },
  { value: 'test', label: '시험판도(커밋마다)' }
]
/** 고르기 창의 목록: 릴리스와 커밋마다 나오는 시험판을 따로 보인다. */
export const UPDATE_LISTS: readonly { value: UpdateChannel; label: string }[] = [
  { value: 'stable', label: '릴리스(정식)' },
  { value: 'test', label: '커밋(시험판)' }
]
export const UPDATE_PICK_BUTTON = '다른 버전 고르기'
export const UPDATE_FOLLOW_BUTTON = '최신 버전 따라가기'
export const UPDATE_TOKEN_LABEL = 'GitHub 토큰'
export const UPDATE_TOKEN_HELP =
  'GitHub 토큰은 CloudVault 저장소가 비공개일 때만 필요합니다. 이 저장소의 읽기 권한(Contents: Read)만 있으면 됩니다. 토큰은 이 PC의 Windows 계정으로만 풀 수 있게 암호화해 저장하고, 화면·로그·진단 파일 어디에도 남기지 않습니다.'
export const UPDATE_TOKEN_SAVE = '토큰 저장'
export const UPDATE_TOKEN_CLEAR = '토큰 지우기'
export const UPDATE_TOKEN_SAVED = '토큰이 저장되어 있습니다.'

/** '13.19.0' → 'v13.19.0'. 빈 값은 빈 문자열. */
export function versionLine(current: string): string {
  const v = current.trim()
  if (v === '') return ''
  return v.startsWith('v') || v.startsWith('V') ? `v${v.slice(1)}` : `v${v}`
}

/** 0..100, 크기를 모르면 null. */
export function formatPercent(p: UpdateProgress | null): number | null {
  if (!p || !(p.total > 0)) return null
  return Math.max(0, Math.min(100, Math.floor((p.done / p.total) * 100)))
}

/** '45% · 74.0 MB / 165 MB', 크기를 모르면 ''. */
export function progressLine(p: UpdateProgress | null): string {
  const pct = formatPercent(p)
  if (pct === null || !p) return ''
  return `${pct}% · ${formatBytes(p.done)} / ${formatBytes(p.total)}`
}

/** 상태 한 줄. */
export function updateLine(s: UpdateState | null): string {
  if (!s) return '불러오는 중…'
  const tag = s.latest ? releaseName(s.latest) : ''
  const what = s.picked ? '고른 버전' : '새 버전'
  switch (s.phase) {
    case 'idle':
      return '아직 확인하지 않았습니다.'
    case 'checking':
      return 'GitHub에서 최신 버전을 확인하는 중…'
    case 'up-to-date':
      if (s.latest && isNewer(s.currentVersion, s.latest.version)) return `GitHub의 최신 버전(${tag})보다 새 버전을 쓰고 있습니다.`
      return tag ? `최신 버전을 쓰고 있습니다 (최신 ${tag}).` : '최신 버전을 쓰고 있습니다.'
    case 'available':
      return `새 버전 ${tag}이 있습니다. 내려받아 설치할 수 있습니다.`
    case 'downloading':
      return `${what} ${tag}을 내려받는 중…`
    case 'ready':
      return `${what} ${tag}을 받았습니다. 앱을 끄면 설치되고, 지금 다시 시작해 바로 설치할 수도 있습니다.`
    case 'installing':
      return '업데이트를 설치하는 중…'
    case 'auth':
      return 'GitHub 토큰이 필요합니다.'
    case 'error':
      // 새 버전을 이미 찾았다면 실패한 것은 확인이 아니라 내려받기다(이유는 아래 오류 글).
      return hasNewer(s) ? `${what}(${tag})을 준비하지 못했습니다.` : '업데이트 확인에 문제가 있었습니다.'
  }
}

/** 받을 것이 있는가: 확인한 릴리즈가 지금 버전보다 새롭거나 사용자가 고른 것(내려받기 다시 시도인지, 확인인지 가른다). */
export function hasNewer(s: UpdateState | null): boolean {
  return !!s?.latest && (s.picked || isNewer(s.latest.version, s.currentVersion))
}

/** 고른 버전 때문에 자동 업데이트가 멈춰 있을 때의 한 줄, 아니면 ''. */
export function pinnedLine(s: UpdateState | null): string {
  if (!s || s.pinned === null) return ''
  return compareVersions(s.pinned, s.currentVersion) === 0
    ? `고른 버전(${versionLine(s.pinned)})에 머무는 중입니다.`
    : `${versionLine(s.pinned)}을 고른 뒤로 자동 업데이트가 꺼져 있습니다.`
}

/** 버전을 고른 뒤 확인 창이 알리는 것들. */
export function pickNotes(version: string, current: string): string[] {
  const lines = [`이 버전에 머물도록 자동 업데이트를 끕니다. [${UPDATE_FOLLOW_BUTTON}]를 누르면 다시 켜집니다.`]
  if (!isNewer(current, version)) return lines
  lines.unshift('옛 버전에는 그 뒤에 생긴 기능이 없습니다.')
  if (isNewer('13.29.0', version)) lines.unshift('숨긴 파일이 화면에 보입니다.')
  // 버전 고르기는 13.30 다음에 생겼다.
  if (!isNewer(version, '13.30.0')) lines[lines.length - 1] = '이 버전에 머물도록 자동 업데이트를 끕니다. 돌아오려면 옛 버전의 설정에서 자동 업데이트를 켜 주세요.'
  lines.push('설치하기 직전에 앱 상태 파일을 백업하고, 백업하지 못하면 설치하지 않습니다.')
  return lines
}

/** 시험판을 만든 커밋의 제목: 바뀐 내용의 첫 항목('- …', 새것이 먼저). */
export function lastCommit(r: Pick<UpdateRelease, 'notes' | 'prerelease'>): string | null {
  return r.prerelease ? (/^- (.+)$/m.exec(r.notes)?.[1].trim() ?? null) : null
}

/** 목록 한 줄의 작은 글: '시험판 · 2026-12-25 16:12 · 165 MB'. */
export function releaseMeta(r: UpdateRelease): string {
  return [r.prerelease ? '시험판' : '정식', formatDateTime(r.publishedAt), formatBytes(r.asset.size)].filter(Boolean).join(' · ')
}

export type UpdateAction = 'check' | 'download' | 'install' | 'none'

/** 지금 상태에서 누를 수 있는 주된 버튼. */
export function primaryAction(s: UpdateState | null): UpdateAction {
  if (!s) return 'none'
  switch (s.phase) {
    case 'available':
      return 'download'
    case 'ready':
      return 'install'
    case 'error':
      return hasNewer(s) ? 'download' : 'check'
    case 'idle':
    case 'up-to-date':
    case 'auth':
      return 'check'
    default:
      return 'none'
  }
}

/** 주된 버튼의 글자. */
export function primaryLabel(action: UpdateAction, phase: UpdatePhase | null): string {
  switch (action) {
    case 'download':
      return phase === 'error' ? UPDATE_RETRY_BUTTON : UPDATE_DOWNLOAD_BUTTON
    case 'install':
      return UPDATE_RESTART_BUTTON
    case 'check':
      return phase === 'error' || phase === 'auth' ? UPDATE_RETRY_BUTTON : UPDATE_CHECK_BUTTON
    default:
      return ''
  }
}

/** 카드 머리의 작은 표시. */
export function updateBadge(
  s: UpdateState | null
): { text: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger' } | null {
  if (!s) return null
  switch (s.phase) {
    case 'up-to-date':
      return { text: '최신', tone: 'ok' }
    case 'available':
      return { text: '새 버전', tone: 'info' }
    case 'downloading':
      return { text: '내려받는 중', tone: 'info' }
    case 'ready':
      return { text: '설치 준비됨', tone: 'ok' }
    case 'installing':
      return { text: '설치 중', tone: 'info' }
    case 'auth':
      return { text: '토큰 필요', tone: 'warn' }
    case 'error':
      return { text: '오류', tone: 'danger' }
    default:
      return null
  }
}

/** '마지막 확인 12월 21일 11:23', 확인한 적이 없으면 ''. */
export function lastCheckedLine(checkedAt: number | null): string {
  if (checkedAt === null || !Number.isFinite(checkedAt) || checkedAt <= 0) return ''
  const d = new Date(checkedAt)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `마지막 확인 ${d.getMonth() + 1}월 ${d.getDate()}일 ${two(d.getHours())}:${two(d.getMinutes())}`
}
