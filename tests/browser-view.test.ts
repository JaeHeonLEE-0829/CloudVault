import { describe, expect, it } from 'vitest'
import { moveLine, stemRange } from '../src/renderer/src/screens/browserView'

describe('stemRange', () => {
  it('selects a file name up to its last dot', () => {
    expect(stemRange('사진.jpg', false)).toEqual([0, 2])
    expect(stemRange('archive.tar.gz', false)).toEqual([0, 11])
  })
  it('selects everything when there is no usable dot, or for a folder', () => {
    expect(stemRange('.gitignore', false)).toEqual([0, 10])
    expect(stemRange('noext', false)).toEqual([0, 5])
    expect(stemRange('폴더.v2', true)).toEqual([0, 5])
  })
})

describe('moveLine', () => {
  it('says where and how many', () => {
    expect(moveLine('', 3)).toBe('‘보관함 맨 위’로 3개를 옮깁니다.')
    expect(moveLine('사진/2024', 1200)).toBe('‘사진/2024’로 1,200개를 옮깁니다.')
  })
})
