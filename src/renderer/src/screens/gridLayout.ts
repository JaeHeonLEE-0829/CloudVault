// Pure layout of the large-icon view: a grid of tiles shown as rows of tiles in a VirtualList.

/** The padding inside a tile, on every side. */
export const TILE_PAD = 8
/** The space between two tiles (each cell carries half of it on every side). */
export const TILE_GAP = 4
/** The name under the icon: two lines of 13 px text at 1.3 plus a small gap. */
const NAME_BLOCK = 38

/** The size of a cell whose icon square is `iconPx` wide: the tile (icon, padding, two lines of name) and the gap around it. */
export function tileBox(iconPx: number): { width: number; height: number } {
  return { width: iconPx + TILE_PAD * 2 + TILE_GAP, height: iconPx + TILE_PAD * 2 + NAME_BLOCK + TILE_GAP }
}

/**
 * The padding on each side of a row of tiles and above the first / below the last row (the css and the list take them
 * from here, so they cannot drift from the count). With the half gap of a cell, the tiles stand 8 px from the edges.
 */
export const GRID_PAD_X = 6
export const GRID_PAD_Y = 6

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

/** v13.10 B: the height of a group's header line in the large-icon view (in the list it is one row). */
export const GROUP_HEAD_GRID_PX = 36
/** v13.16: a group's header line in the list is this much taller than a row, so that it stands apart from the rows above it. */
export const GROUP_HEAD_LIST_EXTRA_PX = 10
