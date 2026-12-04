import { describe, expect, it } from 'vitest'
import { GRID_PAD_X, GRID_PAD_Y, TILE_GAP, TILE_PAD, gridColumns, gridRows, itemRange, tileBox } from '../src/renderer/src/screens/gridLayout'

describe('gridLayout', () => {
  it('fits as many whole tiles as the width holds, at least one', () => {
    expect(gridColumns(1000, 152)).toBe(6)
    expect(gridColumns(100, 152)).toBe(1)
    expect(gridColumns(0, 152)).toBe(1)
  })

  it('leaves room for the row padding so a row never outgrows the scroller', () => {
    const inner = (columns: number): number => columns * 152
    for (const width of [inner(6), inner(6) + 11, inner(6) + 12, inner(6) + 20, 1000]) {
      const columns = gridColumns(width, 152)
      expect(inner(columns) + 2 * GRID_PAD_X <= width || columns === 1).toBe(true)
    }
    expect(gridColumns(inner(6) + 11, 152)).toBe(5)
    expect(gridColumns(inner(6) + 12, 152)).toBe(6)
  })

  it('cuts the items into rows of the column count', () => {
    expect(gridRows([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]])
    expect(gridRows([], 3)).toEqual([])
  })

  it('turns a range of rows into the range of items, clamped to the count', () => {
    expect(itemRange([1, 3], 3, 7)).toEqual([3, 7])
    expect(itemRange([0, 0], 3, 7)).toEqual([0, 0])
  })

  it('makes a tile larger than its icon', () => {
    const box = tileBox(128)
    expect(box.width).toBeGreaterThan(128)
    expect(box.height).toBeGreaterThan(128)
  })

  // v12 (spec 2.0): 8 px inside a tile, 4 px between tiles.
  it('a cell is the icon, 8 px of padding on every side, two lines of name, and the 4 px between tiles', () => {
    expect(TILE_PAD).toBe(8)
    expect(TILE_GAP).toBe(4)
    expect(tileBox(96)).toEqual({ width: 96 + 16 + 4, height: 96 + 16 + 38 + 4 })
    expect(tileBox(192)).toEqual({ width: 192 + 16 + 4, height: 192 + 16 + 38 + 4 })
  })

  it('the first and last tiles stand 8 px from the edges of the list', () => {
    expect(GRID_PAD_X + TILE_GAP / 2).toBe(8)
    expect(GRID_PAD_Y + TILE_GAP / 2).toBe(8)
  })
})
