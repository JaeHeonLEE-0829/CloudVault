import { describe, expect, it } from 'vitest'
import { MAIN_SCREENS } from '../src/renderer/src/nav'
import {
  DOWNLOAD_CHOICES,
  ICON_SIZE_CHOICES,
  LIST_FONT_CHOICES,
  PREVIEW_CHOICES,
  SETTINGS_LEAD,
  THEME_CHOICES,
  UNDO_TIME_CHOICES,
  VIEW_CHOICES,
  ZOOM_TEXT_CHOICES,
  THUMB_CLEAR_BUTTON,
  THUMB_HELP,
  THUMB_LIMIT_CHOICES,
  THUMB_LIMIT_HELP,
  THUMB_LIMIT_LABEL,
  downloadLine,
  limitHelp,
  thumbLine
} from '../src/renderer/src/screens/settingsView'
import { DEFAULT_UI_PREFS } from '../src/shared/uiPrefs'

const labels = (c: readonly { label: string }[]): string[] => c.map((x) => x.label)

describe('settings choices', () => {
  it('has the texts of the design table', () => {
    expect(labels(THEME_CHOICES)).toEqual(['Windows 설정 따르기', '밝게', '어둡게'])
    expect(labels(ZOOM_TEXT_CHOICES)).toEqual(['90%', '100%', '110%', '125%', '150%'])
    expect(labels(LIST_FONT_CHOICES)).toEqual(['작게', '보통', '크게'])
    expect(labels(VIEW_CHOICES)).toEqual(['목록', '큰 아이콘'])
    expect(labels(ICON_SIZE_CHOICES)).toEqual(['보통', '크게', '아주 크게'])
    expect(labels(PREVIEW_CHOICES)).toEqual(['끄기', '보통', '크게', '더 크게', '아주 크게'])
    expect(labels(UNDO_TIME_CHOICES)).toEqual(['5초', '10초', '20초', '30초'])
    expect(labels(DOWNLOAD_CHOICES)).toEqual(['매번 묻기', '정해 둔 폴더로 바로 받기'])
  })

  it('has the values the preferences accept', () => {
    expect(THEME_CHOICES.map((c) => c.value)).toEqual(['system', 'light', 'dark'])
    expect(ZOOM_TEXT_CHOICES.map((c) => c.value)).toEqual([90, 100, 110, 125, 150])
    expect(LIST_FONT_CHOICES.map((c) => c.value)).toEqual(['small', 'normal', 'large'])
    expect(VIEW_CHOICES.map((c) => c.value)).toEqual(['list', 'icons'])
    expect(ICON_SIZE_CHOICES.map((c) => c.value)).toEqual(['medium', 'large', 'xlarge'])
    expect(PREVIEW_CHOICES.map((c) => c.value)).toEqual([0, 256, 384, 512, 768])
    expect(UNDO_TIME_CHOICES.map((c) => c.value)).toEqual([5, 10, 20, 30])
  })

  it('has every default among its choices', () => {
    const d = DEFAULT_UI_PREFS
    expect(THEME_CHOICES.some((c) => c.value === d.theme)).toBe(true)
    expect(ZOOM_TEXT_CHOICES.some((c) => c.value === d.zoom)).toBe(true)
    expect(LIST_FONT_CHOICES.some((c) => c.value === d.listFont)).toBe(true)
    expect(VIEW_CHOICES.some((c) => c.value === d.view)).toBe(true)
    expect(ICON_SIZE_CHOICES.some((c) => c.value === d.iconSize)).toBe(true)
    expect(PREVIEW_CHOICES.some((c) => c.value === d.previewPx)).toBe(true)
    expect(UNDO_TIME_CHOICES.some((c) => c.value === d.undoSeconds)).toBe(true)
  })

  it('names the pixel sizes the design gives', () => {
    expect(SETTINGS_LEAD).toBe('드라이브 연결과 화면, 보관함, 내려받기, 전송을 내 손에 맞게 바꿉니다. 대부분 바꾸는 즉시 적용됩니다.')
  })
})

// v12 (A46 + D50): the help under the speed limit names the drive the user has; with X: it is the v11 text.
describe('limitHelp', () => {
  it('names the drive letter it is given', () => {
    expect(limitHelp('X:')).toBe('비워 두면 그 방향은 제한하지 않습니다. X: 복사·이전·검증에도 적용됩니다.')
    expect(limitHelp('Y:')).toBe('비워 두면 그 방향은 제한하지 않습니다. Y: 복사·이전·검증에도 적용됩니다.')
  })
})

describe('downloadLine', () => {
  it('says there is no folder yet', () => {
    expect(downloadLine(null)).toBe('아직 고른 폴더가 없습니다')
  })
  it('shows the folder path', () => {
    expect(downloadLine('D:\\받은 파일')).toBe('D:\\받은 파일')
  })
})

// v12.2 B: the thumbnails kept on this PC, in the 보관함 group.
describe('the thumbnail store line', () => {
  it('says how many are kept and how much room they take', () => {
    expect(thumbLine({ count: 1234, bytes: 87 * 1024 * 1024 })).toBe('썸네일 보관 1234개 · 87.0 MB')
    expect(thumbLine({ count: 1, bytes: 900 })).toBe('썸네일 보관 1개 · 900 B')
  })
  it('is only the count when nothing is kept (after [썸네일 비우기])', () => {
    expect(thumbLine({ count: 0, bytes: 0 })).toBe('썸네일 보관 0개')
  })
  it('is empty until the count is known', () => {
    expect(thumbLine(null)).toBe('')
  })
  it('v13.2: offers 1 / 2 / 4 / 8 GB as the limit, 2 GB by default, and says what goes first', () => {
    expect(THUMB_LIMIT_LABEL).toBe('썸네일 보관 한도')
    expect(THUMB_LIMIT_CHOICES.map((c) => [c.value, c.label])).toEqual([[1, '1GB'], [2, '2GB'], [4, '4GB'], [8, '8GB']])
    expect(THUMB_LIMIT_CHOICES.some((c) => c.value === DEFAULT_UI_PREFS.thumbStoreGB)).toBe(true)
    expect(THUMB_LIMIT_HELP).toContain('가장 오래 보지 않은 썸네일부터')
    // v13.3 P1: one short line that bigger previews take more room.
    expect(THUMB_LIMIT_HELP).toContain('미리보기를 크게 하면 자리를 더 차지합니다.')
  })
  it('has the button and the help of the design, which says the pictures are not encrypted', () => {
    expect(THUMB_CLEAR_BUTTON).toBe('썸네일 비우기')
    expect(THUMB_HELP).toBe(
      '사진·동영상·음악의 작은 미리보기를 이 PC 에 저장해 다음에는 바로 보여 줍니다. 암호화되지 않은 채로 저장됩니다.'
    )
  })
})

describe('the side menu', () => {
  it('ends with the settings screen', () => {
    const last = MAIN_SCREENS[MAIN_SCREENS.length - 1]
    expect(last.id).toBe('settings')
    expect(last.label).toBe('설정')
    expect(MAIN_SCREENS.at(-1)).toMatchObject({ id: 'settings', label: '설정', hint: '연결 · 화면 · 보관함 · 내려받기 · 전송' })
  })
})

describe('폴더 안 미리보기 (v13)', async () => {
  const { FOLDER_PREVIEW_CHOICES, FOLDER_PREVIEW_LABEL } = await import('../src/renderer/src/screens/settingsView')
  it('is a row with on and off', () => {
    expect(FOLDER_PREVIEW_LABEL).toBe('폴더 안 미리보기')
    expect(FOLDER_PREVIEW_CHOICES).toEqual([
      { value: 'on', label: '켜기' },
      { value: 'off', label: '끄기' }
    ])
  })
})

describe('설정 > 전송 (v13 B3, B4)', async () => {
  const v = await import('../src/renderer/src/screens/settingsView')

  it('성능: 보통 / 빠르게 / 최대, and each says what it does and the memory it costs', () => {
    expect(v.PERF_LABEL).toBe('성능')
    expect(v.PERF_CHOICES.map((c) => [c.value, c.label])).toEqual([['normal', '보통'], ['fast', '빠르게'], ['max', '최대']])
    expect(DEFAULT_UI_PREFS.perf).toBe('fast')
    expect(v.perfHelp('normal', 'X:')).toBe('작은 파일을 8개씩 보냅니다. 메모리는 많아야 0.6GB쯤 씁니다.')
    expect(v.perfHelp('fast', 'X:')).toBe('작은 파일을 16개씩 보내고, 내용 비교도 2배 넘게 빨라집니다. 메모리는 많아야 0.7GB쯤 씁니다.')
    const max = v.perfHelp('max', 'X:')
    expect(max).toContain('32개씩 올리고(내려받기는 16개씩)')
    expect(max).toContain('메모리는 많아야 0.8GB쯤 씁니다.')
    // 최대 says what it risks, with the vault's own drive letter.
    expect(max).toContain('X: 탐색과 썸네일도 느려질 수 있습니다.')
    expect(v.perfHelp('max', null)).toContain('드라이브 탐색과 썸네일')
    for (const level of ['normal', 'fast', 'max'] as const) expect(v.perfHelp(level, 'X:')).toMatch(/메모리는 많아야 0\.\dGB쯤/)
  })

  it('성능: the note says that large files go 4 at once at every level, and what waits for the next start of the app', () => {
    expect(v.PERF_NOTE).toContain('8MB 이상인 파일은 어느 단계에서나 4개씩')
    expect(v.PERF_NOTE).toContain('앱을 다시 켠 뒤부터')
  })

  it('날짜만 다른 파일: 물어보기 / 항상 내용 비교 / 항상 같은 파일로 보기; the help says that nothing is overwritten or deleted', () => {
    expect(v.DATE_ONLY_LABEL).toBe('날짜만 다른 파일')
    expect(v.DATE_ONLY_CHOICES.map((c) => [c.value, c.label])).toEqual([['ask', '물어보기'], ['compare', '항상 내용 비교'], ['same', '항상 같은 파일로 보기']])
    expect(DEFAULT_UI_PREFS.dateOnly).toBe('compare')
    expect(v.DATE_ONLY_HELP).toContain('200개가 넘거나 비교에 1분 넘게')
    expect(v.DATE_ONLY_HELP).toContain('덮어쓰거나 지우지 않습니다')
  })

  it('마지막으로 올린 위치 기억: on and off', () => {
    expect(v.REMEMBER_UPLOAD_LABEL).toBe('마지막으로 올린 위치 기억')
    expect(v.ON_OFF_CHOICES.map((c) => c.label)).toEqual(['켜기', '끄기'])
    expect(DEFAULT_UI_PREFS.rememberUploadPlace).toBe(true)
  })
})

describe('preview size row (v13.1 A1)', () => {
  it('picks 끄기 while off and the matching button otherwise; a size between presets picks none', async () => {
    const { PREVIEW_CHOICES, previewChoiceOf, previewSliderText } = await import('../src/renderer/src/screens/settingsView')
    const values = PREVIEW_CHOICES.map((c) => c.value)
    expect(previewChoiceOf({ preview: 'off', previewPx: 512 })).toBe(0)
    expect(previewChoiceOf({ preview: 'large', previewPx: 512 })).toBe(512)
    expect(values).toContain(previewChoiceOf({ preview: 'normal', previewPx: 256 }))
    expect(values).not.toContain(previewChoiceOf({ preview: 'large', previewPx: 440 }))
    expect(previewSliderText(512)).toBe('512 px')
  })
  it('v13.2: says that the thumbnail reads at a time apply at once, the Drive pacer from the next start', async () => {
    const { PERF_NOTE } = await import('../src/renderer/src/screens/settingsView')
    expect(PERF_NOTE).toContain('썸네일을 한 번에 읽는 수(16 · 32 · 48개)는 바로 적용')
    expect(PERF_NOTE).toContain('Google 요청 간격(보통 ↔ 빠르게·최대)은 앱을 다시 켠 뒤부터')
  })
})
