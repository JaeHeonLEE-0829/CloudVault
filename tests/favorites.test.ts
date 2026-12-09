// Favourites (v13 A6): the pure rules of favorites.json — every change, the reading of a stored file, and how the
// app's own move or rename keeps registered paths in step.
import { describe, expect, it } from 'vitest'
import {
  EMPTY_FAVORITES,
  FAV_MAX_DEPTH,
  FAV_MAX_FOLDERS,
  FAV_MAX_ITEMS,
  FAV_NAME_MAX,
  FAV_TEXT,
  addItems,
  applyVaultMove,
  childFolders,
  depthOf,
  folderOptions,
  folderTrail,
  itemsIn,
  moveEntries,
  newFolder,
  parseFavorites,
  registeredPaths,
  removeFolders,
  removeItems,
  renameFolder,
  type Favorites
} from '../src/shared/favorites'

const file = (path: string) => ({ path, isDir: false })
const dir = (path: string) => ({ path, isDir: true })

/** 여행 (t) > 2024 (y); 일 (w). */
function sample(): Favorites {
  let f = newFolder(EMPTY_FAVORITES, null, '여행', 't')
  f = newFolder(f, 't', '2024', 'y')
  f = newFolder(f, null, '일', 'w')
  f = addItems(f, [file('사진/a.jpg'), dir('사진/제주')], 't', 100)
  f = addItems(f, [file('문서/보고서.pdf')], null, 200)
  f = addItems(f, [file('사진/제주/b.jpg')], 'y', 300)
  return f
}

describe('adding and removing registrations', () => {
  it('registers items at the top or in a favourite folder, with the time', () => {
    const f = addItems(EMPTY_FAVORITES, [file('a.txt'), dir('사진')], null, 5)
    expect(f).toEqual({
      version: 1,
      folders: [],
      items: [
        { path: 'a.txt', isDir: false, folderId: null, at: 5 },
        { path: '사진', isDir: true, folderId: null, at: 5 }
      ]
    })
    // The input is never changed.
    expect(EMPTY_FAVORITES).toEqual({ version: 1, folders: [], items: [] })
  })

  it('an item is registered once: adding it again moves it to the folder asked for and keeps its time', () => {
    const f = sample()
    const g = addItems(f, [file('사진/a.jpg')], 'w', 999)
    expect(g.items.filter((i) => i.path === '사진/a.jpg')).toEqual([{ path: '사진/a.jpg', isDir: false, folderId: 'w', at: 100 }])
    expect(g.items).toHaveLength(f.items.length)
    // Already there: nothing changes, and the same object comes back.
    expect(addItems(g, [file('사진/a.jpg')], 'w', 1000)).toBe(g)
  })

  it('refuses a folder that is not there, an empty path, and more than the most', () => {
    expect(() => addItems(EMPTY_FAVORITES, [file('a')], 'nope', 1)).toThrow(FAV_TEXT.noFolder)
    expect(() => addItems(EMPTY_FAVORITES, [file('')], null, 1)).toThrow(FAV_TEXT.badItem)
    const many = Array.from({ length: FAV_MAX_ITEMS }, (_, i) => file(`f${i}`))
    const full = addItems(EMPTY_FAVORITES, many, null, 1)
    expect(full.items).toHaveLength(FAV_MAX_ITEMS)
    expect(() => addItems(full, [file('one-more')], null, 2)).toThrow(FAV_TEXT.tooMany)
    // Moving one that is already there is no more than before.
    expect(addItems(newFolder(full, null, 'x', 'x'), [file('f0')], 'x', 2).items).toHaveLength(FAV_MAX_ITEMS)
  })

  it('removes registrations by path; the folders stay', () => {
    const f = removeItems(sample(), ['사진/a.jpg', 'not/there'])
    expect(registeredPaths(f)).toEqual(new Set(['사진/제주', '문서/보고서.pdf', '사진/제주/b.jpg']))
    expect(f.folders).toHaveLength(3)
    const same = sample()
    expect(removeItems(same, ['not/there'])).toBe(same)
  })
})

describe('favourite folders', () => {
  it('makes folders that may nest; the name is trimmed', () => {
    const f = newFolder(newFolder(EMPTY_FAVORITES, null, '  여행  ', 't'), 't', '2024', 'y')
    expect(f.folders).toEqual([
      { id: 't', name: '여행', parentId: null },
      { id: 'y', name: '2024', parentId: 't' }
    ])
    expect(childFolders(f, null).map((x) => x.id)).toEqual(['t'])
    expect(childFolders(f, 't').map((x) => x.id)).toEqual(['y'])
    expect(depthOf(f, null)).toBe(0)
    expect(depthOf(f, 't')).toBe(1)
    expect(depthOf(f, 'y')).toBe(2)
  })

  it('refuses a bad name, the same name beside it, and a parent that is not there', () => {
    const f = sample()
    expect(() => newFolder(f, null, '   ', 'n')).toThrow(FAV_TEXT.nameEmpty)
    expect(() => newFolder(f, null, 'x'.repeat(FAV_NAME_MAX + 1), 'n')).toThrow(FAV_TEXT.nameLong)
    expect(newFolder(f, null, 'x'.repeat(FAV_NAME_MAX), 'n').folders).toHaveLength(4)
    expect(() => newFolder(f, null, 'a\u0001b', 'n')).toThrow(FAV_TEXT.nameBad)
    expect(() => newFolder(f, null, '여행', 'n')).toThrow(FAV_TEXT.sameName)
    // Letter case does not tell two names apart; the same name in another folder is fine.
    const g = newFolder(f, null, 'Work', 'k')
    expect(() => newFolder(g, null, 'work', 'n')).toThrow(FAV_TEXT.sameName)
    expect(newFolder(g, 't', 'work', 'n').folders).toHaveLength(5)
    expect(() => newFolder(f, 'nope', 'x', 'n')).toThrow(FAV_TEXT.noFolder)
    expect(() => newFolder(f, null, 'x', 't')).toThrow(FAV_TEXT.noFolder)
  })

  it(`nests ${FAV_MAX_DEPTH} deep and no deeper`, () => {
    let f = EMPTY_FAVORITES
    let parent: string | null = null
    for (let d = 1; d <= FAV_MAX_DEPTH; d++) {
      f = newFolder(f, parent, `d${d}`, `id${d}`)
      parent = `id${d}`
    }
    expect(depthOf(f, parent)).toBe(FAV_MAX_DEPTH)
    expect(() => newFolder(f, parent, 'deeper', 'x')).toThrow(FAV_TEXT.tooDeep)
    // An item may still be registered in the deepest folder.
    expect(addItems(f, [file('a')], parent, 1).items[0].folderId).toBe(parent)
  })

  it('stops at the most folders', () => {
    let f = EMPTY_FAVORITES
    for (let i = 0; i < FAV_MAX_FOLDERS; i++) f = newFolder(f, null, `f${i}`, `id${i}`)
    expect(() => newFolder(f, null, 'one more', 'x')).toThrow(FAV_TEXT.tooManyFolders)
  })

  it('renames a folder under the same rules; its own name in another case is a rename', () => {
    const f = sample()
    expect(renameFolder(f, 't', ' 여행기 ').folders.find((x) => x.id === 't')).toEqual({ id: 't', name: '여행기', parentId: null })
    expect(() => renameFolder(f, 't', '일')).toThrow(FAV_TEXT.sameName)
    expect(() => renameFolder(f, 't', '')).toThrow(FAV_TEXT.nameEmpty)
    expect(() => renameFolder(f, 'nope', 'x')).toThrow(FAV_TEXT.noFolder)
    const g = newFolder(f, null, 'work', 'k')
    expect(renameFolder(g, 'k', 'Work').folders.find((x) => x.id === 'k')?.name).toBe('Work')
    // The same name again changes nothing.
    expect(renameFolder(f, 't', '여행')).toBe(f)
  })

  it('deleting a folder takes its folders and its registrations; the real items are no business of this file', () => {
    const f = removeFolders(sample(), ['t'])
    expect(f.folders).toEqual([{ id: 'w', name: '일', parentId: null }])
    // What was registered in 여행 and in 여행 > 2024 is gone; the one at the top stays.
    expect(f.items).toEqual([{ path: '문서/보고서.pdf', isDir: false, folderId: null, at: 200 }])
    const same = sample()
    expect(removeFolders(same, ['nope'])).toBe(same)
    expect(removeFolders(sample(), ['y', 'w']).folders.map((x) => x.id)).toEqual(['t'])
  })
})

describe('moving registrations and folders', () => {
  it('moves registrations into a folder, or to the top', () => {
    const f = moveEntries(sample(), { paths: ['사진/a.jpg', '문서/보고서.pdf'], folderIds: [], to: 'w' })
    expect(itemsIn(f, 'w').map((i) => i.path)).toEqual(['사진/a.jpg', '문서/보고서.pdf'])
    expect(itemsIn(f, 't').map((i) => i.path)).toEqual(['사진/제주'])
    const g = moveEntries(f, { paths: ['사진/a.jpg'], folderIds: [], to: null })
    expect(itemsIn(g, null).map((i) => i.path)).toEqual(['사진/a.jpg'])
    // A path that is not registered is passed over.
    expect(moveEntries(g, { paths: ['not/there'], folderIds: [], to: 'w' })).toBe(g)
  })

  it('moves a folder with everything in it', () => {
    const f = moveEntries(sample(), { paths: [], folderIds: ['t'], to: 'w' })
    expect(f.folders.find((x) => x.id === 't')?.parentId).toBe('w')
    expect(depthOf(f, 'y')).toBe(3)
    expect(itemsIn(f, 'y').map((i) => i.path)).toEqual(['사진/제주/b.jpg'])
  })

  it('refuses a folder into itself or below itself, a same name there, and a place that is not there', () => {
    const f = sample()
    expect(() => moveEntries(f, { paths: [], folderIds: ['t'], to: 't' })).toThrow(FAV_TEXT.intoItself)
    expect(() => moveEntries(f, { paths: [], folderIds: ['t'], to: 'y' })).toThrow(FAV_TEXT.intoItself)
    expect(() => moveEntries(f, { paths: [], folderIds: ['t'], to: 'nope' })).toThrow(FAV_TEXT.noFolder)
    const g = newFolder(f, 't', '일', 'w2')
    expect(() => moveEntries(g, { paths: [], folderIds: ['w'], to: 't' })).toThrow(FAV_TEXT.sameName)
    // Where it already is: nothing changes.
    expect(moveEntries(f, { paths: ['문서/보고서.pdf'], folderIds: ['t', 'w'], to: null })).toBe(f)
  })

  it('refuses a move that would nest too deep, counting what the folder holds', () => {
    let f = EMPTY_FAVORITES
    let parent: string | null = null
    for (let d = 1; d <= FAV_MAX_DEPTH - 1; d++) {
      f = newFolder(f, parent, `d${d}`, `id${d}`)
      parent = `id${d}`
    }
    f = newFolder(newFolder(f, null, 'a', 'a'), 'a', 'b', 'b')
    // 'a' holds one level below it: under the folder at depth 7 its child would be at depth 9.
    expect(() => moveEntries(f, { paths: [], folderIds: ['a'], to: parent })).toThrow(FAV_TEXT.tooDeep)
    expect(moveEntries(f, { paths: [], folderIds: ['b'], to: parent }).folders.find((x) => x.id === 'b')?.parentId).toBe(parent)
  })
})

describe('what the screen asks', () => {
  it('lists the registrations of a folder in the order they were added, and all registered paths', () => {
    const f = sample()
    expect(itemsIn(f, 't').map((i) => i.path)).toEqual(['사진/a.jpg', '사진/제주'])
    expect(itemsIn(f, null).map((i) => i.path)).toEqual(['문서/보고서.pdf'])
    expect(itemsIn(f, 'w')).toEqual([])
    expect(registeredPaths(f)).toEqual(new Set(['사진/a.jpg', '사진/제주', '문서/보고서.pdf', '사진/제주/b.jpg']))
  })

  it('gives the folders from the top down to one (the path row), and nothing for one that is gone', () => {
    const f = sample()
    expect(folderTrail(f, 'y')!.map((x) => x.name)).toEqual(['여행', '2024'])
    expect(folderTrail(f, 't')!.map((x) => x.name)).toEqual(['여행'])
    expect(folderTrail(f, null)).toEqual([])
    expect(folderTrail(f, 'nope')).toBeNull()
  })

  it('lists every folder for the menu: a parent before its folders, names in order, with the way to each', () => {
    const f = newFolder(sample(), null, '가족', 'g')
    expect(folderOptions(f)).toEqual([
      { id: 'g', label: '가족', depth: 1 },
      { id: 't', label: '여행', depth: 1 },
      { id: 'y', label: '여행 › 2024', depth: 2 },
      { id: 'w', label: '일', depth: 1 }
    ])
    expect(folderOptions(EMPTY_FAVORITES)).toEqual([])
  })
})

describe("the app's own move or rename keeps registered paths in step", () => {
  it('a renamed or moved item keeps its registration under the new path', () => {
    const f = applyVaultMove(sample(), '사진/a.jpg', '사진/첫날.jpg')
    expect(itemsIn(f, 't').map((i) => i.path)).toEqual(['사진/첫날.jpg', '사진/제주'])
  })

  it('a moved folder takes its own registration and everything registered under it', () => {
    const f = applyVaultMove(sample(), '사진', '앨범/사진')
    expect(registeredPaths(f)).toEqual(new Set(['앨범/사진/a.jpg', '앨범/사진/제주', '문서/보고서.pdf', '앨범/사진/제주/b.jpg']))
    const g = applyVaultMove(sample(), '사진/제주', '제주도')
    expect(registeredPaths(g)).toEqual(new Set(['사진/a.jpg', '제주도', '문서/보고서.pdf', '제주도/b.jpg']))
    // A name that only starts the same is another item.
    expect(applyVaultMove(sample(), '사진/제', '사진/x')).toEqual(sample())
  })

  it('nothing registered there: the same object comes back', () => {
    const f = sample()
    expect(applyVaultMove(f, '음악', '소리')).toBe(f)
    expect(applyVaultMove(f, '사진/a.jpg', '사진/a.jpg')).toBe(f)
  })

  it('a path that lands on a registered one leaves one registration: the moved one', () => {
    let f = addItems(EMPTY_FAVORITES, [file('a/x.txt')], null, 1)
    f = addItems(f, [file('b/x.txt')], null, 2)
    const g = applyVaultMove(f, 'a/x.txt', 'b/x.txt')
    expect(g.items).toEqual([{ path: 'b/x.txt', isDir: false, folderId: null, at: 1 }])
  })
})

describe('reading a stored file', () => {
  it('reads what it wrote', () => {
    const f = sample()
    expect(parseFavorites(JSON.parse(JSON.stringify(f)))).toEqual(f)
  })

  it('anything that is not such a file is an empty one', () => {
    for (const raw of [undefined, null, 'x', 5, [], {}, { version: 2, folders: [], items: [] }, { version: 1 }]) {
      expect(parseFavorites(raw), JSON.stringify(raw)).toEqual(EMPTY_FAVORITES)
    }
  })

  it('drops what is broken and keeps the rest', () => {
    const f = parseFavorites({
      version: 1,
      folders: [
        { id: 't', name: '여행', parentId: null },
        { id: 't', name: '또 여행', parentId: null }, // the same id again
        { id: 'o', name: '고아', parentId: 'gone' }, // its parent is not there: it comes to the top
        { id: '', name: 'x', parentId: null },
        { id: 'n', name: '', parentId: null },
        { id: 5, name: 'x', parentId: null },
        'junk'
      ],
      items: [
        { path: 'a.jpg', isDir: false, folderId: 't', at: 1 },
        { path: 'a.jpg', isDir: false, folderId: null, at: 2 }, // the same path again
        { path: 'b.jpg', isDir: false, folderId: 'gone', at: 3 }, // its folder is not there: it comes to the top
        { path: '', isDir: false, folderId: null, at: 4 },
        { path: 'c', isDir: 'yes', folderId: null, at: 5 },
        { path: 'd', isDir: true, folderId: null },
        null
      ]
    })
    expect(f.folders).toEqual([
      { id: 't', name: '여행', parentId: null },
      { id: 'o', name: '고아', parentId: null }
    ])
    expect(f.items).toEqual([
      { path: 'a.jpg', isDir: false, folderId: 't', at: 1 },
      { path: 'b.jpg', isDir: false, folderId: null, at: 3 },
      { path: 'd', isDir: true, folderId: null, at: 0 }
    ])
  })

  it('a ring of folders is cut: each of them comes to the top', () => {
    const f = parseFavorites({
      version: 1,
      folders: [
        { id: 'a', name: 'a', parentId: 'b' },
        { id: 'b', name: 'b', parentId: 'a' },
        { id: 'c', name: 'c', parentId: 'a' }
      ],
      items: []
    })
    expect(f.folders.find((x) => x.id === 'a')?.parentId).toBeNull()
    expect(f.folders.find((x) => x.id === 'b')?.parentId).toBeNull()
    // 'c' hangs on 'a', which is now a folder of the top.
    expect(depthOf(f, 'c')).toBe(2)
  })
})
