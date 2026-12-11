// Multi-selection model for the vault list. Rows are vault paths; `order` is the rows on display.
import { arrowTarget } from './browserView'

export type Selection = { readonly picked: ReadonlySet<string>; readonly anchor: string | null }

export const NO_SELECTION: Selection = { picked: new Set<string>(), anchor: null }

export function pickOnly(path: string): Selection {
  return { picked: new Set([path]), anchor: path }
}

/** Plain: only it (anchor). Ctrl: add or take away (anchor). Shift: the rows from the anchor to it, either way, replacing
 *  what was picked (Ctrl+Shift adds them); the anchor stays. Shift without a listed anchor acts as a plain click. */
export function clickSelect(
  sel: Selection,
  order: readonly string[],
  path: string,
  mods: { ctrl: boolean; shift: boolean }
): Selection {
  if (mods.shift) {
    const from = sel.anchor === null ? -1 : order.indexOf(sel.anchor)
    const to = order.indexOf(path)
    if (from >= 0 && to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      const picked = new Set<string>(mods.ctrl ? sel.picked : [])
      for (const p of range) picked.add(p)
      return { picked, anchor: sel.anchor }
    }
    if (!mods.ctrl) return pickOnly(path)
  }
  if (mods.ctrl) {
    const picked = new Set(sel.picked)
    if (!picked.delete(path)) picked.add(path)
    return { picked, anchor: path }
  }
  return pickOnly(path)
}

/** Right-click (spec 4): a selection that holds the row stays; otherwise only the row. */
export function contextSelect(sel: Selection, path: string): Selection {
  return sel.picked.has(path) ? sel : pickOnly(path)
}

/** Ctrl+A: every row; the anchor stays. */
export function selectAll(sel: Selection, order: readonly string[]): Selection {
  return { picked: new Set(order), anchor: sel.anchor }
}

/** Only rows still in `order` stay; an anchor no longer there goes. Returns `sel` itself when nothing changed. */
export function keepListed(sel: Selection, order: readonly string[]): Selection {
  const listed = new Set(order)
  const picked = [...sel.picked].filter((p) => listed.has(p))
  const anchor = sel.anchor !== null && listed.has(sel.anchor) ? sel.anchor : null
  if (picked.length === sel.picked.size && anchor === sel.anchor) return sel
  return { picked: new Set(picked), anchor }
}

/** The item the user last acted on (a click or an arrow move) and where it stood in the list, for the arrow keys. */
export type CurrentItem = { readonly path: string; readonly index: number }

/**
 * What an arrow / Home / End / page key does: the new selection, the new current item and the index moved to; null when
 * the key moves nothing. It starts from the current item (else the anchor, else nothing: the first item). When that item
 * has left `order` (deleted, moved) it starts from where it stood: Down / Right land on the item now at that index,
 * Up / Left on the one before it (when the place is past the end, both land on the new last item). Plain: that item alone. Shift: the range from the anchor, like a Shift+click on it.
 */
export function nextSelection(p: {
  key: string
  shiftKey: boolean
  sel: Selection
  current: CurrentItem | null
  order: readonly string[]
  columns: number
  pageItems: number
  /** v13.10 B: grouped lines; see arrowTarget. */
  vstep?: (index: number, lines: number) => number
}): { sel: Selection; current: CurrentItem; to: number } | null {
  const { key, order, columns } = p
  const count = order.length
  const startPath = p.current?.path ?? p.sel.anchor
  const listedAt = startPath === null ? -1 : order.indexOf(startPath)
  let to: number | null
  if (listedAt < 0 && p.current !== null && count > 0) {
    const at = Math.min(count - 1, Math.max(0, p.current.index))
    const sideways = key === 'ArrowLeft' || key === 'ArrowRight'
    if (sideways && columns <= 1) return null
    if (key === 'ArrowDown' || key === 'ArrowRight') to = at
    else if (key === 'ArrowUp' || key === 'ArrowLeft') to = p.current.index > count - 1 ? at : Math.max(0, at - 1)
    else to = arrowTarget({ key, index: at, count, columns, pageItems: p.pageItems, vstep: p.vstep })
  } else {
    to = arrowTarget({ key, index: listedAt >= 0 ? listedAt : null, count, columns, pageItems: p.pageItems, vstep: p.vstep })
  }
  if (to === null) return null
  const path = order[to]
  return { sel: clickSelect(p.sel, order, path, { ctrl: false, shift: p.shiftKey }), current: { path, index: to }, to }
}

export function pickedInOrder<T extends { path: string }>(sel: Selection, entries: readonly T[]): T[] {
  return entries.filter((e) => sel.picked.has(e.path))
}
