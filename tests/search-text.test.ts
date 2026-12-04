import { describe, expect, it } from 'vitest'
import { matchesWords, nameKey, queryWords } from '../src/shared/searchText'

describe('search text', () => {
  it('folds width, case and Unicode form', () => {
    expect(nameKey('ＡＢＣ')).toBe('abc')
    expect(nameKey('한글'.normalize('NFD'))).toBe('한글')
  })

  it('splits a query into folded words', () => {
    expect(queryWords('  Photo  바다 ')).toEqual(['photo', '바다'])
    expect(queryWords('   ')).toEqual([])
  })

  it('matches only when every word is in the key', () => {
    expect(matchesWords('2024 바다 photo.jpg', ['photo', '바다'])).toBe(true)
    expect(matchesWords('2024 바다.jpg', ['photo', '바다'])).toBe(false)
  })
})
