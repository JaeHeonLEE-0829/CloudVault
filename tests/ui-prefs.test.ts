// UI preferences: validation of a patch, completion of stored values, and the native menu point at a zoom.
import { expect, it } from 'vitest'
import { DEFAULT_UI_PREFS, ICON_SIZE_PX, LIST_FONT_PX, mergeUiPrefs, menuPoint, PREVIEW_PX, uiPrefsOf } from '../src/shared/uiPrefs'

it('has the documented defaults and pixel tables', () => {
  expect(DEFAULT_UI_PREFS).toEqual({
    theme: 'system',
    zoom: 100,
    listFont: 'normal',
    view: 'list',
    iconSize: 'large',
    preview: 'normal',
    undoSeconds: 10,
    downloadDir: null
  })
  expect(LIST_FONT_PX).toEqual({ small: 13, normal: 14, large: 16 })
  expect(ICON_SIZE_PX).toEqual({ medium: 96, large: 128, xlarge: 192 })
  expect(PREVIEW_PX).toEqual({ off: 0, normal: 256, large: 384 })
})

it('takes an allowed zoom and ignores any other', () => {
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { zoom: 125 }).zoom).toBe(125)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { zoom: 120 }).zoom).toBe(100)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, zoom: 110 }, { zoom: 120 }).zoom).toBe(110)
})

it('takes every allowed value', () => {
  const r = mergeUiPrefs(DEFAULT_UI_PREFS, {
    theme: 'dark',
    view: 'icons',
    iconSize: 'xlarge',
    preview: 'off',
    undoSeconds: 30,
    listFont: 'large'
  })
  expect(r).toEqual({ ...DEFAULT_UI_PREFS, theme: 'dark', view: 'icons', iconSize: 'xlarge', preview: 'off', undoSeconds: 30, listFont: 'large' })
})

it('ignores unknown keys and wrong types', () => {
  const r = mergeUiPrefs(DEFAULT_UI_PREFS, { foo: 1, theme: 'blue', zoom: '125', undoSeconds: 7, view: 3, preview: null })
  expect(r).toEqual(DEFAULT_UI_PREFS)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, null)).toEqual(DEFAULT_UI_PREFS)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, 'zoom')).toEqual(DEFAULT_UI_PREFS)
})

it('lets a patch clear downloadDir but never set it', () => {
  const cur = { ...DEFAULT_UI_PREFS, downloadDir: 'D:\\받기' }
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { downloadDir: 'C:\\x' }).downloadDir).toBeNull()
  expect(mergeUiPrefs(cur, { downloadDir: 'C:\\x' }).downloadDir).toBe('D:\\받기')
  expect(mergeUiPrefs(cur, { downloadDir: null }).downloadDir).toBeNull()
})

it('completes stored prefs', () => {
  expect(uiPrefsOf(undefined)).toEqual(DEFAULT_UI_PREFS)
  expect(uiPrefsOf('x')).toEqual(DEFAULT_UI_PREFS)
  const r = uiPrefsOf({ zoom: 150, downloadDir: 'D:\\받기' })
  expect(r.zoom).toBe(150)
  expect(r.downloadDir).toBe('D:\\받기')
  expect(r.theme).toBe('system')
  expect(uiPrefsOf({ downloadDir: '' }).downloadDir).toBeNull()
  expect(uiPrefsOf({ zoom: 120, downloadDir: 5 })).toEqual(DEFAULT_UI_PREFS)
})

it('turns CSS px into window DIPs at a zoom', () => {
  expect(menuPoint(100, 50, 125)).toEqual({ x: 125, y: 63 })
  expect(menuPoint(10, 10, 100)).toEqual({ x: 10, y: 10 })
})
