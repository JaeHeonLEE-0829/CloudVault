import { describe, expect, it } from 'vitest'
import { EMPTY_FAVORITES, type Favorites } from '../src/shared/favorites'
import type { IndexStatus, PropertiesTotals, PropertiesView } from '../src/shared/types'
import {
  COUNTING,
  COUNT_FAILED,
  FAV_NOT_IN_VAULT,
  INDEX_BUILDING,
  INDEX_FAILED,
  INDEX_NONE,
  NOT_INDEXED,
  PROPS_ASK_MAX,
  favCounts,
  headOf,
  indexBasis,
  kindsText,
  mainAsk,
  makeSubject,
  parentOf,
  pathLine,
  pictureAsk,
  propertiesRows,
  revealAsk,
  type MainAnswer,
  type PropEntry,
  type PropsData,
  type PropsRow,
  type PropsSubject
} from '../src/renderer/src/screens/propertiesView'

const BS = String.fromCharCode(92)
const row = (path: string, o: Partial<PropsRow> = {}): PropsRow => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  isDir: false,
  size: 1234,
  modTime: '2026-12-01T10:20:00',
  ...o
})
const favs: Favorites = {
  ...EMPTY_FAVORITES,
  folders: [
    { id: 'a', name: '모음', parentId: null },
    { id: 'b', name: '안쪽', parentId: 'a' }
  ],
  items: [
    { path: '사진/a.jpg', isDir: false, folderId: 'a', at: 1 },
    { path: '여행', isDir: true, folderId: 'a', at: 1 },
    { path: '문서/b.pdf', isDir: false, folderId: 'b', at: 1 },
    { path: '문서', isDir: true, folderId: null, at: 1 }
  ]
}
const base = {
  fav: false,
  searching: false,
  path: '사진',
  favFolder: null as string | null,
  favorites: favs,
  registered: new Set<string>(),
  receivedOf: () => null as string | null
}
const totals = (o: Partial<PropertiesTotals> = {}): PropertiesTotals => ({
  picked: { files: 0, folders: 1 },
  files: 12,
  folders: 3,
  bytes: 5 * 1024 * 1024,
  kinds: { image: 10, video: 2 },
  unknown: 0,
  ...o
})
const ready: IndexStatus = { state: 'ready', count: 100, builtAt: new Date(2026, 11, 10, 14, 3).getTime() }
const view = (o: Partial<PropertiesView> = {}): PropertiesView => ({ index: ready, items: {}, totals: totals(), ...o })
const done = (v: PropertiesView): MainAnswer => ({ state: 'done', view: v })
const data = (main: MainAnswer = { state: 'idle' }, o: Partial<PropsData> = {}): PropsData => ({
  favorites: favs,
  letter: 'X:',
  mounted: true,
  main,
  size: null,
  ...o
})
const byId = (rows: ReturnType<typeof propertiesRows>, id: string) => rows.find((r) => r.id === id)
const entry = (path: string, o: Partial<PropEntry> = {}): PropEntry => ({ path, name: path.slice(path.lastIndexOf('/') + 1), isDir: false, size: 1, modTime: 't', known: true, ...o })

describe('what the window is about', () => {
  it('one picked file or folder is an item; its place and favourite state come along', () => {
    const s = makeSubject({ ...base, rows: [row('사진/a.jpg')], registered: new Set(['사진/a.jpg']), receivedOf: () => 'C:\\받기' })
    expect(s).toMatchObject({ kind: 'item', starred: true, received: 'C:\\받기', entry: { path: '사진/a.jpg', known: true } })
    expect(makeSubject({ ...base, rows: [row('사진/a.jpg')] })).toMatchObject({ starred: false, received: null })
  })

  it('nothing picked is the folder on display, or the place of the favourites', () => {
    expect(makeSubject({ ...base, rows: [] })).toEqual({ kind: 'here', path: '사진' })
    expect(makeSubject({ ...base, rows: [], path: '' })).toEqual({ kind: 'here', path: '' })
    expect(makeSubject({ ...base, rows: [], fav: true, favFolder: 'b' })).toEqual({ kind: 'favFolder', id: 'b', name: '안쪽' })
    expect(makeSubject({ ...base, rows: [], fav: true })).toEqual({ kind: 'favFolder', id: null, name: '즐겨찾기' })
  })

  it('in the favourites: a folder line, a registered item (starred), a missing one', () => {
    expect(makeSubject({ ...base, fav: true, rows: [row(`${BS}fav${BS}a`, { name: '모음', isDir: true, fav: 'folder', size: 0, modTime: '' })] })).toEqual({ kind: 'favFolder', id: 'a', name: '모음' })
    expect(makeSubject({ ...base, fav: true, rows: [row('사진/a.jpg', { fav: 'item', known: true })] })).toMatchObject({ kind: 'item', starred: true })
    expect(makeSubject({ ...base, fav: true, rows: [row('사진/gone.jpg', { fav: 'item', missing: true })] })).toEqual({ kind: 'missing', name: 'gone.jpg', path: '사진/gone.jpg' })
    // a favourite the index knows nothing of is an item without known numbers
    expect(makeSubject({ ...base, fav: true, rows: [row('사진/x.jpg', { fav: 'item', known: false, size: 0, modTime: '' })] })).toMatchObject({ entry: { known: false } })
  })

  it('several lines, of any kind, are one summary', () => {
    const s = makeSubject({
      ...base,
      fav: true,
      rows: [row('사진/a.jpg', { fav: 'item' }), row(`${BS}fav${BS}a`, { isDir: true, fav: 'folder' }), row('x/gone', { fav: 'item', missing: true }), row('여행', { isDir: true, fav: 'item' })]
    })
    expect(s).toMatchObject({ kind: 'many', favFolderIds: ['a'], missing: 1 })
    expect(s.kind === 'many' && s.entries.map((e) => e.path)).toEqual(['사진/a.jpg', '여행'])
  })

  it('the head: a name, an icon of its kind; several say how many', () => {
    expect(headOf({ kind: 'item', entry: entry('사진/a.jpg'), starred: false, received: null })).toMatchObject({ name: 'a.jpg', icon: { name: 'a.jpg', isDir: false } })
    expect(headOf({ kind: 'here', path: '' }).name).toBe('보관함')
    expect(headOf({ kind: 'here', path: '사진/여행' }).name).toBe('여행')
    expect(headOf({ kind: 'many', entries: [entry('a'), entry('b')], favFolderIds: ['x'], missing: 1 })).toEqual({ name: '고른 항목 4개', icon: null })
  })
})

describe('what is asked of main', () => {
  it('a file the list knows needs no question; a folder, the folder on display and a favourite without numbers do', () => {
    expect(mainAsk({ kind: 'item', entry: entry('a/b.txt'), starred: false, received: null }, favs)).toBeNull()
    expect(mainAsk({ kind: 'item', entry: entry('a', { isDir: true }), starred: false, received: null }, favs)).toEqual(['a'])
    expect(mainAsk({ kind: 'item', entry: entry('a/b.txt', { known: false }), starred: true, received: null }, favs)).toEqual(['a/b.txt'])
    expect(mainAsk({ kind: 'here', path: '' }, favs)).toEqual([''])
    expect(mainAsk({ kind: 'missing', name: 'x', path: 'x' }, favs)).toBeNull()
    expect(mainAsk({ kind: 'favFolder', id: 'a', name: '모음' }, favs)).toBeNull()
  })

  it('several: the picked paths, and what registered favourites folders hold (flattened, once each)', () => {
    const s: PropsSubject = { kind: 'many', entries: [entry('사진/a.jpg'), entry('x/y')], favFolderIds: ['a'], missing: 0 }
    expect(mainAsk(s, favs)).toEqual(['사진/a.jpg', 'x/y', '여행', '문서/b.pdf'])
    expect(mainAsk({ kind: 'many', entries: [], favFolderIds: [], missing: 2 }, favs)).toBeNull()
  })

  it('is capped at what main takes', () => {
    const entries = Array.from({ length: PROPS_ASK_MAX + 50 }, (_, i) => entry(`d/f${i}`))
    expect(mainAsk({ kind: 'many', entries, favFolderIds: [], missing: 0 }, favs)).toHaveLength(PROPS_ASK_MAX)
  })

  it('the size of a picture is asked for one picture only, never for a video, a folder or several', () => {
    const one = (e: PropEntry): PropsSubject => ({ kind: 'item', entry: e, starred: false, received: null })
    expect(pictureAsk(one(entry('a/p.JPG', { size: 99, modTime: 'T' })))).toEqual({ path: 'a/p.JPG', size: 99, modTime: 'T' })
    expect(pictureAsk(one(entry('a/v.mp4')))).toBeNull()
    expect(pictureAsk(one(entry('a/d.psd')))).toBeNull()
    expect(pictureAsk(one(entry('a/p.png', { isDir: true })))).toBeNull()
    expect(pictureAsk(one(entry('a/p.png', { known: false })))).toBeNull()
    expect(pictureAsk(one(entry('a/p.png', { modTime: '' })))).toBeNull()
    expect(pictureAsk({ kind: 'many', entries: [entry('a/p.png')], favFolderIds: [], missing: 0 })).toBeNull()
    expect(pictureAsk({ kind: 'here', path: 'a' })).toBeNull()
  })

  it('show in Explorer: the item in its folder, or the folder opened; none for several, a favourites folder or a missing one', () => {
    expect(revealAsk({ kind: 'item', entry: entry('a/b'), starred: false, received: null })).toEqual({ path: 'a/b', open: false })
    expect(revealAsk({ kind: 'here', path: 'a' })).toEqual({ path: 'a', open: true })
    expect(revealAsk({ kind: 'here', path: '' })).toEqual({ path: '', open: true })
    expect(revealAsk({ kind: 'favFolder', id: 'a', name: 'a' })).toBeNull()
    expect(revealAsk({ kind: 'missing', name: 'a', path: 'a' })).toBeNull()
    expect(revealAsk({ kind: 'many', entries: [], favFolderIds: [], missing: 0 })).toBeNull()
  })
})

describe('the lines of one file', () => {
  const file: PropsSubject = { kind: 'item', entry: entry('사진/여행/a.jpg', { size: 1536000, modTime: '2026-12-01T10:20:00' }), starred: true, received: 'C:\\받은 파일' }

  it('shows kind, place, drive path, size with exact bytes, date, favourite and where it was received', () => {
    const rows = propertiesRows(file, data())
    expect(byId(rows, 'type')?.value).toBe('JPG 파일')
    expect(byId(rows, 'place')?.value).toBe('사진/여행')
    expect(byId(rows, 'path')).toMatchObject({ label: '드라이브 경로', value: 'X:\\사진\\여행\\a.jpg', copy: 'X:\\사진\\여행\\a.jpg' })
    expect(byId(rows, 'size')?.value).toBe('1.46 MB (1,536,000 바이트)')
    expect(byId(rows, 'date')?.value).toBe('2026-12-01 10:20')
    expect(byId(rows, 'star')?.value).toBe('있음')
    expect(byId(rows, 'received')).toMatchObject({ value: 'C:\\받은 파일', received: '사진/여행/a.jpg' })
  })

  it('lines only when known: no resolution until main answers, no download line without a record, no date without one', () => {
    const rows = propertiesRows({ ...file, received: null, entry: entry('a/x.jpg', { modTime: '' }) }, data())
    expect(byId(rows, 'pixels')).toBeUndefined()
    expect(byId(rows, 'received')).toBeUndefined()
    expect(byId(rows, 'date')).toBeUndefined()
    expect(byId(propertiesRows(file, data({ state: 'idle' }, { size: { width: 4032, height: 3024 } })), 'pixels')?.value).toBe('4,032 × 3,024 픽셀')
  })

  it('the file at the top of the vault has the place named; the path is the vault path while the drive is not connected', () => {
    const top: PropsSubject = { kind: 'item', entry: entry('a.txt'), starred: false, received: null }
    expect(byId(propertiesRows(top, data()), 'place')?.value).toBe('보관함 맨 위')
    const off = byId(propertiesRows(top, data({ state: 'idle' }, { mounted: false })), 'path')
    expect(off).toMatchObject({ label: '보관함 경로', value: 'a.txt', copy: 'a.txt' })
    expect(byId(propertiesRows(top, data()), 'star')?.value).toBe('없음')
  })

  it('a path the drive cannot show (a name with a character Windows forbids and the app does not map) falls back to the vault path', () => {
    expect(pathLine('X:', true, `a/b${BS}c`)).toEqual({ label: '보관함 경로', value: `a/b${BS}c` })
    expect(pathLine('X:', true, 'a/b?c').value).toBe(`X:\\a\\b${String.fromCharCode(0xf03f)}c`)
    expect(pathLine(null, true, 'a/b').label).toBe('보관함 경로')
  })

  it('a favourite the list knows no numbers for takes them from main once it answers', () => {
    const unknown: PropsSubject = { kind: 'item', entry: entry('x/n.txt', { known: false, size: 0, modTime: '' }), starred: true, received: null }
    expect(byId(propertiesRows(unknown, data()), 'size')).toBeUndefined()
    const got = propertiesRows(unknown, data(done(view({ items: { 'x/n.txt': { isDir: false, size: 2048, modTime: '2026-12-02T01:00:00' } }, totals: null }))))
    expect(byId(got, 'size')?.value).toBe('2.00 KB (2,048 바이트)')
    expect(byId(got, 'date')?.value).toBe('2026-12-02 01:00')
  })
})

describe('the lines of a folder', () => {
  const folder: PropsSubject = { kind: 'item', entry: entry('사진', { isDir: true, size: 0, modTime: '2026-11-01T00:00:00' }), starred: false, received: null }

  it('counts, total size and kinds from the index, and what they rest on', () => {
    const rows = propertiesRows(folder, data(done(view())))
    expect(byId(rows, 'inside')).toMatchObject({ value: '파일 12개 · 폴더 3개', note: '색인 기준 · 2026-12-10 14:03' })
    expect(byId(rows, 'total')?.value).toBe('5.00 MB (5,242,880 바이트)')
    expect(byId(rows, 'kinds')?.value).toBe('사진 10 · 동영상 2')
    expect(byId(rows, 'size')).toBeUndefined()
    expect(byId(rows, 'type')?.value).toBe('폴더')
  })

  it('only the kinds that occur; unknown reads as 기타', () => {
    expect(kindsText({ image: 3, document: 1, unknown: 2 })).toBe('사진 3 · 문서 1 · 기타 2')
    expect(kindsText({ image: 0 })).toBe('')
    expect(kindsText({})).toBe('')
    expect(kindsText({ archive: 1234 })).toBe('압축 파일 1,234')
  })

  it('an empty folder says so; no total line without files', () => {
    const rows = propertiesRows(folder, data(done(view({ totals: totals({ files: 0, folders: 0, bytes: 0, kinds: {} }) }))))
    expect(byId(rows, 'inside')?.value).toBe('비어 있습니다')
    expect(byId(rows, 'total')).toBeUndefined()
    expect(byId(rows, 'kinds')).toBeUndefined()
  })

  it('while main has not answered it says it is counting; when it failed, that', () => {
    expect(byId(propertiesRows(folder, data({ state: 'loading' })), 'inside')?.value).toBe(COUNTING)
    expect(byId(propertiesRows(folder, data({ state: 'error' })), 'inside')?.value).toBe(COUNT_FAILED)
  })

  it('the index being built, missing or failed: no numbers, and the reason', () => {
    const none = (index: IndexStatus): string | undefined => byId(propertiesRows(folder, data(done(view({ index, totals: null })))), 'inside')?.value
    expect(none({ state: 'building', count: 5, has: null })).toBe(INDEX_BUILDING)
    expect(none({ state: 'none' })).toBe(INDEX_NONE)
    expect(none({ state: 'failed', reason: 'x', has: null })).toBe(INDEX_FAILED)
    expect(INDEX_BUILDING).toBe('색인을 만드는 중이라 아직 셀 수 없습니다')
    expect(INDEX_NONE).toBe('색인이 없어 셀 수 없습니다')
  })

  it('the old index while a new one is built: its numbers, with the time of the old one', () => {
    const at = new Date(2026, 11, 9, 8, 5).getTime()
    const rows = propertiesRows(folder, data(done(view({ index: { state: 'building', count: 3, has: { count: 99, builtAt: at } } }))))
    expect(byId(rows, 'inside')?.note).toBe('색인 기준 · 2026-12-09 08:05 (색인을 다시 만드는 중)')
    expect(indexBasis({ state: 'none' })).toBeNull()
    expect(indexBasis({ state: 'building', count: 0, has: null })).toBeNull()
    expect(indexBasis({ state: 'failed', reason: '', has: { count: 1, builtAt: at } })).toBe('색인 기준 · 2026-12-09 08:05 (색인을 다시 만들지 못했습니다)')
  })

  it('a folder the index does not hold yet is not shown as empty', () => {
    const rows = propertiesRows(folder, data(done(view({ totals: totals({ unknown: 1, files: 0, folders: 0, bytes: 0, kinds: {} }) }))))
    expect(byId(rows, 'inside')?.value).toBe(NOT_INDEXED)
  })

  it('the folder on display: kind, place, path with copy, then its numbers; the top of the vault has no place line', () => {
    const rows = propertiesRows({ kind: 'here', path: '사진/여행' }, data(done(view())))
    expect(byId(rows, 'place')?.value).toBe('사진')
    expect(byId(rows, 'path')).toMatchObject({ value: 'X:\\사진\\여행', copy: 'X:\\사진\\여행' })
    expect(byId(rows, 'inside')?.value).toBe('파일 12개 · 폴더 3개')
    const top = propertiesRows({ kind: 'here', path: '' }, data(done(view())))
    expect(byId(top, 'place')).toBeUndefined()
    expect(byId(top, 'path')).toMatchObject({ value: 'X:\\' })
    expect(byId(propertiesRows({ kind: 'here', path: '' }, data(done(view()), { mounted: false })), 'path')?.value).toBe('보관함')
  })
})

describe('the lines of several', () => {
  const s: PropsSubject = { kind: 'many', entries: [entry('사진/a.jpg'), entry('사진/b.jpg'), entry('사진/여행', { isDir: true })], favFolderIds: [], missing: 0 }

  it('picked counts, one common place, the total with what is under the folders, and the kinds', () => {
    const rows = propertiesRows(s, data(done(view({ totals: totals({ picked: { files: 2, folders: 1 }, files: 10, folders: 3 }) }))))
    expect(byId(rows, 'picked')?.value).toBe('파일 2개 · 폴더 1개')
    expect(byId(rows, 'place')?.value).toBe('사진')
    expect(byId(rows, 'total')).toMatchObject({ value: '5.00 MB (5,242,880 바이트) · 폴더 안의 것 포함', note: '색인 기준 · 2026-12-10 14:03' })
    expect(byId(rows, 'inside')?.value).toBe('파일 10개 · 폴더 4개')
    expect(byId(rows, 'kinds')?.value).toBe('사진 10 · 동영상 2')
  })

  it('several places say how many', () => {
    const many: PropsSubject = { kind: 'many', entries: [entry('a/1'), entry('b/2'), entry('b/3'), entry('c')], favFolderIds: [], missing: 0 }
    expect(byId(propertiesRows(many, data()), 'place')?.value).toBe('여러 위치 (3곳)')
    expect(parentOf('c')).toBe('')
    expect(byId(propertiesRows({ kind: 'many', entries: [entry('c'), entry('d')], favFolderIds: [], missing: 0 }, data()), 'place')?.value).toBe('보관함 맨 위')
  })

  it('files only: no separate line for what is under folders', () => {
    const files: PropsSubject = { kind: 'many', entries: [entry('a/1'), entry('a/2')], favFolderIds: [], missing: 0 }
    const rows = propertiesRows(files, data(done(view({ totals: totals({ picked: { files: 2, folders: 0 }, files: 2, folders: 0 }) }))))
    expect(byId(rows, 'inside')).toBeUndefined()
  })

  it('counting, failure and no index are said; the picked line is there at once', () => {
    expect(byId(propertiesRows(s, data({ state: 'loading' })), 'total')?.value).toBe(COUNTING)
    expect(byId(propertiesRows(s, data({ state: 'loading' })), 'picked')?.value).toBe('파일 2개 · 폴더 1개')
    expect(byId(propertiesRows(s, data({ state: 'error' })), 'total')?.value).toBe(COUNT_FAILED)
    expect(byId(propertiesRows(s, data(done(view({ totals: null, index: { state: 'none' } })))), 'total')?.value).toBe(INDEX_NONE)
  })

  it('names favourites folders and missing favourites among the picks, and picks the index does not hold', () => {
    const mixed: PropsSubject = { kind: 'many', entries: [entry('a/1')], favFolderIds: ['a'], missing: 2 }
    const rows = propertiesRows(mixed, data(done(view({ totals: totals({ picked: { files: 1, folders: 0 }, unknown: 3 }) }))))
    expect(byId(rows, 'picked')?.value).toBe('파일 1개 · 폴더 0개 · 즐겨찾기 폴더 1개 · 보관함에 없는 것 2개')
    expect(byId(rows, 'unknown')?.value).toContain('3개')
    expect(byId(rows, 'inside')).toBeDefined()
  })
})

describe('favourites folders and favourites that are gone', () => {
  it('a favourites folder: its registrations counted in it and below, no size', () => {
    expect(favCounts(favs, 'a')).toEqual({ files: 2, folders: 1, subfolders: 1 })
    expect(favCounts(favs, null)).toEqual({ files: 2, folders: 2, subfolders: 2 })
    const rows = propertiesRows({ kind: 'favFolder', id: 'a', name: '모음' }, data())
    expect(byId(rows, 'inside')).toMatchObject({ label: '등록된 것', value: '파일 2개 · 폴더 1개' })
    expect(byId(rows, 'inside')?.note).toContain('안쪽 즐겨찾기 폴더 1개')
    expect(byId(rows, 'type')?.value).toBe('즐겨찾기 폴더')
    expect(rows.some((r) => r.label.includes('크기'))).toBe(false)
    expect(byId(rows, 'note')?.value).toContain('보관함은 바뀌지 않습니다')
  })

  it('a folder inside another names the way to it; the top says it is the top; an empty one is empty', () => {
    expect(byId(propertiesRows({ kind: 'favFolder', id: 'b', name: '안쪽' }, data()), 'place')?.value).toBe('즐겨찾기 › 모음')
    expect(byId(propertiesRows({ kind: 'favFolder', id: 'a', name: '모음' }, data()), 'place')?.value).toBe('즐겨찾기')
    expect(byId(propertiesRows({ kind: 'favFolder', id: null, name: '즐겨찾기' }, data()), 'type')?.value).toBe('즐겨찾기 맨 위')
    const empty = { ...favs, items: [] }
    expect(byId(propertiesRows({ kind: 'favFolder', id: 'b', name: '안쪽' }, data({ state: 'idle' }, { favorites: empty })), 'inside')?.value).toBe('아직 비어 있습니다')
  })

  it('a favourite the vault no longer holds: its name, the registered path, and that it is not there', () => {
    const rows = propertiesRows({ kind: 'missing', name: 'gone.jpg', path: '사진/gone.jpg' }, data())
    expect(byId(rows, 'path')).toMatchObject({ label: '등록된 경로', value: '사진/gone.jpg' })
    expect(byId(rows, 'state')?.value).toBe(FAV_NOT_IN_VAULT)
    expect(FAV_NOT_IN_VAULT).toBe('보관함에 없습니다')
  })
})

describe('wording', () => {
  it('uses the words of the app and none of the jargon', () => {
    const all = JSON.stringify([
      propertiesRows({ kind: 'many', entries: [entry('a/1', { isDir: true })], favFolderIds: ['a'], missing: 1 }, data(done(view()))),
      propertiesRows({ kind: 'here', path: '' }, data({ state: 'loading' })),
      propertiesRows({ kind: 'favFolder', id: 'a', name: '모음' }, data())
    ])
    expect(all).not.toMatch(/프로세스|렌더러|인덱스/)
  })
})
