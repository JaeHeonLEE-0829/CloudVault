import { beforeAll, describe, expect, it } from 'vitest'
import { NameIndex, SEARCH_MAX, type IndexEntry } from '../src/main/search/nameIndex'
import type { DirEntry } from '../src/shared/types'

const f = (name: string, size = 1): IndexEntry => ({ name, isDir: false, size, modTime: '2026-01-01T00:00:00Z' })
const d = (name: string): IndexEntry => ({ name, isDir: true, size: 0, modTime: '' })
const never = (): boolean => false
const paths = (r: { hits: { path: string }[] }): string[] => r.hits.map((h) => h.path)

describe('NameIndex', () => {
  it('finds by every word, ignoring case and NFD', () => {
    const ix = new NameIndex()
    ix.put('사진/Beach 바다.JPG', f('Beach 바다.JPG'), 1)
    ix.put('사진/other.png', f('other.png'), 1)
    const r = ix.search('beach 바다'.normalize('NFD'), never)
    expect(r.total).toBe(1)
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0].folder).toBe('사진')
    expect(r.hits[0].path).toBe('사진/Beach 바다.JPG')
    expect(ix.search('   ', never)).toEqual({ total: 0, hits: [] })
  })

  it('ranks the exact name, then the first word at the start, then the rest; folders first', () => {
    const ix = new NameIndex()
    ix.put('x/my cat', f('my cat'), 1)
    ix.put('x/zzz cat my', f('zzz cat my'), 1)
    ix.put('x/cat my pic', f('cat my pic'), 1)
    ix.put('x/Cat My', f('Cat My'), 1)
    ix.put('y/cat my folder', d('cat my folder'), 1)
    ix.put('y/a cat my', f('a cat my'), 1)
    // Exact is "cat my" (a file here; the folder is not exact), then starts-with cat, then the rest.
    const r = ix.search('cat my', never)
    expect(paths(r)).toEqual([
      'x/Cat My',
      'y/cat my folder',
      'x/cat my pic',
      'y/a cat my',
      'x/my cat',
      'x/zzz cat my'
    ])
  })

  it('orders names with numbers by value', () => {
    const ix = new NameIndex()
    ix.put('a/f10', f('f10'), 1)
    ix.put('a/f2', f('f2'), 1)
    expect(paths(ix.search('f', never))).toEqual(['a/f2', 'a/f10'])
  })

  it('counts every match but returns at most 500', () => {
    const ix = new NameIndex()
    for (let i = 0; i < 1200; i++) ix.put(`d${i % 7}/pic ${i}.jpg`, f(`pic ${i}.jpg`), 1)
    const r = ix.search('pic', never)
    expect(r.total).toBe(1200)
    expect(r.hits).toHaveLength(SEARCH_MAX)
    expect(SEARCH_MAX).toBe(500)
  })

  it('hides what `hidden` names', () => {
    const ix = new NameIndex()
    ix.put('a/one.txt', f('one.txt'), 1)
    ix.put('b/one.txt', f('one.txt'), 1)
    const r = ix.search('one', (p) => p.startsWith('b/'))
    expect(paths(r)).toEqual(['a/one.txt'])
    expect(r.total).toBe(1)
  })

  it('remove and move take a folder with everything under it', () => {
    const ix = new NameIndex()
    ix.put('a', d('a'), 1)
    ix.put('a/x.txt', f('x.txt'), 1)
    ix.put('a/sub', d('sub'), 1)
    ix.put('a/sub/y.txt', f('y.txt'), 1)
    ix.put('b', d('b'), 1)
    expect(ix.size).toBe(5)
    ix.move('a', 'b/a', 2)
    expect(paths(ix.search('x.txt', never))).toEqual(['b/a/x.txt'])
    expect(paths(ix.search('y.txt', never))).toEqual(['b/a/sub/y.txt'])
    expect(ix.size).toBe(5)
    ix.remove('b/a')
    expect(ix.search('txt', never).total).toBe(0)
    expect(paths(ix.search('b', never))).toEqual(['b'])
    expect(ix.size).toBe(1)
  })

  it('apply routes add, remove and move', () => {
    const ix = new NameIndex()
    const entry: DirEntry = { name: 'n.txt', path: 'p/n.txt', isDir: false, size: 3, modTime: '' }
    ix.apply({ kind: 'add', entry }, 1)
    expect(paths(ix.search('n.txt', never))).toEqual(['p/n.txt'])
    ix.apply({ kind: 'move', from: 'p/n.txt', to: 'q/m.txt', isDir: false }, 2)
    expect(paths(ix.search('txt', never))).toEqual(['q/m.txt'])
    ix.apply({ kind: 'remove', path: 'q/m.txt', isDir: false }, 3)
    expect(ix.size).toBe(0)
  })

  // v12 (A27): the folder had no entry of its own; where it is moved to it gets one, so its name is found there.
  it('move carries the children of a folder that has no entry of its own, and gives the folder an entry there', () => {
    const ix = new NameIndex()
    ix.put('a/x.txt', f('x.txt'), 1) // 'a' itself was never put (filled by fitFolder before its parent)
    expect(ix.move('a', 'top/b', 2)).toBe(true)
    expect(paths(ix.search('x.txt', never))).toEqual(['top/b/x.txt'])
    expect(ix.search('b', never).hits).toEqual([{ name: 'b', path: 'top/b', isDir: true, size: 0, modTime: '', folder: 'top' }])
    expect(ix.size).toBe(2)
    // The same through apply, as the app's own move tells it.
    ix.put('c/y.txt', f('y.txt'), 3)
    ix.apply({ kind: 'move', from: 'c', to: 'renamed', isDir: true }, 4)
    expect(paths(ix.search('renamed', never))).toEqual(['renamed'])
    expect(paths(ix.search('y.txt', never))).toEqual(['renamed/y.txt'])
  })

  it('keeps a folder entry a listing already put at the destination of such a move', () => {
    const ix = new NameIndex()
    ix.put('a/x.txt', f('x.txt'), 1)
    ix.put('b', { name: 'b', isDir: true, size: 0, modTime: '2026-05-05T00:00:00Z' }, 2)
    expect(ix.move('a', 'b', 3)).toBe(true)
    expect(ix.search('b', never).hits[0]).toMatchObject({ path: 'b', isDir: true, modTime: '2026-05-05T00:00:00Z' })
    expect(ix.size).toBe(2)
    // A file at the destination is not a folder entry: it is replaced by the folder's.
    const iy = new NameIndex()
    iy.put('a/x.txt', f('x.txt'), 1)
    iy.put('b', f('b', 7), 2)
    iy.move('a', 'b', 3)
    expect(iy.search('b', never).hits[0]).toMatchObject({ path: 'b', isDir: true, size: 0 })
  })

  // v12 (A24): a moved item keeps its size and date; a stub never replaces an entry a listing already put there.
  it('a moved item takes its size and date along, and a stub does not overwrite what a listing put at the destination', () => {
    const ix = new NameIndex()
    ix.put('p/n.txt', { name: 'n.txt', isDir: false, size: 77, modTime: '2026-03-03T00:00:00Z' }, 1)
    ix.apply({ kind: 'move', from: 'p/n.txt', to: 'q/m.txt', isDir: false }, 2)
    expect(ix.search('m.txt', never).hits[0]).toMatchObject({ path: 'q/m.txt', size: 77, modTime: '2026-03-03T00:00:00Z' })

    // The listing of the destination came first (and the one of the source took the old entry away): the move the
    // index knows nothing of at `from` leaves the listed entry alone.
    const iy = new NameIndex()
    iy.put('q/m.txt', { name: 'm.txt', isDir: false, size: 77, modTime: '2026-03-03T00:00:00Z' }, 1)
    iy.apply({ kind: 'move', from: 'p/n.txt', to: 'q/m.txt', isDir: false }, 2)
    expect(iy.search('m.txt', never).hits).toEqual([
      { name: 'm.txt', path: 'q/m.txt', isDir: false, size: 77, modTime: '2026-03-03T00:00:00Z', folder: 'q' }
    ])
    expect(iy.size).toBe(1)
    // An entry of the other kind at the destination is not the moved thing: the stub replaces it.
    iy.apply({ kind: 'move', from: 'p/dir', to: 'q/m.txt', isDir: true }, 3)
    expect(iy.search('m.txt', never).hits[0]).toMatchObject({ isDir: true, size: 0, modTime: '' })
  })

  // v12 (A20): a path that changes from a folder to a file loses what the index held inside the folder.
  it('put of a file over a folder drops what was under the folder', () => {
    const ix = new NameIndex()
    ix.put('a', d('a'), 1)
    ix.put('a/x.txt', f('x.txt'), 1)
    ix.put('a/sub/y.txt', f('y.txt'), 1)
    ix.put('other/a/z.txt', f('z.txt'), 1)
    ix.put('a', f('a', 5), 2)
    expect(ix.search('x.txt', never).total).toBe(0)
    expect(ix.search('y.txt', never).total).toBe(0)
    expect(paths(ix.search('z.txt', never))).toEqual(['other/a/z.txt'])
    expect(ix.search('a', never).hits.filter((h) => h.path === 'a')).toEqual([{ name: 'a', path: 'a', isDir: false, size: 5, modTime: '2026-01-01T00:00:00Z', folder: '' }])
    expect(ix.size).toBe(2)
    // A folder put again over a folder, or over a file, keeps what is under it.
    const iy = new NameIndex()
    iy.put('a', d('a'), 1)
    iy.put('a/x.txt', f('x.txt'), 1)
    iy.put('a', d('a'), 2)
    expect(iy.size).toBe(2)
  })

  // v12 (A21): a folder left without names has no Map, so no empty line reaches the file.
  it('keeps no empty folder after a remove, a move or a listing that emptied it', () => {
    const dirs = (ix: NameIndex): string[] => [...ix.folders()].map(([dir]) => dir).sort()
    const ix = new NameIndex()
    ix.put('a/x.txt', f('x.txt'), 1)
    ix.put('b/y.txt', f('y.txt'), 1)
    ix.put('c/z.txt', f('z.txt'), 1)
    expect(dirs(ix)).toEqual(['a', 'b', 'c'])
    ix.remove('a/x.txt')
    expect(dirs(ix)).toEqual(['b', 'c'])
    ix.move('b/y.txt', 'c/y.txt', 2)
    expect(dirs(ix)).toEqual(['c'])
    ix.fitFolder('c', [], 10, 11, never)
    expect(dirs(ix)).toEqual([])
    expect(ix.size).toBe(0)
    // A rename inside one folder leaves that folder with its one name.
    ix.put('d/one.txt', f('one.txt'), 20)
    ix.move('d/one.txt', 'd/two.txt', 21)
    expect([...ix.folders()].map(([dir, items]) => [dir, [...items].map(([n]) => n)])).toEqual([['d', ['two.txt']]])
  })

  it('apply of a move the index knew nothing about puts a stub at the destination', () => {
    const ix = new NameIndex()
    ix.apply({ kind: 'move', from: 'p/gone.txt', to: 'q/here.txt', isDir: false }, 5)
    const r = ix.search('here', never)
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0]).toMatchObject({ path: 'q/here.txt', isDir: false, size: 0, modTime: '', folder: 'q' })
    ix.apply({ kind: 'move', from: 'p/dir', to: 'q/dir2', isDir: true }, 6)
    expect(ix.search('dir2', never).hits[0].isDir).toBe(true)
  })

  it('a move into its own subtree does nothing', () => {
    const ix = new NameIndex()
    ix.put('a', d('a'), 1)
    ix.put('a/x.txt', f('x.txt'), 1)
    expect(ix.move('a', 'a/b', 2)).toBe(false)
    ix.apply({ kind: 'move', from: 'a', to: 'a/b', isDir: true }, 2)
    expect(ix.size).toBe(2)
    expect(paths(ix.search('x.txt', never))).toEqual(['a/x.txt'])
  })

  it('fitFolder removes only what was there before the listing started and is not protected', () => {
    const ix = new NameIndex()
    ix.put('d/old.txt', f('old.txt'), 100)
    ix.put('d/kept.txt', f('kept.txt'), 100)
    ix.put('d/protected.txt', f('protected.txt'), 100)
    ix.put('d/new-during.txt', f('new-during.txt'), 600) // added after the listing started
    ix.put('d/sub', d('sub'), 100)
    ix.put('d/sub/in.txt', f('in.txt'), 100)
    const listing: DirEntry[] = [{ name: 'kept.txt', path: 'd/kept.txt', isDir: false, size: 9, modTime: 'm' }]
    ix.fitFolder('d', listing, 500, 700, (p) => p === 'd/protected.txt')
    expect(paths(ix.search('txt', never)).sort()).toEqual(['d/kept.txt', 'd/new-during.txt', 'd/protected.txt'])
    expect(ix.search('kept', never).hits[0].size).toBe(9)
    expect(ix.search('sub', never).total).toBe(0)
    expect(ix.search('in.txt', never).total).toBe(0) // the folder took its content with it
  })

  it('lists its folders for the file', () => {
    const ix = new NameIndex()
    ix.put('a/x', f('x'), 1)
    ix.put('top', f('top'), 1)
    const got = [...ix.folders()].map(([dir, items]) => [dir, [...items].map(([n]) => n)])
    expect(got).toContainEqual(['a', ['x']])
    expect(got).toContainEqual(['', ['top']])
  })

  describe('at scale', () => {
    let big: NameIndex
    beforeAll(() => {
      big = new NameIndex()
      for (let i = 0; i < 2600; i++) {
        for (let j = 0; j < 100; j++) big.put(`folder ${i}/file ${j}.dat`, f(`file ${j}.dat`), 1)
      }
    })

    it('search over 260,000 entries takes under 300 ms', () => {
      expect(big.size).toBe(260_000)
      const t0 = performance.now()
      const r = big.search('file 1', never)
      const ms = performance.now() - t0
      console.log(`search over 260,000 entries: ${ms.toFixed(1)} ms`)
      expect(r.total).toBeGreaterThan(0)
      expect(r.hits).toHaveLength(500)
      expect(ms).toBeLessThan(300)
    })
  })
})

describe('NameIndex: single items and folder previews (v13)', () => {
  it('gives what it holds of one item', () => {
    const ix = new NameIndex()
    ix.put('사진/a.jpg', f('a.jpg', 7), 1)
    expect(ix.entry('사진/a.jpg')).toEqual(f('a.jpg', 7))
    expect(ix.entry('사진/b.jpg')).toBeUndefined()
    expect(ix.hasFolder('사진')).toBe(true)
    expect(ix.hasFolder('문서')).toBe(false)
  })

  it('previews the first pictures and videos directly in a folder, by name', () => {
    const ix = new NameIndex()
    ix.put('여행', d('여행'), 1)
    for (const n of ['b10.jpg', 'b2.jpg', 'a.mp4', 'memo.txt', 'z.png', 'c.gif']) ix.put(`여행/${n}`, f(n, 5), 1)
    ix.put('여행/안쪽', d('안쪽'), 1)
    ix.put('여행/안쪽/deep.jpg', f('deep.jpg'), 1)
    expect(ix.previewOf('여행', 4).map((i) => i.path)).toEqual(['여행/a.mp4', '여행/b2.jpg', '여행/b10.jpg', '여행/c.gif'])
    expect(ix.previewOf('여행', 4)[0]).toEqual({ path: '여행/a.mp4', size: 5, modTime: '2026-01-01T00:00:00Z' })
    expect(ix.previewOf('여행/안쪽', 4).map((i) => i.path)).toEqual(['여행/안쪽/deep.jpg'])
  })

  it('previews nothing for a folder without pictures, an unknown folder, or names the drive does not show', () => {
    const ix = new NameIndex()
    ix.put('문서/a.txt', f('a.txt'), 1)
    ix.put('문서/con.jpg', f('con.jpg'), 1)
    ix.put('문서/사진.jpg', d('사진.jpg'), 1)
    expect(ix.previewOf('문서', 4)).toEqual([])
    expect(ix.previewOf('없음', 4)).toEqual([])
    expect(ix.previewOf('', 4)).toEqual([])
  })
})

describe('NameIndex: a folder with no pictures of its own takes them from its subfolders (v13.1 A4)', () => {
  const build = (files: string[], dirs: string[] = []): NameIndex => {
    const ix = new NameIndex()
    for (const p of dirs) ix.put(p, d(p.slice(p.lastIndexOf('/') + 1)), 1)
    for (const p of files) ix.put(p, f(p.slice(p.lastIndexOf('/') + 1), 5), 1)
    return ix
  }
  const paths = (ix: NameIndex, dir: string, max = 4): string[] => ix.previewDeep(dir, max).map((i) => i.path)

  it('keeps a folder\'s own pictures when it has any', () => {
    const ix = build(['A/a.jpg', 'A/B/b.jpg'], ['A', 'A/B'])
    expect(paths(ix, 'A')).toEqual(['A/a.jpg'])
  })

  it('shows what is in the inner folder of a double folder, and of a triple folder', () => {
    const double = build(['사진/사진/a.jpg', '사진/사진/b.jpg'], ['사진', '사진/사진'])
    expect(paths(double, '사진')).toEqual(['사진/사진/a.jpg', '사진/사진/b.jpg'])
    const triple = build(['사진/사진/사진/a.jpg'], ['사진', '사진/사진', '사진/사진/사진'])
    expect(paths(triple, '사진')).toEqual(['사진/사진/사진/a.jpg'])
  })

  it('takes the nearest first: depth 1 (in name order) before depth 2, up to four', () => {
    const ix = build(
      ['F/b/1.jpg', 'F/b/2.jpg', 'F/a/x/deep.jpg', 'F/c/3.jpg', 'F/c/4.jpg', 'F/c/5.jpg', 'F/a/own.png'],
      ['F', 'F/a', 'F/b', 'F/c', 'F/a/x']
    )
    expect(paths(ix, 'F')).toEqual(['F/a/own.png', 'F/b/1.jpg', 'F/b/2.jpg', 'F/c/3.jpg'])
    expect(paths(ix, 'F', 2)).toEqual(['F/a/own.png', 'F/b/1.jpg'])
  })

  it('fills from depth 2 only when depth 1 gave less than four, and does not look deeper', () => {
    const ix = build(['G/a/1.jpg', 'G/b/y/2.jpg', 'G/a/z/3.jpg', 'G/a/z/w/too-deep.jpg'], ['G', 'G/a', 'G/b', 'G/b/y', 'G/a/z', 'G/a/z/w'])
    expect(paths(ix, 'G')).toEqual(['G/a/1.jpg', 'G/a/z/3.jpg', 'G/b/y/2.jpg'])
  })

  it('shows nothing for an unknown folder or one with no pictures anywhere near', () => {
    const ix = build(['H/a/b/c/deep.jpg', 'H/a/note.txt'], ['H', 'H/a', 'H/a/b', 'H/a/b/c'])
    expect(paths(ix, 'H')).toEqual([])
    expect(paths(ix, '없음')).toEqual([])
    expect(ix.previewDeep('H', 0)).toEqual([])
  })
})
