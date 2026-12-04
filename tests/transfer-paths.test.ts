import { describe, expect, it } from 'vitest'
import { isDownloadItems, isVaultPath } from '../src/main/transfer/paths'

describe('isDownloadItems (D19)', () => {
  it('accepts a list of items below the top of the vault, each with a boolean isDir', () => {
    expect(isDownloadItems([{ path: 'a.txt', isDir: false }])).toBe(true)
    expect(isDownloadItems([{ path: '사진/2024 여행', isDir: true }, { path: 'a/b:c.txt', isDir: false }])).toBe(true)
  })

  it('refuses the empty path: that would be the whole vault, which the screen never asks for', () => {
    expect(isDownloadItems([{ path: '', isDir: true }])).toBe(false)
    expect(isDownloadItems([{ path: 'a.txt', isDir: false }, { path: '', isDir: true }])).toBe(false)
  })

  it('refuses an isDir that is not a boolean', () => {
    for (const isDir of [undefined, null, 0, 1, 'true', 'false', {}]) {
      expect(isDownloadItems([{ path: 'a', isDir }]), String(isDir)).toBe(false)
    }
  })

  it('refuses bad vault paths, items that are not objects and anything that is not a list', () => {
    for (const path of ['..', 'a/../b', 'a\\b', '/a', 'a/', 7, undefined, null]) {
      expect(isDownloadItems([{ path, isDir: false }]), String(path)).toBe(false)
    }
    for (const items of [undefined, null, 'a', {}, { path: 'a', isDir: false }, [null], [undefined], ['a'], [7]]) {
      expect(isDownloadItems(items), JSON.stringify(items)).toBe(false)
    }
  })

  it('accepts an empty list (the queue makes no batch from it)', () => {
    expect(isDownloadItems([])).toBe(true)
  })
})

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
