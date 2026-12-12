// The thumbnail scheduler (no Electron), v13.2: fake direct reads, decode window and Windows windows whose every call
// can be answered from outside; fake timers (and with them the clock of the token bucket).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FetchResult } from '../src/main/vault/thumbFetch'
import type { VideoMakeResult, VideoMaker } from '../src/main/vault/videoThumb'
import {
  THUMB_BG_BATCH_MS,
  THUMB_DIRECT_GIVE_UP_MS,
  THUMB_GIVE_UP_MS,
  THUMB_GIVE_UP_TTL_MS,
  THUMB_HOLD_POLL_MS,
  THUMB_SHELL_SLOTS,
  THUMB_UPLOAD_AT_ONCE,
  THUMB_VIDEO_AT_ONCE,
  THUMB_VIDEO_GIVE_UP_MS,
  THUMB_VIDEO_READ_GIVE_UP_MS,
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
import type { ThumbBackgroundBatch, ThumbItem, ThumbResult } from '../src/shared/types'

type ShellCall = { slot: number; path: string; sizes: readonly number[]; resolve: (p: Picture[] | null) => void; reject: (e: Error) => void }
type DecodeCall = { bytes: Uint8Array; type: string; sizes: readonly number[]; resolve: (p: Picture[] | null) => void; reject: (e: Error) => void }
type FetchCall = { path: string; signal: AbortSignal; resolve: (r: FetchResult) => void }
type RangeCall = { path: string; start: number; end: number; signal: AbortSignal; resolve: (r: FetchResult) => void }

const FREE = { atOnce: 8, perSecond: 1000, burst: 1000 }

function setup(over: Partial<ThumbDeps> = {}) {
  const shells: ShellCall[] = []
  const decodes: DecodeCall[] = []
  const fetches: FetchCall[] = []
  const ranges: RangeCall[] = []
  const resets: number[] = []
  const made: ThumbResult[] = []
  const pauses: (number | null)[] = []
  const reads: string[] = []
  const bg: ThumbBackgroundBatch[] = []
  const state = { mounted: true, ready: true, rate: { ...FREE }, held: false, decoderResets: 0, previewCss: 0 }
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
      get: (path, o) => new Promise((resolve) => void fetches.push({ path, signal: o.signal, resolve })),
      range: (path, o) => new Promise((resolve) => void ranges.push({ path, start: o.start, end: o.endInclusive, signal: o.signal, resolve }))
    },
    xPath: (p) => (p.includes(':') ? null : `X:\\${p.replace(/\//g, '\\')}`),
    mounted: () => state.mounted,
    onMade: (r) => void made.push(r),
    onBackground: (b) => void bg.push(b),
    onPause: (u) => void pauses.push(u),
    rate: () => state.rate,
    backgroundHeld: () => state.held,
    previewCss: () => state.previewCss,
    readLocal: async (p) => {
      reads.push(p)
      return p.endsWith('unreadable.png') ? null : Buffer.from(`local ${p}`)
    },
    shellSlots: 2,
    ...over
  })
  /** Background answers told so far (their batches come within THUMB_BG_BATCH_MS). */
  const bgDone = (): number => bg.reduce((n, b) => n + b.done, 0)
  return { svc, shells, decodes, fetches, ranges, resets, made, pauses, reads, state, bg, bgDone }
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
/** The first bytes of a PNG of w × h (a picture whose size is known is decoded beside others; review S6). */
const pngHead = (w = 10, h = 10): Buffer => {
  const b = Buffer.alloc(24)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(0x0d0a1a0a, 4)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}
const ok = (text = 'bytes'): FetchResult => ({ ok: true, bytes: Buffer.concat([pngHead(), Buffer.from(text)]), length: null, lastModified: null })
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

  it('has the specified constants: four Windows windows (v13.1 6 / 8 by level is gone), 30 s, two uploads at a time', () => {
    expect(THUMB_SHELL_SLOTS).toBe(4)
    expect(THUMB_GIVE_UP_MS).toBe(30_000)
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
    expect(Buffer.from(r.decodes[0].bytes).subarray(24).toString()).toBe('A')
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

  it('review S4: without X:, a picture whose direct read fails for good is not read again on every scroll; with X: it goes the Windows way at once', async () => {
    const r = setup()
    r.state.mounted = false
    r.svc.want('f', 1, [item('f/gone.png'), item('f/odd.png'), item('f/blip.png')])
    r.fetches[0].resolve(notFound)
    r.fetches[1].resolve(ok())
    // No answer at all (rclone restarting): may work next time.
    r.fetches[2].resolve({ ok: false, refused: false, status: 0, why: 'ECONNREFUSED' })
    await flush()
    r.decodes[0].resolve(null)
    await flush()
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([
      ['f/gone.png', 'failed'],
      ['f/blip.png', 'failed'],
      ['f/odd.png', 'failed']
    ])
    // The next scroll: the two that fail for good are answered at once; the blip is read again.
    expect(r.svc.want('f', 1, [item('f/gone.png'), item('f/odd.png'), item('f/blip.png')])).toMatchObject([
      { path: 'f/gone.png', url: null, outcome: 'timeout' },
      { path: 'f/odd.png', url: null, outcome: 'timeout' }
    ])
    expect(r.fetches.map((f) => f.path)).toEqual(['f/gone.png', 'f/odd.png', 'f/blip.png', 'f/blip.png'])
    // X: comes: they go the Windows way, without another direct read.
    r.state.mounted = true
    r.svc.want('f', 1, [item('f/gone.png'), item('f/odd.png')])
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\gone.png', 'X:\\f\\odd.png'])
    expect(r.fetches).toHaveLength(4)
  })

  it('review S6: pictures whose size the first bytes do not tell are decoded one at a time', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.png'), item('f/b.png')])
    r.fetches[0].resolve({ ok: true, bytes: Buffer.from('no header a'), length: null, lastModified: null })
    r.fetches[1].resolve({ ok: true, bytes: Buffer.from('no header b'), length: null, lastModified: null })
    await flush()
    expect(r.decodes).toHaveLength(1)
    r.decodes[0].resolve(pics('A', r.decodes[0].sizes))
    await flush()
    expect(r.decodes).toHaveLength(2)
  })

  it('sends the decode window only the file, not the buffer it is a part of (review N3)', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.png')])
    const pool = Buffer.alloc(8192, 7)
    const file = pool.subarray(100, 100 + 40)
    pngHead().copy(file)
    r.fetches[0].resolve({ ok: true, bytes: file, length: null, lastModified: null })
    await flush()
    expect(r.decodes[0].bytes.byteLength).toBe(40)
    expect(r.decodes[0].bytes.buffer.byteLength).toBe(40)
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

  it('Windows has none: remembered as "none"; a Windows failure or dead window: tried once more, then failed, not remembered', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/none.mp4'), item('f/dead.mp4')])
    r.shells[0].resolve(null)
    r.shells[1].reject(new Error('worker died'))
    await flush()
    // The failure is not told yet: the file is tried once more.
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([['f/none.mp4', 'none']])
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\none.mp4', 'X:\\f\\dead.mp4', 'X:\\f\\dead.mp4'])
    r.shells[2].resolve(pics('dead', [64]))
    await flush()
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([
      ['f/none.mp4', 'none'],
      ['f/dead.mp4', 'made']
    ])
  })

  it('a Windows failure twice ends as failed, and is not remembered', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/dead.mp4')])
    r.shells[0].reject(new Error('Failed to get thumbnail from local thumbnail cache reference'))
    await flush()
    r.shells[1].reject(new Error('again'))
    await flush()
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([['f/dead.mp4', 'failed']])
    expect(r.svc.want('f', 1, [item('f/dead.mp4')])).toEqual([])
    expect(r.shells).toHaveLength(3)
  })

  it('a file given up on is read again once THUMB_GIVE_UP_TTL_MS has passed', async () => {
    const r = setup({ giveUpMs: 100 })
    r.svc.want('f', 1, [item('f/slow.mp4')])
    await vi.advanceTimersByTimeAsync(100)
    expect(r.made.map((m) => m.outcome)).toEqual(['timeout'])
    expect(r.svc.want('f', 1, [item('f/slow.mp4')])).toMatchObject([{ outcome: 'timeout' }])
    await vi.advanceTimersByTimeAsync(THUMB_GIVE_UP_TTL_MS)
    expect(r.svc.want('f', 1, [item('f/slow.mp4')])).toEqual([])
    expect(r.shells).toHaveLength(2)
  })

  it('rows scrolled past keep their place in line as background work instead of being dropped', async () => {
    const r = setup({ shellSlots: 1 })
    const rows = (a: number, b: number): ThumbItem[] => Array.from({ length: b - a }, (_, i) => item(`f/v${a + i}.mp4`))
    r.svc.want('f', 1, rows(0, 4))
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\v0.mp4'])
    // Scrolled: rows 10-13 are in view now; 1-3 were waiting and stay behind them.
    r.svc.want('f', 1, rows(10, 14))
    r.shells[0].resolve(pics('v0', [64]))
    await flush()
    const order: string[] = []
    for (let i = 1; i < 8 && r.shells[i]; i++) {
      order.push(r.shells[i].path)
      r.shells[i].resolve(pics('v' + i, [64]))
      await flush()
    }
    expect(order.slice(0, 4)).toEqual([10, 11, 12, 13].map((n) => 'X:\\f\\v' + n + '.mp4'))
    expect(order.slice(4).sort()).toEqual([1, 2, 3].map((n) => 'X:\\f\\v' + n + '.mp4'))
    expect(order).toHaveLength(7)
    expect(r.made.filter((m) => m.background !== true).map((m) => m.path).sort()).toEqual(['f/v0.mp4', 'f/v10.mp4', 'f/v11.mp4', 'f/v12.mp4', 'f/v13.mp4'])
  })

  it('a Windows thumbnail is given up on after 30 s: the window reset, told as timeout, remembered; a late answer is ignored', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.mp4'), item('f/b.mp4'), item('f/c.mp4')])
    expect(r.shells).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(29_999)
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
    // Hover previews of 256, 384 and 512 (on a display of 100 %; v13.3: 512 css on a scaled display needs the big one).
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 256)).resolves.toBe(url('A', 256))
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 384)).resolves.toBe(url('A', 512))
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 512)).resolves.toBe(url('A', 512))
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

  it('v13.3 P1: a preview above 512 that has to read the file makes the big one (1024) with the others; never read again for it', async () => {
    const r = diskSetup()
    const big = r.svc.large('f', 1, item('f/a.jpg'), 768)
    await flush()
    expect(r.fetches).toHaveLength(1)
    r.fetches[0].resolve(ok('B'))
    await flush()
    expect(r.decodes[0].sizes).toEqual([64, 256, 512, 1024])
    r.decodes[0].resolve(pics('B', [64, 256, 512, 1024]))
    await expect(big).resolves.toBe(url('B', 1024))
    expect(r.puts.map((k) => k.rendition)).toEqual(['r64', 'r256', 'r512', 'r1024'])
    // 768 and 1024 css, at 100 % and at 125 %: all from the big one, no read.
    for (const [css, scale] of [[768, 1], [768, 1.25], [1024, 1], [512, 1.5]] as const) {
      await expect(r.svc.large('f', scale, item('f/a.jpg'), css)).resolves.toBe(url('B', 1024))
    }
    // After a restart: from the disk.
    const next = diskSetup()
    for (const [k, v] of r.stored) next.stored.set(k, v)
    await expect(next.svc.large('f', 1.25, item('f/a.jpg'), 768)).resolves.toBe(url('B', 1024))
    expect(r.fetches).toHaveLength(1)
    expect(next.fetches).toEqual([])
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

  it('a direct read that does not answer in time is aborted and counts as a refusal; review S5: it is read again after the stop, never remembered as given up', async () => {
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
    // The third time-out in a row begins a stop: the file waits for its end (not counted, not given up on).
    await vi.advanceTimersByTimeAsync(2000)
    expect(r.pauses).toHaveLength(1)
    expect(r.made).toEqual([])
    expect(r.fetches).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.fetches).toHaveLength(4)
    // A time-out after the stop: its third counted try; it ends without a picture and is not remembered.
    await vi.advanceTimersByTimeAsync(2000)
    expect(r.made.map((m) => m.outcome)).toEqual(['timeout'])
    expect(r.svc.want('f', 1, [item('f/slow.jpg')])).toEqual([])
    expect(r.fetches).toHaveLength(5)
  })

  it('review S5: a Windows thumbnail that times out while Google refuses is not remembered as given up', async () => {
    const r = setup({ giveUpMs: 30_000 })
    r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [item('f/v.mp4'), item('f/1.jpg'), item('f/2.jpg'), item('f/3.jpg')])
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\v.mp4'])
    for (const f of r.fetches.slice(0, 3)) f.resolve(refused)
    await flush()
    expect(r.pauses).toHaveLength(1)
    // The video's 30 s run out during the stop: told as a time-out, but read again later.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([['f/v.mp4', 'timeout']])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.svc.want('f', 1, [item('f/v.mp4')])).toEqual([])
    expect(r.shells).toHaveLength(2)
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
    // (Each looks at the sharp ones on the disk in turn: 256, 512, 1024.) The newer one's looks end first.
    for (let i = 0; i < 3; i++) {
      waiting.splice(1, 1)[0]()
      await flush()
    }
    for (let i = 0; i < 3; i++) {
      waiting.splice(0, 1)[0]()
      await flush()
    }
    await expect(a).resolves.toBeNull()
    expect(r.fetches.map((f) => f.path)).toEqual(['f/b.jpg'])
    void b
  })
})

describe('T3: background work (entry points for stage 2)', () => {
  it('after the rows in view, at half the rate and half the reads at a time; answers are counted in batches, without pictures', async () => {
    const r = setup()
    r.state.rate = { atOnce: 4, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, [item('f/v.jpg')], undefined, [1, 2, 3, 4, 5].map((n) => item(`f/b${n}.jpg`)))
    expect(r.fetches.map((f) => f.path)).toEqual(['f/v.jpg', 'f/b1.jpg', 'f/b2.jpg'])
    await serve(r, 1, 'b1')
    // Nothing of it reaches the rows' channel; the batch comes a moment later.
    expect(r.made).toEqual([])
    expect(r.fetches).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
    expect(r.bg).toEqual([{ folder: 'f', css: 32, done: 1, log: [{ name: 'b1.jpg', outcome: 'made', ms: 0 }] }])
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
    expect(r.fetches.map((f) => f.path)).toEqual(['f/b2.jpg'])
    await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
    expect(r.bg).toEqual([{ folder: 'f', css: 32, done: 1, log: [{ name: 'b1.jpg', outcome: 'stored' }] }])
    expect(r.made).toEqual([])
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

  it('what memory knows is counted at once (in the next batch), not answered in the reply', async () => {
    const r = setup()
    r.svc.want('f', 1, [item('f/a.jpg')])
    await serve(r, 0, 'A')
    const res = r.svc.want('f', 1, [], undefined, [item('f/a.jpg'), item('f/n.txt')])
    expect(res).toEqual([])
    await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
    expect(r.bg).toEqual([
      { folder: 'f', css: 32, done: 2, log: [{ name: 'a.jpg', outcome: 'stored' }, { name: 'n.txt', outcome: 'none' }] }
    ])
  })

  it('review S1: a revisited folder of 21,500 known pictures sends no picture and no big message', async () => {
    const r = setup({ memoryBytes: 64 * 1024 * 1024 })
    const all = Array.from({ length: 21_500 }, (_, n) => item(`f/sub/photo ${n}.jpg`))
    // Every one made once (in memory now, as after a first visit).
    r.state.rate = { atOnce: 100_000, perSecond: 1e9, burst: 1e9 }
    r.svc.want('f', 1, all.slice(0, 200))
    for (let i = 0; i < 200; i++) await serve(r, i, `p${i}`)
    // Revisited: the list comes again (another order).
    r.svc.want('g', 1, [])
    const bytesOf = (v: unknown): number => Buffer.byteLength(JSON.stringify(v))
    const reply = r.svc.want('f', 1, all.slice(0, 40), undefined, [...all.slice(40)].reverse())
    expect(bytesOf(reply)).toBeLessThan(40 * 1024)
    await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
    // The 160 known ones are counted in one batch of a few KB (the log keeps the last 30); no data URL anywhere.
    const known = r.bg.reduce((n, b) => n + b.done, 0)
    expect(known).toBe(160)
    for (const b of r.bg) {
      expect(bytesOf(b)).toBeLessThan(4 * 1024)
      expect(b.log.length).toBeLessThanOrEqual(30)
      expect(JSON.stringify(b)).not.toContain('data:')
    }
  })

  it('review S2: a want overtaken by a newer one while it looked at the disk still brings its background list', async () => {
    const waiting: Array<() => void> = []
    const r = setup({ disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined } })
    r.state.rate = { atOnce: 2, perSecond: 1000, burst: 1000 }
    const first = r.svc.wantStored('f', 1, [item('f/1.jpg')], undefined, [item('f/b1.jpg'), item('f/b2.jpg')])
    const second = r.svc.wantStored('f', 1, [item('f/2.jpg')])
    waiting[1]()
    await second
    waiting[0]()
    await first
    await flush()
    // The second's row, then the first's background list (its disk looks answered by the test).
    for (const done of waiting.splice(0)) done()
    await flush()
    expect(r.fetches.map((f) => f.path)).toEqual(['f/2.jpg', 'f/b1.jpg'])
    // A newer list is not replaced by an older one that comes late.
    const s = setup({ disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined } })
    waiting.length = 0
    s.state.held = true
    const old = s.svc.wantStored('f', 1, [item('f/1.jpg')], undefined, [item('f/old.jpg')])
    const newer = s.svc.wantStored('f', 1, [item('f/2.jpg')], undefined, [item('f/new.jpg')])
    waiting[1]()
    await newer
    waiting[0]()
    await old
    s.state.held = false
    s.svc.poke()
    for (let i = 0; i < 3; i++) {
      for (const done of waiting.splice(0)) done()
      await flush()
    }
    expect(s.fetches.map((f) => f.path)).toEqual(['f/2.jpg', 'f/new.jpg'])
  })

  describe('review M1: a step never walks the list (20,000 files)', () => {
    /** A service whose every look at how a job is made (rclone ready?) is counted. */
    function counted(over: Partial<ThumbDeps> = {}) {
      let looks = 0
      const r = diskSetup({
        fetcher: {
          ready: () => {
            if (++looks > 50_000) throw new Error('walked the list again and again')
            return true
          },
          get: (path, o) => new Promise((resolve) => void r.fetches.push({ path, signal: o.signal, resolve }))
        },
        ...over
      })
      return { ...r, looks: () => looks }
    }
    const list = Array.from({ length: 20_000 }, (_, n) => item(`f/b${n}.jpg`))
    /** Lets disk looks end and timers run for `ms`, in steps. */
    async function run(ms: number): Promise<void> {
      for (let t = 0; t < ms; t += 100) {
        await flush()
        await vi.advanceTimersByTimeAsync(100)
      }
    }

    it('while the rows in view wait for tokens', async () => {
      const r = counted()
      r.state.rate = { atOnce: 32, perSecond: 1, burst: 1 }
      r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/v${n}.jpg`)), undefined, list)
      await run(30_000)
      // About one look per step and per token, not per file of the list.
      expect(r.looks()).toBeLessThan(2_000)
      // Only a round of files was looked at on the disk ahead of their reads.
      expect(r.gets.length).toBeLessThan(100)
    })

    it('during a refusal pause', async () => {
      const r = counted()
      r.state.rate = { atOnce: 3, perSecond: 1000, burst: 1000 }
      r.svc.want('f', 1, [1, 2, 3].map((n) => item(`f/v${n}.jpg`)), undefined, list)
      for (const f of r.fetches.slice(0, 3)) f.resolve(refused)
      await flush()
      expect(r.pauses).toHaveLength(1)
      const before = r.looks()
      await run(59_000)
      expect(r.looks() - before).toBeLessThan(2_000)
      expect(r.gets.length).toBeLessThan(100)
    })

    it('at the cap of 보통 (8 background reads that do not answer)', async () => {
      const r = counted()
      r.state.rate = { atOnce: 16, perSecond: 1000, burst: 1000 }
      r.svc.want('f', 1, [], undefined, list)
      await run(10_000)
      expect(r.fetches).toHaveLength(8)
      expect(r.looks()).toBeLessThan(2_000)
      expect(r.gets.length).toBeLessThan(100)
    })

    it('and the whole list is still made, in order, once reads go through', async () => {
      const r = counted()
      r.state.rate = { atOnce: 1000, perSecond: 1000, burst: 1000 }
      const few = list.slice(0, 300)
      r.svc.want('f', 1, [], undefined, few)
      // Answer every read and decode as it comes, until nothing more comes.
      let fetched = 0
      let decoded = 0
      for (let step = 0; step < 2_000 && decoded < 300; step++) {
        await flush()
        while (fetched < r.fetches.length) r.fetches[fetched++].resolve(ok('b'))
        await flush()
        while (decoded < r.decodes.length) {
          const d = r.decodes[decoded++]
          d.resolve(pics('b', d.sizes))
        }
      }
      await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
      expect(r.fetches.map((f) => f.path)).toEqual(few.map((f) => f.path))
      expect(r.bgDone()).toBe(300)
      expect(r.looks()).toBeLessThan(3_000)
    })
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

  it('a row in view of a file being made from its PC copy waits for that, is not read from Drive, and is answered under its own time text (review S3)', async () => {
    const r = setup()
    // The PC copy's time as node gives it; the listing writes the same second otherwise.
    const up = r.svc.makeFromLocal(item('f/new.png', 10, '2026-12-09T14:58:32.971Z'), 'C:\\new.png')
    await flush()
    const listed = item('f/new.png', 10, '2026-12-09T23:58:32.9714895+09:00')
    r.svc.want('f', 1, [listed])
    expect(r.fetches).toEqual([])
    r.decodes[0].resolve(pics('N', r.decodes[0].sizes))
    await expect(up).resolves.toBe(true)
    expect(r.made).toEqual([{ ...listed, folder: 'f', url: url('N', 64), css: 32, outcome: 'made', ms: 0 }])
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

describe('v13.3 P1: the hover preview at once', () => {
  const BIG = [64, 256, 512, 1024]

  it('while the preview needs more than the master, every read makes the big one too: direct, Windows way, PC copy, drive, background', async () => {
    const r = setup({ shellSlots: 4 })
    r.state.previewCss = 768
    r.svc.want('f', 1.25, [item('f/a.jpg'), item('f/v.mp4')], undefined, [item('f/b.jpg')])
    r.fetches[0].resolve(ok('A'))
    r.fetches[1].resolve(ok('B'))
    await flush()
    expect(r.decodes.map((d) => d.sizes)).toEqual([BIG, BIG])
    expect(r.shells.map((x) => x.sizes)).toEqual([BIG])
    // (The PC copy's size is not known from its first bytes here: it is decoded alone, after these two.)
    for (const d of r.decodes) d.resolve(pics('x', d.sizes))
    await flush()
    void r.svc.makeFromLocal(item('f/up.png'), 'C:\\up.png')
    void r.svc.makeFromLocal(item('f/up.mp4'), 'C:\\up.mp4')
    void r.svc.makeFromDrive(item('f/x.heic'))
    await flush()
    expect(r.decodes[2].sizes).toEqual(BIG)
    expect(r.shells.slice(1).map((x) => [x.path, x.sizes])).toEqual([['C:\\up.mp4', BIG]])
    // Two uploads at a time: the drive's one starts when the PC picture is done.
    r.decodes[2].resolve(pics('u', BIG))
    await flush()
    expect(r.shells.slice(2).map((x) => [x.path, x.sizes])).toEqual([['X:\\f\\x.heic', BIG]])
  })

  it('a setting at or under 512 makes none; a change of the setting applies to the next read at once', async () => {
    const r = setup()
    r.state.previewCss = 512
    r.svc.want('f', 1, [item('f/a.jpg')])
    r.fetches[0].resolve(ok())
    await flush()
    expect(r.decodes[0].sizes).toEqual([64, 256, 512])
    r.state.previewCss = 768
    r.svc.want('f', 1, [item('f/a.jpg'), item('f/b.jpg')])
    r.fetches[1].resolve(ok())
    await flush()
    expect(r.decodes[1].sizes).toEqual(BIG)
    // Off: none.
    r.state.previewCss = 0
    r.svc.want('f', 1, [item('f/c.jpg')])
    r.fetches[2].resolve(ok())
    await flush()
    expect(r.decodes[2].sizes).toEqual([64, 256, 512])
  })

  it('never reads a file again only to add the big one: rows and background answer from 64 / 256 / 512', async () => {
    const r = diskSetup()
    r.state.previewCss = 768
    for (const n of ['a', 'b']) r.stored.set(keyText({ path: `f/${n}.jpg`, size: 10, modTime: MOD, rendition: 'r64' }), url(n, 64))
    expect(await r.svc.wantStored('f', 1.25, [item('f/a.jpg')], undefined, [item('f/b.jpg')])).toMatchObject([{ outcome: 'stored' }])
    await vi.advanceTimersByTimeAsync(THUMB_BG_BATCH_MS)
    expect(r.bgDone()).toBe(1)
    expect(r.fetches).toEqual([])
  })

  it('a file with 64 / 256 / 512 but no big one: the 512 shows at once (not sharp); its first hover reads it once, then never again', async () => {
    const r = diskSetup()
    r.state.previewCss = 768
    for (const px of [64, 256, 512]) r.stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: `r${px}` }), url('old', px))
    expect(await r.svc.previewStored(1.25, item('f/a.jpg'), 768)).toEqual({ url: url('old', 512), sharp: false })
    expect(r.fetches).toEqual([])
    const sharp = r.svc.large('f', 1.25, item('f/a.jpg'), 768)
    await flush()
    expect(r.fetches).toHaveLength(1)
    r.fetches[0].resolve(ok('N'))
    await flush()
    expect(r.decodes[0].sizes).toEqual(BIG)
    r.decodes[0].resolve(pics('N', BIG))
    await expect(sharp).resolves.toBe(url('N', 1024))
    expect(r.puts.find((k) => k.rendition === 'r1024')).toEqual({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'r1024' })
    expect(await r.svc.previewStored(1.25, item('f/a.jpg'), 768)).toEqual({ url: url('N', 1024), sharp: true })
    await expect(r.svc.large('f', 1.25, item('f/a.jpg'), 768)).resolves.toBe(url('N', 1024))
    expect(r.fetches).toHaveLength(1)
  })

  it('review M2: the 64 a list row put in memory does not hide the 512 on the disk; no read', async () => {
    const r = diskSetup()
    r.state.previewCss = 768
    r.stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'r64' }), url('s', 64))
    r.stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'r512' }), url('s', 512))
    // The list row's 64 goes into memory.
    expect(await r.svc.wantStored('f', 1.25, [item('f/a.jpg')])).toMatchObject([{ url: url('s', 64), outcome: 'stored' }])
    expect(await r.svc.previewStored(1.25, item('f/a.jpg'), 768)).toEqual({ url: url('s', 512), sharp: false })
    expect(r.fetches).toEqual([])
  })

  it('review N2: a 256 preview takes a stored 512 as sharp, and is never read only to swap in a smaller one', async () => {
    const r = diskSetup()
    r.stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'r512' }), url('s', 512))
    expect(await r.svc.previewStored(1, item('f/a.jpg'), 256)).toEqual({ url: url('s', 512), sharp: true })
    await expect(r.svc.large('f', 1, item('f/a.jpg'), 256)).resolves.toBe(url('s', 512))
    expect(r.fetches).toEqual([])
  })

  it('a preview v13.2 kept (l960 for 768 css at 125 %) shows sharp at once, no read', async () => {
    const r = diskSetup()
    r.stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: MOD, rendition: 'l960' }), url('v132', 960))
    expect(await r.svc.previewStored(1.25, item('f/a.jpg'), 768)).toEqual({ url: url('v132', 960), sharp: true })
    await expect(r.svc.large('f', 1.25, item('f/a.jpg'), 768)).resolves.toBe(url('v132', 960))
    expect(r.fetches).toEqual([])
  })

  it('the stored picture never reads: nothing stored gives null; a file with no thumbnail needs no sharp call', async () => {
    const r = diskSetup()
    expect(await r.svc.previewStored(1, item('f/a.jpg'), 768)).toEqual({ url: null, sharp: false })
    expect(await r.svc.previewStored(1, item('f/a.txt'), 768)).toEqual({ url: null, sharp: true })
    expect(r.fetches).toEqual([])
    expect(r.shells).toEqual([])
  })

  it("a folder's pictures are asked for together (one group) and do not drop one another; another hover or leaving drops what has not started", async () => {
    const r = setup()
    r.state.rate = { atOnce: 1, perSecond: 1000, burst: 1000 }
    const pics4 = [1, 2, 3, 4].map((n) => r.svc.large('f', 1, item(`f/d/p${n}.jpg`), 768, 7))
    await flush()
    // In the order asked; one read at a time here, the others wait (none dropped).
    expect(r.fetches.map((f) => f.path)).toEqual(['f/d/p1.jpg'])
    await serve(r, 0, 'p1')
    await expect(pics4[0]).resolves.toBe(url('p1', 1024))
    expect(r.fetches.map((f) => f.path)).toEqual(['f/d/p1.jpg', 'f/d/p2.jpg'])
    // Another hover (group 8): what the folder still waits for gets null; p2 is being read and is kept.
    const other = r.svc.large('f', 1, item('f/x.jpg'), 768, 8)
    await expect(pics4[2]).resolves.toBeNull()
    await expect(pics4[3]).resolves.toBeNull()
    // The pointer left: the waiting request is dropped.
    r.svc.dropPreview()
    await expect(other).resolves.toBeNull()
    await serve(r, 1, 'p2')
    await expect(pics4[1]).resolves.toBe(url('p2', 1024))
    expect(r.fetches.map((f) => f.path)).toEqual(['f/d/p1.jpg', 'f/d/p2.jpg'])
  })

  it('a hover that joined a read begun without the big one (the setting changed) gets it from one more read', async () => {
    const r = setup()
    r.state.previewCss = 256
    r.svc.want('f', 1, [item('f/a.jpg')])
    r.state.previewCss = 768
    const sharp = r.svc.large('f', 1, item('f/a.jpg'), 768)
    r.fetches[0].resolve(ok('A'))
    await flush()
    expect(r.decodes[0].sizes).toEqual([64, 256, 512])
    r.decodes[0].resolve(pics('A', [64, 256, 512]))
    await flush()
    expect(r.made.map((m) => m.url)).toEqual([url('A', 64)])
    expect(r.fetches).toHaveLength(2)
    await serve(r, 1, 'B')
    await expect(sharp).resolves.toBe(url('B', 1024))
  })
})

describe('v13.12: videos made by ffmpeg from ranged reads', () => {
  type Make = { item: ThumbItem; maxPx: number; background: boolean; resolve: (r: VideoMakeResult) => void }

  function videoSetup(over: Partial<ThumbDeps> = {}) {
    const makes: Make[] = []
    const v = { ready: true }
    const video: VideoMaker = {
      ready: () => v.ready,
      make: (it, o) => new Promise<VideoMakeResult>((resolve) => void makes.push({ item: it, maxPx: o.maxPx, background: o.background === true, resolve })),
      close: () => undefined
    }
    return { ...setup({ video, ...over }), makes, v }
  }
  const rows = (n: number): ThumbItem[] => Array.from({ length: n }, (_, i) => item(`f/v${i}.mp4`))

  it('a video goes to the maker, not to Windows; its frame is decoded as a PNG and stored like any picture', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    expect(r.makes).toHaveLength(1)
    expect(r.makes[0].maxPx).toBe(512)
    expect(r.shells).toEqual([])
    r.makes[0].resolve({ ok: true, png: new Uint8Array(pngHead()) })
    await flush()
    expect(r.decodes).toHaveLength(1)
    expect(r.decodes[0].type).toBe('image/png')
    r.decodes[0].resolve(pics('a', r.decodes[0].sizes))
    await flush()
    expect(r.made.map((m) => [m.path, m.outcome])).toEqual([['f/a.mp4', 'made']])
    expect(r.shells).toEqual([])
  })

  it('needs no drive letter', async () => {
    const r = videoSetup()
    r.state.mounted = false
    r.svc.want('f', 1, [item('f/a.mp4')])
    expect(r.makes).toHaveLength(1)
  })

  it('at most THUMB_VIDEO_AT_ONCE at a time; the next starts when one ends', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, rows(THUMB_VIDEO_AT_ONCE + 1))
    expect(r.makes).toHaveLength(THUMB_VIDEO_AT_ONCE)
    r.makes[0].resolve({ ok: false, kind: 'novideo', why: '' })
    await flush()
    expect(r.makes).toHaveLength(THUMB_VIDEO_AT_ONCE + 1)
  })

  it('a video with no picture stream is "none" and is remembered', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: false, kind: 'novideo', why: '' })
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['none'])
    expect(r.svc.want('f', 1, [item('f/a.mp4')])).toMatchObject([{ outcome: 'none' }])
  })

  it('no frame: Windows tries it, and ffmpeg is not asked for that file again', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: false, kind: 'noframe', why: 'x' })
    await flush()
    expect(r.shells.map((s) => s.path)).toEqual(['X:\\f\\a.mp4'])
    r.shells[0].reject(new Error('w'))
    await flush()
    r.shells[1].reject(new Error('w'))
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['failed'])
    r.svc.want('f', 1, [item('f/a.mp4')])
    await flush()
    expect(r.makes).toHaveLength(1)
    expect(r.shells).toHaveLength(3)
  })

  it('ffmpeg that fails for another reason: Windows tries it, and ffmpeg is asked again next time', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: false, kind: 'error', why: 'x' })
    await flush()
    expect(r.shells).toHaveLength(1)
    r.shells[0].resolve(pics('w', [64, 256, 512]))
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['made'])
    r.svc.want('f', 1, [item('f/b.mp4')])
    expect(r.makes).toHaveLength(2)
  })

  it('a decode that fails sends the file to Windows too', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: true, png: new Uint8Array(pngHead()) })
    await flush()
    r.decodes[0].resolve(null)
    await flush()
    expect(r.shells).toHaveLength(1)
  })

  it('a refused file is read again, and the refusals are counted where they came (not once more)', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: false, kind: 'refused', why: '' })
    await flush()
    expect(r.pauses).toEqual([])
    expect(r.makes).toHaveLength(2)
    expect(r.made).toEqual([])
  })

  it('a changed file is not made, and not read again for a while', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    r.makes[0].resolve({ ok: false, kind: 'changed', why: '' })
    await flush()
    expect(r.made.map((m) => m.outcome)).toEqual(['failed'])
    expect(r.svc.want('f', 1, [item('f/a.mp4')])).toMatchObject([{ outcome: 'timeout' }])
    expect(r.makes).toHaveLength(1)
  })

  it('a video that takes too long is given up on like a direct read: the make is aborted and it is read again', async () => {
    const r = videoSetup()
    r.svc.want('f', 1, [item('f/a.mp4')])
    await vi.advanceTimersByTimeAsync(THUMB_VIDEO_GIVE_UP_MS)
    expect(r.makes).toHaveLength(2)
  })

  it('without the maker (or when it is not usable) videos go the Windows way as before', async () => {
    const r = videoSetup()
    r.v.ready = false
    r.svc.want('f', 1, [item('f/a.mp4')])
    expect(r.makes).toEqual([])
    expect(r.shells).toHaveLength(1)
  })

  it('the background list: at most half of THUMB_VIDEO_AT_ONCE, after the rows in view', async () => {
    const r = videoSetup()
    // the app's rate (the background's own cap, atOnce / 2, is then above the video one)
    r.state.rate = { atOnce: 32, perSecond: 1000, burst: 1000 }
    r.svc.want('f', 1, rows(2), undefined, rows(THUMB_VIDEO_AT_ONCE + 4).slice(2))
    await flush()
    expect(r.makes.slice(0, 2).map((m) => m.background)).toEqual([false, false])
    expect(r.makes.filter((m) => m.background)).toHaveLength(Math.floor(THUMB_VIDEO_AT_ONCE / 2))
    expect(r.makes.length).toBeLessThanOrEqual(THUMB_VIDEO_AT_ONCE)
  })

  describe('v13.14: prefillVideo (the vault made ahead)', () => {
    function prefillSetup() {
      const makes: Make[] = []
      const video: VideoMaker = {
        ready: () => true,
        make: (it, o) => new Promise<VideoMakeResult>((resolve) => void makes.push({ item: it, maxPx: o.maxPx, background: o.background === true, resolve })),
        close: () => undefined
      }
      return { ...diskSetup({ video }), makes }
    }

    it('makes and stores the pictures in the background share; one on the disk is not made again', async () => {
      const r = prefillSetup()
      const p = r.svc.prefillVideo(item('f/a.mp4'))
      await flush()
      expect(r.makes).toHaveLength(1)
      expect(r.makes[0].background).toBe(true)
      r.makes[0].resolve({ ok: true, png: new Uint8Array(pngHead()) })
      await flush()
      r.decodes[0].resolve(pics('a', r.decodes[0].sizes))
      await expect(p).resolves.toBe(true)
      expect(r.puts.length).toBeGreaterThan(0)
      await expect(r.svc.prefillVideo(item('f/a.mp4'))).resolves.toBe(true)
      expect(r.makes).toHaveLength(1)
      expect(r.made).toEqual([])
    })

    it('waits while background work is held, takes at most half the video runs, and the screen still gets its own', async () => {
      const r = prefillSetup()
      r.state.held = true
      for (let i = 0; i < THUMB_VIDEO_AT_ONCE; i++) void r.svc.prefillVideo(item(`p/v${i}.mp4`))
      await flush()
      expect(r.makes).toEqual([])
      r.state.held = false
      r.svc.poke()
      expect(r.makes).toHaveLength(THUMB_VIDEO_AT_ONCE / 2)
      r.svc.want('f', 1, [item('f/a.mp4')])
      expect(r.makes).toHaveLength(THUMB_VIDEO_AT_ONCE / 2 + 1)
      expect(r.makes[r.makes.length - 1].background).toBe(false)
    })

    it('a video ffmpeg can not do ends false, without the Windows way', async () => {
      const r = prefillSetup()
      const p = r.svc.prefillVideo(item('f/a.mp4'))
      await flush()
      r.makes[0].resolve({ ok: false, kind: 'noframe', why: 'x' })
      await expect(p).resolves.toBe(false)
      expect(r.shells).toEqual([])
      // and it is not tried again this session
      await expect(r.svc.prefillVideo(item('f/a.mp4'))).resolves.toBe(false)
      expect(r.makes).toHaveLength(1)
    })

    it('not a video, or no ffmpeg: false at once', async () => {
      const r = prefillSetup()
      await expect(r.svc.prefillVideo(item('f/a.jpg'))).resolves.toBe(false)
      const s = videoSetup()
      // no disk: nothing could be kept
      await expect(s.svc.prefillVideo(item('f/a.mp4'))).resolves.toBe(false)
      expect([...r.makes, ...s.makes]).toEqual([])
    })
  })

  describe('readRange', () => {
    const sig = new AbortController().signal

    it('reads through the fetcher and gives the size the drive says', async () => {
      const r = videoSetup()
      const p = r.svc.readRange('f/a.mp4', 5, 14, sig)
      await flush()
      expect(r.ranges.map((x) => [x.path, x.start, x.end])).toEqual([['f/a.mp4', 5, 14]])
      r.ranges[0].resolve({ ok: true, bytes: Buffer.alloc(10), length: 99, lastModified: null })
      expect(await p).toMatchObject({ ok: true, length: 99 })
    })

    it('waits for a token like every other Drive read, and the background only for its own half', async () => {
      const r = videoSetup()
      r.state.rate = { atOnce: 8, perSecond: 2, burst: 2 }
      const a = r.svc.readRange('f/a.mp4', 0, 9, sig)
      const b = r.svc.readRange('f/a.mp4', 10, 19, sig)
      const c = r.svc.readRange('f/a.mp4', 20, 29, sig)
      await flush()
      expect(r.ranges).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(600)
      expect(r.ranges).toHaveLength(3)
      for (const x of r.ranges) x.resolve({ ok: true, bytes: Buffer.alloc(10), length: 1, lastModified: null })
      await Promise.all([a, b, c])
    })

    it('three refusals in a row stop the reads for a minute, and the next read is refused at once', async () => {
      const r = videoSetup()
      for (let i = 0; i < 3; i++) {
        const p = r.svc.readRange('f/a.mp4', 0, 9, sig)
        await flush()
        r.ranges[i].resolve({ ok: false, refused: true, status: 429, why: 'HTTP 429' })
        expect(await p).toMatchObject({ ok: false, refused: true })
      }
      expect(r.pauses).toHaveLength(1)
      expect(await r.svc.readRange('f/a.mp4', 0, 9, sig)).toMatchObject({ ok: false, refused: true, why: 'paused' })
      expect(r.ranges).toHaveLength(3)
    })

    it('a call that takes too long counts as a refusal and is cut off', async () => {
      const r = videoSetup()
      const p = r.svc.readRange('f/a.mp4', 0, 9, sig)
      await flush()
      await vi.advanceTimersByTimeAsync(THUMB_VIDEO_READ_GIVE_UP_MS)
      expect(r.ranges[0].signal.aborted).toBe(true)
      r.ranges[0].resolve({ ok: false, refused: false, status: 0, why: 'aborted' })
      expect(await p).toMatchObject({ ok: false, refused: true, why: 'slow' })
    })

    it('a stop from outside ends the wait and the call', async () => {
      const r = videoSetup()
      const ctl = new AbortController()
      const p = r.svc.readRange('f/a.mp4', 0, 9, ctl.signal)
      await flush()
      ctl.abort()
      expect(r.ranges[0].signal.aborted).toBe(true)
      r.ranges[0].resolve({ ok: false, refused: false, status: 0, why: 'aborted' })
      expect(await p).toMatchObject({ ok: false, refused: false })
    })
  })
})