import { describe, expect, it } from 'vitest'
import {
  DOWNLOADS_MAX,
  dropRecord,
  localOf,
  lookUp,
  marksForFolder,
  marksForPaths,
  parseDownloads,
  recordDownloads,
  type DownloadRecord
} from '../src/main/downloads'

const rec = (path: string, isDir: boolean, local: string, at: number): DownloadRecord => ({ path, isDir, local, at })

describe('recording', () => {
  it('keeps one record per vault path, the newest', () => {
    const a = recordDownloads([], [rec('a/b.txt', false, 'C:\\받기\\b.txt', 1)])
    const b = recordDownloads(a, [rec('a/b.txt', false, 'D:\\다른곳\\b.txt', 2), rec('사진', true, 'D:\\다른곳\\사진', 2)])
    expect(b).toEqual([rec('a/b.txt', false, 'D:\\다른곳\\b.txt', 2), rec('사진', true, 'D:\\다른곳\\사진', 2)])
  })

  it('holds at most DOWNLOADS_MAX records and lets the oldest go', () => {
    const many = Array.from({ length: DOWNLOADS_MAX }, (_, i) => rec(`f${i}`, false, `C:\\d\\f${i}`, i))
    const next = recordDownloads(many, [rec('new', false, 'C:\\d\\new', DOWNLOADS_MAX)])
    expect(next.length).toBe(DOWNLOADS_MAX)
    expect(next.some((r) => r.path === 'f0')).toBe(false)
    expect(next[next.length - 1].path).toBe('new')
  })

  it('drops a record by its vault path', () => {
    const list = [rec('a', true, 'C:\\d\\a', 1), rec('b', false, 'C:\\d\\b', 2)]
    expect(dropRecord(list, 'a')).toEqual([list[1]])
    expect(dropRecord(list, 'x')).toBe(list)
  })
})

describe('where a download of one item landed', () => {
  it('names the file of a batch target by its name on a Windows disk', () => {
    expect(localOf('C:\\받기', '사진/a.jpg')).toBe('C:\\받기\\a.jpg')
    expect(localOf('C:\\받기', '사진/a.jpg', 'a (2).jpg')).toBe('C:\\받기\\a (2).jpg')
    // rclone writes ':' and '?' as their fullwidth forms.
    expect(localOf('C:\\받기\\', 'x/a:b?.txt')).toBe(`C:\\받기\\a${String.fromCharCode(0xff1a)}b${String.fromCharCode(0xff1f)}.txt`)
    expect(localOf('C:\\', 'a.txt')).toBe('C:\\a.txt')
  })
})

describe('look-up', () => {
  const list = [
    rec('사진/제주', true, 'C:\\받기\\제주', 1),
    rec('사진/제주/둘째/b.jpg', false, 'D:\\따로\\b.jpg', 2),
    rec('문서/a.txt', false, 'C:\\받기\\a.txt', 3)
  ]

  it('finds an item by its own record', () => {
    expect(lookUp(list, '문서/a.txt')).toEqual({ root: '문서/a.txt', local: 'C:\\받기\\a.txt', rootLocal: 'C:\\받기\\a.txt' })
    expect(lookUp(list, '사진/제주')).toEqual({ root: '사진/제주', local: 'C:\\받기\\제주', rootLocal: 'C:\\받기\\제주' })
  })

  it('finds an item under a downloaded folder by the nearest record above it', () => {
    expect(lookUp(list, '사진/제주/첫째/a.jpg')).toEqual({ root: '사진/제주', local: 'C:\\받기\\제주\\첫째\\a.jpg', rootLocal: 'C:\\받기\\제주' })
    // Its own record comes before the folder's.
    expect(lookUp(list, '사진/제주/둘째/b.jpg')?.local).toBe('D:\\따로\\b.jpg')
    expect(lookUp(list, `사진/제주/a:b.jpg`)?.local).toBe(`C:\\받기\\제주\\a${String.fromCharCode(0xff1a)}b.jpg`)
  })

  it('finds nothing for an item that was not downloaded, nor under a file record', () => {
    expect(lookUp(list, '사진')).toBeNull()
    expect(lookUp(list, '사진/제주도')).toBeNull()
    expect(lookUp(list, '문서/a.txt/x')).toBeNull()
    expect(lookUp(list, '')).toBeNull()
  })
})

describe('the marks of a folder on display', () => {
  const list = [
    rec('사진/제주', true, 'C:\\받기\\제주', 1),
    rec('사진/a.jpg', false, 'C:\\받기\\a.jpg', 2),
    rec('사진/서울', true, 'D:\\여행\\서울', 3),
    rec('문서/a.txt', false, 'C:\\받기\\a.txt', 4)
  ]

  it('gives the PC folder of each item downloaded by itself', () => {
    expect(marksForFolder(list, '사진')).toEqual({ under: null, own: { '사진/제주': 'C:\\받기', '사진/a.jpg': 'C:\\받기', '사진/서울': 'D:\\여행' } })
    expect(marksForFolder(list, '')).toEqual({ under: null, own: {} })
  })

  it('gives the PC folder that holds a folder inside a downloaded one', () => {
    expect(marksForFolder(list, '사진/제주')).toEqual({ under: 'C:\\받기\\제주', own: {} })
    expect(marksForFolder(list, '사진/제주/첫째')).toEqual({ under: 'C:\\받기\\제주\\첫째', own: {} })
  })

  it('answers for single paths (search results, favourites)', () => {
    expect(marksForPaths(list, ['문서/a.txt', '사진/제주/첫째/x.jpg', '없음'])).toEqual({
      under: null,
      own: { '문서/a.txt': 'C:\\받기', '사진/제주/첫째/x.jpg': 'C:\\받기\\제주\\첫째' }
    })
  })
})

describe('reading downloads.json', () => {
  it('keeps well-formed records and drops the rest', () => {
    const raw = {
      version: 1,
      records: [rec('a', true, 'C:\\d\\a', 1), { path: 'b' }, null, rec('', false, 'C:\\d', 1), rec('c', false, '', 1), rec('a', false, 'C:\\e\\a', 5)]
    }
    expect(parseDownloads(raw)).toEqual([rec('a', false, 'C:\\e\\a', 5)])
  })

  it('reads anything else as empty', () => {
    expect(parseDownloads(null)).toEqual([])
    expect(parseDownloads({ version: 2, records: [] })).toEqual([])
    expect(parseDownloads({ version: 1, records: 'x' })).toEqual([])
  })
})
