import { describe, expect, it } from 'vitest'
import { applyVaultMove, lookUp, type DownloadRecord } from '../src/main/downloads'

const rec = (path: string, isDir: boolean, local: string): DownloadRecord => ({ path, isDir, local, at: 1 })

describe('download records follow a move in the vault (v13.1)', () => {
  const list = [rec('a/x.jpg', false, 'C:\\got\\x.jpg'), rec('a/sub', true, 'C:\\got\\sub'), rec('b/y.jpg', false, 'C:\\got\\y.jpg')]

  it('a moved file keeps its place on the PC under its new vault path', () => {
    const next = applyVaultMove(list, 'a/x.jpg', 'b/x (1).jpg')
    expect(next.map((r) => r.path).sort()).toEqual(['a/sub', 'b/x (1).jpg', 'b/y.jpg'])
    expect(lookUp(next, 'b/x (1).jpg')?.local).toBe('C:\\got\\x.jpg')
    expect(lookUp(next, 'a/x.jpg')).toBeNull()
  })

  it('a moved folder takes the records of it and of what is under it', () => {
    const deep = [...list, rec('a/sub/in/z.png', false, 'D:\\z.png')]
    const next = applyVaultMove(deep, 'a', 'c/a')
    expect(next.map((r) => r.path).sort()).toEqual(['b/y.jpg', 'c/a/sub', 'c/a/sub/in/z.png', 'c/a/x.jpg'])
    expect(lookUp(next, 'c/a/sub/pic.jpg')?.local).toBe('C:\\got\\sub\\pic.jpg')
  })

  it('a name that only starts alike is not concerned', () => {
    const next = applyVaultMove([rec('ab/x', false, 'C:\\x')], 'a', 'z')
    expect(next.map((r) => r.path)).toEqual(['ab/x'])
  })

  it('an older record at the new path gives way to the moved one', () => {
    const next = applyVaultMove(list, 'a/x.jpg', 'b/y.jpg')
    expect(next.filter((r) => r.path === 'b/y.jpg')).toEqual([rec('b/y.jpg', false, 'C:\\got\\x.jpg')])
  })

  it('answers the same list when nothing is concerned', () => {
    expect(applyVaultMove(list, 'q', 'r')).toBe(list)
    expect(applyVaultMove(list, 'a', 'a')).toBe(list)
    expect(applyVaultMove(list, '', 'r')).toBe(list)
  })
})
