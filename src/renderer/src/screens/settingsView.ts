// What the settings screen offers: the choices of each row (value <-> text) and the few texts around them.
// Pure, so it can be tested without a window; SettingsScreen.tsx draws it.
import { formatBytes } from '../../../shared/formatBytes'
import type { ThumbUsage } from '../../../shared/types'
import type { IconSize, ListFont, PreviewSize, ThemeChoice, ViewMode } from '../../../shared/uiPrefs'

export type ChoiceItem<T> = { value: T; label: string }

export const SETTINGS_LEAD = '드라이브 연결과 화면, 보관함, 내려받기, 전송을 내 손에 맞게 바꿉니다. 바꾸면 바로 적용됩니다.'

export const THEME_CHOICES: readonly ChoiceItem<ThemeChoice>[] = [
  { value: 'system', label: 'Windows 설정 따르기' },
  { value: 'light', label: '밝게' },
  { value: 'dark', label: '어둡게' }
]

export const ZOOM_TEXT_CHOICES: readonly ChoiceItem<number>[] = [90, 100, 110, 125, 150].map((v) => ({
  value: v,
  label: `${v}%`
}))
export const ZOOM_HELP = '글자와 단추가 함께 커집니다.'

export const LIST_FONT_CHOICES: readonly ChoiceItem<ListFont>[] = [
  { value: 'small', label: '작게' },
  { value: 'normal', label: '보통' },
  { value: 'large', label: '크게' }
]

export const VIEW_CHOICES: readonly ChoiceItem<ViewMode>[] = [
  { value: 'list', label: '목록' },
  { value: 'icons', label: '큰 아이콘' }
]

export const ICON_SIZE_CHOICES: readonly ChoiceItem<IconSize>[] = [
  { value: 'medium', label: '보통' },
  { value: 'large', label: '크게' },
  { value: 'xlarge', label: '아주 크게' }
]

export const PREVIEW_CHOICES: readonly ChoiceItem<PreviewSize>[] = [
  { value: 'off', label: '끄기' },
  { value: 'normal', label: '보통' },
  { value: 'large', label: '크게' }
]

export const UNDO_TIME_CHOICES: readonly ChoiceItem<number>[] = [5, 10, 20, 30].map((v) => ({
  value: v,
  label: `${v}초`
}))

/** 'ask' = the dialog every time; 'folder' = straight into the chosen folder. */
export type DownloadMode = 'ask' | 'folder'
export const DOWNLOAD_CHOICES: readonly ChoiceItem<DownloadMode>[] = [
  { value: 'ask', label: '매번 묻기' },
  { value: 'folder', label: '정해 둔 폴더로 바로 받기' }
]

/** `letter`: the vault's drive as the user knows it ('X:'). */
export const limitHelp = (letter: string): string => `비워 두면 그 방향은 제한하지 않습니다. ${letter} 복사·이전·검증에도 적용됩니다.`

export const THUMB_HELP =
  '한 번 본 그림의 작은 미리보기를 이 PC 에 저장해 다음에는 바로 보여 줍니다. 암호화되지 않은 채로 저장됩니다.'
export const THUMB_CLEAR_BUTTON = '썸네일 비우기'

/** The line beside [썸네일 비우기]: how many thumbnails are kept on this PC. `null`: not counted yet. */
export function thumbLine(usage: ThumbUsage | null): string {
  if (!usage) return ''
  return usage.count > 0 ? `썸네일 보관 ${usage.count}개 · ${formatBytes(usage.bytes)}` : '썸네일 보관 0개'
}

/** The folder line under 받을 곳. */
export function downloadLine(dir: string | null): string {
  return dir ? dir : '아직 고른 폴더가 없습니다'
}

/** 폴더 안 미리보기 (v13 A5): whether a folder's tile in the large-icon view shows the first pictures inside it. */
export const FOLDER_PREVIEW_LABEL = '폴더 안 미리보기'
export const FOLDER_PREVIEW_HELP = '큰 아이콘 보기에서 폴더 그림 안에 그 폴더의 처음 사진·동영상을 넷까지 보여 줍니다.'
export const FOLDER_PREVIEW_CHOICES: readonly ChoiceItem<'on' | 'off'>[] = [
  { value: 'on', label: '켜기' },
  { value: 'off', label: '끄기' }
]
