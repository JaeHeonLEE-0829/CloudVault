// The thumbnail scheduler (no Electron), v13.2: fake direct reads, decode window and Windows windows whose every call
// can be answered from outside; fake timers (and with them the clock of the token bucket).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FetchResult } from '../src/main/vault/thumbFetch'
import {
  THUMB_DIRECT_GIVE_UP_MS,
  THUMB_GIVE_UP_MS,
  THUMB_HOLD_POLL_MS,
  THUMB_SHELL_SLOTS,
  THUMB_UPLOAD_AT_ONCE,
  ThumbnailService,
  previewCssOk,
  thumbPx,
  tileCssOk,
  type ThumbDeps,
  type ThumbDisk
} from '../src/main/vault/thumbnails'
import type { ThumbStoreKey } from '../src/main/vault/thumbStore'
import { modSecond } from '../src/main/vault/thumbRules'
import type { Picture } from '../src/shared/thumbContract'
import type { ThumbItem, ThumbResult } from '../src/shared/types'

type ShellCall = { slot: number; path: string; sizes: readonly number[]; resolve: (p: Picture[] | null) => void; reject: (e: Error) => void }
type DecodeCall = { bytes: Uint8Array; type: string; sizes: readonly number[]; resolve: (p: Picture[] | null) => void; reject: (e: Error) => void }
type FetchCall = { path: string; signal: AbortSignal; resolve: (r: FetchResult) => void }

const FREE = { atOnce: 8, perSecond: 1000, burst: 1000 }

function setup(over: Partial<ThumbDeps> = {}) {
  const shells: ShellCall[] = []
  const decodes: DecodeCall[] = []
  const fetches: FetchCall[] = []
  const resets: number[] = []
  const made: ThumbResult[] = []
  const pauses: (number | null)[] = []
  const reads: string[] = []
  const state = { mounted: true, ready: true, rate: { ...FREE }, held: false, decoderResets: 0 }
  const svc = new ThumbnailService({
    shell: {
      make: (slot, path, sizes) => new Promise((resolve, reject) => void shells.push({ slot, path, sizes, resolve, reject })),
      reset: (slot) => void resets.push(slot)
    },
    decoder: {
      decode: (bytes, type, sizes) => new Promise((resolve, reject) => void decodes.push({ bytes, type, sizes, resolve, reject })),
      reset: () => void state.decoderResets++
    },
    fetcher: {
      ready: () => state.ready,
      get: (path, o) => new Promise((resolve) => void fetches.push({ path, signal: o.signal, resolve }))
    },
    xPath: (p) => (p.includes(':') ? null : `X:\\${p.replace(/\//g, '\\')}`),
    mounted: () => state.mounted,
    onMade: (r) => void made.push(r),
    onPause: (u) => void pauses.push(u),
    rate: () => state.rate,
    backgroundHeld: () => state.held,
    readLocal: async (p) => {
      reads.push(p)
      return p.endsWith('unreadable.png') ? null : Buffer.from(`local ${p}`)
    },
    shellSlots: 2,
    ...over
  })
  return { svc, shells, decodes, fetches, resets, made, pauses, reads, state }
}

/** A disk store in memory: `stored` by key text, every get and put recorded. */
function diskSetup(over: Partial<ThumbDeps> = {}) {
  const stored = new Map<string, string>()
  const gets: ThumbStoreKey[] = []
  const puts: ThumbStoreKey[] = []
  const disk: ThumbDisk = {
    get: async (k) => {
      gets.push(k)
      return stored.get(keyText(k)) ?? null
    },
    put: (k, data) => {
      puts.push(k)
      stored.set(keyText(k), `data:image/webp;base64,${Buffer.from(data).toString('base64')}`)
    }
  }
  return { ...setup({ disk, ...over }), stored, gets, puts }
}

const keyText = (k: ThumbStoreKey): string => JSON.stringify([k.path, k.size, modSecond(k.modTime), k.rendition])
const MOD = '2026-12-09T14:58:32.123Z'
const item = (path: string, size = 10, modTime = MOD): ThumbItem => ({ path, size, modTime })

const webp = (tag: string): Uint8Array => {
  const b = Buffer.alloc(12 + Buffer.byteLength(tag))
  b.write('RIFF', 0, 'latin1')
  b.write('WEBP', 8, 'latin1')
  b.write(tag, 12)
  return new Uint8Array(b)
}
const pics = (tag: string, sizes: readonly number[]): Picture[] =>
  sizes.map((px) => ({ px, width: px, height: px, type: 'image/webp', data: webp(`${tag}@${px}`) }))
const url = (tag: string, px: number): string => `data:image/webp;base64,${Buffer.from(webp(`${tag}@${px}`)).toString('base64')}`
const ok = (text = 'bytes'): FetchResult => ({ ok: true, bytes: Buffer.from(text), length: null, lastModified: null })
const refused: FetchResult = { ok: false, refused: true, status: 500, why: 'HTTP 500' }
const notFound: FetchResult = { ok: false, refused: false, status: 404, why: 'HTTP 404' }

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

/** Answers read `i` and then its decode with the pictures of `tag`. */
async function serve(r: ReturnType<typeof setup>, i: number, tag: string): Promise<void> {
  const before = r.decodes.length
  r.fetches[i].resolve(ok(tag))
  await flush()
  const d = r.decodes[before]
  if (!d) throw new Error('no decode started')
  d.resolve(pics(tag, d.sizes))
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('sizes', () => {
  it('thumbPx is css × clamped scale, rounded, at most 1024', () => {
    expect(thumbPx('small', 1.5)).toBe(48)
    expect(thumbPx('large', 2)).toBe(512)
    expect(thumbPx('small', NaN)).toBe(32)
    expect(thumbPx('large', 10)).toBe(1024)
    expect(thumbPx('tile', 2, 128)).toBe(256)
  })

  it('has the specified constants: four Windows windows (v13.1 6 / 8 by level is gone), 15 s, two uploads at a time', () => {
    expect(THUMB_SHELL_SLOTS).toBe(4)
    expect(THUMB_GIVE_UP_MS).toBe(15_000)
    expect(THUMB_UPLOAD_AT_ONCE).toBe(2)
  })

  it('accepts only the allowed tile and preview sizes', () => {
    for (const ok of [96, 128, 192]) expect(tileCssOk(ok)).toBe(true)
    for (const bad of [100, 0, 32, '128', undefined, NaN]) expect(tileCssOk(bad)).toBe(false)
    for (const ok of [256, 384, 512, 768, 1024]) expect(previewCssOk(ok)).toBe(true)
    for (const bad of [128, 100, 2048, '256', undefined]) expect(previewCssOk(bad)).toBe(false)
  })
})

describe('T1: the direct read and the Windows way', () => {
  it('reads a picture directly, decodes it into 64 / 256 / 512 and tells the 64 for a list row', async () => {
    const r = setup()
    expect(r.svc.want('f', 1, [item('f/a.jpg')])).toEqual([])
    expect(r.fetches.map((f) => f.path)).toEqual(['f/a.jpg'])
    expect(r.shells).toEqual([])
    r.fetches[0].resolve(ok('A'))
    await flush()
    expect(r.decodes).toHaveLength(1)
    expect(r.decodes[0].type).toBe('image/jpeg')
    expect(r.decodes[0].sizes).toEqual([64, 256, 512])
    expect(Buffer.from(r.decodes[0].bytes).toString()).toBe('A')
    r.decodes[0].resolve(pics('A', [64, 256, 512]))
    await flush()
    expect(r.made).toMatchObject([{ path: 'f/a.jpg', folder: 'f', url: url('A', 64), css: 32, outcome: 'made' }])
  })

  it('videos, heic, tif and pictures over 48 MB go the Windows way, at 64 / 256 / 512 too', () => {
    const r = setup({ shellSlots: 4 })
    r.svc.want('f', 1, [item('f/v.mp4'), item('f/h.heic'), item('f/t.tif'), item('f/big.png', 49 * 1024 * 1024)])
    expect(r.fetches).toEqual([])
    expect(r.shells.map((s) => [s.path, s.sizes])).toEqual([
      ['X:\\f\\v.mp4', [64, 256, 512]],
      ['X:\\f\\h.heic', [64, 256, 512]],
      ['X:\\f\\t.tif', [64, 256, 512]],
      ['X:\\f\\big.png', [64, 256, 512]]
    ])
  })

  it('a direct read that fails for another reason than a refusal, or bytes that do not decode, go the Windows way', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/gone.png'), item('f/odd.png'), item('f/dead.png')])
    r.fetches[0].resolve(notFound)
    r.fetches[1].resolve(ok())
    r.fetches[2].resolve(ok())
    await flush()
    // odd.png's bytes do not decode; dead.png's decode window died.
    r.decodes[0].resolve(null)
    r.decodes[1].reject(new Error('decode window died'))
    await flush()
    // Two Windows windows: the third waits for one.
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\gone.png', 'X:\\f\\odd.png'])
    r.shells[0].resolve(pics('W', [64, 256, 512]))
    r.shells[1].resolve(pics('W2', [64, 256, 512]))
    await flush()
    expect(r.shells.map((s) => s.path)).toContain('X:\\f\\dead.png')
    expect(r.made.map((m) => m.outcome)).toEqual(['made', 'made'])
    expect(r.pauses).toEqual([])
  })

  it('without rclone running the Windows way is taken; without X: as well, the direct read still works', async () => {
    const r = setup()
    r.state.ready = false
    r.svc.want('f', 1, [item('f/a.jpg')])
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\a.jpg'])
    const s = setup()
    s.state.mounted = false
    // A video can only go the Windows way: not asked while X: is away; a picture is read directly.
    expect(s.svc.want('f', 1, [item('f/a.jpg'), item('f/v.mp4')])).toEqual([])
    expect(s.fetches.map((f) => f.path)).toEqual(['f/a.jpg'])
    expect(s.shells).toEqual([])
  })

  it('answers what is not a picture or video, or a Windows-only file without a name on X:, with none at once', async () => {
    const r = setup()
    const res = r.svc.want('f', 1, [item('f/a.txt'), item('f/b:c.mp4'), item('f/c.exe')])
    expect(res.map((x) => [x.path, x.url, x.outcome])).toEqual([
      ['f/a.txt', null, 'none'],
      ['f/b:c.mp4', null, 'none'],
      ['f/c.exe', null, 'none']
    ])
    // A picture without a name on X: is still read directly.
    r.svc.want('f', 1, [item('f/b:c.jpg')])
    expect(r.fetches.map((f) => f.path)).toEqual(['f/b:c.jpg'])
    await expect(r.svc.large('f', 1, item('f/a.txt'))).resolves.toBeNull()
  })

  it('a file that changed since the listing (another length or time) is not made under its old key, nor read again', async () => {
    const r = diskSetup()
    await r.svc.wantStored('f', 1, [item('f/a.jpg', 10)])
    r.fetches[0].resolve({ ok: true, bytes: Buffer.from('x'.repeat(12)), length: 12, lastModified: null })
    await flush()
    expect(r.decodes).toEqual([])
    expect(r.puts).toEqual([])
    expect(r.made.map((m) => m.outcome)).toEqual(['failed'])
    expect(r.svc.want('f', 1, [item('f/a.jpg', 10)])).toMatchObject([{ outcome: 'timeout', url: null }])
    expect(r.fetches).toHaveLength(1)
  })

  it('Windows has none: remembered as "none"; a dead Windows window: failed, not remembered', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/none.mp4'), item('f/dead.mp4')])
    r.shells[0].resolve(null)
    r.shells[1].reject(new Error('worker died'))
    await flush()
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([
      ['f/none.mp4', 'none'],
      ['f/dead.mp4', 'failed']
    ])
    expect(r.svc.want('f', 1, [item('f/none.mp4')])).toMatchObject([{ url: null, outcome: 'none' }])
    expect(r.svc.want('f', 1, [item('f/dead.mp4')])).toEqual([])
    expect(r.shells).toHaveLength(3)
  })

  it('a Windows thumbnail is given up on after 15 s: the window reset, told as timeout, remembered; a late answer is ignored', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.mp4'), item('f/b.mp4'), item('f/c.mp4')])
    expect(r.shells).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(r.resets).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.resets.sort()).toEqual([0, 1])
    expect(r.shells).toHaveLength(3)
    r.shells[0].resolve(pics('late', [64]))
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['timeout', 'timeout'])
    expect(r.svc.want('f', 1, [item('f/a.mp4')])).toMatchObject([{ url: null, outcome: 'timeout' }])
  })

  it('a Windows answer that came while X: was away is not used; dropAll forgets the give-ups', async () => {
    const r = setup({ giveUpMs: 100 })
    r.svc.want('f', 1, [item('f/away.mp4'), item('f/slow.mp4')])
    r.state.mounted = false
    r.shells[0].resolve(pics('A', [64, 256, 512]))
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['failed'])
    r.state.mounted = true
    await vi.advanceTimersByTimeAsync(100)
    r.svc.dropAll()
    expect(r.svc.want('f', 1, [item('f/slow.mp4')])).toEqual([])
  })
})

describe('T2: one read, every size', () => {
  it('every picture goes to the disk under its rendition; switching to tiles or a preview up to 512 reads nothing again', async () => {
    const r = diskSetup()
    await r.svc.wantStored('f', 1, [item('f/a.jpg')])
    await serve(r, 0, 'A')
    expect(r.puts.map((k) => k.rendition)).toEqual(['r64', 'r256', 'r512'])
    expect(r.puts[0]).toEqual({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'r64' })
    // Tiles of every size, on scale 1 and 2.
    for (const [scale, tile, px] of [
      [1, 96, 256],
      [1, 128, 256],
      [1, 192, 256],
      [2, 128, 256],
      [2, 192, 512]
    ] as const) {
      expect(await r.svc.wantStored('f', scale, [item('f/a.jpg')], tile)).toMatchObject([{ url: url('A', px), css: tile, outcome: 'stored' }])
    }
    // Hover previews of 256, 384 and 512.
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 256)).resolves.toBe(url('A', 256))
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 384)).resolves.toBe(url('A', 512))
    await expect(r.svc.large('f', 2, item('f/a.jpg'), 512)).resolves.toBe(url('A', 512))
    expect(r.fetches).toHaveLength(1)
    expect(r.shells).toEqual([])
  })

  it('without a disk, the asked sizes come from memory; a size not asked is read again', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.jpg')])
    await serve(r, 0, 'A')
    expect(r.svc.want('f', 1, [item('f/a.jpg')])).toMatchObject([{ url: url('A', 64), outcome: 'stored' }])
    expect(r.fetches).toHaveLength(1)
  })

  it('a preview above 512 reads the file once more at its own size (kept as a big one), and makes the renditions too', async () => {
    const r = diskSetup()
    const big = r.svc.large('f', 1, item('f/a.jpg'), 768)
    await flush()
    expect(r.fetches).toHaveLength(1)
    r.fetches[0].resolve(ok('B'))
    await flush()
    expect(r.decodes[0].sizes).toEqual([768, 64, 256, 512])
    r.decodes[0].resolve(pics('B', [768, 64, 256, 512]))
    await expect(big).resolves.toBe(url('B', 768))
    expect(r.puts.map((k) => k.rendition)).toEqual(['l768', 'r64', 'r256', 'r512'])
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 768)).resolves.toBe(url('B', 768))
    expect(r.fetches).toHaveLength(1)
  })

  it('a picture made from a file with more fraction digits in its time is found under the listed time', async () => {
    const r = diskSetup()
    await r.svc.wantStored('f', 1, [item('f/a.jpg', 10, '2026-12-09T23:58:32.999999+09:00')])
    await serve(r, 0, 'A')
    const next = diskSetup()
    for (const [k, v] of r.stored) next.stored.set(k, v)
    expect(await next.svc.wantStored('f', 1, [item('f/a.jpg', 10, '2026-12-09T14:58:32Z')])).toMatchObject([{ outcome: 'stored', url: url('A', 64) }])
    expect(next.fetches).toEqual([])
  })

  it('memory is bounded by bytes: the least recently used picture goes', async () => {
    const r = setup({ memoryBytes: url('A', 64).length * 2 + 10 })
    r.svc.want('f', 1, [item('f/a.jpg'), item('f/b.jpg'), item('f/c.jpg')])
    await serve(r, 0, 'A')
    await serve(r, 1, 'B')
    // a is used again, so b is the oldest when c comes.
    expect(r.svc.want('f', 1, [item('f/a.jpg')])).toHaveLength(1)
    r.svc.want('f', 1, [item('f/c.jpg')])
    await serve(r, 2, 'C')
    expect(r.svc.want('f', 1, [item('f/a.jpg'), item('f/c.jpg')]).map((x) => x.url)).toEqual([url('A', 64), url('C', 64)])
    expect(r.svc.want('f', 1, [item('f/b.jpg')])).toEqual([])
  })

  it('a disk that can not be read or written never stops a thumbnail', async () => {
    const r = setup({ disk: { get: () => Promise.reject(new Error('EIO')), put: () => { throw new Error('ENOSPC') } } })
    expect(await r.svc.wantStored('f', 1, [item('f/a.jpg')])).toEqual([])
    await serve(r, 0, 'A')
    expect(r.made.map((m) => m.url)).toEqual([url('A', 64)])
  })
})

describe('order, rate and refusals', () => {
  it('reads at most `atOnce` at a time, the next when one is answered', async () => {
    const r = setup()
    r.state.rate = { atOnce: 2, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3, 4].map((n) => item(`f/${n}.jpg`)))
    expect(r.fetches.map((f) => f.path)).toEqual(['f/1.jpg', 'f/2.jpg'])
    await serve(r, 1, 'two')
    expect(r.fetches.map((f) => f.path)).toEqual(['f/1.jpg', 'f/2.jpg', 'f/3.jpg'])
  })

  it('the token bucket: a burst at once, then the sustained rate', async () => {
    const r = setup()
    r.state.rate = { atOnce: 100, perSecond: 2, burst: 3 }
    r.svc.want('f', 1, Array.from({ length: 10 }, (_, n) => item(`f/${n}.jpg`)))
    expect(r.fetches).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(499)
    expect(r.fetches).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.fetches).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(2000)
    expect(r.fetches).toHaveLength(8)
  })

  it('the Windows way takes tokens too (it reads Drive through the drive)', () => {
    const r = setup({ shellSlots: 4 })
    r.state.rate = { atOnce: 100, perSecond: 1, burst: 1 }
    r.svc.want('f', 1, [item('f/a.jpg'), item('f/v.mp4')])
    expect(r.fetches).toHaveLength(1)
    expect(r.shells).toHaveLength(0)
  })

  it('holds at most 192 MB of read files at once (one bigger file alone is fine)', async () => {
    const r = setup()
    const mb = 1024 * 1024
    r.svc.want('f', 1, [item('f/a.png', 40 * mb), item('f/b.png', 40 * mb), item('f/c.png', 40 * mb), item('f/d.png', 40 * mb), item('f/e.png', 40 * mb)])
    expect(r.fetches).toHaveLength(4)
    await serve(r, 0, 'A')
    expect(r.fetches).toHaveLength(5)
  })

  it('the hover first, then the rows in view, then uploaded files, then background', async () => {
    const r = setup()
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [item('f/busy.jpg')])
    r.svc.want('f', 1, [item('f/busy.jpg'), item('f/view.jpg')], undefined, [item('f/bg.jpg')])
    const hover = r.svc.large('f', 1, item('f/hover.jpg'))
    await serve(r, 0, 'busy')
    expect(r.fetches.map((f) => f.path)).toEqual(['f/busy.jpg', 'f/hover.jpg'])
    await serve(r, 1, 'H')
    await expect(hover).resolves.toBe(url('H', 256))
    expect(r.fetches[2].path).toBe('f/view.jpg')
    await serve(r, 2, 'V')
    expect(r.fetches[3].path).toBe('f/bg.jpg')
  })

  it('three refusals in a row stop every read for a minute; the refused files are read again after it', async () => {
    const r = setup()
    r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3, 4, 5].map((n) => item(`f/${n}.jpg`)))
    expect(r.fetches).toHaveLength(3)
    r.fetches[0].resolve(refused)
    await flush()
    // One refusal: the file goes back to the front, another read starts.
    expect(r.fetches.map((f) => f.path)).toEqual(['f/1.jpg', 'f/2.jpg', 'f/3.jpg', 'f/1.jpg'])
    r.fetches[1].resolve(refused)
    r.fetches[2].resolve(refused)
    await flush()
    expect(r.pauses).toHaveLength(1)
    const until = r.pauses[0] as number
    expect(until - Date.now()).toBe(60_000)
    expect(r.svc.pausedUntil()).toBe(until)
    const n = r.fetches.length
    // A video waits too (the Windows way reads Drive), and a hover is not waited for.
    r.svc.want('f', 1, [1, 2, 3, 4, 5].map((k) => item(`f/${k}.jpg`)).concat([item('f/v.mp4')]))
    await expect(r.svc.large('f', 1, item('f/9.jpg'))).resolves.toBeNull()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(r.fetches).toHaveLength(n)
    expect(r.shells).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.pauses).toEqual([until, null])
    expect(r.fetches.length).toBeGreaterThan(n)
    expect(r.fetches.slice(n).map((f) => f.path)).toContain('f/2.jpg')
  })

  it('a read that went through ends the row of refusals', async () => {
    const r = setup()
    r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    r.fetches[0].resolve(refused)
    r.fetches[1].resolve(refused)
    await flush()
    await serve(r, 2, 'ok')
    r.fetches[3].resolve(refused)
    await flush()
    expect(r.pauses).toEqual([])
  })

  it('a direct read that does not answer in time is aborted and counts as a refusal; after three tries it is given up on', async () => {
    const r = setup({ directGiveUpMs: 1000 })
    r.svc.want('f', 1, [item('f/slow.jpg')])
    expect(r.fetches).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000) // 1 s + 1 s for its (first) MB
    expect(r.fetches[0].signal.aborted).toBe(true)
    r.fetches[0].resolve({ ok: false, refused: false, status: 0, why: 'aborted' })
    await flush()
    expect(r.fetches).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2000)
    r.fetches[1].resolve({ ok: false, refused: false, status: 0, why: 'aborted' })
    // The third time-out in a row: a pause, and the file is given up on.
    await vi.advanceTimersByTimeAsync(2000)
    expect(r.pauses).toHaveLength(1)
    expect(r.made.map((m) => m.outcome)).toEqual(['timeout'])
    expect(r.svc.want('f', 1, [item('f/slow.jpg')])).toMatchObject([{ outcome: 'timeout' }])
  })

  it('a decode that hangs replaces the decode window; the file then goes the Windows way', async () => {
    const r = setup({ directGiveUpMs: 60_000 })
    r.svc.want('f', 1, [item('f/a.jpg')])
    r.fetches[0].resolve(ok())
    await flush()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(r.state.decoderResets).toBe(1)
    r.decodes[0].reject(new Error('decode worker was reset'))
    await flush()
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\a.jpg'])
    expect(r.pauses).toEqual([])
  })

  it('follows a change of the performance level at once', () => {
    const r = setup()
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    expect(r.fetches).toHaveLength(1)
    r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
    r.svc.poke()
    expect(r.fetches).toHaveLength(3)
  })
})

describe('the rows in view, the hover and the folder (as before v13.2)', () => {
  it('want() keeps only what it names: a waiting row not named again is never read', async () => {
    const r = setup()
    r.state.rate = { atOnce: 2, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3, 4].map((n) => item(`f/${n}.jpg`)))
    r.svc.want('f', 1, [item('f/4.jpg'), item('f/5.jpg')])
    await serve(r, 0, 'a')
    await serve(r, 1, 'b')
    expect(r.fetches.slice(2).map((f) => f.path)).toEqual(['f/4.jpg', 'f/5.jpg'])
  })

  it('does not read a file twice at once, and a list row and a tile of it share one read', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/1.jpg')])
    r.svc.want('f', 1, [item('f/1.jpg')], 128)
    expect(r.fetches).toHaveLength(1)
    await serve(r, 0, 'one')
    expect(r.made.map((m) => [m.css, m.url])).toEqual([
      [32, url('one', 64)],
      [128, url('one', 256)]
    ])
  })

  it("another folder drops the old folder's waiting rows (the hover gets null); what was running is kept but not told", async () => {
    const r = setup()
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    const hover = r.svc.large('f', 1, item('f/h.jpg'))
    r.svc.want('g', 1, [])
    await expect(hover).resolves.toBeNull()
    await serve(r, 0, 'one')
    expect(r.fetches).toHaveLength(1)
    expect(r.made).toEqual([])
    expect(r.svc.want('f', 1, [item('f/1.jpg')])).toMatchObject([{ url: url('one', 64), outcome: 'stored' }])
  })

  it('a newer hover answers the waiting older one with null', async () => {
    const r = setup()
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [item('f/1.jpg')])
    const a = r.svc.large('f', 1, item('f/a.jpg'))
    const b = r.svc.large('f', 1, item('f/b.jpg'))
    await expect(a).resolves.toBeNull()
    await serve(r, 0, 'one')
    expect(r.fetches[1].path).toBe('f/b.jpg')
    await serve(r, 1, 'B')
    await expect(b).resolves.toBe(url('B', 256))
  })

  it('a given-up hover is not remembered (v13.1): the next hover tries again', async () => {
    const r = setup({ giveUpMs: 100 })
    const p = r.svc.large('f', 1, item('f/h.mp4'))
    await vi.advanceTimersByTimeAsync(100)
    await expect(p).resolves.toBeNull()
    void r.svc.large('f', 1, item('f/h.mp4'))
    await flush()
    expect(r.shells).toHaveLength(2)
  })

  it('remembers at most 2,000 given-up files: the oldest drops out', async () => {
    const r = setup({ giveUpMs: 10, shellSlots: 4 })
    const all = Array.from({ length: 2001 }, (_, i) => item(`f/${i}.mp4`))
    r.svc.want('f', 1, all)
    await vi.advanceTimersByTimeAsync(10 * 600)
    expect(r.shells).toHaveLength(2001)
    expect(r.svc.want('f', 1, [item('f/2000.mp4')])).toMatchObject([{ outcome: 'timeout' }])
    expect(r.svc.want('f', 1, [item('f/0.mp4')])).toEqual([])
  })

  it('the stale want: one whose look at the disk ends after a newer one does not bring its rows back', async () => {
    const waiting: Array<() => void> = []
    const r = setup({ disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined } })
    r.state.rate = { atOnce: 2, perSecond: 1000, burst: 1000 }
    const older = r.svc.wantStored('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    const newer = r.svc.wantStored('f', 1, [7, 8, 9].map((n) => item(`f/${n}.jpg`)))
    for (const done of waiting.splice(3)) done()
    await newer
    for (const done of waiting.splice(0)) done()
    await older
    expect(r.fetches.map((f) => f.path)).toEqual(['f/7.jpg', 'f/8.jpg'])
  })

  it('the hover preview comes from the disk too; a hover that moved on while the disk was read gets null', async () => {
    const waiting: Array<() => void> = []
    const r = setup({ disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined } })
    const a = r.svc.large('f', 1, item('f/a.jpg'))
    const b = r.svc.large('f', 1, item('f/b.jpg'))
    waiting[1]()
    await flush()
    waiting[0]()
    await expect(a).resolves.toBeNull()
    expect(r.fetches.map((f) => f.path)).toEqual(['f/b.jpg'])
  })
})

describe('T3: background work (entry points for stage 2)', () => {
  it('after the rows in view, at half the rate and half the reads at a time; results say background', async () => {
    const r = setup()
    r.state.rate = { atOnce: 4, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [item('f/v.jpg')], undefined, [1, 2, 3, 4, 5].map((n) => item(`f/b${n}.jpg`)))
    expect(r.fetches.map((f) => f.path)).toEqual(['f/v.jpg', 'f/b1.jpg', 'f/b2.jpg'])
    await serve(r, 1, 'b1')
    expect(r.made).toMatchObject([{ path: 'f/b1.jpg', background: true, outcome: 'made', css: 32 }])
    expect(r.fetches).toHaveLength(4)
  })

  it('background takes at most half the sustained rate and never the lower half of the burst', async () => {
    const r = setup()
    r.state.rate = { atOnce: 100, perSecond: 4, burst: 4 }
    r.svc.want('f', 1, [], undefined, Array.from({ length: 20 }, (_, n) => item(`f/b${n}.jpg`)))
    // 4 tokens, 2 kept back for the rows in view; background's own bucket holds 2.
    expect(r.fetches).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10_000)
    // ~2 a second over 10 s (its own half), not 4.
    expect(r.fetches.length).toBeGreaterThanOrEqual(20)
    const s = setup()
    s.state.rate = { atOnce: 100, perSecond: 4, burst: 4 }
    s.svc.want('f', 1, [], undefined, Array.from({ length: 100 }, (_, n) => item(`f/b${n}.jpg`)))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(s.fetches.length).toBeLessThanOrEqual(2 + 2 * 10 + 1)
    expect(s.fetches.length).toBeGreaterThanOrEqual(18)
  })

  it('waits while a transfer batch or a bin run is under way, and goes on when told or at the next look', async () => {
    const r = setup()
    r.state.held = true
    r.svc.want('f', 1, [item('f/v.jpg')], undefined, [item('f/b.jpg')])
    expect(r.fetches.map((f) => f.path)).toEqual(['f/v.jpg'])
    r.state.held = false
    r.svc.poke()
    expect(r.fetches.map((f) => f.path)).toEqual(['f/v.jpg', 'f/b.jpg'])
    const s = setup()
    s.state.held = true
    s.svc.want('f', 1, [], undefined, [item('f/b.jpg')])
    s.state.held = false
    await vi.advanceTimersByTimeAsync(THUMB_HOLD_POLL_MS)
    expect(s.fetches.map((f) => f.path)).toEqual(['f/b.jpg'])
  })

  it('is dropped when the folder is left, by dropBackground, or by a new list; a list left out keeps it', () => {
    const r = setup()
    r.state.held = true
    r.svc.want('f', 1, [], undefined, [item('f/b1.jpg'), item('f/b2.jpg')])
    r.svc.want('f', 1, [])
    r.svc.want('g', 1, [])
    r.state.held = false
    r.svc.poke()
    expect(r.fetches).toEqual([])
    r.state.held = true
    r.svc.want('g', 1, [], undefined, [item('g/b1.jpg')])
    r.svc.want('g', 1, [], undefined, [item('g/b2.jpg')])
    r.svc.want('g', 1, [])
    r.state.held = false
    r.svc.poke()
    expect(r.fetches.map((f) => f.path)).toEqual(['g/b2.jpg'])
    r.state.held = true
    r.svc.want('g', 1, [], undefined, [item('g/b3.jpg')])
    r.svc.dropBackground('g')
    r.state.held = false
    r.svc.poke()
    expect(r.fetches.map((f) => f.path)).toEqual(['g/b2.jpg'])
  })

  it('looks at the disk first: what is stored is answered from there, without reading the file', async () => {
    const r = diskSetup()
    r.stored.set(keyText({ path: 'f/b1.jpg', size: 10, modTime: MOD, rendition: 'r64' }), url('disk', 64))
    r.svc.want('f', 1, [], undefined, [item('f/b1.jpg'), item('f/b2.jpg')])
    await flush()
    expect(r.made).toMatchObject([{ path: 'f/b1.jpg', url: url('disk', 64), outcome: 'stored', background: true }])
    expect(r.fetches.map((f) => f.path)).toEqual(['f/b2.jpg'])
  })

  it('a list of a whole big folder (21,500 files) is not walked to its end at every step', async () => {
    const r = diskSetup()
    r.state.rate = { atOnce: 32, perSecond: 10, burst: 60 }
    const all = Array.from({ length: 21_500 }, (_, n) => item(`f/b${n}.jpg`))
    const t0 = process.hrtime.bigint()
    r.svc.want('f', 1, [], undefined, all)
    for (let i = 0; i < 200; i++) {
      await flush()
      r.svc.poke()
    }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    expect(ms).toBeLessThan(2000)
    // Looked at the disk 8 at a time, in the list's order; read within background's share.
    expect(r.gets.slice(0, 3).map((k) => k.path)).toEqual(['f/b0.jpg', 'f/b1.jpg', 'f/b2.jpg'])
    expect(r.fetches.length).toBeLessThanOrEqual(16)
    expect(r.fetches.length).toBeGreaterThan(0)
  })

  it('what memory knows is answered at once, marked background', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.jpg')])
    await serve(r, 0, 'A')
    const res = r.svc.want('f', 1, [], undefined, [item('f/a.jpg'), item('f/n.txt')])
    expect(res).toMatchObject([
      { path: 'f/a.jpg', outcome: 'stored', background: true },
      { path: 'f/n.txt', outcome: 'none', background: true }
    ])
  })
})

describe('T4: made at upload (entry points for stage 2)', () => {
  it('a picture from the PC copy: read from the PC, decoded, kept under the key of the vault entry; no Drive read', async () => {
    const r = diskSetup()
    const done = r.svc.makeFromLocal(item('f/new.jpg', 10, '2026-12-09T14:58:32.4567Z'), 'C:\\pics\\new.jpg')
    await flush()
    expect(r.reads).toEqual(['C:\\pics\\new.jpg'])
    expect(r.fetches).toEqual([])
    r.decodes[0].resolve(pics('N', r.decodes[0].sizes))
    await expect(done).resolves.toBe(true)
    expect(r.puts.map((k) => k.rendition)).toEqual(['r64', 'r256', 'r512'])
    // The listing later says .123: the same second.
    expect(await r.svc.wantStored('f', 1, [item('f/new.jpg', 10, '2026-12-09T14:58:32.123Z')])).toMatchObject([{ outcome: 'stored' }])
    expect(r.fetches).toEqual([])
  })

  it('a video by Windows on the PC copy; a picture over 48 MB, a file of no kind: false at once', async () => {
    const r = setup()
    r.state.mounted = false
    const v = r.svc.makeFromLocal(item('f/clip.mp4', 900 * 1024 * 1024), 'C:\\v\\clip.mp4')
    expect(r.shells.map((s) => [s.path, s.sizes])).toEqual([['C:\\v\\clip.mp4', [64, 256, 512]]])
    r.shells[0].resolve(pics('V', [64, 256, 512]))
    await expect(v).resolves.toBe(true)
    await expect(r.svc.makeFromLocal(item('f/huge.png', 49 * 1024 * 1024), 'C:\\huge.png')).resolves.toBe(false)
    await expect(r.svc.makeFromLocal(item('f/a.txt'), 'C:\\a.txt')).resolves.toBe(false)
  })

  it('a PC copy that can not be read or decoded goes to Windows on the PC copy; a failure is silent (false)', async () => {
    const r = setup()
    const a = r.svc.makeFromLocal(item('f/unreadable.png'), 'C:\\unreadable.png')
    await flush()
    expect(r.shells.map((s) => s.path)).toEqual(['C:\\unreadable.png'])
    r.shells[0].resolve(null)
    await expect(a).resolves.toBe(false)
    // "none" of an upload is not remembered for the file.
    r.svc.want('f', 1, [item('f/unreadable.png')])
    expect(r.fetches).toHaveLength(1)
  })

  it('at most two at a time, and none starts before the rows in view', async () => {
    const r = setup({ shellSlots: 4 })
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    const ups = [1, 2, 3].map((n) => r.svc.makeFromLocal(item(`f/u${n}.mp4`), `C:\\u${n}.mp4`))
    expect(r.shells.map((s) => s.path)).toEqual(['C:\\u1.mp4', 'C:\\u2.mp4'])
    r.shells[0].resolve(pics('u1', [64, 256, 512]))
    await expect(ups[0]).resolves.toBe(true)
    expect(r.shells.map((s) => s.path)).toEqual(['C:\\u1.mp4', 'C:\\u2.mp4', 'C:\\u3.mp4'])
  })

  it('through the drive for a file it just uploaded (Windows on X:), not while X: is away', async () => {
    const r = setup()
    const d = r.svc.makeFromDrive(item('f/x.heic'))
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\x.heic'])
    expect(r.fetches).toEqual([])
    r.shells[0].resolve(pics('X', [64, 256, 512]))
    await expect(d).resolves.toBe(true)
    r.state.mounted = false
    await expect(r.svc.makeFromDrive(item('f/y.heic'))).resolves.toBe(false)
  })

  it('a row in view of a file being made from its PC copy waits for that, and is not read from Drive', async () => {
    const r = setup()
    const up = r.svc.makeFromLocal(item('f/new.png'), 'C:\\new.png')
    await flush()
    r.svc.want('f', 1, [item('f/new.png')])
    expect(r.fetches).toEqual([])
    r.decodes[0].resolve(pics('N', r.decodes[0].sizes))
    await expect(up).resolves.toBe(true)
    expect(r.made).toMatchObject([{ path: 'f/new.png', url: url('N', 64), outcome: 'made' }])
  })

  it('is not stopped by a refusal pause (no Drive read)', async () => {
    const r = setup()
    r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    for (const f of r.fetches.slice(0, 3)) f.resolve(refused)
    await flush()
    expect(r.pauses).toHaveLength(1)
    void r.svc.makeFromLocal(item('f/u.png'), 'C:\\u.png')
    await flush()
    expect(r.decodes).toHaveLength(1)
  })
})
