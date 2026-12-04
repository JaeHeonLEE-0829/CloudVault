// Windows that grow with the zoom setting: the least size a window needs at a zoom, and growing a window that is
// smaller than that (never shrunk, kept on its display).
import { describe, expect, it } from 'vitest'
import { grownBounds, MAIN_WINDOW, zoomedMin } from '../src/main/windowZoom'

const work = { x: 0, y: 0, width: 1920, height: 1040 }

describe('zoomedMin', () => {
  it('scales the minimum size by the zoom', () => {
    expect(MAIN_WINDOW).toEqual({ width: 1120, height: 760, minWidth: 960, minHeight: 700 })
    expect(zoomedMin(MAIN_WINDOW, 100, work)).toEqual({ minWidth: 960, minHeight: 700 })
    expect(zoomedMin(MAIN_WINDOW, 125, work)).toEqual({ minWidth: 1200, minHeight: 875 })
    expect(zoomedMin(MAIN_WINDOW, 90, work)).toEqual({ minWidth: 864, minHeight: 630 })
  })
  it('never asks for more than the work area', () => {
    expect(zoomedMin(MAIN_WINDOW, 150, { x: 0, y: 0, width: 1366, height: 728 })).toEqual({ minWidth: 1366, minHeight: 728 })
  })
})

describe('grownBounds', () => {
  const min = { minWidth: 1200, minHeight: 875 }
  it('grows a window that is too small, keeping its place when it still fits', () => {
    expect(grownBounds({ x: 100, y: 100, width: 1120, height: 760 }, min, work)).toEqual({ x: 100, y: 100, width: 1200, height: 875 })
  })
  it('moves it back into the work area when it would stick out', () => {
    expect(grownBounds({ x: 800, y: 300, width: 1120, height: 760 }, min, work)).toEqual({ x: 720, y: 165, width: 1200, height: 875 })
  })
  it('returns null for a window that is big enough: never shrunk or moved', () => {
    expect(grownBounds({ x: 0, y: 0, width: 1500, height: 900 }, min, work)).toBeNull()
  })
  it('works on a second monitor', () => {
    expect(grownBounds({ x: 2200, y: 50, width: 1000, height: 700 }, min, { x: 1920, y: 0, width: 1280, height: 984 })).toEqual({
      x: 2000,
      y: 50,
      width: 1200,
      height: 875
    })
  })
})
