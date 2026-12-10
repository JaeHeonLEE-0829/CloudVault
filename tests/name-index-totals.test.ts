// v13.5 P2: one combined count of picked paths from the name index, in one pass — overlapping and nested picks counted
// once — and fast on ~100,000 entries.
import { describe, expect, it } from 'vitest'
import { NameIndex } from '../src/main/search/nameIndex'

const file = (size: number) => ({ isDir: false, size, modTime: '2026-01-01T00:00:00Z' })
const dir = () => ({ isDir: true, size: 0, modTime: '' })

function tree(): NameIndex {
  const ix = new NameIndex()
  const put = (p: string, e: { isDir: boolean; size: number; modTime: string }): void => ix.put(p, { name: p.slice(p.lastIndexOf('/') + 1), ...e }, 1)
  put('사진', dir())
  put('사진/a.jpg', file(100))
  put('사진/b.png', file(200))
  put('사진/2024', dir())
  put('사진/2024/c.mp4', file(1000))
  put('사진/2024/d.jpg', file(50))
  put('문서', dir())
  put('문서/e.pdf', file(10))
  put('문서/f', file(5))
  put('top.txt', file(1))
  return ix
}

describe('totals', () => {
  it('one folder: everything under it, the folder itself not among the folders', () => {
    expect(tree().totals(['사진'])).toEqual({
      picked: { files: 0, folders: 1 },
      files: 4,
      folders: 1,
      bytes: 1350,
      kinds: { image: 3, video: 1 },
      unknown: 0
    })
  })

  it('a folder and things inside it (overlapping picks): counted once', () => {
    const ix = tree()
    const once = ix.totals(['사진'])
    expect(ix.totals(['사진', '사진/a.jpg', '사진/2024', '사진/2024/d.jpg', '사진'])).toEqual(once)
  })

  it('several: picked files directly, picked folders with what is under them', () => {
    expect(tree().totals(['사진/2024', '문서/e.pdf', 'top.txt'])).toEqual({
      picked: { files: 2, folders: 1 },
      files: 4,
      folders: 0,
      bytes: 1061,
      kinds: { video: 1, image: 1, document: 1, text: 1 },
      unknown: 0
    })
  })

  it('the top ("이 폴더의 속성" at the top): the whole vault', () => {
    expect(tree().totals([''])).toMatchObject({ picked: { files: 0, folders: 1 }, files: 7, folders: 3, bytes: 1366 })
    expect(tree().totals(['', '사진', 'top.txt'])).toMatchObject({ picked: { files: 0, folders: 1 }, files: 7, folders: 3 })
  })

  it('a path the index does not know is counted as unknown; a folder known only by what is inside it is a folder', () => {
    const ix = new NameIndex()
    ix.put('only/inside.txt', { name: 'inside.txt', ...file(7) }, 1)
    expect(ix.totals(['only', 'nothing/here'])).toEqual({ picked: { files: 0, folders: 1 }, files: 1, folders: 0, bytes: 7, kinds: { text: 1 }, unknown: 1 })
  })

  it('a name prefix is not a folder ("사진2" is not under "사진")', () => {
    const ix = tree()
    ix.put('사진2/x.jpg', { name: 'x.jpg', ...file(9) }, 1)
    expect(ix.totals(['사진']).files).toBe(4)
  })

  it('stays fast on ~100,000 entries', () => {
    const ix = new NameIndex()
    let n = 0
    for (let a = 0; a < 50; a++) {
      ix.put(`d${a}`, { name: `d${a}`, ...dir() }, 1)
      for (let b = 0; b < 40; b++) {
        ix.put(`d${a}/s${b}`, { name: `s${b}`, ...dir() }, 1)
        for (let c = 0; c < 50; c++) {
          ix.put(`d${a}/s${b}/f${c}.jpg`, { name: `f${c}.jpg`, ...file(1000) }, 1)
          n++
        }
      }
    }
    expect(ix.size).toBeGreaterThanOrEqual(100_000)
    const t0 = performance.now()
    const all = ix.totals([''])
    const t1 = performance.now()
    const some = ix.totals(['d1', 'd2/s3', 'd2/s3/f1.jpg', 'd7', ...Array.from({ length: 200 }, (_, i) => `d9/s${i % 40}/f${i % 50}.jpg`)])
    const t2 = performance.now()
    expect(all.files).toBe(n)
    expect(all.folders).toBe(50 + 50 * 40)
    expect(some.files).toBe(2 * 40 * 50 + 50 + 200)
    // eslint-disable-next-line no-console
    console.log(`totals on ${ix.size} entries: whole vault ${(t1 - t0).toFixed(1)} ms, 204 overlapping picks ${(t2 - t1).toFixed(1)} ms`)
    expect(t1 - t0).toBeLessThan(1000)
    expect(t2 - t1).toBeLessThan(1000)
  })
})
