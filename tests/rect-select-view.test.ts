import { describe, expect, it } from 'vitest'
import {
  EDGE_MAX_STEP,
  EDGE_ZONE_PX,
  RECT_START_PX,
  applyRect,
  boxOf,
  clampPoint,
  contentHeight,
  edgeScrollSpeed,
  mayStartRect,
  movedFar,
  rectMode,
  touchedIndexes,
  touchedKey,
  type RectLayout
} from '../src/renderer/src/screens/rectSelectView'
import { GRID_PAD_X, GRID_PAD_Y, TILE_GAP, gridColumns, tileBox } from '../src/renderer/src/screens/gridLayout'

const list = (count: number, rowHeight = 30, width = 400): RectLayout => ({ kind: 'list', rowHeight, count, width })
const grid = (count: number, columns = 4, iconPx = 96): RectLayout => {
  const b = tileBox(iconPx)
  return { kind: 'grid', columns, tileWidth: b.width, tileHeight: b.height, padX: GRID_PAD_X, padY: GRID_PAD_Y, inset: TILE_GAP / 2, count }
}

describe('v13.8 C: the rectangle and where it starts', () => {
  it('is the box between two corners, whichever way the pointer went', () => {
    expect(boxOf({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ left: 10, top: 20, right: 50, bottom: 80 })
    expect(boxOf({ x: 1, y: 2 }, { x: 1, y: 2 })).toEqual({ left: 1, top: 2, right: 1, bottom: 2 })
  })

  it('starts only after more than 4 px (a press that stays is a click)', () => {
    expect(RECT_START_PX).toBe(4)
    expect(movedFar({ x: 0, y: 0 }, { x: 4, y: 0 })).toBe(false)
    expect(movedFar({ x: 0, y: 0 }, { x: 2, y: 2 })).toBe(false)
    expect(movedFar({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(true)
    expect(movedFar({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe(true)
    expect(movedFar({ x: 10, y: 10 }, { x: 10, y: 4 })).toBe(true)
  })

  it('starts on empty space with the left button only: not on an item, a control or the scrollbar', () => {
    const ok = { button: 0, onItem: false, onControl: false, onScrollbar: false, hasItems: true }
    expect(mayStartRect(ok)).toBe(true)
    expect(mayStartRect({ ...ok, button: 2 })).toBe(false)
    expect(mayStartRect({ ...ok, button: 1 })).toBe(false)
    expect(mayStartRect({ ...ok, onItem: true })).toBe(false)
    expect(mayStartRect({ ...ok, onControl: true })).toBe(false)
    expect(mayStartRect({ ...ok, onScrollbar: true })).toBe(false)
    expect(mayStartRect({ ...ok, hasItems: false })).toBe(false)
  })

  it('is held inside the content', () => {
    expect(clampPoint({ x: -5, y: 900 }, 300, 500)).toEqual({ x: 0, y: 500 })
    expect(clampPoint({ x: 120, y: 40 }, 300, 500)).toEqual({ x: 120, y: 40 })
  })
})

describe('v13.8 C: what the rectangle touches in the list', () => {
  it('every row it overlaps, by the row height (not the rows drawn)', () => {
    const l = list(1000)
    expect(touchedIndexes(l, { left: 10, top: 35, right: 20, bottom: 95 })).toEqual([1, 2, 3])
    // Far below the first screen: rows that are not drawn are still found.
    expect(touchedIndexes(l, { left: 0, top: 15_000, right: 5, bottom: 15_031 })).toEqual([500, 501])
  })

  it('a rectangle that ends on the edge between two rows does not reach the next; a flat one touches one row', () => {
    expect(touchedIndexes(list(10), { left: 0, top: 0, right: 10, bottom: 60 })).toEqual([0, 1])
    expect(touchedIndexes(list(10), { left: 0, top: 31, right: 10, bottom: 31 })).toEqual([1])
    expect(touchedIndexes(list(10), { left: 0, top: 30, right: 10, bottom: 30 })).toEqual([1])
  })

  it('stops at the last row; nothing below the rows, nothing for no items', () => {
    expect(touchedIndexes(list(3), { left: 0, top: 50, right: 10, bottom: 500 })).toEqual([1, 2])
    expect(touchedIndexes(list(3), { left: 0, top: 200, right: 10, bottom: 500 })).toEqual([])
    // Sideways does not matter: a row is touched by crossing its band (as in Explorer's details view).
    expect(touchedIndexes(list(3, 30, 400), { left: 401, top: 0, right: 500, bottom: 80 })).toEqual([0, 1, 2])
    expect(touchedIndexes(list(3, 30, 400), { left: 5, top: 40, right: 6, bottom: 45 })).toEqual([1])
    expect(touchedIndexes(list(0), { left: 0, top: 0, right: 10, bottom: 80 })).toEqual([])
  })
})

describe('v13.8 C: what the rectangle touches in the grid', () => {
  const g = grid(10, 4)
  const b = tileBox(96)
  const cell = (c: number, r: number): { x: number; y: number } => ({ x: GRID_PAD_X + c * b.width + b.width / 2, y: GRID_PAD_Y + r * b.height + b.height / 2 })

  it('the tiles whose box it reaches, by column and row', () => {
    const a = cell(1, 0)
    const z = cell(2, 1)
    expect(touchedIndexes(g, boxOf(a, z))).toEqual([1, 2, 5, 6])
    expect(touchedIndexes(g, boxOf(cell(0, 0), cell(0, 0)))).toEqual([0])
  })

  it('the gap between two tiles is empty space: a rectangle inside it touches nothing', () => {
    const x = GRID_PAD_X + b.width // the line between column 0 and 1
    const y = GRID_PAD_Y + b.height / 2
    expect(touchedIndexes(g, { left: x - 0.5, top: y, right: x + 0.5, bottom: y + 1 })).toEqual([])
    // Wide enough to reach into a tile on either side.
    expect(touchedIndexes(g, { left: x - 6, top: y, right: x + 6, bottom: y + 1 })).toEqual([0, 1])
  })

  it('the last row may be short; nothing outside the tiles', () => {
    // 10 tiles in 4 columns: row 2 holds 2.
    expect(touchedIndexes(g, boxOf(cell(0, 2), cell(3, 2)))).toEqual([8, 9])
    expect(touchedIndexes(g, { left: 0, top: 0, right: 3, bottom: 3 })).toEqual([])
    expect(touchedIndexes(grid(0), { left: 0, top: 0, right: 900, bottom: 900 })).toEqual([])
  })

  it('works from the layout of the real grid (columns from the width) and knows its height', () => {
    const width = 700
    const cols = gridColumns(width, b.width)
    const l = grid(100, cols)
    expect(contentHeight(l)).toBe(GRID_PAD_Y * 2 + Math.ceil(100 / cols) * b.height)
    expect(contentHeight(list(40, 30))).toBe(1200)
    // A rectangle over the whole grid touches every tile.
    expect(touchedIndexes(l, { left: 0, top: 0, right: width, bottom: contentHeight(l) })).toHaveLength(100)
  })

  it('tells two rectangles apart by what they touch', () => {
    expect(touchedKey([])).toBe('')
    expect(touchedKey([3, 4, 7, 8])).toBe('4:3:8')
    expect(touchedKey([3, 4, 7, 8])).not.toBe(touchedKey([3, 4, 5, 6]))
  })
})

describe('v13.8 C: the three modes', () => {
  const base = new Set(['a', 'b', 'c'])
  it('a plain drag replaces the selection', () => {
    expect([...applyRect(base, ['c', 'd'], 'replace')]).toEqual(['c', 'd'])
    expect(applyRect(base, [], 'replace').size).toBe(0)
  })
  it('Ctrl toggles the touched items against the selection at the start (so going back gives them back)', () => {
    expect([...applyRect(base, ['c', 'd'], 'toggle')].sort()).toEqual(['a', 'b', 'd'])
    expect([...applyRect(base, [], 'toggle')].sort()).toEqual(['a', 'b', 'c'])
    // Not the live selection but the one at the start: touching again gives the same answer.
    expect([...applyRect(base, ['c', 'd'], 'toggle')].sort()).toEqual([...applyRect(base, ['c', 'd'], 'toggle')].sort())
  })
  it('Shift adds the touched items', () => {
    expect([...applyRect(base, ['c', 'd'], 'add')].sort()).toEqual(['a', 'b', 'c', 'd'])
    expect([...applyRect(base, [], 'add')].sort()).toEqual(['a', 'b', 'c'])
  })
  it('never changes the selection it was given', () => {
    applyRect(base, ['a', 'z'], 'toggle')
    applyRect(base, ['z'], 'add')
    expect([...base]).toEqual(['a', 'b', 'c'])
  })
  it('the keys: Ctrl, else Shift, else plain', () => {
    expect(rectMode({ ctrl: false, shift: false })).toBe('replace')
    expect(rectMode({ ctrl: true, shift: false })).toBe('toggle')
    expect(rectMode({ ctrl: false, shift: true })).toBe('add')
    expect(rectMode({ ctrl: true, shift: true })).toBe('toggle')
  })
})

describe('v13.8 C: scrolling at the edges', () => {
  it('nothing in the middle; up near the top, down near the bottom', () => {
    expect(edgeScrollSpeed(300, 100, 500)).toBe(0)
    expect(edgeScrollSpeed(110, 100, 500)).toBeLessThan(0)
    expect(edgeScrollSpeed(490, 100, 500)).toBeGreaterThan(0)
  })
  it('faster the nearer the edge, at most EDGE_MAX_STEP (also with the pointer beyond the area)', () => {
    const near = edgeScrollSpeed(105, 100, 500)
    const far = edgeScrollSpeed(100 + EDGE_ZONE_PX - 5, 100, 500)
    expect(Math.abs(near)).toBeGreaterThan(Math.abs(far))
    expect(edgeScrollSpeed(100, 100, 500)).toBe(-EDGE_MAX_STEP)
    expect(edgeScrollSpeed(-300, 100, 500)).toBe(-EDGE_MAX_STEP)
    expect(edgeScrollSpeed(900, 100, 500)).toBe(EDGE_MAX_STEP)
  })
  it('at least one px inside the zone; no zone outside it; safe for a flat or odd area', () => {
    expect(edgeScrollSpeed(100 + EDGE_ZONE_PX - 1, 100, 500)).toBe(-1)
    expect(edgeScrollSpeed(100 + EDGE_ZONE_PX, 100, 500)).toBe(0)
    expect(edgeScrollSpeed(10, 100, 100)).toBe(0)
    expect(edgeScrollSpeed(NaN, 100, 500)).toBe(0)
    // A small area: the zones never overlap.
    expect(edgeScrollSpeed(30, 0, 60)).toBe(0)
    expect(edgeScrollSpeed(50, 0, 60)).toBeGreaterThan(0)
  })
})
