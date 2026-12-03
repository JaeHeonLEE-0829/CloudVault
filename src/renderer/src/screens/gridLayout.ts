// Pure layout of the large-icon view: a grid of tiles shown as rows of tiles in a VirtualList.

const TILE_PAD_X = 12
const TILE_PAD_Y = 8
/** The name under the icon: two lines of 13 px text at 1.3 plus a small gap. */
const NAME_BLOCK = 38

/** The outer size of a tile whose icon square is `iconPx` wide: icon, padding and two lines of name. */
export function tileBox(iconPx: number): { width: number; height: number } {
  return { width: iconPx + TILE_PAD_X * 2, height: iconPx + TILE_PAD_Y * 2 + NAME_BLOCK }
}

/** The padding on each side of a row of tiles (the css takes it from here, so it cannot drift from the count). */
export const GRID_PAD_X = 6

/** How many whole tiles fit in `width` less the row padding; never fewer than one. */
export function gridColumns(width: number, tileWidth: number): number {
  return Math.max(1, Math.floor((width - 2 * GRID_PAD_X) / tileWidth))
}

/** The items cut into rows of `columns`; the last row may be shorter. */
export function gridRows<T>(items: readonly T[], columns: number): T[][] {
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns))
  return rows
}

/** The items [first, last) shown by the rows [first, last) of a grid, clamped to `count`. */
export function itemRange(rowRange: [number, number], columns: number, count: number): [number, number] {
  return [Math.min(count, rowRange[0] * columns), Math.min(count, rowRange[1] * columns)]
}
