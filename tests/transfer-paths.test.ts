import { describe, expect, it } from 'vitest'
import { isVaultPath } from '../src/main/transfer/paths'

describe('isVaultPath', () => {
  it('accepts the root and plain folder paths', () => {
    for (const p of ['', 'a', '사진/2024 여행', 'a/b/c.txt', '.config/x', 'a..b/...c', 'NFD 이름/계약서.pdf']) {
      expect(isVaultPath(p), p).toBe(true)
    }
  })

  it('rejects dot segments, backslashes, drive letters and non-strings', () => {
    for (const p of ['.', '..', '../x', 'a/./b', 'a/../b', 'a/..', '/a', 'a/', 'a//b', 'a\\b', '..\\x', 'C:', 'C:/x', 'gcrypt:a']) {
      expect(isVaultPath(p), p).toBe(false)
    }
    for (const p of [undefined, null, 1, {}, ['a'], true]) {
      expect(isVaultPath(p), String(p)).toBe(false)
    }
  })
})
