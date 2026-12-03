import { describe, expect, it } from 'vitest'
import { BAD_LOCAL_PATHS, checkLocalPaths, formBatches, isAbsoluteWindowsPath, isDriveRoot } from '../src/main/transfer/batches'

const base = (p: string): string => p.split(/[\\/]/).pop() as string

describe('formBatches', () => {
  it('splits picks whose names pair (a.txt, A.TXT) into two batches', () => {
    let n = 0
    const batches = formBatches('up', ['C:\\x\\a.txt', 'C:\\y\\A.TXT', 'C:\\x\\b.txt'], '/v', base, 5, () => `id${++n}`)
    expect(batches.map((b) => b.sources)).toEqual([['C:\\x\\a.txt', 'C:\\x\\b.txt'], ['C:\\y\\A.TXT']])
    expect(batches.map((b) => b.id)).toEqual(['id1', 'id2'])
    expect(batches[0].createdAt).toBe(5)
    expect(batches[0].status).toBe('waiting')
  })

  it('names a batch "a.txt 외 2개"', () => {
    const [b] = formBatches('up', ['C:\\a.txt', 'C:\\b.txt', 'C:\\c.txt'], '/v', base, 0, () => 'i')
    expect(b.name).toBe('a.txt 외 2개')
  })

  it('names a single-item batch by its name', () => {
    const [b] = formBatches('up', ['C:\\a.txt'], '/v', base, 0, () => 'i')
    expect(b.name).toBe('a.txt')
  })
})

describe('checkLocalPaths', () => {
  it('rejects a string, an empty array, a relative path, a path with NUL', () => {
    for (const bad of ['C:\\a', [], ['a\\b'], ['C:\\a\u0000b'], [1], undefined, null]) {
      expect(() => checkLocalPaths(bad)).toThrow(BAD_LOCAL_PATHS)
    }
  })

  it('accepts C:\\a and \\\\server\\share\\x', () => {
    expect(checkLocalPaths(['C:\\a', '\\\\server\\share\\x', 'C:/a/b'])).toEqual(['C:\\a', '\\\\server\\share\\x', 'C:/a/b'])
  })

  it('drops a duplicate that differs only in case', () => {
    expect(checkLocalPaths(['C:\\Foo', 'c:\\foo', 'C:\\bar'])).toEqual(['C:\\Foo', 'C:\\bar'])
  })

  it('refuses F:\\ with 드라이브 전체(F:\\)는 올릴 수 없습니다.', () => {
    expect(() => checkLocalPaths(['C:\\a', 'F:\\'])).toThrow('드라이브 전체(F:\\)는 올릴 수 없습니다.')
    expect(() => checkLocalPaths(['\\\\server\\share\\'])).toThrow('드라이브 전체(\\\\server\\share\\)는 올릴 수 없습니다.')
  })
})

describe('isDriveRoot / isAbsoluteWindowsPath', () => {
  it('recognizes roots', () => {
    for (const r of ['F:\\', 'F:/', 'F:', '\\\\server\\share', '\\\\server\\share\\']) expect(isDriveRoot(r)).toBe(true)
    for (const r of ['F:\\a', '\\\\server\\share\\x']) expect(isDriveRoot(r)).toBe(false)
  })
  it('recognizes absolute paths', () => {
    expect(isAbsoluteWindowsPath('C:\\a')).toBe(true)
    expect(isAbsoluteWindowsPath('\\\\s\\h\\x')).toBe(true)
    expect(isAbsoluteWindowsPath('a\\b')).toBe(false)
    expect(isAbsoluteWindowsPath('C:\\a\u0000')).toBe(false)
  })
})
