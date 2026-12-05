// v12.2 B: the thumbnails kept on this PC (a real temporary folder). File names are hashes, the store is limited and
// pruned oldest-used first, and no failure of it ever reaches the caller.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THUMB_STORE_MAX_BYTES, ThumbStore, thumbFileName, type ThumbStoreKey } from '../src/main/vault/thumbStore'

let tmp: string
let dir: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-thumbs-'))
  dir = path.join(tmp, 'thumbs')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const key = (over: Partial<ThumbStoreKey> = {}): ThumbStoreKey => ({
  path: '가족 사진/여름 휴가/바다.jpg',
  size: 1234,
  modTime: '2026-07-01T10:00:00Z',
  kind: 'tile',
  px: 128,
  ...over
})

/** A PNG data URL of `bytes` bytes of picture (the store keeps the bytes as they are). */
const url = (bytes: number, fill = 1): string => `data:image/png;base64,${Buffer.alloc(bytes, fill).toString('base64')}`

const files = (): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
const fileOf = (k: ThumbStoreKey): string => path.join(dir, thumbFileName(k))
/** Sets when a stored thumbnail was last used. */
const usedAt = (k: ThumbStoreKey, at: number): void => fs.utimesSync(fileOf(k), new Date(at), new Date(at))

describe('the file name of a stored thumbnail', () => {
  it('is a hash: 64 hex digits and .png, with nothing of the original name or path in it', () => {
    const name = thumbFileName(key())
    expect(name).toMatch(/^[0-9a-f]{64}\.png$/)
    for (const piece of ['가족', '사진', '여름', '휴가', '바다', 'jpg']) expect(name).not.toContain(piece)
    expect(thumbFileName(key())).toBe(name)
  })

  it('differs when the vault path, the size, the modified time or the thumbnail size differs', () => {
    const names = [
      key(),
      key({ path: '가족 사진/여름 휴가/바다 (2).jpg' }),
      key({ size: 1235 }),
      key({ modTime: '2026-07-01T10:00:01Z' }),
      key({ kind: 'small', px: 32 }),
      key({ kind: 'large', px: 256 }),
      key({ px: 192 }),
      // A tile and a preview of the same pixel size are two thumbnails.
      key({ kind: 'large', px: 128 })
    ].map(thumbFileName)
    expect(new Set(names).size).toBe(names.length)
  })

  it('the limit is 300 MB', () => {
    expect(THUMB_STORE_MAX_BYTES).toBe(300 * 1024 * 1024)
  })
})

describe('ThumbStore', () => {
  it('gives back what was put, under its key only', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), url(300))
    expect(files()).toEqual([thumbFileName(key())])
    expect(await store.get(key())).toBe(url(300))
    expect(await store.get(key({ modTime: 'other' }))).toBeNull()
    expect(await store.get(key({ px: 192 }))).toBeNull()
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })

  it('what is on the disk is the picture itself, and another store on the same folder finds it', async () => {
    const first = new ThumbStore(dir)
    await first.start()
    await first.put(key(), url(64, 7))
    expect(fs.readFileSync(fileOf(key())).equals(Buffer.alloc(64, 7))).toBe(true)
    // After a restart.
    const second = new ThumbStore(dir)
    await second.start()
    expect(await second.get(key())).toBe(url(64, 7))
    expect(await second.stats()).toEqual({ count: 1, bytes: 64 })
  })

  it('a missing thumbnail is null and makes no file', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    expect(await store.get(key())).toBeNull()
    expect(files()).toEqual([])
  })

  it('keeps only PNG data URLs, and never an empty picture', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), 'data:image/jpeg;base64,AAAA')
    await store.put(key({ px: 1 }), 'not a url')
    await store.put(key({ px: 2 }), 'data:image/png;base64,')
    expect(files()).toEqual([])
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 })
  })

  it('putting the same key twice keeps one file and counts it once', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), url(300))
    await store.put(key(), url(300))
    expect(files()).toHaveLength(1)
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })

  it('a write that passes the limit removes the longest unused first, down to the size to keep', async () => {
    const store = new ThumbStore(dir, { maxBytes: 1000, keepBytes: 700 })
    await store.start()
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' }), d = key({ path: 'd.jpg' })
    await store.put(a, url(300))
    await store.put(b, url(300))
    await store.put(c, url(300))
    usedAt(a, 1_000_000)
    usedAt(b, 2_000_000)
    usedAt(c, 3_000_000)
    expect(await store.stats()).toEqual({ count: 3, bytes: 900 })
    // 1,200 bytes with d: over the limit. a and b are the longest unused; two go to get to 700 or less.
    await store.put(d, url(300))
    await store.settled()
    expect(files()).toEqual([thumbFileName(c), thumbFileName(d)].sort())
    expect(await store.stats()).toEqual({ count: 2, bytes: 600 })
  })

  it('a thumbnail that was read counts as used then: it outlives older ones', async () => {
    let now = 5_000_000
    const store = new ThumbStore(dir, { maxBytes: 1000, keepBytes: 700, now: () => now })
    await store.start()
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' }), d = key({ path: 'd.jpg' })
    for (const k of [a, b, c]) await store.put(k, url(300))
    usedAt(a, 1_000_000)
    usedAt(b, 2_000_000)
    usedAt(c, 3_000_000)
    // a, the oldest, is shown again.
    expect(await store.get(a)).toBe(url(300))
    await store.settled()
    now = 6_000_000
    await store.put(d, url(300))
    await store.settled()
    expect(files()).toEqual([thumbFileName(a), thumbFileName(d)].sort())
  })

  it('start counts what is there, prunes a folder that is over the limit and removes half-written files', async () => {
    fs.mkdirSync(dir, { recursive: true })
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' })
    for (const k of [a, b, c]) fs.writeFileSync(fileOf(k), Buffer.alloc(400, 1))
    usedAt(a, 3_000_000)
    usedAt(b, 1_000_000)
    usedAt(c, 2_000_000)
    fs.writeFileSync(path.join(dir, `${'0'.repeat(64)}.tmp`), 'half')
    // Not the store's: neither counted nor ever removed.
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine')
    const store = new ThumbStore(dir, { maxBytes: 1000, keepBytes: 500 })
    await store.start()
    expect(files()).toEqual(['notes.txt', thumbFileName(a)].sort())
    expect(await store.stats()).toEqual({ count: 1, bytes: 400 })
  })

  it('does not read the folder on a write: the size is kept as a running total', async () => {
    const store = new ThumbStore(dir, { maxBytes: 100_000 })
    await store.start()
    const readdir = vi.spyOn(fs.promises, 'readdir')
    for (let i = 0; i < 20; i++) await store.put(key({ path: `${i}.jpg` }), url(100))
    for (let i = 0; i < 20; i++) expect(await store.get(key({ path: `${i}.jpg` }))).toBe(url(100))
    await store.settled()
    expect(readdir).not.toHaveBeenCalled()
    expect(await store.stats()).toEqual({ count: 20, bytes: 2000 })
  })

  it('clear empties the folder of its own files and the count is 0; the store goes on working', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key({ path: 'a.jpg' }), url(300))
    await store.put(key({ path: 'b.jpg' }), url(200))
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine')
    expect(await store.clear()).toEqual({ count: 0, bytes: 0 })
    expect(files()).toEqual(['notes.txt'])
    expect(await store.get(key({ path: 'a.jpg' }))).toBeNull()
    await store.put(key({ path: 'c.jpg' }), url(100))
    expect(await store.stats()).toEqual({ count: 1, bytes: 100 })
  })

  it('a folder that can not be made or read only skips the store: nothing throws', async () => {
    // The folder's place is taken by a file.
    fs.writeFileSync(dir, 'in the way')
    const store = new ThumbStore(dir)
    await expect(store.start()).resolves.toBeUndefined()
    await expect(store.put(key(), url(300))).resolves.toBeUndefined()
    await expect(store.get(key())).resolves.toBeNull()
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 })
    expect(fs.readFileSync(dir, 'utf8')).toBe('in the way')
  })

  it('a stored file that can not be read, or is empty, is a miss', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), url(300))
    fs.writeFileSync(fileOf(key()), '')
    expect(await store.get(key())).toBeNull()
    // A folder where the file should be.
    const other = key({ path: 'x.jpg' })
    fs.mkdirSync(fileOf(other))
    expect(await store.get(other)).toBeNull()
  })

  it('works before start has been called (the first thumbnails can come before the count is known)', async () => {
    const store = new ThumbStore(dir)
    await store.put(key(), url(300))
    expect(await store.get(key())).toBe(url(300))
    await store.start()
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })
})
