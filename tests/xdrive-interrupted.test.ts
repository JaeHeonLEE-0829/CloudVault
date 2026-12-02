import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cacheDirs, judge, quarantine, QuarantineError, removeQuarantine, scanCache } from '../src/main/vault/interrupted'

// The shapes rclone 1.76 wrote on 2026-12-02 (spec appendix).
const OPEN = { ModTime: '2026-12-02T09:57:03+09:00', ATime: '2026-12-02T09:57:03+09:00', Size: 0, Rs: null, Fingerprint: '', Dirty: true }
const CLOSED = { ModTime: 'x', ATime: 'x', Size: 6291456, Rs: [{ Pos: 0, Size: 6291456 }], Fingerprint: '', Dirty: true }
const UPLOADED = { ...CLOSED, Fingerprint: '6291456,2026-12-02 00:59:21 +0000 UTC', Dirty: false }

function cache(entries: Record<string, { meta: unknown | string; size?: number }>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-interrupted-'))
  const dirs = cacheDirs(path.join(root, 'cache'), 'gcrypt')
  for (const [rel, e] of Object.entries(entries)) {
    fs.mkdirSync(path.dirname(path.join(dirs.meta, rel)), { recursive: true })
    fs.writeFileSync(path.join(dirs.meta, rel), typeof e.meta === 'string' ? e.meta : JSON.stringify(e.meta))
    if (e.size !== undefined) {
      fs.mkdirSync(path.dirname(path.join(dirs.files, rel)), { recursive: true })
      fs.writeFileSync(path.join(dirs.files, rel), Buffer.alloc(e.size, 0x41))
    }
  }
  return { root, dirs }
}

describe('judge', () => {
  it('calls a never-closed file with bytes in the cache interrupted', () => {
    expect(judge(OPEN, 8388608)).toBe('interrupted')
    expect(judge({ ...OPEN, Rs: [] }, 20971520)).toBe('interrupted')
  })
  it('leaves everything that is whole', () => {
    expect(judge(CLOSED, 6291456)).toBe('leave')              // closed, waiting for its upload
    expect(judge(UPLOADED, 6291456)).toBe('leave')            // already in the vault
    expect(judge(OPEN, 0)).toBe('leave')                      // a new empty file
    expect(judge(OPEN, undefined)).toBe('leave')              // a record without a cache file
    expect(judge({ ...CLOSED, Rs: [{ Pos: 0, Size: 100 }] }, 6291456)).toBe('leave')   // an existing file being edited
  })
  it('does not judge what it can not read', () => {
    expect(judge('nonsense', 5)).toBe('unknown')
    expect(judge({ Size: 0, Rs: null }, 5)).toBe('unknown')
    expect(judge(null, 5)).toBe('unknown')
  })
})

describe('scanCache and quarantine', () => {
  it('finds only the interrupted files, in sub-folders and with an .asar name too', () => {
    const { dirs } = cache({
      '애니/영상09.mkv': { meta: OPEN, size: 4096 },
      'game/resources/app.asar': { meta: OPEN, size: 2048 },
      '애니/영상01.mkv': { meta: CLOSED, size: 6291456 },
      'done.bin': { meta: UPLOADED, size: 6291456 },
      'empty.txt': { meta: OPEN, size: 0 },
      'broken.bin': { meta: '{not json', size: 10 }
    })
    const scan = scanCache(dirs)
    // A fixed collation: under a Korean default locale Hangul sorts before Latin.
    expect(scan.interrupted.sort((a, b) => a.rel.localeCompare(b.rel, 'en'))).toEqual([{ rel: 'game/resources/app.asar', size: 2048 }, { rel: '애니/영상09.mkv', size: 4096 }])
    expect(scan.unknown).toEqual(['broken.bin'])
  })
  it('a cache that does not exist yet has nothing', () => {
    expect(scanCache(cacheDirs(path.join(os.tmpdir(), 'cloudvault-no-such-cache'), 'gcrypt'))).toEqual({ interrupted: [], unknown: [] })
  })
  it('moves the cache file and its record away and leaves the rest', () => {
    const { root, dirs } = cache({ '애니/영상09.mkv': { meta: OPEN, size: 4096 }, '애니/영상01.mkv': { meta: CLOSED, size: 6291456 } })
    const into = path.join(root, 'xdrive-interrupted')
    const moved = quarantine(dirs, scanCache(dirs), into, '20261202-095700', 777)
    expect(moved).toEqual([{ path: '애니/영상09.mkv', size: 4096, at: 777 }])
    expect(fs.existsSync(path.join(dirs.files, '애니/영상09.mkv'))).toBe(false)
    expect(fs.existsSync(path.join(dirs.meta, '애니/영상09.mkv'))).toBe(false)
    expect(fs.statSync(path.join(into, '20261202-095700', 'vfs', '애니/영상09.mkv')).size).toBe(4096)
    expect(fs.existsSync(path.join(into, '20261202-095700', 'vfsMeta', '애니/영상09.mkv'))).toBe(true)
    expect(fs.existsSync(path.join(dirs.files, '애니/영상01.mkv'))).toBe(true)
    expect(scanCache(dirs).interrupted).toEqual([])
    removeQuarantine(into)
    expect(fs.existsSync(into)).toBe(false)
  })
  it('throws when a file can not be moved, so that the caller does not connect the drive', () => {
    const { root, dirs } = cache({ 'a.bin': { meta: OPEN, size: 10 } })
    const into = path.join(root, 'blocked')
    fs.writeFileSync(into, 'a file where the folder should be')
    expect(() => quarantine(dirs, scanCache(dirs), into, 's', 1)).toThrow()
    expect(fs.existsSync(path.join(dirs.files, 'a.bin'))).toBe(true)
  })
  it('says which files it had already moved when a later one can not be moved', () => {
    const { root, dirs } = cache({ 'a.bin': { meta: OPEN, size: 10 }, 'sub/b.bin': { meta: OPEN, size: 10 } })
    const into = path.join(root, 'q')
    fs.mkdirSync(path.join(into, 's', 'vfs'), { recursive: true })
    fs.writeFileSync(path.join(into, 's', 'vfs', 'sub'), 'a file where a folder is needed')
    let err: unknown
    try {
      quarantine(dirs, { interrupted: [{ rel: 'a.bin', size: 10 }, { rel: 'sub/b.bin', size: 10 }], unknown: [] }, into, 's', 5)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(QuarantineError)
    expect((err as QuarantineError).moved).toEqual([{ path: 'a.bin', size: 10, at: 5 }])
    expect(fs.existsSync(path.join(dirs.files, 'sub/b.bin'))).toBe(true)
  })
  it('counts a file as moved once its cache file is out, even when its record can not follow', () => {
    const { root, dirs } = cache({ 'a.bin': { meta: OPEN, size: 10 } })
    const into = path.join(root, 'q')
    fs.mkdirSync(path.join(into, 's'), { recursive: true })
    fs.writeFileSync(path.join(into, 's', 'vfsMeta'), 'a file where a folder is needed')
    let err: unknown
    try {
      quarantine(dirs, scanCache(dirs), into, 's', 5)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(QuarantineError)
    // Without its cache file rclone has nothing to upload: the user has to be told to copy it again.
    expect((err as QuarantineError).moved).toEqual([{ path: 'a.bin', size: 10, at: 5 }])
    expect(fs.existsSync(path.join(dirs.files, 'a.bin'))).toBe(false)
    expect(fs.existsSync(path.join(into, 's', 'vfs', 'a.bin'))).toBe(true)
    // The original reason stays readable.
    const { message, cause } = err as Error
    expect(message).toContain('a.bin')
    expect(message).toContain((cause as Error).message)
  })
})
