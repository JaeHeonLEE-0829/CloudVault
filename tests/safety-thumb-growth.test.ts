// v13.4 S5: the thumbnail store and the disk's level — under 5 GB it stops growing (nothing it holds goes), under 2 GB
// nothing is written, and back above it writes as ever.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ThumbStore, type ThumbStoreKey } from '../src/main/vault/thumbStore'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const pic = (bytes: number, fill = 1): Buffer => {
  const b = Buffer.alloc(Math.max(12, bytes), fill)
  b.write('RIFF', 0, 'latin1')
  b.write('WEBP', 8, 'latin1')
  return b
}
const key = (n: number): ThumbStoreKey => ({ path: `f/${n}.jpg`, size: n, modTime: '2026-01-01T00:00:00Z', rendition: 'r256' })

async function store(): Promise<ThumbStore> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-thumbgrow-'))
  dirs.push(dir)
  const s = new ThumbStore(dir, { maxBytes: 1_000_000 })
  await s.start()
  return s
}

describe('the thumbnail store and the disk', () => {
  it("'none' writes nothing; the pictures already kept stay readable", async () => {
    const s = await store()
    await s.put(key(1), pic(100))
    s.setGrowth('none')
    await s.put(key(2), pic(100))
    expect(await s.stats()).toEqual({ count: 1, bytes: 100 })
    expect(await s.get(key(1))).not.toBeNull()
    expect(await s.get(key(2))).toBeNull()
  })

  it("'level' keeps the folder at most as big as it was when the disk ran low, and removes nothing", async () => {
    const s = await store()
    await s.put(key(1), pic(100))
    await s.put(key(2), pic(100))
    s.setGrowth('level')
    await s.put(key(3), pic(100))
    expect(await s.stats()).toEqual({ count: 2, bytes: 200 })
    // Room freed meanwhile (a clear) may be used again, up to the level.
    await s.clear()
    await s.put(key(4), pic(150))
    await s.put(key(5), pic(100))
    expect(await s.stats()).toEqual({ count: 1, bytes: 150 })
  })

  it("from 'none' back to 'level' the level stays where it first was; back to 'free' it writes as ever", async () => {
    const s = await store()
    await s.put(key(1), pic(100))
    s.setGrowth('none')
    s.setGrowth('level')
    await s.put(key(2), pic(100))
    expect((await s.stats()).count).toBe(1)
    s.setGrowth('free')
    expect(s.growthMode).toBe('free')
    await s.put(key(3), pic(100))
    expect(await s.stats()).toEqual({ count: 2, bytes: 200 })
  })
})
