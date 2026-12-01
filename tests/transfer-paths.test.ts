import { describe, expect, it } from 'vitest'
import { isVaultPath } from '../src/main/transfer/paths'

describe('isVaultPath', () => {
  it('accepts the root and plain folder paths', () => {
    for (const p of ['', 'a', '사진/2024 여행', 'a/b/c.txt', '.config/x', 'a..b/...c', 'NFD 이름/계약서.pdf']) {
      expect(isVaultPath(p), p).toBe(true)
    }
  })

  it('accepts names with a colon: the vault came from MEGA, whose names may contain one', () => {
    // The queue puts the remote in front of every vault path, so rclone reads only that first ':' as the separator.
    for (const p of ['회의: 2024.txt', '사진/12:30 일출.jpg', 'a:b/c', 'C:', 'C:/x', 'gcrypt:a', ':', 'x/:/y']) {
      expect(isVaultPath(p), p).toBe(true)
    }
  })

  it('rejects dot segments, backslashes, empty segments and non-strings', () => {
    for (const p of ['.', '..', '../x', 'a/./b', 'a/../b', 'a/..', '/a', 'a/', 'a//b', 'a\\b', '..\\x', 'C:\\x', '/']) {
      expect(isVaultPath(p), p).toBe(false)
    }
    for (const p of [undefined, null, 1, {}, ['a'], true]) {
      expect(isVaultPath(p), String(p)).toBe(false)
    }
  })
})
