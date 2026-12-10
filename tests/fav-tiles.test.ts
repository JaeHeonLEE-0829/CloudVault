import { describe, expect, it } from 'vitest'
import { EMPTY_FAVORITES, type FavItem, type FavFolder, type Favorites } from '../src/shared/favorites'
import type { FavoriteInfo, ThumbItem } from '../src/shared/types'
import {
  FAV_MOVE_NO_FOLDER,
  FAV_MOVE_PICK_FIRST,
  FAV_MOVE_TIP,
  FAV_TILE_MAX,
  favFolderIds,
  favFolderPath,
  favMoveButton,
  favTileNeeds,
  favTilePictures,
  favTileSources
} from '../src/renderer/src/screens/favoritesView'

const folder = (id: string, name: string, parentId: string | null = null): FavFolder => ({ id, name, parentId })
const item = (path: string, folderId: string | null, isDir = false): FavItem => ({ path, isDir, folderId, at: 1 })
const favs = (folders: FavFolder[], items: FavItem[]): Favorites => ({ ...EMPTY_FAVORITES, folders, items })
const info = (paths: string[], known = true): FavoriteInfo => ({
  known,
  items: Object.fromEntries(paths.map((p) => [p, { size: 10, modTime: '2026-12-01T00:00:00Z' }]))
})

describe('F1: the pictures of a favourites folder tile', () => {
  it('five pictures give four, in name order (numbers as numbers)', () => {
    const f = favs([folder('a', '모음')], ['x/p10.jpg', 'x/p2.jpg', 'x/p1.jpg', 'y/p3.png', 'y/p4.png'].map((p) => item(p, 'a')))
    const s = favTileSources(f, 'a')
    expect(s.pictures).toEqual(['x/p1.jpg', 'x/p2.jpg', 'y/p3.png', 'y/p4.png'])
    expect(s.pictures.length).toBe(FAV_TILE_MAX)
    const pics = favTilePictures(s, info(s.pictures), new Map())
    expect(pics.map((p) => p.path)).toEqual(s.pictures)
    expect(pics[0]).toEqual({ path: 'x/p1.jpg', size: 10, modTime: '2026-12-01T00:00:00Z' })
  })

  it('only things without a picture give none', () => {
    const f = favs([folder('a', '모음')], [item('x/a.txt', 'a'), item('x/b.pdf', 'a'), item('x/c.zip', 'a')])
    const s = favTileSources(f, 'a')
    expect(s).toEqual({ pictures: [], folders: [] })
    expect(favTilePictures(s, info(['x/a.txt']), new Map())).toEqual([])
    expect(favTilePictures(favTileSources(favs([folder('a', 'a')], []), 'a'), null, new Map())).toEqual([])
  })

  it('videos count (they have thumbnails), executables and text do not', () => {
    const f = favs([folder('a', 'a')], [item('x/v.mp4', 'a'), item('x/s.exe', 'a'), item('x/n.txt', 'a')])
    expect(favTileSources(f, 'a').pictures).toEqual(['x/v.mp4'])
  })

  it('its own pictures come first, then those of its folders nearest first, two levels only', () => {
    const f = favs(
      [folder('a', '위'), folder('b', '아래', 'a'), folder('c', '더아래', 'b'), folder('d', '너무아래', 'c')],
      [item('own1.jpg', 'a'), item('b1.jpg', 'b'), item('c1.jpg', 'c'), item('d1.jpg', 'd'), item('c2.jpg', 'c')]
    )
    const s = favTileSources(f, 'a')
    // 'd' is three levels below: not looked into
    expect(s.pictures).toEqual(['own1.jpg', 'b1.jpg', 'c1.jpg', 'c2.jpg'])
  })

  it('folders of the same level go in name order, each level before the next', () => {
    const f = favs(
      [folder('a', 'a'), folder('z', '하', 'a'), folder('y', '가', 'a'), folder('q', '나', 'z')],
      [item('z1.jpg', 'z'), item('y1.jpg', 'y'), item('q1.jpg', 'q')]
    )
    expect(favTileSources(f, 'a').pictures).toEqual(['y1.jpg', 'z1.jpg', 'q1.jpg'])
  })

  it('a missing item (the index has no answer) is skipped; no index at all gives none from files', () => {
    const f = favs([folder('a', 'a')], [item('x/1.jpg', 'a'), item('x/2.jpg', 'a'), item('x/3.jpg', 'a')])
    const s = favTileSources(f, 'a')
    const got: FavoriteInfo = { known: true, items: { 'x/1.jpg': { size: 1, modTime: 't' }, 'x/2.jpg': null, 'x/3.jpg': { size: 3, modTime: 't' } } }
    expect(favTilePictures(s, got, new Map()).map((p) => p.path)).toEqual(['x/1.jpg', 'x/3.jpg'])
    expect(favTilePictures(s, { known: false, items: {} }, new Map())).toEqual([])
    expect(favTilePictures(s, null, new Map())).toEqual([])
  })

  it('registered real folders fill what is left with their own first pictures, each picture once, four at most', () => {
    const f = favs([folder('a', 'a')], [item('x/1.jpg', 'a'), item('여행', 'a', true), item('가족', 'a', true)])
    const s = favTileSources(f, 'a')
    expect(s).toEqual({ pictures: ['x/1.jpg'], folders: ['가족', '여행'] })
    const t = (p: string): ThumbItem => ({ path: p, size: 1, modTime: 't' })
    const real = new Map<string, readonly ThumbItem[]>([
      ['가족', [t('가족/a.jpg'), t('x/1.jpg'), t('가족/b.jpg')]],
      ['여행', [t('여행/a.jpg'), t('여행/b.jpg')]]
    ])
    const pics = favTilePictures(s, info(['x/1.jpg']), real)
    expect(pics.map((p) => p.path)).toEqual(['x/1.jpg', '가족/a.jpg', '가족/b.jpg', '여행/a.jpg'])
    // folders whose previews are not known yet add nothing (yet)
    expect(favTilePictures(s, info(['x/1.jpg']), new Map()).map((p) => p.path)).toEqual(['x/1.jpg'])
  })

  it('a folder holding only real folders still gets a mosaic once their previews are in', () => {
    const f = favs([folder('a', 'a')], [item('여행', 'a', true)])
    const real = new Map<string, readonly ThumbItem[]>([['여행', [{ path: '여행/a.jpg', size: 1, modTime: 't' }]]])
    expect(favTilePictures(favTileSources(f, 'a'), info([]), real).map((p) => p.path)).toEqual(['여행/a.jpg'])
  })

  it('what is asked is bounded: four candidates and four folders per folder in view, nothing twice, nothing already known', () => {
    const items: FavItem[] = []
    for (let i = 0; i < 20; i++) items.push(item(`p${String(i).padStart(2, '0')}.jpg`, 'a'), item(`dir${i}`, 'a', true))
    const f = favs([folder('a', 'a'), folder('b', 'b')], [...items, item('b1.jpg', 'b')])
    const need = favTileNeeds(f, ['a', 'b'])
    expect(need.paths.length).toBeLessThanOrEqual(2 * FAV_TILE_MAX)
    expect(need.folders.length).toBeLessThanOrEqual(2 * FAV_TILE_MAX)
    expect(new Set(need.paths).size).toBe(need.paths.length)
    expect(need.paths).toContain('b1.jpg')
    expect(favTileNeeds(f, ['a', 'b'], new Set(['b1.jpg'])).paths).not.toContain('b1.jpg')
    expect(favTileNeeds(f, [])).toEqual({ paths: [], folders: [] })
  })

  it('a favourites folder that is gone gives nothing', () => {
    expect(favTileSources(EMPTY_FAVORITES, 'nope')).toEqual({ pictures: [], folders: [] })
  })

  it('reads the favourites folders among the lines of the list', () => {
    expect(favFolderIds([{ path: favFolderPath('a') }, { path: 'x/y.jpg' }, { path: favFolderPath('b') }])).toEqual(['a', 'b'])
  })
})

describe('F2: the toolbar move in the favourites view', () => {
  const f = favs([folder('a', '여행'), folder('b', '일'), folder('c', '안', 'a')], [])

  it('is off with nothing picked, and says so', () => {
    const b = favMoveButton(f, { picked: 0, pickedFolderIds: [], place: null })
    expect(b.enabled).toBe(false)
    expect(b.title).toBe(FAV_MOVE_PICK_FIRST)
  })

  it('is off, with the reason, when there is no other favourites folder (the top while standing at the top)', () => {
    const b = favMoveButton(EMPTY_FAVORITES, { picked: 2, pickedFolderIds: [], place: null })
    expect(b.enabled).toBe(false)
    expect(b.title).toBe(FAV_MOVE_NO_FOLDER)
    expect(b.targets).toEqual([])
  })

  it('is on when something is picked and a place exists; the place on display is not offered', () => {
    const b = favMoveButton(f, { picked: 1, pickedFolderIds: [], place: null })
    expect(b.enabled).toBe(true)
    expect(b.title).toBe(FAV_MOVE_TIP)
    expect(b.targets.map((t) => t.id).sort()).toEqual(['a', 'b', 'c'])
    // standing inside a folder, the top is a place to go to
    const inside = favMoveButton(f, { picked: 1, pickedFolderIds: [], place: 'a' })
    expect(inside.targets.map((t) => t.id)).toContain('top')
    expect(inside.targets.map((t) => t.id)).not.toContain('a')
  })

  it('never offers a picked folder or one inside it', () => {
    const b = favMoveButton(f, { picked: 1, pickedFolderIds: ['a'], place: null })
    expect(b.targets.map((t) => t.id)).toEqual(['b'])
    // everything but the place is hidden: nothing to do
    const only = favs([folder('a', '여행'), folder('c', '안', 'a')], [])
    expect(favMoveButton(only, { picked: 1, pickedFolderIds: ['a'], place: null }).enabled).toBe(false)
  })
})
