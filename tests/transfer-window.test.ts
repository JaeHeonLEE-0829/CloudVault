import { describe, expect, it } from 'vitest'
import { placeTransferWindow } from '../src/main/transferWindow'

const screenA = { x: 0, y: 0, width: 1920, height: 1040 }
const screenB = { x: 1920, y: 0, width: 1920, height: 1040 }

describe('where the transfer window opens', () => {
  it('opens at the default size when nothing was saved', () => {
    expect(placeTransferWindow(undefined, [screenA])).toEqual({ width: 520, height: 640 })
  })

  it('goes back to where it was, on either display', () => {
    expect(placeTransferWindow({ x: 2400, y: 200, width: 600, height: 700 }, [screenA, screenB])).toEqual({
      x: 2400,
      y: 200,
      width: 600,
      height: 700
    })
  })

  it('forgets a place that is no longer on any display, and never opens smaller than the minimum', () => {
    expect(placeTransferWindow({ x: 2400, y: 200, width: 600, height: 700 }, [screenA])).toEqual({ width: 600, height: 700 })
    expect(placeTransferWindow({ x: 10, y: 10, width: 50, height: 50 }, [screenA])).toEqual({ x: 10, y: 10, width: 400, height: 320 })
    expect(placeTransferWindow({ x: 100, y: -500, width: 600, height: 700 }, [screenA])).toEqual({ width: 600, height: 700 })
  })

  it('forgets a place where only a sliver of the title bar would show, and keeps one with enough of it', () => {
    expect(placeTransferWindow({ x: 1915, y: 10, width: 600, height: 700 }, [screenA])).toEqual({ width: 600, height: 700 })
    expect(placeTransferWindow({ x: 1800, y: 10, width: 600, height: 700 }, [screenA])).toEqual({ x: 1800, y: 10, width: 600, height: 700 })
  })

  it('opens at the default place and size when what was saved is not a place', () => {
    expect(placeTransferWindow({ x: '10', y: 10, width: 600, height: 700 } as any, [screenA])).toEqual({ width: 520, height: 640 })
    expect(placeTransferWindow({ x: 10, y: Number.NaN, width: 600, height: 700 }, [screenA])).toEqual({ width: 520, height: 640 })
  })
})
