import { describe, expect, it } from 'vitest'
import { visibleRange } from '../src/renderer/src/listRange'

describe('visibleRange', () => {
  it('covers the rows in view, without overscan', () => {
    expect(visibleRange(0, 380, 38, 100)).toEqual([0, 10])
    expect(visibleRange(57, 380, 38, 100)).toEqual([1, 12])
  })
  it('is empty without a height, and stays within the count', () => {
    expect(visibleRange(0, 0, 38, 100)).toEqual([0, 0])
    expect(visibleRange(5000, 380, 38, 20)).toEqual([20, 20])
    expect(visibleRange(0, 380, 38, 3)).toEqual([0, 3])
  })
})
