// The hover preview's rules in the vault screen (v13.1 A1, A2): its size in a small window, the wheel over a folder's preview.
import { describe, expect, it } from 'vitest'
import { folderPreviewMark, folderWheel, previewPlace, previewShown } from '../src/renderer/src/screens/browserView'

describe('previewShown', () => {
  it('shows the chosen size when the window has room', () => {
    expect(previewShown(512, { width: 1400, height: 900 })).toBe(512)
    expect(previewShown(1000, { width: 1920, height: 1080 })).toBe(1000)
  })
  it('scales down to what fits, leaving 8 px to each edge and the frame', () => {
    expect(previewShown(768, { width: 1000, height: 700 })).toBe(676)
    expect(previewShown(768, { width: 600, height: 900 })).toBe(576)
  })
  it('never goes below 64', () => {
    expect(previewShown(512, { width: 50, height: 50 })).toBe(64)
  })
  it('gives a box that previewPlace keeps inside the window', () => {
    const view = { width: 800, height: 600 }
    const box = previewShown(1000, view) + 8
    for (const cursor of [{ x: 0, y: 0 }, { x: 400, y: 300 }, { x: 799, y: 599 }]) {
      const at = previewPlace(cursor, view, box)
      expect(at.left).toBeGreaterThanOrEqual(8)
      expect(at.top).toBeGreaterThanOrEqual(8)
      expect(at.left + box).toBeLessThanOrEqual(view.width - 8)
      expect(at.top + box).toBeLessThanOrEqual(view.height - 8)
    }
  })
})

describe('folderWheel', () => {
  it('steps to the next picture on down and the previous on up', () => {
    expect(folderWheel(0, 4, 100)).toBe('next')
    expect(folderWheel(2, 4, 100)).toBe('next')
    expect(folderWheel(3, 4, -100)).toBe('prev')
    expect(folderWheel(1, 4, -1)).toBe('prev')
  })
  it('goes round: down at the last and up at the first are steps too, so the wheel never closes the preview', () => {
    expect(folderWheel(3, 4, 100)).toBe('next')
    expect(folderWheel(0, 4, -100)).toBe('prev')
  })
  it('one picture only: nothing moves', () => {
    expect(folderWheel(0, 1, 100)).toBe('stay')
    expect(folderWheel(0, 1, -100)).toBe('stay')
    expect(folderWheel(0, 0, 100)).toBe('stay')
  })
  it('leaves a wheel without movement to the page', () => {
    expect(folderWheel(1, 4, 0)).toBe('pass')
    expect(folderWheel(1, 4, NaN)).toBe('pass')
  })
})

describe('folderPreviewMark', () => {
  it('shows "n / m" only when there is more than one picture', () => {
    expect(folderPreviewMark(0, 4)).toBe('1 / 4')
    expect(folderPreviewMark(3, 4)).toBe('4 / 4')
    expect(folderPreviewMark(0, 1)).toBeNull()
  })
})
