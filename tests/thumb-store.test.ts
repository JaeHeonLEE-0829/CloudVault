// v12.2 B / v13.2 T2: the thumbnails kept on this PC (a real temporary folder). File names are hashes (WebP), the key
// takes the modified time to the whole second, the store is limited (a setting) and pruned oldest-used first, the PNG
// files of v13.1 go at the start, and no failure of it ever reaches the caller.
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
  rendition: 'r256',
  ...over
})

/** A WebP file of `bytes` bytes (the RIFF / WEBP marks, then `fill`): the store keeps the bytes as they are. */
const pic = (bytes: number, fill = 1): Buffer => {
  const b = Buffer.alloc(Math.max(12, bytes), fill)
  b.write('RIFF', 0, 'latin1')
  b.write('WEBP', 8, 'latin1')
  return b
}
const url = (bytes: number, fill = 1): string => `data:image/webp;base64,${pic(bytes, fill).toString('base64')}`

const files = (): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
const fileOf = (k: ThumbStoreKey): string => path.join(dir, thumbFileName(k))
/** Sets when a stored thumbnail was last used. */
const usedAt = (k: ThumbStoreKey, at: number): void => fs.utimesSync(fileOf(k), new Date(at), new Date(at))

describe('the file name of a stored picture', () => {
  it('is a hash: 64 hex digits and .webp, with nothing of the original name or path in it', () => {
    const name = thumbFileName(key())
    expect(name).toMatch(/^[0-9a-f]{64}\.webp$/)
    for (const piece of ['가족', '사진', '여름', '휴가', '바다', 'jpg']) expect(name).not.toContain(piece)
    expect(thumbFileName(key())).toBe(name)
  })

  it('differs when the vault path, the size, the modified second or the rendition differs', () => {
    const names = [
      key(),
      key({ path: '가족 사진/여름 휴가/바다 (2).jpg' }),
      key({ size: 1235 }),
      key({ modTime: '2026-07-01T10:00:01Z' }),
      key({ rendition: 'r64' }),
      key({ rendition: 'r512' }),
      key({ rendition: 'l768' })
    ].map(thumbFileName)
    expect(new Set(names).size).toBe(names.length)
  })

  it('takes the modified time to the whole second: the PC copy at upload and the listing later find the same picture', () => {
    const listed = thumbFileName(key({ modTime: '2026-07-01T10:00:00.987654321Z' }))
    expect(thumbFileName(key({ modTime: '2026-07-01T10:00:00.123Z' }))).toBe(listed)
    expect(thumbFileName(key({ modTime: '2026-07-01T19:00:00.5+09:00' }))).toBe(listed)
    expect(thumbFileName(key({ modTime: '2026-07-01T10:00:00Z' }))).toBe(listed)
    expect(thumbFileName(key({ modTime: '2026-07-01T10:00:01.000Z' }))).not.toBe(listed)
  })

  it('v13.3 P1: the files of v13.2 keep their names (same key text); the big picture is a file of its own', () => {
    const { createHash } = require('node:crypto') as typeof import('node:crypto')
    const v132 = (rendition: string): string =>
      `${createHash('sha256').update(JSON.stringify([key().path, key().size, '2026-07-01T10:00:00Z', rendition]), 'utf8').digest('hex')}.webp`
    for (const r of ['r64', 'r256', 'r512'] as const) expect(thumbFileName(key({ rendition: r }))).toBe(v132(r))
    // Review S3: the big ones are named apart (.b.webp), so that a prune can take them first.
    expect(thumbFileName(key({ rendition: 'r1024' }))).toBe(v132('r1024').replace(/.webp$/, '.b.webp'))
    expect(thumbFileName(key({ rendition: 'l960' }))).toBe(v132('l960').replace(/.webp$/, '.b.webp'))
    expect(new Set(['r64', 'r256', 'r512', 'r1024', 'l960'].map((r) => thumbFileName(key({ rendition: r as 'r64' })))).size).toBe(5)
  })

  it('the default limit is 2 GB', () => {
    expect(THUMB_STORE_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024)
  })
})

describe('ThumbStore', () => {
  it('gives back what was put, under its key only, as a WebP data URL', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), pic(300))
    expect(files()).toEqual([thumbFileName(key())])
    expect(await store.get(key())).toBe(url(300))
    expect(await store.get(key({ modTime: 'other' }))).toBeNull()
    expect(await store.get(key({ rendition: 'r512' }))).toBeNull()
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })

  it('what is on the disk is the picture itself, and another store on the same folder finds it', async () => {
    const first = new ThumbStore(dir)
    await first.start()
    await first.put(key(), pic(64, 7))
    expect(fs.readFileSync(fileOf(key())).equals(pic(64, 7))).toBe(true)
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

  it('keeps only pictures, never empty bytes or anything that is not one', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), Buffer.from('not a picture at all'))
    await store.put(key({ rendition: 'r64' }), new Uint8Array(0))
    await store.put(key({ rendition: 'r512' }), 'data:image/png;base64,AAAA' as never)
    expect(files()).toEqual([])
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 })
  })

  it('putting the same key twice keeps one file and counts it once', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), pic(300))
    await store.put(key(), pic(300))
    expect(files()).toHaveLength(1)
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })

  it('a write that passes the limit removes the longest unused first, down to the size to keep', async () => {
    const store = new ThumbStore(dir, { maxBytes: 1000, keepBytes: 700 })
    await store.start()
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' }), d = key({ path: 'd.jpg' })
    await store.put(a, pic(300))
    await store.put(b, pic(300))
    await store.put(c, pic(300))
    usedAt(a, 1_000_000)
    usedAt(b, 2_000_000)
    usedAt(c, 3_000_000)
    expect(await store.stats()).toEqual({ count: 3, bytes: 900 })
    // 1,200 bytes with d: over the limit. a and b are the longest unused; two go to get to 700 or less.
    await store.put(d, pic(300))
    await store.settled()
    expect(files()).toEqual([thumbFileName(c), thumbFileName(d)].sort())
    expect(await store.stats()).toEqual({ count: 2, bytes: 600 })
  })

  it('a thumbnail that was read counts as used then: it outlives older ones', async () => {
    let now = 5_000_000
    const store = new ThumbStore(dir, { maxBytes: 1000, keepBytes: 700, now: () => now })
    await store.start()
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' }), d = key({ path: 'd.jpg' })
    for (const k of [a, b, c]) await store.put(k, pic(300))
    usedAt(a, 1_000_000)
    usedAt(b, 2_000_000)
    usedAt(c, 3_000_000)
    // a, the oldest, is shown again.
    expect(await store.get(a)).toBe(url(300))
    await store.settled()
    now = 6_000_000
    await store.put(d, pic(300))
    await store.settled()
    expect(files()).toEqual([thumbFileName(a), thumbFileName(d)].sort())
  })

  it('start counts what is there, prunes a folder that is over the limit and removes half-written files', async () => {
    fs.mkdirSync(dir, { recursive: true })
    const a = key({ path: 'a.jpg' }), b = key({ path: 'b.jpg' }), c = key({ path: 'c.jpg' })
    for (const k of [a, b, c]) fs.writeFileSync(fileOf(k), pic(400))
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

  it('start removes the PNG files of v13.1 (their keys can no longer be found); other files stay', async () => {
    fs.mkdirSync(dir, { recursive: true })
    const old = path.join(dir, `${'a'.repeat(64)}.png`)
    fs.writeFileSync(old, Buffer.alloc(500, 1))
    fs.writeFileSync(path.join(dir, 'mine.png'), 'mine')
    const store = new ThumbStore(dir)
    await store.start()
    expect(fs.existsSync(old)).toBe(false)
    expect(files()).toEqual(['mine.png'])
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 })
  })

  it('a smaller limit set later prunes at once; a bigger one keeps everything', async () => {
    const store = new ThumbStore(dir, { maxBytes: 10_000 })
    await store.start()
    const ks = [1, 2, 3, 4].map((n) => key({ path: `${n}.jpg` }))
    for (const k of ks) await store.put(k, pic(300))
    ks.forEach((k, i) => usedAt(k, (i + 1) * 1_000_000))
    await store.setLimit(20_000)
    expect(files()).toHaveLength(4)
    await store.setLimit(700)
    await store.settled()
    // 90 % of 700 = 630: the two used longest ago go.
    expect(files()).toEqual([thumbFileName(ks[2]), thumbFileName(ks[3])].sort())
    expect(store.limit).toBe(700)
    expect(await store.stats()).toEqual({ count: 2, bytes: 600 })
  })

  it('does not read the folder on a write: the size is kept as a running total', async () => {
    const store = new ThumbStore(dir, { maxBytes: 100_000 })
    await store.start()
    const readdir = vi.spyOn(fs.promises, 'readdir')
    for (let i = 0; i < 20; i++) await store.put(key({ path: `${i}.jpg` }), pic(100))
    for (let i = 0; i < 20; i++) expect(await store.get(key({ path: `${i}.jpg` }))).toBe(url(100))
    await store.settled()
    expect(readdir).not.toHaveBeenCalled()
    expect(await store.stats()).toEqual({ count: 20, bytes: 2000 })
  })

  it('clear empties the folder of its own files (old PNGs too) and the count is 0; the store goes on working', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key({ path: 'a.jpg' }), pic(300))
    await store.put(key({ path: 'b.jpg' }), pic(200))
    fs.writeFileSync(path.join(dir, `${'b'.repeat(64)}.png`), 'old')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine')
    expect(await store.clear()).toEqual({ count: 0, bytes: 0 })
    expect(files()).toEqual(['notes.txt'])
    expect(await store.get(key({ path: 'a.jpg' }))).toBeNull()
    await store.put(key({ path: 'c.jpg' }), pic(100))
    expect(await store.stats()).toEqual({ count: 1, bytes: 100 })
  })

  it('a folder that can not be made or read only skips the store: nothing throws', async () => {
    // The folder's place is taken by a file.
    fs.writeFileSync(dir, 'in the way')
    const store = new ThumbStore(dir)
    await expect(store.start()).resolves.toBeUndefined()
    await expect(store.put(key(), pic(300))).resolves.toBeUndefined()
    await expect(store.get(key())).resolves.toBeNull()
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 })
    expect(fs.readFileSync(dir, 'utf8')).toBe('in the way')
  })

  it('a stored file that is empty or damaged is a miss and goes; one that can not be read is a miss', async () => {
    const store = new ThumbStore(dir)
    await store.start()
    await store.put(key(), pic(300))
    fs.writeFileSync(fileOf(key()), '')
    expect(await store.get(key())).toBeNull()
    await store.put(key({ rendition: 'r64' }), pic(300))
    fs.writeFileSync(fileOf(key({ rendition: 'r64' })), 'garbage, no picture')
    expect(await store.get(key({ rendition: 'r64' }))).toBeNull()
    await store.settled()
    expect(fs.existsSync(fileOf(key({ rendition: 'r64' })))).toBe(false)
    // A folder where the file should be.
    const other = key({ path: 'x.jpg' })
    fs.mkdirSync(fileOf(other))
    expect(await store.get(other)).toBeNull()
  })

  it('works before start has been called (the first thumbnails can come before the count is known)', async () => {
    const store = new ThumbStore(dir)
    await store.put(key(), pic(300))
    expect(await store.get(key())).toBe(url(300))
    await store.start()
    expect(await store.stats()).toEqual({ count: 1, bytes: 300 })
  })

  it("review S3: v13.2's big hover picture is found under its plain name, and the start renames it as a big one", async () => {
    fs.mkdirSync(dir, { recursive: true })
    const legacy = key({ rendition: 'l960' })
    const plain = thumbFileName(legacy).replace(/.b.webp$/, '.webp')
    // A WebP of 960 × 720 (VP8X), about 40 KB.
    const b = Buffer.alloc(40 * 1024, 3)
    b.write('RIFF', 0, 'latin1')
    b.write('WEBP', 8, 'latin1')
    b.write('VP8X', 12, 'latin1')
    b.writeUIntLE(959, 24, 3)
    b.writeUIntLE(719, 27, 3)
    fs.writeFileSync(path.join(dir, plain), b)
    const before = new ThumbStore(dir)
    expect(await before.get(legacy)).toBe(`data:image/webp;base64,${b.toString('base64')}`)
    await before.settled()
    const store = new ThumbStore(dir)
    await store.start()
    expect(files()).toEqual([thumbFileName(legacy)])
    expect(await store.get(legacy)).not.toBeNull()
  })

  it('review S3: big pictures hold at most half of the limit and go first; every small one stays until the small ones alone pass the limit', async () => {
    // Limit 10,000 B: big ones at most 5,000. A file: 64 / 256 / 512 of 100 / 200 / 300 B, and a 1024 of 1,500 B.
    const store = new ThumbStore(dir, { maxBytes: 10_000 })
    await store.start()
    const smallOf = (n: number): ThumbStoreKey[] => (['r64', 'r256', 'r512'] as const).map((r) => key({ path: `${n}.jpg`, rendition: r }))
    const bigOf = (n: number): ThumbStoreKey => key({ path: `${n}.jpg`, rendition: 'r1024' })
    const sizes = [100, 200, 300]
    const has = (k: ThumbStoreKey): boolean => fs.existsSync(fileOf(k))
    const bigBytes = (): number => files().filter((f) => f.endsWith('.b.webp')).length * 1500
    for (let n = 1; n <= 16; n++) {
      for (const [i, k] of smallOf(n).entries()) await store.put(k, pic(sizes[i]))
      await store.put(bigOf(n), pic(1500))
      await store.settled()
      // Each file older than the next (in use order).
      for (const k of [...smallOf(n), bigOf(n)]) if (has(k)) usedAt(k, 1_000_000 + n * 1000)
      // Every file's three small pictures are all still there (16 × 600 B < the limit).
      for (let m = 1; m <= n; m++) for (const k of smallOf(m)) expect(has(k), `${m} ${k.rendition}`).toBe(true)
      expect(bigBytes()).toBeLessThanOrEqual(5_000)
      expect((await store.stats()).bytes).toBeLessThanOrEqual(10_000)
    }
    // 17 files: the small ones alone pass the limit. No big one is left; the small ones used longest ago go, a file's
    // three together (they were used together).
    for (const [i, k] of smallOf(17).entries()) await store.put(k, pic(sizes[i]))
    await store.put(bigOf(17), pic(1500))
    await store.settled()
    expect(bigBytes()).toBe(0)
    for (const k of [...smallOf(1), ...smallOf(2)]) expect(has(k)).toBe(false)
    for (let m = 3; m <= 17; m++) for (const k of smallOf(m)) expect(has(k)).toBe(true)
    expect(await store.stats()).toEqual({ count: 45, bytes: 9_000 })
  })
})
