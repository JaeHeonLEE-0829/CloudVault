import { describe, expect, it } from 'vitest'
import { gridColumns, gridRows, itemRange, tileBox } from '../src/renderer/src/screens/gridLayout'

describe('gridLayout', () => {
  it('fits as many whole tiles as the width holds, at least one', () => {
    expect(gridColumns(1000, 152)).toBe(6)
    expect(gridColumns(100, 152)).toBe(1)
    expect(gridColumns(0, 152)).toBe(1)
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
})
