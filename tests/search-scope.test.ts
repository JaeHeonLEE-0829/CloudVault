// v13.10 A: searching inside a folder (the chip, as MEGA), the index's scope, the recent-search panel's keys; and the
// pieces of B that the list's consumers share (rows of differing heights, the rectangle over grouped lines, the arrow
// keys over grouped lines).
import { describe, expect, it } from 'vitest'
import {
  answerFor,
  foundLine,
  folderName,
  leaveSearch,
  recentKeyStep,
  scopeChip,
  searchUnder,
  searchWhole,
  typeInSearch
} from '../src/renderer/src/screens/searchView'
import { goBack, startHistory, visit, visitFavorites, type History } from '../src/renderer/src/screens/folderHistory'
import { NameIndex, scopeTest, type IndexEntry } from '../src/main/search/nameIndex'
import { offsetsOf, rowAt, visibleRange, visibleRangeOf } from '../src/renderer/src/listRange'
import { contentHeight, layoutSignature, pickedNow, touchedIndexes, type RectLayout } from '../src/renderer/src/screens/rectSelectView'
import { arrowTarget } from '../src/renderer/src/screens/browserView'
import { nextSelection, NO_SELECTION, pickOnly } from '../src/renderer/src/screens/selection'
import { groupLayout, rectLines, stepLines, type Group } from '../src/renderer/src/screens/groupView'
import type { DirEntry } from '../src/shared/types'

const folderAt = (path: string): History => visit(startHistory(''), { kind: 'folder', path })

describe('the search scope (A)', () => {
  it('keeps a search begun in a folder inside it; at the top, over the whole vault', () => {
    const h = typeInSearch(folderAt('사진/제주'), 'a')
    expect(h.here).toEqual({ kind: 'search', query: 'a', from: '사진/제주' })
    expect(searchUnder(h.here)).toBe('사진/제주')
    const top = typeInSearch(startHistory(''), 'a')
    expect(top.here).toEqual({ kind: 'search', query: 'a', from: '', whole: true })
    expect(searchUnder(top.here)).toBe('')
  })

  it('goes over the whole vault when the chip was taken off before typing', () => {
    const h = typeInSearch(folderAt('사진'), 'a', true)
    expect(h.here).toEqual({ kind: 'search', query: 'a', from: '사진', whole: true })
    expect(searchUnder(h.here)).toBe('')
  })

  it('keeps the scope while the query changes', () => {
    const a = typeInSearch(folderAt('사진'), 'a')
    const ab = typeInSearch(a, 'ab')
    expect(ab.here).toEqual({ kind: 'search', query: 'ab', from: '사진' })
    const whole = typeInSearch(searchWhole(a), 'abc')
    expect(whole.here).toEqual({ kind: 'search', query: 'abc', from: '사진', whole: true })
  })

  it('takes the chip off during a search in place (no new step back), and only once', () => {
    const a = typeInSearch(folderAt('사진'), 'a')
    const w = searchWhole(a)
    expect(w.here).toEqual({ kind: 'search', query: 'a', from: '사진', whole: true })
    expect(w.back).toEqual(a.back)
    expect(searchWhole(w)).toBe(w)
    expect(searchWhole(folderAt('사진'))).toEqual(folderAt('사진'))
    // Leaving the search goes back to the folder it began in.
    expect(leaveSearch(w).here).toEqual({ kind: 'folder', path: '사진' })
  })

  it('searches the whole vault from the favourites', () => {
    const fav = visitFavorites(folderAt('사진'), null)
    expect(searchUnder(typeInSearch(fav, 'a').here)).toBe('')
  })

  it('tells back steps apart by their scope', () => {
    const a = typeInSearch(folderAt('사진'), 'a')
    const there = visit(searchWhole(a), { kind: 'folder', path: 'x' })
    expect(goBack(there)?.here).toEqual({ kind: 'search', query: 'a', from: '사진', whole: true })
  })

  it('shows the chip of the folder on display, of the search’s scope, and none at the top, in the favourites or once taken off', () => {
    expect(scopeChip({ kind: 'folder', path: '사진/제주' }, null)).toBe('사진/제주')
    expect(scopeChip({ kind: 'folder', path: '' }, null)).toBeNull()
    expect(scopeChip({ kind: 'folder', path: '사진' }, '사진')).toBeNull()
    expect(scopeChip({ kind: 'folder', path: '사진' }, '음악')).toBe('사진')
    expect(scopeChip({ kind: 'search', query: 'a', from: '사진' }, null)).toBe('사진')
    expect(scopeChip({ kind: 'search', query: 'a', from: '사진', whole: true }, null)).toBeNull()
    expect(scopeChip({ kind: 'favorites', folderId: null, from: '사진' }, null)).toBeNull()
  })

  it('says where it searched', () => {
    expect(foundLine(3, '')).toBe('보관함 전체에서 찾은 것 3개')
    expect(foundLine(1234, '여행/사진')).toBe('‘사진’ 안에서 찾은 것 1,234개')
    expect(foundLine(2)).toBe('찾은 것 2개')
    expect(folderName('a/b/c')).toBe('c')
    expect(folderName('a')).toBe('a')
  })

  it('shows an answer only for the query and the scope it was asked with', () => {
    const result = { ready: true, total: 0, hits: [] }
    expect(answerFor({ query: 'a', result }, 'a')).toBe(result)
    expect(answerFor({ query: 'a', under: '사진', result }, 'a', '사진')).toBe(result)
    expect(answerFor({ query: 'a', under: '사진', result }, 'a')).toBeNull()
    expect(answerFor({ query: 'a', result }, 'a', '사진')).toBeNull()
  })
})

describe('the index’s scope (A, main)', () => {
  const f = (name: string): IndexEntry => ({ name, isDir: false, size: 1, modTime: '2026-01-01T00:00:00Z' })
  const d = (name: string): IndexEntry => ({ name, isDir: true, size: 0, modTime: '' })
  const ix = new NameIndex()
  ix.put('사진', d('사진'), 1)
  ix.put('사진/cat.jpg', f('cat.jpg'), 1)
  ix.put('사진/제주', d('제주'), 1)
  ix.put('사진/제주/cat 2.jpg', f('cat 2.jpg'), 1)
  ix.put('사진2/cat.png', f('cat.png'), 1)
  ix.put('cat folder', d('cat folder'), 1)
  ix.put('Photos/Cat.gif', f('Cat.gif'), 1)
  const never = (): boolean => false
  const paths = (under: string, q = 'cat'): string[] => ix.search(q, never, under).hits.map((h) => h.path).sort()

  it('finds inside the folder at any depth, not beside it nor the folder itself', () => {
    expect(paths('사진')).toEqual(['사진/cat.jpg', '사진/제주/cat 2.jpg'])
    expect(paths('사진/제주')).toEqual(['사진/제주/cat 2.jpg'])
    expect(paths('사진', '사진')).toEqual([])
    expect(paths('사진', '제주')).toEqual(['사진/제주'])
    expect(ix.search('cat', never, '사진').total).toBe(2)
  })

  it('takes the whole vault for an empty scope', () => {
    expect(paths('')).toHaveLength(5)
  })

  it('compares the scope as the vault does names: case and NFC ignored', () => {
    expect(paths('photos')).toEqual(['Photos/Cat.gif'])
    expect(paths('사진'.normalize('NFD'))).toEqual(['사진/cat.jpg', '사진/제주/cat 2.jpg'])
    expect(scopeTest('a/b')('a/bc')).toBe(false)
    expect(scopeTest('a/b')('A/B/c')).toBe(true)
    expect(scopeTest('')('anything')).toBe(true)
  })
})

describe('the recent-search panel’s keys (C)', () => {
  it('moves, runs, removes and shuts', () => {
    expect(recentKeyStep('ArrowDown', -1, 3)).toEqual({ hi: 0, action: 'move' })
    expect(recentKeyStep('ArrowDown', 2, 3)).toEqual({ hi: 2, action: 'move' })
    expect(recentKeyStep('ArrowUp', 0, 3)).toEqual({ hi: -1, action: 'move' })
    expect(recentKeyStep('Enter', 1, 3)).toEqual({ hi: -1, action: 'run' })
    expect(recentKeyStep('Enter', -1, 3)).toBeNull()
    expect(recentKeyStep('Delete', 2, 3)).toEqual({ hi: 1, action: 'remove' })
    expect(recentKeyStep('Delete', 0, 1)).toEqual({ hi: -1, action: 'remove' })
    expect(recentKeyStep('Delete', -1, 3)).toBeNull()
    expect(recentKeyStep('Escape', 1, 3)).toEqual({ hi: -1, action: 'close' })
    expect(recentKeyStep('a', 1, 3)).toBeNull()
    expect(recentKeyStep('ArrowDown', -1, 0)).toBeNull()
  })
})

describe('rows of differing heights (B)', () => {
  it('finds the rows in view as the fixed rows do', () => {
    const fixed = offsetsOf([34, 34, 34, 34, 34])
    for (const [top, h] of [
      [0, 50],
      [33, 1],
      [34, 34],
      [100, 200],
      [170, 10]
    ]) {
      expect(visibleRangeOf(fixed, top, h)).toEqual(visibleRange(top, h, 34, 5))
    }
  })

  it('works with headers between the rows', () => {
    const o = offsetsOf([36, 100, 100, 36, 100])
    expect(o).toEqual([0, 36, 136, 236, 272, 372])
    expect(rowAt(o, 0)).toBe(0)
    expect(rowAt(o, 36)).toBe(1)
    expect(rowAt(o, 371)).toBe(4)
    expect(rowAt(o, 500)).toBe(5)
    expect(visibleRangeOf(o, 40, 200)).toEqual([1, 4])
    expect(visibleRangeOf(offsetsOf([]), 0, 100)).toEqual([0, 0])
  })
})

const entry = (n: string): DirEntry => ({ name: n, path: n, isDir: false, size: 1, modTime: '' })
const groups: Group<DirEntry>[] = [
  { id: 'g1', label: 'A', items: ['a1', 'a2', 'a3', 'a4', 'a5'].map(entry) },
  { id: 'g2', label: 'B', items: ['b1'].map(entry) },
  { id: 'g3', label: 'C', items: ['c1', 'c2', 'c3'].map(entry) }
]

describe('the rectangle over grouped lines (B)', () => {
  it('selects the rows a rectangle crosses in a grouped list, never a header', () => {
    // List: header 34, rows 34. Lines: [A] 0, a1 34 … a5 170, [B] 204, b1 238, [C] 272, c1 306, c2 340, c3 374.
    const gl = groupLayout(groups, new Set(), { columns: 1, headPx: 34, linePx: 34 })
    const l: RectLayout = { kind: 'lines', grid: false, lines: rectLines(gl, 0), tileWidth: 0, padX: 0, inset: 0, count: gl.count, height: gl.height }
    expect(contentHeight(l)).toBe(408)
    // Only over the header of B: nothing.
    expect(touchedIndexes(l, { left: 0, top: 210, right: 50, bottom: 230 })).toEqual([])
    // From a5 to b1 across B's header.
    expect(touchedIndexes(l, { left: 0, top: 180, right: 50, bottom: 250 })).toEqual([4, 5])
    // Ending exactly on a row's top edge does not reach it.
    expect(touchedIndexes(l, { left: 0, top: 40, right: 50, bottom: 68 })).toEqual([0])
    expect(touchedIndexes(l, { left: 0, top: 40, right: 50, bottom: 69 })).toEqual([0, 1])
  })

  it('selects the tiles a rectangle touches in a grouped grid, the gaps and headers not', () => {
    // Grid: 3 columns of 100 × 120 from padX 6, inset 2; header 36; padY 6.
    const gl = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 120 })
    const l: RectLayout = {
      kind: 'lines',
      grid: true,
      lines: rectLines(gl, 6),
      tileWidth: 100,
      padX: 6,
      inset: 2,
      count: gl.count,
      height: gl.height + 12
    }
    // Lines: a1-a3 top 42, a4-a5 top 162, [B] 282, b1 top 318, [C] 438, c1-c3 top 474.
    // Column 2 of the first line through the second: a3 (a5's line has no column 2).
    expect(touchedIndexes(l, { left: 220, top: 50, right: 250, bottom: 200 })).toEqual([2])
    // Columns 0-1 from a1 to b1.
    expect(touchedIndexes(l, { left: 10, top: 50, right: 120, bottom: 330 })).toEqual([0, 1, 3, 4, 5])
    // Only the header of C.
    expect(touchedIndexes(l, { left: 10, top: 445, right: 300, bottom: 470 })).toEqual([])
    const order = groups.flatMap((g) => g.items.map((e) => e.path))
    expect([...pickedNow(l, order, { left: 10, top: 330, right: 300, bottom: 480 }, { picked: new Set(), anchor: null }, 'replace').picked]).toEqual([
      'b1',
      'c1',
      'c2',
      'c3'
    ])
    expect(layoutSignature(l)).toMatch(/^lines:g:/)
  })

  it('leaves folded groups out', () => {
    const gl = groupLayout(groups, new Set(['g1']), { columns: 1, headPx: 34, linePx: 34 })
    const l: RectLayout = { kind: 'lines', grid: false, lines: rectLines(gl, 0), tileWidth: 0, padX: 0, inset: 0, count: gl.count, height: gl.height }
    // [A] 0, [B] 34, b1 68, [C] 102, c1 136 …
    expect(touchedIndexes(l, { left: 0, top: 0, right: 10, bottom: 140 })).toEqual([0, 1])
  })
})

describe('the arrow keys over grouped lines (B)', () => {
  const gl = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 120 })
  const vstep = (i: number, n: number): number => stepLines(gl, i, n)

  it('goes by lines with vstep; left, right, home and end as before', () => {
    expect(arrowTarget({ key: 'ArrowDown', index: 2, count: 9, columns: 3, pageItems: 9, vstep })).toBe(4)
    expect(arrowTarget({ key: 'ArrowUp', index: 6, count: 9, columns: 3, pageItems: 9, vstep })).toBe(5)
    expect(arrowTarget({ key: 'PageDown', index: 0, count: 9, columns: 3, pageItems: 6, vstep })).toBe(5)
    expect(arrowTarget({ key: 'ArrowRight', index: 4, count: 9, columns: 3, pageItems: 9, vstep })).toBe(5)
    expect(arrowTarget({ key: 'End', index: 0, count: 9, columns: 3, pageItems: 9, vstep })).toBe(8)
    expect(arrowTarget({ key: 'ArrowDown', index: null, count: 9, columns: 3, pageItems: 9, vstep })).toBe(0)
  })

  it('extends a Shift range in the order shown', () => {
    const order = groups.flatMap((g) => g.items.map((e) => e.path))
    const r = nextSelection({ key: 'ArrowDown', shiftKey: true, sel: pickOnly('a5'), current: { path: 'a5', index: 4 }, order, columns: 3, pageItems: 9, vstep })
    expect(r?.to).toBe(5)
    expect([...(r?.sel.picked ?? [])]).toEqual(['a5', 'b1'])
    expect(nextSelection({ key: 'ArrowDown', shiftKey: false, sel: NO_SELECTION, current: null, order, columns: 3, pageItems: 9, vstep })?.to).toBe(0)
  })
})
