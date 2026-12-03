import { describe, expect, it } from 'vitest'
import { itemsLabel, listFocusAction, moveLine, partialMoveLine, pickedLine, previewPlace, shouldSendWants, stemRange, thumbKey, thumbWants } from '../src/renderer/src/screens/browserView'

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
    expect(moveLine('', 3)).toBe('‘보관함 맨 위’로 3개를 옮깁니다.')
    expect(moveLine('사진/2024', 1200)).toBe('‘사진/2024’로 1,200개를 옮깁니다.')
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
    expect(thumbWants(visible, known)).toEqual([
      { path: 'a.jpg', size: 5, modTime: '2024-01-01T00:00:00Z' },
      { path: 'b.MP4', size: 5, modTime: '2024-01-01T00:00:00Z' }
    ])
  })
  it('asks again when the file changed', () => {
    const a = e('a.jpg')
    const known = new Map<string, string | null>([[thumbKey({ ...a, size: 4 }), 'data:x']])
    expect(thumbWants([a], known)).toHaveLength(1)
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
  const base = { controlGone: true, focusOnNothing: true, dialogOpen: false, onDisplay: true }
  it('gives the focus to the list when the focused control went away and nothing has the focus', () => {
    expect(listFocusAction(base)).toBe('focus')
  })
  it('keeps watching while the control is still there', () => {
    expect(listFocusAction({ ...base, controlGone: false })).toBe('keep')
    expect(listFocusAction({ ...base, controlGone: false, focusOnNothing: false })).toBe('keep')
  })
  it('waits while a dialog is open or the screen is not on display', () => {
    expect(listFocusAction({ ...base, dialogOpen: true })).toBe('keep')
    expect(listFocusAction({ ...base, onDisplay: false })).toBe('keep')
  })
  it('never takes the focus from a control the user has moved to', () => {
    expect(listFocusAction({ ...base, focusOnNothing: false })).toBe('forget')
  })
})
