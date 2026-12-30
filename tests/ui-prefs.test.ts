// UI preferences: validation of a patch, completion of stored values, and the native menu point at a zoom.
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_UI_PREFS,
  ICON_SIZE_PX,
  LIST_FONT_PX,
  clampPreviewPx,
  legacyPreview,
  mergeUiPrefs,
  menuPoint,
  PREVIEW_PX,
  previewBucket,
  previewCssOf,
  previewNeedPx,
  BIG_PREVIEW_PX,
  THUMB_STORE_GB_CHOICES,
  thumbStoreBytes,
  uiPrefsOf,
  PREVIEWS_OFF
} from '../src/shared/uiPrefs'

it('has the documented defaults and pixel tables', () => {
  expect(DEFAULT_UI_PREFS).toEqual({
    theme: 'system',
    zoom: 100,
    listFont: 'normal',
    view: 'list',
    iconSize: 'large',
    preview: 'normal',
    previewPx: 256,
    undoSeconds: 10,
    downloadDir: null,
    sortKey: 'name',
    sortDir: 'asc',
    thumbnails: true,
    folderPreviews: true,
    perf: 'fast',
    dateOnly: 'compare',
    rememberUploadPlace: true,
    thumbStoreGB: 2,
    groupKey: 'none',
    groupDir: 'asc',
    searchHistory: true,
    recentMax: 4,
    noteAutoHide: true,
    noteSeconds: 10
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

it('thumbnails: on unless turned off; off takes the hover preview with it (v13.32)', () => {
  expect(uiPrefsOf({})).toMatchObject({ thumbnails: true })
  expect(uiPrefsOf({ thumbnails: false }).thumbnails).toBe(false)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, thumbnails: false }, { thumbnails: 'yes' }).thumbnails).toBe(false)
  // The preview's own choice is kept for when the thumbnails come back.
  const off = mergeUiPrefs(DEFAULT_UI_PREFS, { preview: 'large', thumbnails: false })
  expect(previewCssOf(off)).toBe(0)
  expect(previewCssOf(mergeUiPrefs(off, { thumbnails: true }))).toBe(384)
})

it('PREVIEWS_OFF leaves no picture on, whatever was chosen before, and nothing else changes (v13.32)', () => {
  const mine = mergeUiPrefs(DEFAULT_UI_PREFS, { view: 'icons', preview: 'large', previewPx: 768, zoom: 125 })
  const off = mergeUiPrefs(mine, PREVIEWS_OFF)
  expect(off).toEqual({ ...mine, thumbnails: false, folderPreviews: false, preview: 'off' })
  expect(previewCssOf(off)).toBe(0)
  expect(uiPrefsOf(JSON.parse(JSON.stringify(off)))).toEqual(off)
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
  expect(uiPrefsOf({}).dateOnly).toBe('compare')
  for (const c of ['ask', 'compare', 'same'] as const) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { dateOnly: c }).dateOnly).toBe(c)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, dateOnly: 'same' }, { dateOnly: 'never' }).dateOnly).toBe('same')
})

it('v13 B4: rememberUploadPlace is on unless turned off; only a boolean changes it', () => {
  expect(uiPrefsOf({}).rememberUploadPlace).toBe(true)
  expect(mergeUiPrefs(DEFAULT_UI_PREFS, { rememberUploadPlace: false }).rememberUploadPlace).toBe(false)
  expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, rememberUploadPlace: false }, { rememberUploadPlace: 'yes' }).rememberUploadPlace).toBe(false)
})

it('v13.2: the thumbnail store takes 2 GB unless set to 1, 2, 4 or 8', () => {
  expect(uiPrefsOf({}).thumbStoreGB).toBe(2)
  for (const gb of [1, 2, 4, 8]) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { thumbStoreGB: gb }).thumbStoreGB).toBe(gb)
  for (const bad of [0, 3, 16, '4', null, -1]) expect(mergeUiPrefs({ ...DEFAULT_UI_PREFS, thumbStoreGB: 4 }, { thumbStoreGB: bad }).thumbStoreGB).toBe(4)
  expect(thumbStoreBytes(2)).toBe(2 * 1024 ** 3)
  expect([...THUMB_STORE_GB_CHOICES]).toEqual([1, 2, 4, 8])
})

it('a settings file of v12.4 (none of the new keys) reads as the defaults, and the old keys are kept', () => {
  expect(uiPrefsOf({ theme: 'dark', zoom: 125, folderPreviews: false })).toMatchObject({ theme: 'dark', zoom: 125, folderPreviews: false, perf: 'fast', dateOnly: 'compare', rememberUploadPlace: true })
})

describe('preview size (v13.1 A1)', () => {
  it('maps the v13 values to pixels and back', () => {
    expect(uiPrefsOf({ preview: 'normal' }).previewPx).toBe(256)
    expect(uiPrefsOf({ preview: 'large' }).previewPx).toBe(384)
    expect(uiPrefsOf({ preview: 'off' }).preview).toBe('off')
    expect(uiPrefsOf({}).previewPx).toBe(256)
    expect(legacyPreview(256)).toBe('normal')
    expect(legacyPreview(300)).toBe('normal')
    expect(legacyPreview(384)).toBe('large')
    expect(legacyPreview(1000)).toBe('large')
  })

  it('takes a size, snaps it to a step and keeps it in the range', () => {
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 512 }).previewPx).toBe(512)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 515 }).previewPx).toBe(512)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 5000 }).previewPx).toBe(1000)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 10 }).previewPx).toBe(200)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: '512' }).previewPx).toBe(256)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: NaN }).previewPx).toBe(256)
    expect(clampPreviewPx(null)).toBeNull()
  })

  it('writes the v13 value that is nearer to the size, so v13 can still read the file', () => {
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 768 }).preview).toBe('large')
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { previewPx: 208 }).preview).toBe('normal')
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { preview: 'normal', previewPx: 512 })).toMatchObject({ preview: 'large', previewPx: 512 })
  })

  it('keeps the size while off, and a size alone does not switch it on', () => {
    const off = mergeUiPrefs({ ...DEFAULT_UI_PREFS, previewPx: 512, preview: 'large' }, { preview: 'off' })
    expect(off).toMatchObject({ preview: 'off', previewPx: 512 })
    expect(previewCssOf(off)).toBe(0)
    expect(mergeUiPrefs(off, { previewPx: 640 })).toMatchObject({ preview: 'off', previewPx: 640 })
    expect(previewCssOf(mergeUiPrefs(off, { preview: 'normal', previewPx: 640 }))).toBe(640)
  })

  it('lets v13 win when it changed the old value after v13.1 wrote the file', () => {
    expect(uiPrefsOf({ preview: 'large', previewPx: 512 }).previewPx).toBe(512)
    expect(uiPrefsOf({ preview: 'normal', previewPx: 512 })).toMatchObject({ preview: 'normal', previewPx: 256 })
  })

  it('picks the smallest bucket that is at least the size', () => {
    expect([200, 256, 257, 384, 400, 512, 700, 768, 769, 1000, 1024].map(previewBucket)).toEqual([256, 256, 384, 384, 512, 512, 768, 768, 1024, 1024, 1024])
  })
})

describe('v13.3 P1: the pixels a preview needs', () => {
  it('is its bucket times the display scale (the zoom included), at most 1024; 0 while off', () => {
    expect(BIG_PREVIEW_PX).toBe(1024)
    expect(previewNeedPx(768, 1.25)).toBe(960)
    expect(previewNeedPx(768, 1)).toBe(768)
    expect(previewNeedPx(1000, 1)).toBe(1024)
    expect(previewNeedPx(1024, 2)).toBe(1024)
    expect(previewNeedPx(256, 1.5)).toBe(384)
    expect(previewNeedPx(300, 1)).toBe(384) // its bucket
    expect(previewNeedPx(256, 0.5)).toBe(256)
    expect(previewNeedPx(256, NaN)).toBe(256)
    expect(previewNeedPx(0, 2)).toBe(0)
  })
})
