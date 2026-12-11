import { describe, expect, it } from 'vitest'
import { goBack, leaveGone, placePath, startHistory, upTarget, visit, visitFavorites } from '../src/renderer/src/screens/folderHistory'
import { leaveSearch, typeInSearch } from '../src/renderer/src/screens/searchView'

describe('the favourites as a place of the vault screen', () => {
  it('shows over the folder on display, and [뒤로] returns to that folder', () => {
    const h = visitFavorites(startHistory('사진'), null)
    expect(h.here).toEqual({ kind: 'favorites', folderId: null, from: '사진' })
    expect(placePath(h.here)).toBe('사진')
    expect(goBack(h)?.here).toEqual({ kind: 'folder', path: '사진' })
  })

  it('a folder of the favourites is a place of its own; the same one twice is one step', () => {
    const top = visitFavorites(startHistory(''), null)
    const inside = visitFavorites(top, 'f1')
    expect(inside.back).toHaveLength(2)
    expect(visitFavorites(inside, 'f1')).toBe(inside)
    expect(goBack(inside)?.here).toEqual({ kind: 'favorites', folderId: null, from: '' })
  })

  it('a registered vault folder opened from the favourites is a folder place, and [뒤로] returns to the favourites', () => {
    const fav = visitFavorites(startHistory(''), 'f1')
    const real = visit(fav, { kind: 'folder', path: '여행/제주' })
    expect(goBack(real)?.here).toEqual({ kind: 'favorites', folderId: 'f1', from: '' })
  })

  it('has no vault folder above it', () => {
    expect(upTarget({ kind: 'favorites', folderId: 'f1', from: '사진' })).toBeNull()
  })

  it('a search typed in the favourites is a new place over the folder behind them, over the whole vault (v13.10 A)', () => {
    const fav = visitFavorites(startHistory('사진'), null)
    const s = typeInSearch(fav, 'a')
    expect(s.here).toEqual({ kind: 'search', query: 'a', from: '사진', whole: true })
    expect(goBack(s)?.here).toEqual(fav.here)
    expect(leaveSearch(fav)).toBe(fav)
  })

  it('stays on display when the folder behind it is gone', () => {
    const fav = visitFavorites(visit(startHistory(''), { kind: 'folder', path: '사진/제주' }), 'f1')
    const next = leaveGone(fav, '사진/제주')
    expect(next.here).toEqual({ kind: 'favorites', folderId: 'f1', from: '사진' })
    expect(next.back).toEqual([{ kind: 'folder', path: '' }])
  })

  it('a gone folder on display gives way to the one above it', () => {
    const h = visit(visit(startHistory(''), { kind: 'folder', path: '사진' }), { kind: 'folder', path: '사진/제주' })
    const next = leaveGone(h, '사진/제주')
    expect(next.here).toEqual({ kind: 'folder', path: '사진' })
    expect(next.back).toEqual([{ kind: 'folder', path: '' }])
    expect(leaveGone(h, '다른곳')).toBe(h)
  })
})
