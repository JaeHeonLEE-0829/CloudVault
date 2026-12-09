// The thumbnail scheduler (no Electron): fake maker whose every call can be answered from outside, fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  THUMB_CACHE,
  THUMB_CONCURRENCY,
  THUMB_GIVE_UP_MS,
  ThumbnailService,
  previewCssOk,
  thumbPx,
  tileCssOk,
  type ThumbDeps,
  type ThumbDisk,
  type ThumbMaker
} from '../src/main/vault/thumbnails'
import type { ThumbStoreKey } from '../src/main/vault/thumbStore'
import type { ThumbItem, ThumbResult } from '../src/shared/types'

type Call = { slot: number; xPath: string; px: number; resolve: (v: string | null) => void; reject: (e: Error) => void }

function setup(over: Partial<ThumbDeps> = {}) {
  const calls: Call[] = []
  const resets: number[] = []
  const made: ThumbResult[] = []
  const state = { usable: true }
  const maker: ThumbMaker = {
    make: (slot, xPath, px) =>
      new Promise((resolve, reject) => {
        calls.push({ slot, xPath, px, resolve, reject })
      }),
    reset: (slot) => {
      resets.push(slot)
    }
  }
  const svc = new ThumbnailService({
    maker,
    xPath: (p) => (p.includes(':') ? null : `X:\\${p.replace(/\//g, '\\')}`),
    usable: () => state.usable,
    onMade: (r) => made.push(r),
    // The scheduling rules below are told with two workers (v12.2 B made the app's own number four; see 'four at a time').
    concurrency: 2,
    ...over
  })
  return { svc, calls, resets, made, state }
}

const keyText = (k: ThumbStoreKey): string => JSON.stringify([k.path, k.size, k.modTime, k.kind, k.px])

/** A service with a disk store: `stored` is what the disk holds, `gets` and `puts` every call made to it. */
function diskSetup(over: Partial<ThumbDeps> = {}) {
  const stored = new Map<string, string>()
  const gets: ThumbStoreKey[] = []
  const puts: [ThumbStoreKey, string][] = []
  const disk: ThumbDisk = {
    get: async (k) => {
      gets.push(k)
      return stored.get(keyText(k)) ?? null
    },
    put: (k, url) => {
      puts.push([k, url])
      stored.set(keyText(k), url)
    }
  }
  return { ...setup({ disk, ...over }), stored, gets, puts }
}

const item = (path: string, size = 10, modTime = 't1'): ThumbItem => ({ path, size, modTime })
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('thumbPx', () => {
  it('is css × clamped scale, rounded', () => {
    expect(thumbPx('small', 1.5)).toBe(48)
    expect(thumbPx('large', 2)).toBe(512)
    expect(thumbPx('small', NaN)).toBe(32)
    expect(thumbPx('large', 10)).toBe(1024)
    expect(thumbPx('small', 0.2)).toBe(32)
    expect(thumbPx('tile', 1, 128)).toBe(128)
    expect(thumbPx('tile', 2, 128)).toBe(256)
    expect(thumbPx('large', 1, 384)).toBe(384)
  })
  it('has the specified constants', () => {
    expect(THUMB_CONCURRENCY).toBe(4)
    expect(THUMB_GIVE_UP_MS).toBe(15_000)
    expect(THUMB_CACHE).toEqual({ small: 4000, large: 100, tile: 600 })
  })
})

describe('ThumbnailService', () => {
  it('answers what is not a picture or video, or whose X: path is null, with null at once and never makes it', async () => {
    const { svc, calls } = setup()
    const r = svc.want('f', 1, [item('f/a.txt'), item('f/b:c.jpg'), item('f/c.exe')])
    expect(r.map((x) => [x.path, x.url, x.folder])).toEqual([
      ['f/a.txt', null, 'f'],
      ['f/b:c.jpg', null, 'f'],
      ['f/c.exe', null, 'f']
    ])
    await expect(svc.large('f', 1, item('f/a.txt'))).resolves.toBeNull()
    await expect(svc.large('f', 1, item('f/b:c.jpg'))).resolves.toBeNull()
    await flush()
    expect(calls).toHaveLength(0)
  })

  it('makes at most two at a time, in the order asked', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [1, 2, 3, 4, 5].map((n) => item(`f/${n}.jpg`)))
    expect(calls.map((c) => c.xPath)).toEqual(['X:\\f\\1.jpg', 'X:\\f\\2.jpg'])
    expect(calls.map((c) => c.slot)).toEqual([0, 1])
    calls[1].resolve('data:2')
    await flush()
    expect(calls).toHaveLength(3)
    expect(calls[2].xPath).toBe('X:\\f\\3.jpg')
    expect(calls[2].slot).toBe(1)
    calls[0].resolve('data:1')
    await flush()
    expect(calls).toHaveLength(4)
    expect(calls[3].slot).toBe(0)
    expect(calls.length - 2).toBeLessThanOrEqual(2)
  })

  it('a hover request is made before the waiting small ones, at 256 × scale', async () => {
    const { svc, calls } = setup()
    svc.want('f', 2, [1, 2, 3, 4].map((n) => item(`f/${n}.jpg`)))
    const big = svc.large('f', 2, item('f/9.mp4'))
    calls[0].resolve('data:1')
    await flush()
    expect(calls[2].xPath).toBe('X:\\f\\9.mp4')
    expect(calls[2].px).toBe(512)
    expect(calls[0].px).toBe(64)
    calls[2].resolve('data:big')
    await expect(big).resolves.toBe('data:big')
  })

  it('a newer hover request answers the waiting older one with null', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [item('f/1.jpg'), item('f/2.jpg')])
    const a = svc.large('f', 1, item('f/a.jpg'))
    const b = svc.large('f', 1, item('f/b.jpg'))
    await expect(a).resolves.toBeNull()
    calls[0].resolve('x')
    await flush()
    expect(calls[2].xPath).toBe('X:\\f\\b.jpg')
    calls[2].resolve('data:b')
    await expect(b).resolves.toBe('data:b')
  })

  it('want() keeps only what it names: a waiting item not named again is never made', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [1, 2, 3, 4].map((n) => item(`f/${n}.jpg`)))
    svc.want('f', 1, [item('f/4.jpg'), item('f/5.jpg')])
    calls[0].resolve('a')
    calls[1].resolve('b')
    await flush()
    expect(calls.slice(2).map((c) => c.xPath)).toEqual(['X:\\f\\4.jpg', 'X:\\f\\5.jpg'])
  })

  it('does not queue a key that is already running', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [item('f/1.jpg')])
    svc.want('f', 1, [item('f/1.jpg')])
    await flush()
    expect(calls).toHaveLength(1)
  })

  it("a want for another folder drops the old folder's waiting requests (the hover one gets null); what was running is remembered but not sent", async () => {
    const { svc, calls, made } = setup()
    svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    const hover = svc.large('f', 1, item('f/h.jpg'))
    svc.want('g', 1, [])
    await expect(hover).resolves.toBeNull()
    calls[0].resolve('data:1')
    calls[1].resolve('data:2')
    await flush()
    expect(calls).toHaveLength(2)
    expect(made).toEqual([])
    // remembered: answered at once when asked again
    const r = svc.want('f', 1, [item('f/1.jpg')])
    expect(r[0].url).toBe('data:1')
  })

  it('a large request for another folder also drops waiting work', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    void svc.large('g', 1, item('g/x.jpg'))
    calls[0].resolve('a')
    await flush()
    expect(calls[2].xPath).toBe('X:\\g\\x.jpg')
    expect(calls).toHaveLength(3)
  })

  it('onMade is sent for a small one of the folder on display only', async () => {
    const { svc, calls, made } = setup()
    svc.want('f', 1, [item('f/1.jpg'), item('f/2.jpg')])
    svc.large('f', 1, item('f/3.jpg'))
    calls[0].resolve('data:1')
    await flush()
    expect(made).toMatchObject([{ path: 'f/1.jpg', size: 10, modTime: 't1', folder: 'f', url: 'data:1', css: 32 }])
    calls[1].resolve('data:2')
    await flush()
    expect(made).toHaveLength(2)
    calls[2].resolve('data:3')
    await flush()
    expect(made).toHaveLength(2)
  })

  it('gives up after 15 s: null, the slot reset, the next started; the late answer is ignored', async () => {
    const { svc, calls, resets, made } = setup()
    svc.want('f', 1, [item('f/1.jpg'), item('f/2.jpg'), item('f/3.jpg')])
    const hover = svc.large('f', 1, item('f/h.jpg'))
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(resets).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(resets.sort()).toEqual([0, 1])
    // both slots restarted: hover first, then the third small
    expect(calls).toHaveLength(4)
    expect(calls[2].xPath).toBe('X:\\f\\h.jpg')
    calls[0].resolve('late')
    await flush()
    // Given up on: told once as 'timeout' (the progress counts it), and the late answer adds nothing.
    expect(made.map((m) => m.outcome)).toEqual(['timeout', 'timeout'])
    // 1.jpg was given up on: remembered, answered "none" without making it again
    expect(svc.want('f', 1, [item('f/1.jpg')])).toMatchObject([{ path: 'f/1.jpg', size: 10, modTime: 't1', folder: 'f', url: null, css: 32 }])
    expect(calls).toHaveLength(4)
    calls[2].resolve('data:h')
    await expect(hover).resolves.toBe('data:h')
  })

  it('a given-up hover request answers null', async () => {
    const { svc, calls } = setup()
    const p = svc.large('f', 1, item('f/h.jpg'))
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(p).resolves.toBeNull()
    calls[0].resolve('late')
    await flush()
    // the hover job (large key) was given up on; a small one of the same file is another key and is made
    expect(svc.want('f', 1, [item('f/h.jpg')])).toEqual([])
    // v13.1: a given-up hover is not remembered; the next hover makes it again
    const again = svc.large('f', 1, item('f/h.jpg'))
    await flush()
    expect(calls).toHaveLength(3)
    calls[2].resolve('second')
    await expect(again).resolves.toBe('second')
  })

  it('uses giveUpMs when given', async () => {
    const { svc, resets } = setup({ giveUpMs: 100 })
    void svc.large('f', 1, item('f/h.jpg'))
    await vi.advanceTimersByTimeAsync(100)
    expect(resets).toEqual([0])
  })

  it('answers from memory when path, size and modTime match; another modTime or scale makes it again', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [item('f/1.jpg')])
    calls[0].resolve('data:1')
    await flush()
    expect(svc.want('f', 1, [item('f/1.jpg')])[0].url).toBe('data:1')
    expect(calls).toHaveLength(1)
    expect(svc.want('f', 1, [item('f/1.jpg', 10, 't2')])).toEqual([])
    expect(svc.want('f', 1, [item('f/1.jpg', 11, 't1')])).toEqual([])
    expect(calls).toHaveLength(3)
    calls[1].resolve('t2')
    calls[2].resolve('s11')
    await flush()
    svc.want('f', 2, [item('f/1.jpg')])
    expect(calls).toHaveLength(4)
    expect(calls[3].px).toBe(64)
    calls[3].resolve('d64')
    await flush()
    // a large one answers from memory at once
    const big = svc.large('f', 1, item('f/1.jpg'))
    expect(calls).toHaveLength(5)
    calls[4].resolve('data:L')
    await expect(big).resolves.toBe('data:L')
    await expect(svc.large('f', 1, item('f/1.jpg'))).resolves.toBe('data:L')
    expect(calls).toHaveLength(5)
  })

  it('remembers Windows\' "none" but not a dead worker or an answer that came while X: was away', async () => {
    const { svc, calls, state } = setup({ giveUpMs: 100 })
    svc.want('f', 1, [item('f/none.mp4'), item('f/dead.jpg')])
    calls[0].resolve(null)
    calls[1].reject(new Error('worker died'))
    await flush()
    expect(svc.want('f', 1, [item('f/none.mp4')])).toMatchObject([
      { path: 'f/none.mp4', size: 10, modTime: 't1', folder: 'f', url: null, css: 32 }
    ])
    expect(svc.want('f', 1, [item('f/dead.jpg')])).toEqual([])
    expect(calls).toHaveLength(3)
    // the dead worker's answer was not remembered (made again above); the give-up of that new job is (task 2)
    await vi.advanceTimersByTimeAsync(100)
    expect(svc.want('f', 1, [item('f/dead.jpg')])).toMatchObject([{ path: 'f/dead.jpg', size: 10, modTime: 't1', folder: 'f', url: null, css: 32 }])
    expect(calls).toHaveLength(3)
    // an answer that comes while X: is away
    svc.want('f', 1, [item('f/away.jpg')])
    const c = calls[calls.length - 1]
    state.usable = false
    c.resolve('data:away')
    await flush()
    state.usable = true
    expect(svc.want('f', 1, [item('f/away.jpg')])).toEqual([])
  })

  it('nothing is made while X: is not usable; when it goes away what waits is dropped', async () => {
    const { svc, calls, state } = setup()
    state.usable = false
    expect(svc.want('f', 1, [item('f/1.jpg')])).toEqual([])
    await expect(svc.large('f', 1, item('f/2.jpg'))).resolves.toBeNull()
    expect(calls).toHaveLength(0)
    state.usable = true
    svc.want('f', 1, [1, 2, 3, 4].map((n) => item(`f/${n}.jpg`)))
    const hover = svc.large('f', 1, item('f/h.jpg'))
    expect(calls).toHaveLength(2)
    state.usable = false
    calls[0].resolve('a')
    await flush()
    await expect(hover).resolves.toBeNull()
    state.usable = true
    calls[1].resolve('b')
    await flush()
    expect(calls).toHaveLength(2)
  })

  describe('remembering give-ups', () => {
    const none = (path: string, size = 10, modTime = 't1'): ThumbResult => ({ path, size, modTime, folder: 'f', url: null, css: 32 })

    it('does not make a given-up item again; another size or modTime, or a new scale, is made', async () => {
      const { svc, calls } = setup({ giveUpMs: 100 })
      svc.want('f', 1, [item('f/slow.jpg')])
      await vi.advanceTimersByTimeAsync(100)
      expect(calls).toHaveLength(1)
      expect(svc.want('f', 1, [item('f/slow.jpg')])).toMatchObject([none('f/slow.jpg')])
      expect(calls).toHaveLength(1)
      expect(svc.want('f', 1, [item('f/slow.jpg', 11, 't1')])).toEqual([])
      expect(svc.want('f', 1, [item('f/slow.jpg', 10, 't2')])).toEqual([])
      expect(svc.want('f', 2, [item('f/slow.jpg')])).toEqual([])
      // the first give-up call + two slots busy with the size and modTime changes; the new scale waits for a slot
      expect(calls).toHaveLength(3)
      expect(calls[1].px).toBe(32)
      calls[1].resolve('a')
      await flush()
      expect(calls).toHaveLength(4)
      expect(calls[3].px).toBe(64)
    })

    it('a given-up hover preview is tried again at the next hover (v13.1: only the small ones are remembered)', async () => {
      const { svc, calls } = setup({ giveUpMs: 100 })
      const p = svc.large('f', 1, item('f/h.jpg'))
      await vi.advanceTimersByTimeAsync(100)
      await expect(p).resolves.toBeNull()
      void svc.large('f', 1, item('f/h.jpg'))
      await flush()
      expect(calls).toHaveLength(2)
    })

    it('remembers at most 2,000: the oldest drops out on the 2,001st', async () => {
      const { svc, calls } = setup({ giveUpMs: 10 })
      const all = Array.from({ length: 2001 }, (_, i) => item(`f/${i}.jpg`))
      svc.want('f', 1, all)
      await vi.advanceTimersByTimeAsync(10 * 1100)
      expect(calls).toHaveLength(2001)
      expect(svc.want('f', 1, [item('f/2000.jpg')])).toMatchObject([none('f/2000.jpg')])
      expect(svc.want('f', 1, [item('f/1.jpg')])).toMatchObject([none('f/1.jpg')])
      expect(calls).toHaveLength(2001)
      expect(svc.want('f', 1, [item('f/0.jpg')])).toEqual([]) // the oldest was forgotten: made again
      expect(calls).toHaveLength(2002)
    })

    it('dropAll (X: disconnected) forgets them', async () => {
      const { svc, calls } = setup({ giveUpMs: 100 })
      svc.want('f', 1, [item('f/slow.jpg')])
      await vi.advanceTimersByTimeAsync(100)
      svc.dropAll()
      expect(svc.want('f', 1, [item('f/slow.jpg')])).toEqual([])
      expect(calls).toHaveLength(2)
    })

    it('a job that started before an X: blip and gives up after X: is back is not remembered', async () => {
      const { svc, calls } = setup({ giveUpMs: 100 })
      svc.want('f', 1, [item('f/blip.jpg')])
      expect(calls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(50)
      svc.dropAll() // the unmount; X: is usable again by the time the job gives up
      await vi.advanceTimersByTimeAsync(50)
      expect(svc.want('f', 1, [item('f/blip.jpg')])).toEqual([])
      expect(calls).toHaveLength(2)
    })

    it('a give-up while X: is not usable is not remembered', async () => {
      const { svc, calls, state } = setup({ giveUpMs: 100 })
      svc.want('f', 1, [item('f/away.jpg')])
      state.usable = false
      await vi.advanceTimersByTimeAsync(100)
      state.usable = true
      expect(svc.want('f', 1, [item('f/away.jpg')])).toEqual([])
      expect(calls).toHaveLength(2)
    })

    it('a dead worker is not remembered', async () => {
      const { svc, calls } = setup()
      svc.want('f', 1, [item('f/d.jpg')])
      calls[0].reject(new Error('died'))
      await flush()
      expect(svc.want('f', 1, [item('f/d.jpg')])).toEqual([])
      expect(calls).toHaveLength(2)
    })
  })

  it('memory keeps the most recently used', async () => {
    const { svc, calls } = setup({ cache: { small: 2, large: 1 } })
    for (const n of [1, 2]) {
      svc.want('f', 1, [item(`f/${n}.jpg`)])
      calls[calls.length - 1].resolve(`d${n}`)
      await flush()
    }
    expect(svc.want('f', 1, [item('f/1.jpg')])[0].url).toBe('d1') // 1 is now the newest
    svc.want('f', 1, [item('f/3.jpg')])
    calls[calls.length - 1].resolve('d3')
    await flush()
    expect(svc.want('f', 1, [item('f/1.jpg')])[0].url).toBe('d1')
    expect(svc.want('f', 1, [item('f/2.jpg')])).toEqual([]) // evicted
    // large has its own capacity
    const a = svc.large('f', 1, item('f/a.jpg'))
    calls[calls.length - 1].resolve('A')
    await a
    const b = svc.large('f', 1, item('f/b.jpg'))
    calls[calls.length - 1].resolve('B')
    await b
    const n = calls.length
    await expect(svc.large('f', 1, item('f/b.jpg'))).resolves.toBe('B')
    void svc.large('f', 1, item('f/a.jpg'))
    expect(calls).toHaveLength(n + 1)
  })

  it('dropAll answers the waiting hover with null and starts nothing new', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    const hover = svc.large('f', 1, item('f/h.jpg'))
    svc.dropAll()
    await expect(hover).resolves.toBeNull()
    calls[0].resolve('a')
    calls[1].resolve('b')
    await flush()
    expect(calls).toHaveLength(2)
  })
})

describe('tile and preview sizes', () => {
  it('makes tile thumbnails at the tile size times the scale', () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [item('f/a.jpg')], 128)
    expect(calls[0].px).toBe(128)
    svc.want('f', 2, [item('f/b.jpg')], 128)
    expect(calls[1].px).toBe(256)
  })

  it('keeps tiles in their own memory (600), apart from the small ones', async () => {
    const { svc, calls } = setup({ cache: { small: 4, large: 1, tile: 2 } })
    for (const n of [1, 2, 3]) {
      svc.want('f', 1, [item(`f/${n}.jpg`)], 96)
      calls[calls.length - 1].resolve(`t${n}`)
      await flush()
    }
    expect(svc.want('f', 1, [item('f/3.jpg')], 96)[0].url).toBe('t3')
    expect(svc.want('f', 1, [item('f/1.jpg')], 96)).toEqual([]) // the oldest tile fell out
    // a tile is not an answer for the list's 32 px thumbnail, nor the other way round
    expect(svc.want('f', 1, [item('f/3.jpg')])).toEqual([])
    calls[calls.length - 1].resolve('s3')
    await flush()
    expect(svc.want('f', 1, [item('f/3.jpg')])[0].url).toBe('s3')
    expect(svc.want('f', 1, [item('f/3.jpg')], 96)[0].url).toBe('t3')
  })

  it('a tile and a preview of the same pixel size never share a job or a cached answer', async () => {
    const { svc, calls } = setup()
    svc.want('f', 1, [item('f/a.jpg')], 192)
    const big = svc.large('f', 1, item('f/a.jpg'), 192)
    await flush()
    // two jobs: the tile one running is not the preview's answer
    expect(calls).toHaveLength(2)
    calls[0].resolve('tile-url')
    calls[1].resolve('large-url')
    await expect(big).resolves.toBe('large-url')
    expect(svc.want('f', 1, [item('f/a.jpg')], 192)[0].url).toBe('tile-url')
  })

  it('says which css size each result was made for (made later, from memory, or "none")', async () => {
    const { svc, calls, made } = setup()
    svc.want('f', 2, [item('f/1.jpg')], 96)
    calls[0].resolve('t')
    await flush()
    expect(made.map((r) => r.css)).toEqual([96])
    expect(svc.want('f', 2, [item('f/1.jpg'), item('f/n.txt')], 96).map((r) => r.css)).toEqual([96, 96])
    expect(svc.want('f', 2, [item('f/n.txt')]).map((r) => r.css)).toEqual([32])
  })

  it('makes a 384 preview at 384 px (256 by default)', () => {
    const { svc, calls } = setup()
    void svc.large('f', 1, item('f/a.jpg'), 384)
    expect(calls[0].px).toBe(384)
    void svc.large('f', 1, item('f/b.jpg'))
    expect(calls[1].px).toBe(256)
  })

  it('accepts only the allowed tile and preview sizes', () => {
    for (const ok of [96, 128, 192]) expect(tileCssOk(ok)).toBe(true)
    for (const bad of [100, 0, 32, '128', undefined, NaN]) expect(tileCssOk(bad)).toBe(false)
    for (const ok of [256, 384, 512, 768, 1024]) expect(previewCssOk(ok)).toBe(true)
    for (const bad of [128, 100, 2048, '256', undefined]) expect(previewCssOk(bad)).toBe(false)
  })
})

describe('v12.2 B: four at a time', () => {
  it('the app makes four thumbnails at a time, one on each worker', async () => {
    const { svc, calls } = setup({ concurrency: undefined })
    svc.want('f', 1, [1, 2, 3, 4, 5, 6].map((n) => item(`f/${n}.jpg`)))
    expect(calls.map((c) => c.xPath)).toEqual(['X:\\f\\1.jpg', 'X:\\f\\2.jpg', 'X:\\f\\3.jpg', 'X:\\f\\4.jpg'])
    expect(calls.map((c) => c.slot)).toEqual([0, 1, 2, 3])
    calls[2].resolve('data:3')
    await flush()
    expect(calls).toHaveLength(5)
    expect([calls[4].xPath, calls[4].slot]).toEqual(['X:\\f\\5.jpg', 2])
  })
})

describe('v12.2 B: the thumbnails kept on disk', () => {
  const tileKey = (path: string): ThumbStoreKey => ({ path, size: 10, modTime: 't1', kind: 'tile', px: 128 })

  it('a thumbnail on the disk is answered at once and Windows is not asked: X: is not read', async () => {
    const { svc, calls, stored, made } = diskSetup()
    stored.set(keyText(tileKey('f/a.jpg')), 'data:disk-a')
    const answered = await svc.wantStored('f', 1, [item('f/a.jpg'), item('f/b.jpg')], 128)
    expect(answered).toMatchObject([{ path: 'f/a.jpg', size: 10, modTime: 't1', folder: 'f', url: 'data:disk-a', css: 128 }])
    // Only the one the disk does not hold is made.
    expect(calls.map((c) => c.xPath)).toEqual(['X:\\f\\b.jpg'])
    expect(made).toEqual([])
  })

  it('the disk is asked before Windows, and memory before the disk', async () => {
    const { svc, calls, stored, gets } = diskSetup()
    stored.set(keyText(tileKey('f/a.jpg')), 'data:disk-a')
    await svc.wantStored('f', 1, [item('f/a.jpg')], 128)
    expect(gets).toEqual([tileKey('f/a.jpg')])
    // Now in memory: the disk is not read again for it.
    expect((await svc.wantStored('f', 1, [item('f/a.jpg')], 128)).map((r) => r.url)).toEqual(['data:disk-a'])
    expect(gets).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('a made thumbnail is put on the disk under its file, size class and pixel size; the next start of the app finds it', async () => {
    const { svc, calls, puts, stored, made } = diskSetup()
    await svc.wantStored('f', 2, [item('f/a.jpg')], 128)
    await svc.wantStored('f', 2, [item('f/a.jpg'), item('f/b.jpg')])
    expect(puts).toEqual([])
    calls[0].resolve('data:tile-a')
    calls[1].resolve('data:small-a')
    await flush()
    expect(puts).toEqual([
      [{ path: 'f/a.jpg', size: 10, modTime: 't1', kind: 'tile', px: 256 }, 'data:tile-a'],
      [{ path: 'f/a.jpg', size: 10, modTime: 't1', kind: 'small', px: 64 }, 'data:small-a']
    ])
    // Shown as before (the small one is of the list on display).
    expect(made.map((r) => r.url)).toContain('data:small-a')
    // Another service on the same disk (the app started again): nothing is made.
    const next = diskSetup()
    for (const [k, v] of stored) next.stored.set(k, v)
    expect((await next.svc.wantStored('f', 2, [item('f/a.jpg')], 128)).map((r) => r.url)).toEqual(['data:tile-a'])
    expect(next.calls).toEqual([])
  })

  it('a changed file (another size or modified time), another tile size or another scale is not the stored one', async () => {
    const { svc, calls, stored } = diskSetup()
    stored.set(keyText(tileKey('f/a.jpg')), 'data:disk-a')
    expect(await svc.wantStored('f', 1, [item('f/a.jpg', 11)], 128)).toEqual([])
    expect(await svc.wantStored('f', 1, [item('f/a.jpg', 10, 't2')], 128)).toEqual([])
    expect(await svc.wantStored('f', 1, [item('f/a.jpg')], 192)).toEqual([])
    expect(await svc.wantStored('f', 2, [item('f/a.jpg')], 128)).toEqual([])
    expect(await svc.wantStored('f', 1, [item('f/a.jpg')])).toEqual([])
    expect(calls.length).toBeGreaterThan(0)
  })

  it('"none", a dead worker and an answer that came while X: was away are not put on the disk', async () => {
    const { svc, calls, puts, state } = diskSetup()
    await svc.wantStored('f', 1, [item('f/none.mp4'), item('f/dead.jpg')])
    calls[0].resolve(null)
    calls[1].reject(new Error('worker died'))
    await flush()
    await svc.wantStored('f', 1, [item('f/away.jpg')])
    state.usable = false
    calls[2].resolve('data:away')
    await flush()
    expect(puts).toEqual([])
  })

  it('a disk that can not be read is as if it held nothing: the thumbnail is made', async () => {
    const { svc, calls, made } = diskSetup({
      disk: { get: () => Promise.reject(new Error('EIO')), put: () => { throw new Error('ENOSPC') } }
    })
    expect(await svc.wantStored('f', 1, [item('f/a.jpg')])).toEqual([])
    expect(calls).toHaveLength(1)
    // And a disk that can not be written does not stop the thumbnail from showing.
    calls[0].resolve('data:a')
    await flush()
    expect(made.map((r) => r.url)).toEqual(['data:a'])
    expect(svc.want('f', 1, [item('f/a.jpg')])[0].url).toBe('data:a')
  })

  it('what has no thumbnail anyway, and everything while X: is away, never reaches the disk', async () => {
    const { svc, gets, state } = diskSetup()
    expect((await svc.wantStored('f', 1, [item('f/a.txt'), item('f/b:c.jpg')])).map((r) => r.url)).toEqual([null, null])
    state.usable = false
    expect(await svc.wantStored('f', 1, [item('f/a.jpg')])).toEqual([])
    expect(gets).toEqual([])
  })

  it('an older want whose look at the disk ends after a newer one does not bring its rows back', async () => {
    const waiting: Array<() => void> = []
    const { svc, calls } = diskSetup({
      disk: {
        // Every look at the disk ends when the test lets it.
        get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))),
        put: () => undefined
      }
    })
    const older = svc.wantStored('f', 1, [1, 2, 3].map((n) => item(`f/${n}.jpg`)))
    const newer = svc.wantStored('f', 1, [7, 8, 9].map((n) => item(`f/${n}.jpg`)))
    // The newer want's looks end first, then the older one's.
    for (const done of waiting.splice(3)) done()
    await newer
    for (const done of waiting.splice(0)) done()
    await older
    expect(calls.map((c) => c.xPath)).toEqual(['X:\\f\\7.jpg', 'X:\\f\\8.jpg'])
    calls[0].resolve('data:7')
    await flush()
    // The rows scrolled away from are not made: the next is the newer want's third.
    expect(calls[2].xPath).toBe('X:\\f\\9.jpg')
  })

  it('an empty want (the rows in view need nothing) drops the waiting rows, also of a want still looking at the disk', async () => {
    const waiting: Array<() => void> = []
    const { svc, calls } = diskSetup({
      disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined }
    })
    const older = svc.wantStored('f', 1, [item('f/1.jpg')])
    expect(await svc.wantStored('f', 1, [])).toEqual([])
    for (const done of waiting.splice(0)) done()
    await older
    expect(calls).toEqual([])
  })

  it('the hover preview comes from the disk too, and a made one is put there', async () => {
    const { svc, calls, stored, puts } = diskSetup()
    stored.set(keyText({ path: 'f/a.jpg', size: 10, modTime: 't1', kind: 'large', px: 256 }), 'data:disk-large')
    await expect(svc.large('f', 1, item('f/a.jpg'))).resolves.toBe('data:disk-large')
    expect(calls).toEqual([])
    const made = svc.large('f', 1, item('f/b.jpg'), 384)
    await flush()
    expect(calls.map((c) => [c.xPath, c.px])).toEqual([['X:\\f\\b.jpg', 384]])
    calls[0].resolve('data:made-large')
    await expect(made).resolves.toBe('data:made-large')
    expect(puts).toEqual([[{ path: 'f/b.jpg', size: 10, modTime: 't1', kind: 'large', px: 384 }, 'data:made-large']])
  })

  it('a hover that moved on while the disk was read is answered with null, and the newer one is made', async () => {
    const waiting: Array<() => void> = []
    const { svc, calls } = diskSetup({
      disk: { get: () => new Promise<string | null>((resolve) => waiting.push(() => resolve(null))), put: () => undefined }
    })
    const a = svc.large('f', 1, item('f/a.jpg'))
    const b = svc.large('f', 1, item('f/b.jpg'))
    // The newer look ends first.
    waiting[1]()
    await flush()
    waiting[0]()
    await expect(a).resolves.toBeNull()
    expect(calls.map((c) => c.xPath)).toEqual(['X:\\f\\b.jpg'])
    calls[0].resolve('data:b')
    await expect(b).resolves.toBe('data:b')
  })

  it('without a disk store wantStored is want', async () => {
    const { svc, calls } = setup()
    expect(await svc.wantStored('f', 1, [item('f/a.jpg'), item('f/n.txt')])).toMatchObject([
      { path: 'f/n.txt', size: 10, modTime: 't1', folder: 'f', url: null, css: 32 }
    ])
    expect(calls).toHaveLength(1)
  })
})

describe('v13.1 A3: outcome and time of each answer', () => {
  it('tells made / none / failed with the time it took, and a given-up one as timeout', async () => {
    const { svc, calls, made } = setup({ giveUpMs: 1000 })
    svc.want('f', 1, [item('f/a.jpg'), item('f/b.mp4')])
    await vi.advanceTimersByTimeAsync(250)
    calls[0].resolve('data:a')
    calls[1].resolve(null)
    await flush()
    expect(made.map((m) => [m.path, m.outcome, m.ms])).toEqual([
      ['f/a.jpg', 'made', 250],
      ['f/b.mp4', 'none', 250]
    ])
    made.length = 0
    svc.want('f', 1, [item('f/c.jpg'), item('f/d.jpg')])
    calls[2].reject(new Error('worker died'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(made.map((m) => [m.path, m.outcome, m.url])).toEqual([
      ['f/c.jpg', 'failed', null],
      ['f/d.jpg', 'timeout', null]
    ])
  })

  it('answers what is known at once with its outcome: stored, none, or timeout', async () => {
    const { svc, calls } = setup({ giveUpMs: 100 })
    svc.want('f', 1, [item('f/a.jpg'), item('f/n.mp4'), item('f/slow.jpg')])
    calls[0].resolve('data:a')
    calls[1].resolve(null)
    await vi.advanceTimersByTimeAsync(100)
    const again = svc.want('f', 1, [item('f/a.jpg'), item('f/n.mp4'), item('f/slow.jpg'), item('f/x.txt')])
    expect(again.map((r) => [r.path, r.outcome])).toEqual([
      ['f/a.jpg', 'stored'],
      ['f/n.mp4', 'none'],
      ['f/slow.jpg', 'timeout'],
      ['f/x.txt', 'none']
    ])
  })

  it('does not tell a result of another folder', async () => {
    const { svc, calls, made } = setup({ giveUpMs: 100 })
    svc.want('f', 1, [item('f/a.jpg')])
    svc.want('g', 1, [])
    await vi.advanceTimersByTimeAsync(100)
    calls[0].resolve('late')
    await flush()
    expect(made).toEqual([])
  })
})

describe('v13.1 A1: large ones are kept within a size', () => {
  it('drops the oldest large thumbnail when the bytes together pass the limit', async () => {
    const { svc, calls } = setup({ cache: { small: 10, large: 100, tile: 10, largeBytes: 25 } })
    const ask = async (name: string, data: string): Promise<void> => {
      const p = svc.large('f', 1, item(`f/${name}.jpg`))
      calls[calls.length - 1].resolve(data)
      await p
    }
    await ask('a', 'x'.repeat(10))
    await ask('b', 'x'.repeat(10))
    expect(calls).toHaveLength(2)
    await ask('c', 'x'.repeat(10)) // 30 > 25: a goes
    expect(calls).toHaveLength(3)
    void svc.large('f', 1, item('f/b.jpg'))
    void svc.large('f', 1, item('f/c.jpg'))
    expect(calls).toHaveLength(3) // b and c are still in memory
    void svc.large('f', 1, item('f/a.jpg'))
    expect(calls).toHaveLength(4) // a is made again
  })

  it('keeps one that is bigger than the limit by itself', async () => {
    const { svc, calls } = setup({ cache: { small: 10, large: 100, tile: 10, largeBytes: 5 } })
    const p = svc.large('f', 1, item('f/a.jpg'))
    calls[0].resolve('x'.repeat(50))
    await p
    await expect(svc.large('f', 1, item('f/a.jpg'))).resolves.toHaveLength(50)
    expect(calls).toHaveLength(1)
  })
})
