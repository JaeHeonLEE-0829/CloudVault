// What the settings screen offers: the choices of each row (value <-> text) and the few texts around them.
// Pure, so it can be tested without a window; SettingsScreen.tsx draws it.
import { formatBytes } from '../../../shared/formatBytes'
import type { ThumbUsage } from '../../../shared/types'
import { RECENT_MAX, RECENT_MIN } from '../../../shared/recentSearches'
import { THUMB_STORE_GB_CHOICES, type DateOnlyChoice, type IconSize, type ListFont, type PerfLevel, type ThemeChoice, type UiPrefs, type ViewMode } from '../../../shared/uiPrefs'

export type ChoiceItem<T> = { value: T; label: string }

export const SETTINGS_LEAD = '드라이브 연결과 화면, 보관함, 내려받기, 전송을 내 손에 맞게 바꿉니다. 대부분 바꾸는 즉시 적용됩니다.'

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

/** The size buttons of the hover preview (v13.1 A1): the value is the css size, 0 = off. The slider under them sets any size in between. */
export const PREVIEW_CHOICES: readonly ChoiceItem<number>[] = [
  { value: 0, label: '끄기' },
  { value: 256, label: '보통' },
  { value: 384, label: '크게' },
  { value: 512, label: '더 크게' },
  { value: 768, label: '아주 크게' }
]
/** Which button is picked: 0 while off; the size otherwise (no button matches a size that is not a preset). */
export const previewChoiceOf = (p: Pick<UiPrefs, 'preview' | 'previewPx'>): number => (p.preview === 'off' ? 0 : p.previewPx)
export const previewSliderText = (px: number): string => `${px} px`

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
  '사진·동영상·음악의 작은 미리보기를 이 PC 에 저장해 다음에는 바로 보여 줍니다. 암호화되지 않은 채로 저장됩니다.'
export const THUMB_CLEAR_BUTTON = '썸네일 비우기'

/** v13.2: how much room the kept thumbnails may take. */
export const THUMB_LIMIT_LABEL = '썸네일 보관 한도'
export const THUMB_LIMIT_CHOICES: readonly ChoiceItem<number>[] = THUMB_STORE_GB_CHOICES.map((gb) => ({ value: gb, label: `${gb}GB` }))
export const THUMB_LIMIT_HELP = '넘으면 가장 오래 보지 않은 썸네일부터 지웁니다. 미리보기를 크게 하면 자리를 더 차지합니다.'

/** The line beside [썸네일 비우기]: how many thumbnails are kept on this PC. `null`: not counted yet. */
export function thumbLine(usage: ThumbUsage | null): string {
  if (!usage) return ''
  return usage.count > 0 ? `썸네일 보관 ${usage.count}개 · ${formatBytes(usage.bytes)}` : '썸네일 보관 0개'
}

/** The folder line under 받을 곳. */
export function downloadLine(dir: string | null): string {
  return dir ? dir : '아직 고른 폴더가 없습니다'
}

/** v13.32: every picture of the vault's files, on or off. */
export const THUMBS_LABEL = '썸네일 보기'
export const THUMBS_HELP = '끄면 목록과 큰 아이콘 보기에 파일 종류 아이콘만 나오고, 마우스를 올려도 미리보기가 뜨지 않습니다.'
/** 폴더 안 미리보기 (v13 A5): whether a folder's tile in the large-icon view shows the first pictures inside it. */
export const FOLDER_PREVIEW_LABEL = '폴더 안 미리보기'
export const FOLDER_PREVIEW_HELP = '큰 아이콘 보기에서 폴더 그림 안에 그 폴더의 처음 사진·동영상을 넷까지 보여 줍니다.'
export const FOLDER_PREVIEW_CHOICES: readonly ChoiceItem<'on' | 'off'>[] = [
  { value: 'on', label: '켜기' },
  { value: 'off', label: '끄기' }
]

/**
 * 성능 (v13 B3): how many small files go at once and how fast content is compared. The numbers are those of the
 * measurement of 2026-12-08; the memory is arithmetic (4 large files with a 128 MB buffer each, and the small files
 * on their way), not a measurement.
 */
export const PERF_LABEL = '성능'
export const PERF_CHOICES: readonly ChoiceItem<PerfLevel>[] = [
  { value: 'normal', label: '보통' },
  { value: 'fast', label: '빠르게' },
  { value: 'max', label: '최대' }
]

/** What the chosen level does and what it costs. `letter`: the vault's drive ('X:'), null while it is not known. */
export function perfHelp(level: PerfLevel, letter: string | null): string {
  switch (level) {
    case 'normal':
      return '작은 파일을 8개씩 보냅니다. 메모리는 많아야 0.6GB쯤 씁니다.'
    case 'max':
      return (
        '작은 파일을 32개씩 올리고(내려받기는 16개씩), 1,000개까지는 내용 비교도 가장 빠르게 합니다. 메모리는 많아야 0.8GB쯤 씁니다. ' +
        `Google 이 잠깐 요청을 늦출 수 있고, 그동안 ${letter ?? '드라이브'} 탐색과 썸네일도 느려질 수 있습니다.`
      )
    default:
      return '작은 파일을 16개씩 보내고, 내용 비교도 2배 넘게 빨라집니다. 메모리는 많아야 0.7GB쯤 씁니다.'
  }
}

export const PERF_NOTE =
  '8MB 이상인 파일은 어느 단계에서나 4개씩 보냅니다. 바꾼 단계는 다음 전송부터, 썸네일을 한 번에 읽는 수(16 · 32 · 48개)는 바로 적용되며, Google 요청 간격(보통 ↔ 빠르게·최대)은 앱을 다시 켠 뒤부터 적용됩니다.'

/** 날짜만 다른 파일 (v13 B3). */
export const DATE_ONLY_LABEL = '날짜만 다른 파일'
export const DATE_ONLY_CHOICES: readonly ChoiceItem<DateOnlyChoice>[] = [
  { value: 'ask', label: '물어보기' },
  { value: 'compare', label: '항상 내용 비교' },
  { value: 'same', label: '항상 같은 파일로 보기' }
]
export const DATE_ONLY_HELP =
  '이름과 크기는 같고 날짜만 다른 파일을 어떻게 할지 정합니다. ‘물어보기’는 200개가 넘거나 비교에 1분 넘게 걸릴 때만 묻고, 그보다 적으면 내용을 비교합니다. 같은 파일로 보면 그 파일은 건너뛸 뿐, 덮어쓰거나 지우지 않습니다.'

/** 마지막으로 올린 위치 기억 (v13 B4). */
export const REMEMBER_UPLOAD_LABEL = '마지막으로 올린 위치 기억'
export const REMEMBER_UPLOAD_HELP =
  '올릴 파일·폴더를 고르는 창이 지난번에 고른 위치에서 열리고, 우클릭으로 올릴 때는 지난번에 올린 보관함 폴더부터 보여 줍니다.'
export const ON_OFF_CHOICES: readonly ChoiceItem<'on' | 'off'>[] = [
  { value: 'on', label: '켜기' },
  { value: 'off', label: '끄기' }
]

/** v13.10 C: the recent searches of the vault screen's search box. */
/** v13.11: the notes on the vault screen that say something went into the transfer list. */
export const NOTE_AUTO_LABEL = '전송 알림 자동으로 닫기'
export const NOTE_AUTO_HELP = '보관함 화면의 ‘전송 목록에 넣었습니다’ 알림을 잠시 뒤에 스스로 닫습니다. 마우스를 올려 두는 동안은 닫히지 않습니다.'
export const NOTE_SECONDS_LABEL = '닫기까지 시간'
export const NOTE_TIME_CHOICES: readonly ChoiceItem<number>[] = [5, 10, 20, 30].map((v) => ({ value: v, label: `${v}초` }))

export const SEARCH_HISTORY_LABEL = '검색 기록 남기기'
export const SEARCH_HISTORY_HELP = '보관함 검색창을 누르면 최근에 검색한 말을 보여 줍니다. 이 PC 에만 저장됩니다. 끄면 지금까지의 기록도 지웁니다.'
export const RECENT_MAX_LABEL = '최근 검색 개수'
export const RECENT_MAX_HELP = '검색창 아래에 보여 줄 최근 검색의 수입니다. 줄이면 넘치는 것은 바로 지웁니다.'
export const RECENT_MAX_CHOICES: readonly ChoiceItem<number>[] = Array.from({ length: RECENT_MAX - RECENT_MIN + 1 }, (_, i) => ({
  value: RECENT_MIN + i,
  label: String(RECENT_MIN + i)
}))
