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

  it('move carries the children of a folder that has no entry of its own', () => {
    const ix = new NameIndex()
    ix.put('a/x.txt', f('x.txt'), 1) // 'a' itself was never put (filled by fitFolder before its parent)
    expect(ix.move('a', 'b', 2)).toBe(true)
    expect(paths(ix.search('x.txt', never))).toEqual(['b/x.txt'])
    expect(ix.size).toBe(1)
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
