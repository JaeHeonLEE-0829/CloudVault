import { describe, expect, it } from 'vitest'
import type { Favorites } from '../src/shared/favorites'
import {
  favCrumbs,
  favFolderId,
  favFolderPath,
  favParent,
  favPaths,
  favPicked,
  favRows,
  favTargets,
  removeQuestion,
  starButton,
  starState,
  targetFolder
} from '../src/renderer/src/screens/favoritesView'
import { isVaultPath } from '../src/main/transfer/paths'

const sample = (): Favorites => ({
  version: 1,
  folders: [
    { id: 't', name: '여행', parentId: null },
    { id: 'y', name: '2024', parentId: 't' },
    { id: 'w', name: '일', parentId: null }
  ],
  items: [
    { path: '사진/a.jpg', isDir: false, folderId: 't', at: 1 },
    { path: '사진/제주', isDir: true, folderId: 't', at: 2 },
    { path: '보고서.pdf', isDir: false, folderId: null, at: 3 },
    { path: '사진/제주/b.jpg', isDir: false, folderId: 'y', at: 4 }
  ]
})

describe('the lines of the favourites view', () => {
  it('lists the folders of a place, then its registered items with where they are', () => {
    const info = { known: true, items: { '사진/a.jpg': { size: 7, modTime: '2026-01-01T00:00:00Z' }, '사진/제주': { size: 0, modTime: '' } } }
    const rows = favRows(sample(), 't', info)
    expect(rows.map((r) => [r.name, r.fav, r.isDir, r.folder])).toEqual([
      ['2024', 'folder', true, ''],
      ['a.jpg', 'item', false, '사진'],
      ['제주', 'item', true, '사진']
    ])
    expect(rows[1]).toMatchObject({ path: '사진/a.jpg', size: 7, modTime: '2026-01-01T00:00:00Z', missing: false, known: true })
  })

  it('a folder of the favourites has a path no vault item can have', () => {
    const row = favRows(sample(), null, null)[0]
    expect(favFolderId(row.path)).toBe('t')
    expect(favFolderId(favFolderPath('abc'))).toBe('abc')
    expect(favFolderId('사진/a.jpg')).toBeNull()
    expect(isVaultPath(row.path)).toBe(false)
  })

  it('calls an item missing only when the index is there and does not hold it', () => {
    const f = sample()
    expect(favRows(f, null, { known: true, items: { '보고서.pdf': null } })[2]).toMatchObject({ missing: true, known: false })
    expect(favRows(f, null, { known: false, items: {} })[2]).toMatchObject({ missing: false, known: false })
    expect(favRows(f, null, null)[2]).toMatchObject({ missing: false, known: false })
  })

  it('names the paths to ask the index about', () => {
    expect(favPaths(sample(), 't')).toEqual(['사진/a.jpg', '사진/제주'])
  })
})

describe('where the view is', () => {
  it('gives the way from the top', () => {
    expect(favCrumbs(sample(), null)).toEqual([{ id: null, name: '즐겨찾기' }])
    expect(favCrumbs(sample(), 'y')).toEqual([
      { id: null, name: '즐겨찾기' },
      { id: 't', name: '여행' },
      { id: 'y', name: '2024' }
    ])
    expect(favCrumbs(sample(), 'gone')).toBeNull()
  })

  it('gives the folder above', () => {
    expect(favParent(sample(), 'y')).toBe('t')
    expect(favParent(sample(), 't')).toBeNull()
    expect(favParent(sample(), null)).toBeUndefined()
    expect(favParent(sample(), 'gone')).toBeUndefined()
  })
})

describe('what is picked', () => {
  it('splits picked lines into folders, registrations and usable vault items', () => {
    const rows = favRows(sample(), 't', { known: true, items: { '사진/a.jpg': null, '사진/제주': { size: 0, modTime: '' } } })
    expect(favPicked(rows)).toEqual({
      folderIds: ['y'],
      paths: ['사진/a.jpg', '사진/제주'],
      items: [{ path: '사진/제주', isDir: true }],
      missing: 1
    })
  })

  it('says how many of the picked vault items are registered', () => {
    const reg = new Set(['a', 'b'])
    expect(starState(['a', 'b'], reg)).toBe('all')
    expect(starState(['a', 'c'], reg)).toBe('some')
    expect(starState(['c'], reg)).toBe('none')
    expect(starButton(['a', 'b'], reg)).toMatchObject({ remove: true, label: '즐겨찾기에서 빼기' })
    expect(starButton(['a', 'c'], reg)).toMatchObject({ remove: false, label: '즐겨찾기에 추가' })
    expect(starButton([], reg).remove).toBe(false)
    // Both say that the vault is left alone.
    expect(starButton(['a'], reg).title).toContain('보관함의 파일은 그대로')
    expect(starButton(['c'], reg).title).toContain('이 PC에만')
  })
})

describe('where a registration can go', () => {
  it('lists the top and every folder, with the way to each', () => {
    expect(favTargets(sample())).toEqual([
      { id: 'top', label: '맨 위' },
      { id: 't', label: '여행' },
      { id: 'y', label: '여행 › 2024' },
      { id: 'w', label: '일' }
    ])
    expect(targetFolder('top')).toBeNull()
    expect(targetFolder('y')).toBe('y')
  })

  it('leaves out a moved folder and what is in it', () => {
    expect(favTargets(sample(), ['t']).map((t) => t.id)).toEqual(['top', 'w'])
  })
})

describe('deleting folders of the favourites', () => {
  it('asks nothing for empty folders', () => {
    expect(removeQuestion(sample(), ['w'])).toBeNull()
  })

  it('says what goes with them and that the vault stays as it is', () => {
    const q = removeQuestion(sample(), ['t'])
    expect(q?.lines[0]).toBe('고른 즐겨찾기 폴더 1개와 그 안의 폴더 1개와 항목 3개가 즐겨찾기에서 빠집니다.')
    expect(q?.lines[1]).toContain('지워지지 않고')
    expect(removeQuestion(sample(), ['y'])?.lines[0]).toBe('고른 즐겨찾기 폴더 1개와 그 안의 항목 1개가 즐겨찾기에서 빠집니다.')
  })
})

describe('dragging inside the favourites', async () => {
  const { favDropHint } = await import('../src/renderer/src/screens/favoritesView')
  it('names the folder of the favourites a drop would go into', () => {
    expect(favDropHint(sample(), favFolderPath('t'))).toBe('→ ‘여행’ 즐겨찾기 폴더로 옮기기')
    expect(favDropHint(sample(), favFolderPath(''))).toBe('→ ‘즐겨찾기’ 즐겨찾기 폴더로 옮기기')
    expect(favDropHint(sample(), null)).toBeNull()
    expect(favDropHint(sample(), '사진')).toBeNull()
  })
})
