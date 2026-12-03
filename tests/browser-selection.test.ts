import { describe, expect, it } from 'vitest'
import {
  NO_SELECTION,
  clickSelect,
  contextSelect,
  keepListed,
  pickOnly,
  pickedInOrder,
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
