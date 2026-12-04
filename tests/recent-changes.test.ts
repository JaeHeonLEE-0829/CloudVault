import { describe, expect, it } from 'vitest'
import { RECENT_MS, RecentChanges } from '../src/main/vault/recentChanges'
import type { DirEntry } from '../src/shared/types'

const dir = (path: string): DirEntry => ({ name: path.slice(path.lastIndexOf('/') + 1), path, isDir: true, size: 0, modTime: '' })
const file = (path: string, size = 1): DirEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  isDir: false,
  size,
  modTime: '2026-01-01T00:00:00Z'
})

function make() {
  let t = 1_000_000
  const rc = new RecentChanges(() => t)
  return { rc, tick: (ms: number) => (t += ms) }
}

const names = (l: DirEntry[]): string[] => l.map((e) => e.name)

describe('RecentChanges', () => {
  it('a new folder missing from the listing is shown until the listing has it', () => {
    const { rc } = make()
    rc.record({ kind: 'add', entry: dir('a/new') })
    expect(names(rc.apply('a', [file('a/x')]))).toEqual(['new', 'x'])
    // The listing has it now: the fact is dropped, so a later listing without it does not get it back.
    expect(names(rc.apply('a', [dir('a/new'), file('a/x')]))).toEqual(['new', 'x'])
    expect(names(rc.apply('a', [file('a/x')]))).toEqual(['x'])
  })

  it('nothing is added after 2 minutes', () => {
    const { rc, tick } = make()
    rc.record({ kind: 'add', entry: dir('a/new') })
    tick(RECENT_MS - 1)
    expect(names(rc.apply('a', []))).toEqual(['new'])
    tick(1)
    expect(names(rc.apply('a', []))).toEqual([])
  })

  it('a rename shows the new name with the old entry data', () => {
    const { rc } = make()
    rc.seen([file('a/old.txt', 5)])
    rc.record({ kind: 'move', from: 'a/old.txt', to: 'a/new.txt', isDir: false })
    const l = rc.apply('a', [file('a/old.txt', 5)])
    expect(l).toEqual([file('a/new.txt', 5)])
  })

  it('a move hides the item in the old folder and shows it in the new one', () => {
    const { rc } = make()
    rc.seen([file('a/f.txt', 7)])
    rc.record({ kind: 'move', from: 'a/f.txt', to: 'b/f.txt', isDir: false })
    expect(rc.apply('a', [file('a/f.txt', 7), file('a/g.txt')]).map((e) => e.path)).toEqual(['a/g.txt'])
    const inB = rc.apply('b', [])
    expect(inB).toHaveLength(1)
    expect(inB[0].path).toBe('b/f.txt')
    expect(inB[0].size).toBe(7)
    // A move to the top.
    rc.record({ kind: 'move', from: 'b/f.txt', to: 'f.txt', isDir: false })
    expect(rc.apply('', []).map((e) => e.path)).toEqual(['f.txt'])
  })

  it('a sent delete stays hidden while the listing still has it', () => {
    const { rc, tick } = make()
    rc.record({ kind: 'remove', path: 'a/gone', isDir: true })
    expect(names(rc.apply('a', [dir('a/gone'), dir('a/stay')]))).toEqual(['stay'])
    expect(names(rc.apply('a', [dir('a/gone'), dir('a/stay')]))).toEqual(['stay'])
    // Once a listing is without it the fact is dropped.
    expect(names(rc.apply('a', [dir('a/stay')]))).toEqual(['stay'])
    expect(names(rc.apply('a', [dir('a/gone'), dir('a/stay')]))).toEqual(['gone', 'stay'])
    // After 2 minutes a still-listed item is shown again.
    rc.record({ kind: 'remove', path: 'a/stay', isDir: true })
    tick(RECENT_MS)
    expect(names(rc.apply('a', [dir('a/stay')]))).toEqual(['stay'])
  })

  it('a dirsOnly listing gets folders only', () => {
    const { rc } = make()
    rc.record({ kind: 'add', entry: dir('a/newdir') })
    rc.record({ kind: 'add', entry: file('a/newfile') })
    expect(names(rc.apply('a', [dir('a/d')], true))).toEqual(['d', 'newdir'])
    // The file fact is untouched by the folders-only listing.
    expect(names(rc.apply('a', []))).toEqual(['newdir', 'newfile'])
  })

  it('stub data when nothing was seen', () => {
    const { rc } = make()
    rc.record({ kind: 'move', from: 'a/x', to: 'b/y', isDir: false })
    expect(rc.apply('b', [])).toEqual([{ name: 'y', path: 'b/y', isDir: false, size: 0, modTime: '' }])
  })

  it('the old folder listing fills in data that was never seen', () => {
    const { rc } = make()
    rc.record({ kind: 'move', from: 'a/x', to: 'b/y', isDir: false })
    rc.apply('a', [file('a/x', 9)])
    expect(rc.apply('b', [])[0].size).toBe(9)
  })

  it('folders first, then by name', () => {
    const { rc } = make()
    rc.record({ kind: 'add', entry: file('a/가') })
    rc.record({ kind: 'add', entry: dir('a/나') })
    expect(names(rc.apply('a', [file('a/b'), dir('a/z'), file('a/a')]))).toEqual([...['나', 'z', 'a', 'b', '가'].slice(0, 2), ...['가', 'a', 'b'].sort((x, y) => x.localeCompare(y, 'ko'))])
  })

  it('a listing no live fact concerns comes back as the same array', () => {
    const { rc, tick } = make()
    const listing = [file('b/z'), file('b/a')]
    expect(rc.apply('b', listing)).toBe(listing)
    rc.record({ kind: 'add', entry: dir('a/new') })
    expect(rc.apply('b', listing)).toBe(listing)
    // A folders-only listing of the folder says nothing about a file fact.
    rc.record({ kind: 'add', entry: file('c/f') })
    const only = [dir('c/d')]
    expect(rc.apply('c', only, true)).toBe(only)
    expect(rc.apply('a', listing)).not.toBe(listing)
    tick(RECENT_MS)
    expect(rc.apply('a', listing)).toBe(listing)
  })

  it('a move whose data is still a stub concerns the old folder', () => {
    const { rc } = make()
    rc.record({ kind: 'move', from: 'o/x', to: 'n/x', isDir: false })
    const old = [file('o/x', 7)]
    expect(rc.apply('o', old)).not.toBe(old)
    expect(rc.apply('n', []).find((e) => e.name === 'x')?.size).toBe(7)
  })

  it('clear forgets facts and what was seen', () => {
    const { rc } = make()
    rc.record({ kind: 'add', entry: dir('a/new') })
    rc.clear()
    expect(names(rc.apply('a', []))).toEqual([])
    rc.seen([file('d/f', 9)])
    rc.clear()
    rc.record({ kind: 'move', from: 'd/f', to: 'e/f', isDir: false })
    expect(rc.apply('e', []).find((e) => e.name === 'f')?.size).toBe(0)
  })

  it('seen keeps the newest 5,000', () => {
    const { rc } = make()
    const many: DirEntry[] = []
    for (let i = 0; i < 5_001; i++) many.push(file(`d/f${i}`, i + 1))
    rc.seen(many)
    rc.record({ kind: 'move', from: 'd/f0', to: 'e/f0', isDir: false })
    rc.record({ kind: 'move', from: 'd/f5000', to: 'e/f5000', isDir: false })
    const inE = rc.apply('e', [])
    expect(inE.find((e) => e.name === 'f0')?.size).toBe(0)
    expect(inE.find((e) => e.name === 'f5000')?.size).toBe(5001)
  })
})
