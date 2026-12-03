import { describe, expect, it } from 'vitest'
import { listFailed, mkdirFailed, withoutIds } from '../src/main/upload/pickerErrors'

// A Drive file id (33 characters) and an rclone crypt name (26), as Google's and rclone's error text can carry them.
const ID = '1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV'
const ENCRYPTED = 'p0e52nreeaj0a5ea7s64m4j72s'

describe('withoutIds', () => {
  it('turns a Drive file id or an encrypted name into …', () => {
    expect(withoutIds(`googleapi: Error 404: File not found: ${ID}., notFound`)).toBe(
      'googleapi: Error 404: File not found: …., notFound'
    )
    expect(withoutIds(`vault/${ENCRYPTED}/x: directory not found`)).toBe('vault/…/x: directory not found')
    expect(withoutIds('ab_cd-ef'.repeat(4))).toBe('…')
  })

  it("keeps words shorter than 25, Google's reason codes and Korean names", () => {
    const text = 'error in ListJSON: directory not found (userRateLimitExceeded) 사진/2024 여행'
    expect(withoutIds(text)).toBe(text)
    expect(withoutIds('a'.repeat(24))).toBe('a'.repeat(24))
    expect(withoutIds('a'.repeat(25))).toBe('…')
  })
})

describe("the picker's folder failures", () => {
  it("say what failed, with rclone's reason and no id in it (handle() logs them)", () => {
    expect(listFailed('error in ListJSON: directory not found')).toBe(
      '폴더 목록을 읽지 못했습니다: error in ListJSON: directory not found'
    )
    expect(listFailed(`googleapi: Error 404: File not found: ${ID}., notFound`)).toBe(
      '폴더 목록을 읽지 못했습니다: googleapi: Error 404: File not found: …., notFound'
    )
    expect(mkdirFailed(`googleapi: Error 404: File not found: ${ID}., notFound`)).toBe(
      '폴더를 만들지 못했습니다: googleapi: Error 404: File not found: …., notFound'
    )
  })
})
