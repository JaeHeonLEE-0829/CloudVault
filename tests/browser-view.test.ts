import { describe, expect, it, vi } from 'vitest'
import { THUMB_MAP_MAX, arrowTarget, capThumbs, itemsLabel, listFocusAction, listScrollTarget, moveLine, movingText, partialMoveLine, pickedLine, previewPlace, rowHeightFor, scrollToShow, selectionSummary, shouldSendWants, thumbCss, takesThumb, stemRange, thumbKey, thumbWants, withRo } from '../src/renderer/src/screens/browserView'
import { LIST_FONT_PX } from '../src/shared/uiPrefs'

describe('stemRange', () => {
  it('selects a file name up to its last dot', () => {
    expect(stemRange('사진.jpg', false)).toEqual([0, 2])
    expect(stemRange('archive.tar.gz', false)).toEqual([0, 11])
  })
  it('selects everything when there is no usable dot, or for a folder', () => {
    expect(stemRange('.gitignore', false)).toEqual([0, 10])
    expect(stemRange('noext', false)).toEqual([0, 5])
    expect(stemRange('폴더.v2', true)).toEqual([0, 5])
  })
})

describe('moveLine', () => {
  it('says where and how many', () => {
    expect(moveLine('', 3)).toBe('‘보관함’으로 3개를 옮깁니다.')
    expect(moveLine('사진/2024', 1200)).toBe('‘사진/2024’로 1,200개를 옮깁니다.')
  })
})

describe('withRo', () => {
  it('picks the particle from the last character', () => {
    expect(withRo('받는 곳')).toBe('‘받는 곳’으로')
    expect(withRo('문서')).toBe('‘문서’로')
    expect(withRo('물')).toBe('‘물’로')
    expect(withRo('하위 40')).toBe('‘하위 40’으로')
    expect(withRo('하위 41')).toBe('‘하위 41’로')
    expect(withRo('Photos')).toBe('‘Photos’(으)로')
    expect(withRo('')).toBe('‘보관함’으로')
  })
  it('handles final ㄹ, no final, and every last digit', () => {
    expect(withRo('달')).toBe('‘달’로')
    expect(withRo('집')).toBe('‘집’으로')
    const byDigit = ['으로', '로', '로', '으로', '로', '로', '으로', '로', '로', '로']
    byDigit.forEach((p, d) => expect(withRo(`a${d}`)).toBe(`‘a${d}’${p}`))
  })
})

describe('itemsLabel', () => {
  it('names one item, or the first and how many more', () => {
    expect(itemsLabel(['a.jpg'])).toBe('a.jpg')
    expect(itemsLabel(['a.jpg', 'b', 'c'])).toBe('a.jpg 외 2개')
  })
})

describe('pickedLine', () => {
  it('counts the picked rows', () => {
    expect(pickedLine(1200)).toBe('1,200개 고름')
  })
})

describe('selectionSummary', () => {
  const f = (size: number) => ({ isDir: false, size })
  it('counts the picked files and adds their sizes', () => {
    expect(selectionSummary([f(1024)])).toBe('1개 고름 · 1.00 KB')
    expect(selectionSummary([f(1024), f(2048), f(0)])).toBe('3개 고름 · 3.00 KB')
    expect(selectionSummary(Array.from({ length: 1200 }, () => f(1)))).toBe('1,200개 고름 · 1.17 KB')
  })
  it('leaves the size out when a folder is picked (its size is not known)', () => {
    expect(selectionSummary([{ isDir: true, size: 0 }])).toBe('1개 고름')
    expect(selectionSummary([f(10), { isDir: true, size: -1 }, f(20)])).toBe('3개 고름')
  })
  it('leaves the size out when a file has no known size', () => {
    expect(selectionSummary([f(10), f(-1)])).toBe('2개 고름')
  })
})

describe('movingText', () => {
  it('says how many of the picked items are moved', () => {
    expect(movingText(0, 3)).toBe('옮기는 중… 0 / 총 3개')
    expect(movingText(2, 3)).toBe('옮기는 중… 2 / 총 3개')
    expect(movingText(1200, 3400)).toBe('옮기는 중… 1,200 / 총 3,400개')
  })
  it('never shows more than the total', () => {
    expect(movingText(5, 3)).toBe('옮기는 중… 3 / 총 3개')
  })
})

describe('rowHeightFor', () => {
  it('is 34 px for the 13 and 14 px list fonts and 38 px for 16 px', () => {
    expect(rowHeightFor(13)).toBe(34)
    expect(rowHeightFor(14)).toBe(34)
    expect(rowHeightFor(16)).toBe(38)
  })
  it('covers every list font of the settings', () => {
    expect(Object.values(LIST_FONT_PX).map((px) => rowHeightFor(px as 13 | 14 | 16))).toEqual([34, 34, 38])
  })
})

describe('partialMoveLine', () => {
  it('says how many moved and what did not', () => {
    expect(partialMoveLine({ moved: 2, total: 5, failed: { name: 'c.txt', error: '없음' } })).toBe(
      '5개 중 2개를 옮겼습니다. 옮기지 못한 것: c.txt — 없음'
    )
  })
})

describe('thumbWants', () => {
  const e = (name: string, path = name, isDir = false) => ({ name, path, isDir, size: 5, modTime: '2024-01-01T00:00:00Z' })
  it('asks only for picture and video files that show on X:, never folders, and not for ones already answered', () => {
    const done = e('done.png')
    const visible = [
      e('a.jpg'),
      e('b.MP4'),
      e('c.txt'),
      e('folder.png', 'folder.png', true),
      e('a:b.jpg'),
      e('x/y.png', 'con '),
      done
    ]
    const known = new Map<string, string | null>([[thumbKey(done), null]])
    // v13 (A1): a name with a character Windows forbids ('a:b.jpg') shows on X: under a mapped name, so it is asked for too.
    // v13.2: a picture needs no drive at all, so one with a path the drive does not name (a trailing space) is asked for too.
    expect(thumbWants(visible, known)).toEqual([
      { path: 'a.jpg', size: 5, modTime: '2024-01-01T00:00:00Z' },
      { path: 'b.MP4', size: 5, modTime: '2024-01-01T00:00:00Z' },
      { path: 'a:b.jpg', size: 5, modTime: '2024-01-01T00:00:00Z' },
      { path: 'con ', size: 5, modTime: '2024-01-01T00:00:00Z' }
    ])
  })
  it('v13.2: without the drive only pictures the app reads itself are asked for; a video or a path the drive does not name waits', () => {
    const visible = [e('a.jpg'), e('b.mp4'), e('c.heic'), e('d.gif'), e('big.png')]
    const big = { ...visible[4], size: 49 * 1024 * 1024 }
    expect(thumbWants([...visible.slice(0, 4), big], new Map(), 32, false).map((i) => i.path)).toEqual(['a.jpg', 'd.gif'])
    expect(thumbWants([...visible.slice(0, 4), big], new Map(), 32, true).map((i) => i.path)).toEqual(['a.jpg', 'b.mp4', 'c.heic', 'd.gif', 'big.png'])
  })
  it('asks again when the file changed', () => {
    const a = e('a.jpg')
    const known = new Map<string, string | null>([[thumbKey({ ...a, size: 4 }), 'data:x']])
    expect(thumbWants([a], known)).toHaveLength(1)
  })
})

describe('thumbKey', () => {
  it('differs with the file size, the modified time and the path', () => {
    const a = { path: 'a.jpg', size: 1, modTime: 't' }
    expect(thumbKey(a)).not.toBe(thumbKey({ ...a, size: 2 }))
    expect(thumbKey(a)).not.toBe(thumbKey({ ...a, modTime: 'u' }))
    expect(thumbKey(a)).not.toBe(thumbKey({ ...a, path: 'b.jpg' }))
  })
})

describe('thumb sizes', () => {
  const r = { path: 'a.jpg', size: 1, modTime: 't', folder: 'f', url: 'data:x' }
  it('asks for 32 css px in the list and the tile size in the icon view', () => {
    expect(thumbCss(undefined)).toBe(32)
    expect(thumbCss(128)).toBe(128)
  })
  it('takes a result only when it was made for the size asked for now', () => {
    expect(takesThumb({ ...r, css: 96 }, 128)).toBe(false)
    expect(takesThumb({ ...r, css: 128 }, 128)).toBe(true)
    expect(takesThumb({ ...r, css: 32 }, 128)).toBe(false)
    expect(takesThumb({ ...r, css: 128 }, undefined)).toBe(false)
  })
  it('keys by the size too, so a tile and a list thumbnail never meet', () => {
    expect(thumbKey(r, 96)).not.toBe(thumbKey(r, 128))
    expect(thumbKey(r)).toBe(thumbKey(r, 32))
  })
})

describe('previewPlace', () => {
  const view = { width: 1000, height: 800 }
  it('goes 16 px right of and below the cursor when there is room', () => {
    expect(previewPlace({ x: 100, y: 100 }, view)).toEqual({ left: 116, top: 116 })
  })
  it('flips left at the right edge and up at the bottom edge', () => {
    expect(previewPlace({ x: 900, y: 100 }, view, 100)).toEqual({ left: 784, top: 116 })
    expect(previewPlace({ x: 100, y: 780 }, view, 100)).toEqual({ left: 116, top: 664 })
  })
  it('flips with a 384 box (392 with its frame)', () => {
    expect(previewPlace({ x: 700, y: 500 }, view, 392)).toEqual({ left: 292, top: 92 })
    expect(previewPlace({ x: 500, y: 100 }, view, 392)).toEqual({ left: 516, top: 116 })
  })
  it('never comes nearer than 8 px to the left or top', () => {
    expect(previewPlace({ x: 20, y: 20 }, { width: 200, height: 200 }, 180)).toEqual({ left: 8, top: 8 })
  })
})

describe('shouldSendWants', () => {
  const item = { path: 'a.jpg', size: 1, modTime: 't' }
  it('always sends rows, and sends "none" once after rows so waiting requests are replaced', () => {
    expect(shouldSendWants([item], true)).toBe(true)
    expect(shouldSendWants([item], false)).toBe(true)
    expect(shouldSendWants([], false)).toBe(true)
  })
  it('does not repeat an empty want', () => {
    expect(shouldSendWants([], true)).toBe(false)
  })
})

describe('listFocusAction', () => {
  const base = { controlGone: true, controlDisabled: false, controlFocused: false, focusOnNothing: true, dialogOpen: () => false, onDisplay: true }
  it('gives the focus to the list when the focused control went away and nothing has the focus', () => {
    expect(listFocusAction(base)).toBe('focus')
  })
  it('does the same for a control that is still there but disabled or no longer focused (a busy button, a cancelled dialog)', () => {
    expect(listFocusAction({ ...base, controlGone: false, controlDisabled: true })).toBe('focus')
    expect(listFocusAction({ ...base, controlGone: false })).toBe('focus')
  })
  it('keeps watching while the control still has the focus', () => {
    // The render in which a click disables the focused button: the browser has not moved the focus yet.
    expect(listFocusAction({ ...base, controlDisabled: true, controlFocused: true, focusOnNothing: false })).toBe('keep')
    expect(listFocusAction({ ...base, controlGone: false, controlFocused: true })).toBe('keep')
    expect(listFocusAction({ ...base, controlGone: false, controlFocused: true, focusOnNothing: false })).toBe('keep')
  })
  it('waits while a dialog is open or the screen is not on display, asking about the dialog last', () => {
    expect(listFocusAction({ ...base, dialogOpen: () => true })).toBe('keep')
    const asked = vi.fn(() => false)
    expect(listFocusAction({ ...base, onDisplay: false, dialogOpen: asked })).toBe('keep')
    expect(listFocusAction({ ...base, controlGone: false, controlFocused: true, dialogOpen: asked })).toBe('keep')
    expect(asked).not.toHaveBeenCalled()
  })
  it('never takes the focus from a control the user has moved to', () => {
    expect(listFocusAction({ ...base, focusOnNothing: false })).toBe('forget')
    expect(listFocusAction({ ...base, controlGone: false, focusOnNothing: false })).toBe('forget')
  })
})

describe('listScrollTarget', () => {
  const at = (key: string, scrollTop: number, o: Record<string, unknown> = {}) =>
    listScrollTarget({ key, scrollTop, viewHeight: 380, contentHeight: 3800, ...o })
  it('moves a page (the view minus one row) for Space and Shift+Space', () => {
    expect(at(' ', 100)).toBe(442)
    expect(at(' ', 500, { shiftKey: true })).toBe(158)
  })
  it('takes the row height the list is drawn with', () => {
    expect(at(' ', 100, { rowHeight: 34 })).toBe(446)
    expect(at(' ', 500, { shiftKey: true, rowHeight: 34 })).toBe(154)
  })
  it('stays inside the content at both ends', () => {
    expect(at(' ', 10, { shiftKey: true })).toBe(0)
    expect(at(' ', 3300)).toBe(3420)
  })
  it('does nothing to scroll in an empty or short list', () => {
    expect(at(' ', 0, { contentHeight: 0 })).toBe(0)
    expect(at(' ', 0, { contentHeight: 120 })).toBe(0)
  })
  it('leaves the selecting keys, other keys and Ctrl / Alt / Meta + Space alone', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Enter', 'F2', 'Delete', 'a', 'Escape']) expect(at(key, 100)).toBeNull()
    for (const m of ['ctrlKey', 'altKey', 'metaKey']) expect(at(' ', 100, { [m]: true })).toBeNull()
  })
})

describe('arrowTarget', () => {
  const list = (key: string, index: number | null, o: Record<string, unknown> = {}) =>
    arrowTarget({ key, index, count: 20, columns: 1, pageItems: 9, ...o })
  const grid = (key: string, index: number | null, o: Record<string, unknown> = {}) =>
    arrowTarget({ key, index, count: 10, columns: 4, pageItems: 8, ...o })
  it('moves a row in the list and clamps at the ends', () => {
    expect(list('ArrowDown', 3)).toBe(4)
    expect(list('ArrowUp', 3)).toBe(2)
    expect(list('ArrowUp', 0)).toBe(0)
    expect(list('ArrowDown', 19)).toBe(19)
  })
  it('goes to the ends with Home and End and a page with PageUp / PageDown', () => {
    expect(list('Home', 7)).toBe(0)
    expect(list('End', 7)).toBe(19)
    expect(list('PageDown', 2)).toBe(11)
    expect(list('PageUp', 5)).toBe(0)
    expect(list('PageDown', 15)).toBe(19)
  })
  it('moves at least a row for a page', () => {
    expect(grid('PageDown', 0, { pageItems: 0 })).toBe(4)
    expect(grid('PageUp', 9, { pageItems: 1 })).toBe(5)
  })
  it('leaves Left and Right to the grid', () => {
    expect(list('ArrowLeft', 3)).toBeNull()
    expect(list('ArrowRight', 3)).toBeNull()
  })
  it('moves a row up and down and one item left and right in the grid', () => {
    expect(grid('ArrowDown', 1)).toBe(5)
    expect(grid('ArrowUp', 5)).toBe(1)
    expect(grid('ArrowRight', 3)).toBe(4)
    expect(grid('ArrowLeft', 4)).toBe(3)
    expect(grid('ArrowLeft', 0)).toBe(0)
  })
  it('clamps Down at the end of a short last row', () => {
    expect(grid('ArrowDown', 9)).toBe(9)
    expect(grid('ArrowDown', 7)).toBe(9)
    expect(grid('ArrowRight', 9)).toBe(9)
  })
  it('starts at the first item when none is current, End at the last', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowRight', 'PageDown', 'Home']) expect(grid(key, null)).toBe(0)
    expect(grid('End', null)).toBe(9)
  })
  it('knows no item in an empty list and no other key', () => {
    expect(grid('ArrowDown', null, { count: 0 })).toBeNull()
    expect(grid('End', 0, { count: 0 })).toBeNull()
    for (const key of ['Enter', ' ', 'a', 'Tab']) expect(grid(key, 2)).toBeNull()
  })
})

describe('scrollToShow', () => {
  it('leaves a row in view alone and brings others in with the least movement', () => {
    expect(scrollToShow(100, 380, 200, 38)).toBe(100)
    expect(scrollToShow(100, 380, 38, 38)).toBe(38)
    expect(scrollToShow(100, 380, 456, 38)).toBe(114)
    expect(scrollToShow(100, 380, 442, 38)).toBe(100)
  })
})

describe('capThumbs', () => {
  const mapOf = (n: number): Map<string, string | null> => new Map(Array.from({ length: n }, (_, i) => [`k${i}`, `u${i}`]))

  it('keeps 600 entries by default', () => {
    expect(THUMB_MAP_MAX).toBe(600)
  })

  it('returns the same map while it fits', () => {
    const m = mapOf(5)
    expect(capThumbs(m, new Set(), 5)).toBe(m)
  })

  it('drops the oldest entries first', () => {
    const out = capThumbs(mapOf(6), new Set(), 4)
    expect([...out.keys()]).toEqual(['k2', 'k3', 'k4', 'k5'])
  })

  it('never drops an entry of the visible range, even when that leaves more than the limit', () => {
    const out = capThumbs(mapOf(6), new Set(['k0', 'k1']), 3)
    expect([...out.keys()]).toEqual(['k0', 'k1', 'k5'])
    const all = capThumbs(mapOf(4), new Set(['k0', 'k1', 'k2', 'k3']), 2)
    expect(all.size).toBe(4)
  })
})

describe('v13: the kind badge of a thumbnail and the pictures on a folder tile', async () => {
  const { badgeInset, dropPreviews, previewEntries, previewWants } = await import('../src/renderer/src/screens/browserView')
  const { favFolderPath } = await import('../src/renderer/src/screens/favoritesView')
  const dir = (path: string) => ({ name: path, path, isDir: true, size: 0, modTime: '' })
  const pic = (path: string) => ({ path, size: 3, modTime: 't' })

  it('puts the badge at the bottom-left corner of the picture inside its square', () => {
    expect(badgeInset(100, 100)).toEqual({ left: 0, bottom: 0 })
    expect(badgeInset(200, 100)).toEqual({ left: 0, bottom: 25 })
    expect(badgeInset(100, 400)).toEqual({ left: 37.5, bottom: 0 })
    expect(badgeInset(0, 0)).toEqual({ left: 0, bottom: 0 })
  })

  it('asks for the folders in view that are not known, never for files or folders of the favourites', () => {
    const visible = [dir('a'), dir('b'), { ...dir('c.jpg'), isDir: false }, dir(favFolderPath('f1'))]
    expect(previewWants(visible, new Map([['a', []]]))).toEqual(['b'])
  })

  it('forgets changed folders only', () => {
    const known = new Map([
      ['a', [pic('a/1.jpg')]],
      ['b', []]
    ])
    expect(dropPreviews(known, ['x'])).toBe(known)
    expect([...dropPreviews(known, ['a', 'x']).keys()]).toEqual(['b'])
  })

  it('turns the pictures of the folders in view into entries for the thumbnail request', () => {
    const known = new Map([['a', [pic('a/1.jpg'), pic('a/2.mp4')]]])
    expect(previewEntries([dir('a'), dir('b')], known)).toEqual([
      { name: '1.jpg', path: 'a/1.jpg', isDir: false, size: 3, modTime: 't' },
      { name: '2.mp4', path: 'a/2.mp4', isDir: false, size: 3, modTime: 't' }
    ])
  })
})
