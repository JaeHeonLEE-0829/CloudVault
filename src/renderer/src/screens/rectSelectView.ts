// v13.8 C: selecting by dragging a rectangle in the vault screen's item area, as Windows Explorer does. This file is the
// pure part: the rectangle against the items' boxes (worked out from the layout numbers of the list or the grid, never
// from the DOM, because both are virtualised and draw only the rows in view), the three ways to combine what it
// touches with what was selected before, and the speed of the scrolling at the edges. VaultScreen.tsx does the pointer
// work and draws the rectangle.

/** A press that moves this far (px) starts the rectangle; less is a click. */
export const RECT_START_PX = 4

export type Point = { x: number; y: number }
/** A rectangle in the content's coordinates (px from the top left of what scrolls); left <= right, top <= bottom. */
export type Box = { left: number; top: number; right: number; bottom: number }

/** The rectangle between two corners, whichever way the pointer went. */
export function boxOf(a: Point, b: Point): Box {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) }
}

/** Whether the pointer has gone further than `limit` from where it was pressed (a smaller move is still a click). */
export function movedFar(from: Point, to: Point, limit: number = RECT_START_PX): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > limit
}

/** The point held inside the content: x in 0..width, y in 0..height. */
export function clampPoint(p: Point, width: number, height: number): Point {
  return { x: Math.min(Math.max(0, p.x), Math.max(0, width)), y: Math.min(Math.max(0, p.y), Math.max(0, height)) }
}

/**
 * Where the items stand. 'list': one row of `rowHeight` per item, the full `width`, from the top. 'grid': `columns`
 * cells of `tileWidth` × `tileHeight` (the tile with the gap around it), the first one `padX` from the left and `padY`
 * from the top; a tile is the cell less `inset` (half the gap) on every side. `count`: the items.
 */
export type RectLayout =
  | { kind: 'list'; rowHeight: number; count: number; width: number }
  | { kind: 'grid'; columns: number; tileWidth: number; tileHeight: number; padX: number; padY: number; inset: number; count: number }
  | LinesLayout

/**
 * v13.10 B: a grouped list or grid. `lines`: the item lines only, top to bottom (group headers are never selected and
 * folded groups have no lines), each with its band in the content and the items it holds ([start, start + count) of
 * the shown order). `grid`: the items of a line are tiles (`tileWidth` wide from `padX`, less `inset` on every side);
 * else a line is one row, touched across its whole width. `height`: everything the layout holds, padding included.
 */
export type LinesLayout = {
  kind: 'lines'
  grid: boolean
  lines: readonly { top: number; height: number; start: number; count: number }[]
  tileWidth: number
  padX: number
  inset: number
  count: number
  height: number
}

/** The height of everything the layout holds, in px (the rectangle never goes below it). */
export function contentHeight(l: RectLayout): number {
  if (l.kind === 'lines') return l.height
  if (l.kind === 'list') return l.count * l.rowHeight
  return l.padY * 2 + Math.ceil(l.count / Math.max(1, l.columns)) * l.tileHeight
}

/**
 * The indexes (ascending) of the items whose box the rectangle touches. A row of the list is touched by the rectangle
 * that crosses its horizontal band, wherever it is sideways (as in Explorer's details view).
 */
export function touchedIndexes(l: RectLayout, box: Box): number[] {
  const out: number[] = []
  if (l.count <= 0) return out
  if (l.kind === 'lines') return touchedInLines(l, box)
  if (l.kind === 'list') {
    if (l.rowHeight <= 0) return out
    const first = Math.max(0, Math.floor(box.top / l.rowHeight))
    // A rectangle that ends exactly on a row's top edge does not reach that row (unless it is flat).
    const edge = box.bottom > box.top && box.bottom % l.rowHeight === 0 ? box.bottom / l.rowHeight - 1 : Math.floor(box.bottom / l.rowHeight)
    const last = Math.min(l.count - 1, edge)
    for (let i = first; i <= last; i++) out.push(i)
    return out
  }
  const cols = Math.max(1, l.columns)
  const rows = Math.ceil(l.count / cols)
  const c0 = Math.max(0, Math.floor((box.left - l.padX) / l.tileWidth))
  const c1 = Math.min(cols - 1, Math.floor((box.right - l.padX) / l.tileWidth))
  const r0 = Math.max(0, Math.floor((box.top - l.padY) / l.tileHeight))
  const r1 = Math.min(rows - 1, Math.floor((box.bottom - l.padY) / l.tileHeight))
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const i = r * cols + c
      if (i >= l.count) continue
      // The tile itself, not the gap around it.
      const left = l.padX + c * l.tileWidth + l.inset
      const right = l.padX + (c + 1) * l.tileWidth - l.inset
      const top = l.padY + r * l.tileHeight + l.inset
      const bottom = l.padY + (r + 1) * l.tileHeight - l.inset
      if (box.right >= left && box.left <= right && box.bottom >= top && box.top <= bottom) out.push(i)
    }
  }
  return out
}

/** The first line whose band ends below `y` (a binary search; the lines are in order). */
function firstLineBelow(lines: LinesLayout['lines'], y: number): number {
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].top + lines[mid].height <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * The items of a grouped layout the rectangle touches. A row (list) is touched by a rectangle crossing its band, with
 * the list's rule at the edges (one ending exactly on a row's top edge does not reach it); a tile (grid) by one
 * touching the tile itself, not the gap around it.
 */
function touchedInLines(l: LinesLayout, box: Box): number[] {
  const out: number[] = []
  const flat = box.bottom <= box.top
  for (let i = firstLineBelow(l.lines, box.top); i < l.lines.length; i++) {
    const line = l.lines[i]
    if (line.top > box.bottom || (!flat && !l.grid && line.top === box.bottom)) break
    if (!l.grid) {
      for (let k = 0; k < line.count; k++) out.push(line.start + k)
      continue
    }
    const top = line.top + l.inset
    const bottom = line.top + line.height - l.inset
    if (box.bottom < top || box.top > bottom) continue
    for (let c = 0; c < line.count; c++) {
      const left = l.padX + c * l.tileWidth + l.inset
      const right = l.padX + (c + 1) * l.tileWidth - l.inset
      if (box.right >= left && box.left <= right) out.push(line.start + c)
    }
  }
  return out
}

/**
 * A short text that is equal for two rectangles exactly when they touch the same items, so that a selection is only set
 * again when it changes (the items touched form a block, so first, last and count tell it).
 */
export function touchedKey(indexes: readonly number[]): string {
  return indexes.length === 0 ? '' : `${indexes.length}:${indexes[0]}:${indexes[indexes.length - 1]}`
}

/** replace: the plain drag; toggle: Ctrl; add: Shift. Ctrl wins when both are held. */
export type RectMode = 'replace' | 'toggle' | 'add'

export function rectMode(m: { ctrl: boolean; shift: boolean }): RectMode {
  return m.ctrl ? 'toggle' : m.shift ? 'add' : 'replace'
}

/**
 * What is selected while the rectangle touches `touched` (paths): `base` is the selection when the drag began.
 * replace: just what is touched. toggle: the touched ones taken from `base` when they were in it, added when not.
 * add: `base` and the touched ones.
 */
export function applyRect(base: ReadonlySet<string>, touched: readonly string[], mode: RectMode): Set<string> {
  if (mode === 'replace') return new Set(touched)
  const out = new Set(base)
  for (const p of touched) {
    if (mode === 'add') out.add(p)
    else if (base.has(p)) out.delete(p)
    else out.add(p)
  }
  return out
}

/** How far from the top or bottom edge of the scrolling area (px) the pointer starts to scroll it, and the most per frame. */
export const EDGE_ZONE_PX = 48
export const EDGE_MAX_STEP = 28

/**
 * The scroll, in px for one frame, while the pointer is at `y` over an area from `top` to `bottom`: nothing in the
 * middle, up (negative) near the top edge and down (positive) near the bottom, faster the nearer to the edge, and
 * the most EDGE_MAX_STEP when the pointer is at or beyond it (it can leave the area while the button is held).
 */
export function edgeScrollSpeed(y: number, top: number, bottom: number): number {
  if (!Number.isFinite(y) || bottom <= top) return 0
  const zone = Math.min(EDGE_ZONE_PX, (bottom - top) / 2)
  if (y < top + zone) return -Math.max(1, Math.round((Math.min(zone, top + zone - y) / zone) * EDGE_MAX_STEP))
  if (y > bottom - zone) return Math.max(1, Math.round((Math.min(zone, y - (bottom - zone)) / zone) * EDGE_MAX_STEP))
  return 0
}

/**
 * Whether a press may start a rectangle: the left button, on the area itself (not an item, a button, a text box or the
 * scrollbar). `onScrollbar` is worked out by the caller from the scroller's client width.
 */
export function mayStartRect(p: { button: number; onItem: boolean; onControl: boolean; onScrollbar: boolean; hasItems: boolean }): boolean {
  return p.button === 0 && p.hasItems && !p.onItem && !p.onControl && !p.onScrollbar
}


/** What the layout of the items was like, as a short text: equal when the same items stand in the same places. */
export function layoutSignature(l: RectLayout): string {
  if (l.kind === 'lines') {
    const lastLine = l.lines[l.lines.length - 1]
    return `lines:${l.grid ? 'g' : 'l'}:${l.tileWidth}:${l.lines.length}:${l.count}:${l.height}:${lastLine === undefined ? 0 : lastLine.count}`
  }
  return l.kind === 'list'
    ? `list:${l.rowHeight}:${l.count}`
    : `grid:${l.columns}:${l.tileWidth}:${l.tileHeight}:${l.padX}:${l.padY}:${l.count}`
}

/**
 * Whether the drag can go on with the layout as it is now: the items must still be there, in the same kind of view (a
 * switch between the list and the tiles ends the drag, keeping what is selected). A different count, column number or
 * order is not a reason to end: the selection is worked out again from the present layout.
 */
export function layoutAllows(start: RectLayout, now: RectLayout | null): boolean {
  return now !== null && now.count > 0 && now.kind === start.kind
}

/**
 * The selection the rectangle gives NOW: the items it touches in the present layout, by their paths in the present
 * order, combined with the selection at the start (paths too). Worked out from the current items on every update, so
 * an item that came in above the rectangle, or went away, or a new column count, never moves the selection to other
 * items than the ones drawn under it.
 */
export function pickedNow(
  layout: RectLayout,
  order: readonly string[],
  box: Box,
  base: { picked: ReadonlySet<string>; anchor: string | null },
  mode: RectMode
): { picked: Set<string>; anchor: string | null } {
  const touched = touchedIndexes(layout, box)
    .map((i) => order[i])
    .filter((p): p is string => p !== undefined)
  // A plain drag starts a new selection: its anchor is the first item it touched.
  return { picked: applyRect(base.picked, touched, mode), anchor: mode === 'replace' ? (touched[0] ?? null) : base.anchor }
}

/** The selection at the start, back again (Esc): only the items still listed, as the list may have changed meanwhile. */
export function restoreBase(
  base: { picked: ReadonlySet<string>; anchor: string | null },
  order: readonly string[]
): { picked: Set<string>; anchor: string | null } {
  const listed = new Set(order)
  return { picked: new Set([...base.picked].filter((p) => listed.has(p))), anchor: base.anchor !== null && listed.has(base.anchor) ? base.anchor : null }
}

/**
 * What happens to the click that ends a drag. A drag that began and ended by letting go: it is swallowed at once ('now').
 * One cancelled with Esc while the button is still down: the click comes after the button is let go, wherever the
 * pointer is then, so it is swallowed after the release ('after-release'). A press that never became a drag: nothing,
 * it is an ordinary click.
 */
export function endOfDrag(p: { began: boolean; cancel: boolean; buttonDown: boolean }): 'none' | 'now' | 'after-release' {
  if (!p.began) return 'none'
  return p.cancel && p.buttonDown ? 'after-release' : 'now'
}
