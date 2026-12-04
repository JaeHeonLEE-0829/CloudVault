import { describe, expect, it } from 'vitest'
import {
  NO_SELECTION,
  clickSelect,
  contextSelect,
  keepListed,
  pickOnly,
  pickedInOrder,
  nextSelection,
  selectAll
} from '../src/renderer/src/screens/selection'

const order = ['a', 'b', 'c', 'd', 'e']
const plain = { ctrl: false, shift: false }
const ctrl = { ctrl: true, shift: false }
const shift = { ctrl: false, shift: true }
const both = { ctrl: true, shift: true }
const set = (...p: string[]): Set<string> => new Set(p)

describe('selection', () => {
  it('a plain click picks only that row and makes it the anchor', () => {
    const s = clickSelect(pickOnly('a'), order, 'c', plain)
    expect(s.picked).toEqual(set('c'))
    expect(s.anchor).toBe('c')
    expect(NO_SELECTION.picked.size).toBe(0)
    expect(NO_SELECTION.anchor).toBeNull()
  })

  it('Ctrl+click adds and takes away and moves the anchor', () => {
    let s = clickSelect(pickOnly('a'), order, 'c', ctrl)
    expect(s.picked).toEqual(set('a', 'c'))
    expect(s.anchor).toBe('c')
    s = clickSelect(s, order, 'a', ctrl)
    expect(s.picked).toEqual(set('c'))
    expect(s.anchor).toBe('a')
  })

  it('Shift+click picks from the anchor to the row in either direction and keeps the anchor', () => {
    let s = clickSelect(NO_SELECTION, order, 'b', plain)
    s = clickSelect(s, order, 'd', shift)
    expect(s.picked).toEqual(set('b', 'c', 'd'))
    expect(s.anchor).toBe('b')
    s = clickSelect(s, order, 'a', shift)
    expect(s.picked).toEqual(set('a', 'b'))
    expect(s.anchor).toBe('b')
  })

  it('Ctrl+Shift+click adds the range to what is picked', () => {
    let s = clickSelect(NO_SELECTION, order, 'a', plain)
    s = clickSelect(s, order, 'c', ctrl)
    s = clickSelect(s, order, 'e', both)
    expect(s.picked).toEqual(set('a', 'c', 'd', 'e'))
    expect(s.anchor).toBe('c')
  })

  // B7: the branches of clickSelect no other test reaches.
  it('Ctrl+Shift+click without a listed anchor acts as Ctrl+click: the row is added and becomes the anchor', () => {
    const none = { picked: set('a', 'b'), anchor: null }
    const s = clickSelect(none, order, 'd', both)
    expect(s.picked).toEqual(set('a', 'b', 'd'))
    expect(s.anchor).toBe('d')
    // An anchor that is no longer listed is the same case; a picked row is taken away.
    const lost = { picked: set('a', 'd'), anchor: 'gone' }
    const t = clickSelect(lost, order, 'd', both)
    expect(t.picked).toEqual(set('a'))
    expect(t.anchor).toBe('d')
  })

  it('Shift+click on a row that is not listed picks only that row', () => {
    const s = clickSelect(pickOnly('b'), order, 'zz', shift)
    expect(s.picked).toEqual(set('zz'))
    expect(s.anchor).toBe('zz')
    // With Ctrl as well, it is added to what was picked.
    const t = clickSelect(pickOnly('b'), order, 'zz', both)
    expect(t.picked).toEqual(set('b', 'zz'))
    expect(t.anchor).toBe('zz')
  })

  it('Shift+click on the anchor row picks that row alone and keeps the anchor', () => {
    const wide = clickSelect(pickOnly('b'), order, 'd', shift)
    const s = clickSelect(wide, order, 'b', shift)
    expect(s.picked).toEqual(set('b'))
    expect(s.anchor).toBe('b')
    // Ctrl+Shift on the anchor row leaves what was picked as it is.
    const t = clickSelect(wide, order, 'b', both)
    expect(t.picked).toEqual(set('b', 'c', 'd'))
    expect(t.anchor).toBe('b')
  })

  it('never changes the selection or the list it was given', () => {
    const picked = set('a', 'c')
    const sel = { picked, anchor: 'a' }
    const rows = [...order]
    for (const mods of [plain, ctrl, shift, both]) {
      for (const row of ['a', 'c', 'e', 'zz']) {
        const next = clickSelect(sel, rows, row, mods)
        expect(next).not.toBe(sel)
        expect(next.picked).not.toBe(picked)
      }
    }
    selectAll(sel, rows)
    keepListed(sel, ['a'])
    contextSelect(sel, 'e')
    expect(picked).toEqual(set('a', 'c'))
    expect(sel).toEqual({ picked: set('a', 'c'), anchor: 'a' })
    expect(rows).toEqual(order)
    expect(NO_SELECTION).toEqual({ picked: set(), anchor: null })
  })

  it('contextSelect keeps a selection that holds the row, else picks only the row', () => {
    const s = clickSelect(pickOnly('a'), order, 'c', ctrl)
    expect(contextSelect(s, 'c')).toBe(s)
    const t = contextSelect(s, 'e')
    expect(t.picked).toEqual(set('e'))
    expect(t.anchor).toBe('e')
  })

  it('selectAll picks every row and keeps the anchor', () => {
    const s = selectAll(pickOnly('b'), order)
    expect(s.picked).toEqual(set(...order))
    expect(s.anchor).toBe('b')
  })

  it('keepListed drops rows that are gone and an anchor that is gone, and returns the same object when nothing changed', () => {
    const s = selectAll(pickOnly('b'), order)
    expect(keepListed(s, order)).toBe(s)
    const t = keepListed(s, ['a', 'c'])
    expect(t.picked).toEqual(set('a', 'c'))
    expect(t.anchor).toBeNull()
    const u = keepListed(pickOnly('b'), ['a', 'b'])
    expect(u.anchor).toBe('b')
  })

  it('after a refresh lost the anchor, Shift+click picks only the clicked row and anchors it', () => {
    const s = keepListed(pickOnly('b'), ['a', 'c', 'd', 'e'])
    const t = clickSelect(s, ['a', 'c', 'd', 'e'], 'd', shift)
    expect(t.picked).toEqual(set('d'))
    expect(t.anchor).toBe('d')
  })

  it('pickedInOrder follows the list, not the clicks', () => {
    let s = clickSelect(NO_SELECTION, order, 'd', plain)
    s = clickSelect(s, order, 'b', ctrl)
    const entries = order.map((path) => ({ path }))
    expect(pickedInOrder(s, entries).map((e) => e.path)).toEqual(['b', 'd'])
  })
})

describe('nextSelection (where the arrow keys start)', () => {
  const rows = Array.from({ length: 30 }, (_, i) => `r${i}`)
  const key = (k: string, extra: Partial<Parameters<typeof nextSelection>[0]> = {}) => ({
    key: k,
    shiftKey: false,
    sel: NO_SELECTION,
    current: null as { path: string; index: number } | null,
    order: rows,
    columns: 1,
    pageItems: 10,
    ...extra
  })
  const cur = (i: number) => ({ path: rows[i], index: i })

  it('a fresh folder starts at the first item, End at the last', () => {
    expect(nextSelection(key('ArrowDown'))?.current).toEqual(cur(0))
    expect(nextSelection(key('ArrowUp'))?.current).toEqual(cur(0))
    expect(nextSelection(key('End'))?.current).toEqual(cur(29))
  })

  it('after Shift+click 5 to 20, Down picks 21 alone and Shift+Down picks 5 to 21', () => {
    const range = clickSelect(pickOnly(rows[5]), rows, rows[20], shift)
    const down = nextSelection(key('ArrowDown', { sel: range, current: cur(20) }))!
    expect([...down.sel.picked]).toEqual([rows[21]])
    expect(down.sel.anchor).toBe(rows[21])
    expect(down.current).toEqual(cur(21))
    const wide = nextSelection(key('ArrowDown', { sel: range, current: cur(20), shiftKey: true }))!
    expect([...wide.sel.picked]).toEqual(rows.slice(5, 22))
    expect(wide.sel.anchor).toBe(rows[5])
    expect(wide.current).toEqual(cur(21))
  })

  it('goes on from the item an arrow moved to', () => {
    const a = nextSelection(key('ArrowDown'))!
    const b = nextSelection(key('ArrowDown', { sel: a.sel, current: a.current }))!
    expect(b.current).toEqual(cur(1))
    const c = nextSelection(key('ArrowDown', { sel: b.sel, current: b.current, shiftKey: true }))!
    expect([...c.sel.picked]).toEqual([rows[1], rows[2]])
  })

  it('after a delete, Down lands on the item now at that place and Up on the one before it', () => {
    const left = rows.filter((r) => r !== 'r7')
    const gone = { sel: pickOnly('r7'), current: cur(7), order: left }
    expect(nextSelection(key('ArrowDown', gone))?.current).toEqual({ path: 'r8', index: 7 })
    expect(nextSelection(key('ArrowUp', gone))?.current).toEqual({ path: 'r6', index: 6 })
    expect(nextSelection(key('ArrowDown', { ...gone, shiftKey: true }))?.sel.picked).toEqual(new Set(['r8']))
  })

  it('after deleting the last item, both Up and Down land on the new last', () => {
    const left = rows.slice(0, 29)
    const gone = { sel: NO_SELECTION, current: cur(29), order: left }
    expect(nextSelection(key('ArrowDown', gone))?.current).toEqual({ path: 'r28', index: 28 })
    expect(nextSelection(key('ArrowUp', gone))?.current).toEqual({ path: 'r28', index: 28 })
  })

  it('Ctrl+A keeps the current item, so Down goes from it', () => {
    const all = selectAll(pickOnly('r3'), rows)
    const down = nextSelection(key('ArrowDown', { sel: all, current: cur(10) }))!
    expect([...down.sel.picked]).toEqual([rows[11]])
  })

  it('with no current item it starts from the anchor when that is listed', () => {
    expect(nextSelection(key('ArrowDown', { sel: pickOnly('r4') }))?.current).toEqual(cur(5))
  })

  it('moves a row at a time in the grid, and ignores Left and Right in the list', () => {
    expect(nextSelection(key('ArrowDown', { current: cur(2), columns: 4 }))?.current).toEqual(cur(6))
    expect(nextSelection(key('ArrowRight', { current: cur(2), columns: 4 }))?.current).toEqual(cur(3))
    expect(nextSelection(key('ArrowRight', { current: cur(2) }))).toBeNull()
    expect(nextSelection(key('a', { current: cur(2) }))).toBeNull()
    expect(nextSelection(key('ArrowDown', { order: [] }))).toBeNull()
  })
})
