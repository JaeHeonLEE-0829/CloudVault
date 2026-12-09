// favorites.json / downloads.json (review S1): only a file that is not there is an empty one. A file that does not
// open, does not parse or is of another version is never saved over.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDownloads, type DownloadRecord } from '../src/main/downloads'
import { JsonStore, StoreBlocked, keepBadCopy, versionOne } from '../src/main/jsonStore'
import { EMPTY_FAVORITES, parseFavorites, type Favorites } from '../src/shared/favorites'

const BLOCKED = '읽을 수 없어 바꾸지 않았습니다.'
const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'cv-store-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const favStore = (file: string) =>
  new JsonStore<Favorites>({
    file,
    read: (raw) => (versionOne(raw, ['folders', 'items']) ? parseFavorites(raw) : null),
    write: (v) => v,
    empty: EMPTY_FAVORITES,
    blocked: BLOCKED
  })
const ONE: Favorites = { version: 1, folders: [], items: [{ path: '사진/a.jpg', isDir: false, folderId: null, at: 1 }] }
const TWO: Favorites = { version: 1, folders: [], items: [{ path: 'b.txt', isDir: false, folderId: null, at: 2 }] }

describe('a file that is not there', () => {
  it('is an empty one, and the first change makes it', () => {
    const file = path.join(tmp(), 'favorites.json')
    const s = favStore(file)
    expect(s.get()).toBe(EMPTY_FAVORITES)
    expect(s.blockedBy()).toBeNull()
    s.save(ONE)
    expect(s.get()).toBe(ONE)
    expect(favStore(file).get()).toEqual(ONE)
    expect(readdirSync(path.dirname(file))).toEqual(['favorites.json'])
  })
})

describe('a file that is there but is not understood', () => {
  const cases: [string, string][] = [
    ['cut short', '{"version":1,"folders":[],"items":[{"path":"사진/a.j'],
    ['zero-filled', '\u0000'.repeat(64)],
    ['empty', ''],
    ['not a favourites file', '[1,2,3]'],
    ['of a later version', JSON.stringify({ version: 2, folders: [], items: [{ path: 'x', isDir: false }], more: { a: 1 } })]
  ]
  for (const [what, text] of cases) {
    it(`${what}: shown as empty, every change refused with the sentence, the file left as it is and kept as .bad`, () => {
      const file = path.join(tmp(), 'favorites.json')
      writeFileSync(file, text)
      const s = favStore(file)
      expect(s.get()).toBe(EMPTY_FAVORITES)
      expect(s.blockedBy()).toBe('bad')
      let thrown: unknown
      try {
        s.save(ONE)
      } catch (e) {
        thrown = e
      }
      expect(thrown).toBeInstanceOf(StoreBlocked)
      expect((thrown as Error).message).toBe(BLOCKED)
      expect(s.get()).toBe(EMPTY_FAVORITES)
      expect(readFileSync(file, 'utf8')).toBe(text)
      expect(readFileSync(file + '.bad', 'utf8')).toBe(text)
    })
  }

  it('a file that does not open (held by another program) is not read as empty either, and works again once it opens', () => {
    const dir = tmp()
    const file = path.join(dir, 'favorites.json')
    // A folder in the file's place: reading it fails, and not with "not there".
    mkdirSync(file)
    const s = favStore(file)
    expect(s.get()).toBe(EMPTY_FAVORITES)
    expect(s.blockedBy()).toBe('unreadable')
    expect(() => s.save(ONE)).toThrow(BLOCKED)
    expect(() => s.save(EMPTY_FAVORITES, { startAnew: true })).toThrow(BLOCKED)
    expect(readdirSync(dir)).toEqual(['favorites.json'])
    rmSync(file, { recursive: true })
    writeFileSync(file, JSON.stringify(ONE))
    expect(s.get()).toEqual(ONE)
    s.save(TWO)
    expect(favStore(file).get()).toEqual(TWO)
  })

  it('an older .bad copy that holds something else is never replaced; the same content is not copied twice', () => {
    const dir = tmp()
    const file = path.join(dir, 'favorites.json')
    writeFileSync(file + '.bad', 'older')
    writeFileSync(file, 'newer{')
    favStore(file).get()
    favStore(file).get()
    expect(readdirSync(dir).sort()).toEqual(['favorites.json', 'favorites.json.bad', 'favorites.json.bad2'])
    expect(readFileSync(file + '.bad', 'utf8')).toBe('older')
    expect(readFileSync(file + '.bad2', 'utf8')).toBe('newer{')
    expect(keepBadCopy(file, Buffer.from('older'))).toBe(true)
  })

  it('starting anew (the vault is reset) is the one change let through, and only with the copy made', () => {
    const file = path.join(tmp(), 'favorites.json')
    writeFileSync(file, '{"version":3}')
    const s = favStore(file)
    s.save(EMPTY_FAVORITES, { startAnew: true })
    expect(readFileSync(file + '.bad', 'utf8')).toBe('{"version":3}')
    expect(s.blockedBy()).toBeNull()
    s.save(ONE)
    expect(favStore(file).get()).toEqual(ONE)
  })

  it('the user putting a good file back is taken up without a restart', () => {
    const file = path.join(tmp(), 'favorites.json')
    writeFileSync(file, 'x')
    const s = favStore(file)
    expect(s.blockedBy()).toBe('bad')
    writeFileSync(file, JSON.stringify(ONE))
    expect(s.get()).toEqual(ONE)
    expect(s.blockedBy()).toBeNull()
  })
})

describe('downloads.json', () => {
  const store = (file: string) =>
    new JsonStore<DownloadRecord[]>({
      file,
      read: (raw) => (versionOne(raw, ['records']) ? parseDownloads(raw) : null),
      write: (records) => ({ version: 1, records }),
      empty: [],
      blocked: BLOCKED
    })
  const REC: DownloadRecord = { path: 'a/b.txt', isDir: false, local: 'C:\\받기\\b.txt', at: 1 }

  it('is saved and read back in its own shape', () => {
    const file = path.join(tmp(), 'downloads.json')
    store(file).save([REC])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, records: [REC] })
    expect(store(file).get()).toEqual([REC])
  })

  it('a later version or a broken file is not saved over', () => {
    const file = path.join(tmp(), 'downloads.json')
    const text = JSON.stringify({ version: 2, records: [REC] })
    writeFileSync(file, text)
    const s = store(file)
    expect(s.get()).toEqual([])
    expect(() => s.save([REC])).toThrow(BLOCKED)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readFileSync(file + '.bad', 'utf8')).toBe(text)
  })
})
