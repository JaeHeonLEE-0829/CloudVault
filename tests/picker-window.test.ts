import { describe, expect, it } from 'vitest'
import { PICKER_WINDOW, pickerPlaceChanged, placePickerWindow } from '../src/main/pickerWindow'

const screenA = { x: 0, y: 0, width: 1920, height: 1040 }
const screenB = { x: 1920, y: 0, width: 1920, height: 1040 }

describe("where an '올릴 곳 고르기' window opens", () => {
  it('default size 520x600 without a position', () => {
    expect(PICKER_WINDOW).toEqual({ width: 520, height: 600, minWidth: 400, minHeight: 420 })
    expect(placePickerWindow(undefined, [screenA], 0)).toEqual({ width: 520, height: 600 })
    // settings.json can be edited by hand: anything that is not a place counts as nothing saved.
    expect(placePickerWindow({ x: '10', y: 10, width: 600, height: 700 } as any, [screenA], 0)).toEqual({ width: 520, height: 600 })
    expect(placePickerWindow({ x: 10, y: Number.NaN, width: 600, height: 700 }, [screenA], 0)).toEqual({ width: 520, height: 600 })
  })

  it('keeps a saved place that is on a display', () => {
    expect(placePickerWindow({ x: 2400, y: 200, width: 600, height: 700 }, [screenA, screenB], 0)).toEqual({
      x: 2400,
      y: 200,
      width: 600,
      height: 700
    })
    // No longer on any display, or only a sliver of the title bar would show: the saved size without the place.
    expect(placePickerWindow({ x: 2400, y: 200, width: 600, height: 700 }, [screenA], 0)).toEqual({ width: 600, height: 700 })
    expect(placePickerWindow({ x: 1915, y: 10, width: 600, height: 700 }, [screenA], 0)).toEqual({ width: 600, height: 700 })
  })

  it('offsets the n-th open window by n*24 px', () => {
    const saved = { x: 100, y: 80, width: 520, height: 600 }
    expect(placePickerWindow(saved, [screenA], 1)).toEqual({ x: 124, y: 104, width: 520, height: 600 })
    expect(placePickerWindow(saved, [screenA], 3)).toEqual({ x: 172, y: 152, width: 520, height: 600 })
    // Nothing saved: the first one opens in the middle of the first display (the primary one), the next ones are
    // offset from there.
    expect(placePickerWindow(undefined, [screenA, screenB], 1)).toEqual({ x: 724, y: 244, width: 520, height: 600 })
    expect(placePickerWindow(undefined, [screenB, screenA], 2)).toEqual({ x: 2668, y: 268, width: 520, height: 600 })
    // A saved place that is no longer on a display counts as nothing saved, its size kept.
    expect(placePickerWindow({ x: 5000, y: 0, width: 600, height: 700 }, [screenA], 1)).toEqual({ x: 684, y: 194, width: 600, height: 700 })
  })

  it('does not push a window off the display', () => {
    // Touching the bottom-right corner of the work area: any offset would hang over its edge, or onto the next display.
    const corner = { x: 1400, y: 440, width: 520, height: 600 }
    expect(placePickerWindow(corner, [screenA], 1)).toEqual(corner)
    expect(placePickerWindow(corner, [screenA, screenB], 1)).toEqual(corner)
    // Room for one offset, not for five.
    const near = { x: 1300, y: 300, width: 520, height: 600 }
    expect(placePickerWindow(near, [screenA], 1)).toEqual({ x: 1324, y: 324, width: 520, height: 600 })
    expect(placePickerWindow(near, [screenA], 5)).toEqual(near)
    // Nothing saved on a display with no room for the offset: where a window without a place opens.
    expect(placePickerWindow(undefined, [{ x: 0, y: 0, width: 540, height: 620 }], 1)).toEqual({ width: 520, height: 600 })
  })

  it('never smaller than 400x420', () => {
    expect(placePickerWindow({ x: 10, y: 10, width: 50, height: 50 }, [screenA], 0)).toEqual({ x: 10, y: 10, width: 400, height: 420 })
    expect(placePickerWindow({ x: 10, y: 10, width: 50, height: 50 }, [screenA], 2)).toEqual({ x: 58, y: 58, width: 400, height: 420 })
    expect(placePickerWindow({ x: 100, y: -500, width: 50, height: 50 }, [screenA], 0)).toEqual({ width: 400, height: 420 })
  })
})

describe("which places of an '올릴 곳 고르기' window are kept", () => {
  it('not the place it opened at, so a picker opened beside another does not move the kept place (B7-2)', () => {
    // Nothing kept, one picker open: the next opens 24 px from the middle. Windows reports that place while it shows
    // the window; keeping it made every picker opened beside another creep the kept place on by 24 px.
    const opened = { x: 724, y: 244, width: 520, height: 600 }
    expect(placePickerWindow(undefined, [screenA], 1)).toEqual(opened)
    expect(pickerPlaceChanged(opened, { ...opened })).toBe(false)
  })

  it('a place the user moved or resized it to', () => {
    const opened = { x: 724, y: 244, width: 520, height: 600 }
    expect(pickerPlaceChanged(opened, { ...opened, x: 725 })).toBe(true)
    expect(pickerPlaceChanged(opened, { ...opened, y: 10 })).toBe(true)
    expect(pickerPlaceChanged(opened, { ...opened, width: 640 })).toBe(true)
    expect(pickerPlaceChanged(opened, { ...opened, height: 420 })).toBe(true)
    // Moved away and kept, then back where it opened: compared with the place kept last, a change again.
    expect(pickerPlaceChanged({ ...opened, x: 900 }, opened)).toBe(true)
  })
})
