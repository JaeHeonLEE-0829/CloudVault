import { describe, expect, it } from 'vitest'
import { prepareUploadPaths, preparedNote } from '../src/main/upload/uploadPaths'

describe('prepareUploadPaths (mount X:)', () => {
  it('counts out paths on the vault drive', () => {
    const p = prepareUploadPaths(['X:\\사진\\a.jpg', 'C:\\b.txt'], 'X:')
    expect(p).toEqual({ paths: ['C:\\b.txt'], excludedVault: 1, excludedRoots: [] })
  })
  it('x:\\ in lower case counts too', () => {
    expect(prepareUploadPaths(['x:\\a.txt', 'x:/b.txt'], 'X:').excludedVault).toBe(2)
    expect(prepareUploadPaths(['x:\\a.txt'], 'X:\\').paths).toEqual([])
  })
  it('F:\\ goes to excludedRoots', () => {
    const p = prepareUploadPaths(['F:\\', 'C:\\b.txt'], 'X:')
    expect(p.paths).toEqual(['C:\\b.txt'])
    expect(p.excludedRoots).toEqual(['F:\\'])
    expect(p.excludedVault).toBe(0)
  })
  it('\\\\srv\\share\\x is kept', () => {
    expect(prepareUploadPaths(['\\\\srv\\share\\x'], 'X:').paths).toEqual(['\\\\srv\\share\\x'])
  })
  it('duplicates differing only in case are dropped, first kept', () => {
    expect(prepareUploadPaths(['C:\\A.txt', 'c:\\a.TXT', 'C:\\b'], 'X:').paths).toEqual(['C:\\A.txt', 'C:\\b'])
  })
  it('relative paths are dropped', () => {
    expect(prepareUploadPaths(['a.txt', '..\\b', 'C:rel', 'C:\\ok'], 'X:').paths).toEqual(['C:\\ok'])
  })
  it('preparedNote texts', () => {
    const base = { paths: [], excludedVault: 0, excludedRoots: [] as string[] }
    expect(preparedNote(base)).toBeUndefined()
    expect(preparedNote({ ...base, excludedVault: 1 })).toBe('이미 보관함에 있는 항목 1개는 뺐습니다.')
    expect(preparedNote({ ...base, excludedRoots: ['F:\\'] })).toBe('드라이브 전체(F:\\)는 올릴 수 없어 뺐습니다.')
    expect(preparedNote({ ...base, excludedVault: 2, excludedRoots: ['F:\\'] })).toBe(
      '이미 보관함에 있는 항목 2개는 뺐습니다. 드라이브 전체(F:\\)는 올릴 수 없어 뺐습니다.'
    )
  })
})
