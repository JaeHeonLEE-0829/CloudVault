import { describe, expect, it } from 'vitest'
import { formatBytes } from '../src/renderer/src/format'
import {
  ancestorsOf,
  itemsLine,
  problemText,
  targetLine
} from '../src/renderer/src/screens/pickerView'

describe('itemsLine', () => {
  it('shows one name with the size still being counted', () => {
    expect(itemsLine(['메모.txt'], 1, 'counting')).toBe('올릴 것: 메모.txt (계산 중…)')
  })

  it('shows the first name, the rest and the size', () => {
    const bytes = 12.3 * 1024 ** 3
    expect(itemsLine(['사진 2024', 'a', 'b'], 45, { files: 120, bytes })).toBe(
      `올릴 것: 사진 2024 외 44개 (${formatBytes(bytes)})`
    )
  })

  it('has no brackets without a size', () => {
    expect(itemsLine(['메모.txt'], 1, null)).toBe('올릴 것: 메모.txt')
    expect(itemsLine(['a', 'b'], 2, null)).toBe('올릴 것: a 외 1개')
  })
})

describe('targetLine', () => {
  it('names the folder and the count', () => {
    expect(targetLine('사진/2024', 45)).toBe('‘사진/2024’에 45개를 올립니다.')
  })
  it('calls the top of the vault by its name', () => {
    expect(targetLine('', 1)).toBe('‘보관함 맨 위’에 1개를 올립니다.')
  })
})

describe('ancestorsOf', () => {
  it('lists the top and every folder above', () => {
    expect(ancestorsOf('a/b/c')).toEqual(['', 'a', 'a/b'])
    expect(ancestorsOf('a')).toEqual([''])
    expect(ancestorsOf('')).toEqual([])
  })
})

describe('problemText', () => {
  it('says what to do for each problem', () => {
    expect(problemText('login-expired')).toBe(
      'Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [다시 시도]를 누르세요.'
    )
    expect(problemText('no-vault')).toBe('보관함이 아직 없습니다 — ‘연결 설정’에서 만든 뒤 [다시 시도]를 누르세요.')
    expect(problemText('no-drive')).toBe(
      'Google Drive 가 연결되어 있지 않습니다 — ‘연결 설정’에서 연결한 뒤 [다시 시도]를 누르세요.'
    )
  })
})
