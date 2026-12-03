// Multi-selection model for the vault list. Rows are vault paths; `order` is the rows on display.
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

export function pickedInOrder<T extends { path: string }>(sel: Selection, entries: readonly T[]): T[] {
  return entries.filter((e) => sel.picked.has(e.path))
}
