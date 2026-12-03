import { describe, expect, it } from 'vitest'
import { itemsLabel, moveLine, partialMoveLine, pickedLine, stemRange } from '../src/renderer/src/screens/browserView'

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

describe('itemsLabel', () => {
  it('names one item, or the first and how many more', () => {
    expect(itemsLabel(['a.jpg'])).toBe('a.jpg')
    expect(itemsLabel(['a.jpg', 'b', 'c'])).toBe('a.jpg 외 2개')
  })
})

describe('pickedLine', () => {
  it('counts the picked rows', () => {
    expect(pickedLine(1200)).toBe('1,200개 고름')
  })
})

describe('partialMoveLine', () => {
  it('says how many moved and what did not', () => {
    expect(partialMoveLine({ moved: 2, total: 5, failed: { name: 'c.txt', error: '없음' } })).toBe(
      '5개 중 2개를 옮겼습니다. 옮기지 못한 것: c.txt — 없음'
    )
  })
})
