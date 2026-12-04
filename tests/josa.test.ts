// The particle that follows a quoted name (spec 2.5 D89): one rule for 로/으로 and 을/를.
import { describe, expect, it } from 'vitest'
import { withEul, withRo } from '../src/shared/josa'
import { withRo as withRoOfBrowserView } from '../src/renderer/src/screens/browserView'

describe('withRo', () => {
  it('gives the results of v10.1 (the function only moved)', () => {
    expect(withRo('받는 곳')).toBe('‘받는 곳’으로')
    expect(withRo('문서')).toBe('‘문서’로')
    expect(withRo('물')).toBe('‘물’로')
    expect(withRo('달')).toBe('‘달’로')
    expect(withRo('집')).toBe('‘집’으로')
    expect(withRo('하위 40')).toBe('‘하위 40’으로')
    expect(withRo('하위 41')).toBe('‘하위 41’로')
    expect(withRo('Photos')).toBe('‘Photos’(으)로')
    expect(withRo('')).toBe('‘보관함’으로')
    const byDigit = ['으로', '로', '로', '으로', '로', '로', '으로', '로', '로', '로']
    byDigit.forEach((p, d) => expect(withRo(`a${d}`)).toBe(`‘a${d}’${p}`))
  })

  it('is the one the vault screen uses', () => {
    expect(withRoOfBrowserView).toBe(withRo)
  })
})

describe('withEul', () => {
  it('a final consonant takes 을 (ㄹ too), none takes 를', () => {
    expect(withEul('사진')).toBe('‘사진’을')
    expect(withEul('받는 곳')).toBe('‘받는 곳’을')
    expect(withEul('물')).toBe('‘물’을')
    expect(withEul('문서')).toBe('‘문서’를')
    expect(withEul('폴더')).toBe('‘폴더’를')
    expect(withEul('새 폴더 가')).toBe('‘새 폴더 가’를')
  })

  it('reads a last digit aloud: 영 일 삼 육 칠 팔 -> 을, 이 사 오 구 -> 를', () => {
    const byDigit = ['을', '을', '를', '을', '를', '를', '을', '을', '을', '를']
    byDigit.forEach((p, d) => expect(withEul(`하위 4${d}`)).toBe(`‘하위 4${d}’${p}`))
  })

  it('any other last character takes 을(를): a file name with an extension, Latin letters, a bracket', () => {
    expect(withEul('영상01.mkv')).toBe('‘영상01.mkv’을(를)')
    expect(withEul('Photos')).toBe('‘Photos’을(를)')
    expect(withEul('사진 (2)')).toBe('‘사진 (2)’을(를)')
    expect(withEul('ㄱ')).toBe('‘ㄱ’을(를)')
  })

  it("an empty name is the vault's top", () => {
    expect(withEul('')).toBe('‘보관함’을')
  })
})
