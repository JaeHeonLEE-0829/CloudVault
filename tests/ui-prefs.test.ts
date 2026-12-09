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
    downloadDir: null,
    sortKey: 'name',
    sortDir: 'asc',
    folderPreviews: true,
    perf: 'fast',
    dateOnly: 'ask',
    rememberUploadPlace: true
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

it('takes the four sort keys and the two directions, and nothing else (v12.3)', () => {
  for (const sortKey of ['name', 'modTime', 'type', 'size']) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { sortKey }).sortKey).toBe(sortKey)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { sortDir: 'desc' }).sortDir).toBe('desc')
  const cur = { ...DEFAULT_UI_PREFS, sortKey: 'size', sortDir: 'desc' } as const
  expect(mergeUiPrefs(cur, { sortKey: 'uploaded', sortDir: 'down' })).toEqual(cur)
  expect(mergeUiPrefs(cur, { sortKey: 3, sortDir: null })).toEqual(cur)
})

it('reads a settings file without a sort, or with a strange one, as name ascending (v12.3)', () => {
  expect(uiPrefsOf({ zoom: 110 })).toMatchObject({ sortKey: 'name', sortDir: 'asc' })
  expect(uiPrefsOf({ sortKey: 'date', sortDir: 1 })).toMatchObject({ sortKey: 'name', sortDir: 'asc' })
  expect(uiPrefsOf({ sortKey: 'modTime', sortDir: 'desc' })).toMatchObject({ sortKey: 'modTime', sortDir: 'desc' })
  // One good value and one strange one: each is read on its own.
  expect(uiPrefsOf({ sortKey: 'size', sortDir: 'up' })).toMatchObject({ sortKey: 'size', sortDir: 'asc' })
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

it('folderPreviews: on unless turned off; only a boolean changes it', () => {
  expect(uiPrefsOf({})).toMatchObject({ folderPreviews: true })
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { folderPreviews: false }).folderPreviews).toBe(false)
  expect(uiPrefsOf({ folderPreviews: false }).folderPreviews).toBe(false)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, folderPreviews: false }, { folderPreviews: 'yes' }).folderPreviews).toBe(false)
})

it('v13 B3: perf is 빠르게 unless it is one of the three levels', () => {
  expect(uiPrefsOf({}).perf).toBe('fast')
  for (const level of ['normal', 'fast', 'max'] as const) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { perf: level }).perf).toBe(level)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, perf: 'max' }, { perf: 'turbo' }).perf).toBe('max')
  expect(uiPrefsOf({ perf: 7 }).perf).toBe('fast')
})

it('v13 B3: dateOnly asks unless it is one of the three choices', () => {
  expect(uiPrefsOf({}).dateOnly).toBe('ask')
  for (const c of ['ask', 'compare', 'same'] as const) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { dateOnly: c }).dateOnly).toBe(c)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, dateOnly: 'same' }, { dateOnly: 'never' }).dateOnly).toBe('same')
})

it('v13 B4: rememberUploadPlace is on unless turned off; only a boolean changes it', () => {
  expect(uiPrefsOf({}).rememberUploadPlace).toBe(true)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { rememberUploadPlace: false }).rememberUploadPlace).toBe(false)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, rememberUploadPlace: false }, { rememberUploadPlace: 'yes' }).rememberUploadPlace).toBe(false)
})

it('a settings file of v12.4 (none of the new keys) reads as the defaults, and the old keys are kept', () => {
  expect(uiPrefsOf({ theme: 'dark', zoom: 125, folderPreviews: false })).toMatchObject({ theme: 'dark', zoom: 125, folderPreviews: false, perf: 'fast', dateOnly: 'ask', rememberUploadPlace: true })
})
