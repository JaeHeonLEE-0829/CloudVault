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
  downloadLine,
  limitHelp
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
    expect(labels(PREVIEW_CHOICES)).toEqual(['끄기', '보통', '크게'])
    expect(labels(UNDO_TIME_CHOICES)).toEqual(['5초', '10초', '20초', '30초'])
    expect(labels(DOWNLOAD_CHOICES)).toEqual(['매번 묻기', '정해 둔 폴더로 바로 받기'])
  })

  it('has the values the preferences accept', () => {
    expect(THEME_CHOICES.map((c) => c.value)).toEqual(['system', 'light', 'dark'])
    expect(ZOOM_TEXT_CHOICES.map((c) => c.value)).toEqual([90, 100, 110, 125, 150])
    expect(LIST_FONT_CHOICES.map((c) => c.value)).toEqual(['small', 'normal', 'large'])
    expect(VIEW_CHOICES.map((c) => c.value)).toEqual(['list', 'icons'])
    expect(ICON_SIZE_CHOICES.map((c) => c.value)).toEqual(['medium', 'large', 'xlarge'])
    expect(PREVIEW_CHOICES.map((c) => c.value)).toEqual(['off', 'normal', 'large'])
    expect(UNDO_TIME_CHOICES.map((c) => c.value)).toEqual([5, 10, 20, 30])
  })

  it('has every default among its choices', () => {
    const d = DEFAULT_UI_PREFS
    expect(THEME_CHOICES.some((c) => c.value === d.theme)).toBe(true)
    expect(ZOOM_TEXT_CHOICES.some((c) => c.value === d.zoom)).toBe(true)
    expect(LIST_FONT_CHOICES.some((c) => c.value === d.listFont)).toBe(true)
    expect(VIEW_CHOICES.some((c) => c.value === d.view)).toBe(true)
    expect(ICON_SIZE_CHOICES.some((c) => c.value === d.iconSize)).toBe(true)
    expect(PREVIEW_CHOICES.some((c) => c.value === d.preview)).toBe(true)
    expect(UNDO_TIME_CHOICES.some((c) => c.value === d.undoSeconds)).toBe(true)
  })

  it('names the pixel sizes the design gives', () => {
    expect(SETTINGS_LEAD).toBe('드라이브 연결과 화면, 보관함, 내려받기, 전송을 내 손에 맞게 바꿉니다. 바꾸면 바로 적용됩니다.')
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

describe('the side menu', () => {
  it('ends with the settings screen', () => {
    const last = MAIN_SCREENS[MAIN_SCREENS.length - 1]
    expect(last.id).toBe('settings')
    expect(last.label).toBe('설정')
    expect(MAIN_SCREENS.at(-1)).toMatchObject({ id: 'settings', label: '설정', hint: '연결 · 화면 · 보관함 · 내려받기 · 전송' })
  })
})
