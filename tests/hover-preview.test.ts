// v13.3 P1: the hover preview's timing (renderer, no window): the stored picture at once after the rest time, the sharp
// one in its place when it comes, no read for a pointer that sweeps by, a dropped request when it leaves, a folder's
// pictures asked for together. Fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOVER_MS, SHARP_AFTER_MS, previewBox } from '../src/renderer/src/screens/browserView'
import { HoverPreview, type HoverShow } from '../src/renderer/src/screens/hoverPreview'
import type { ThumbItem } from '../src/shared/types'

const item = (path: string): ThumbItem => ({ path, size: 10, modTime: 't' })

type Pending<T> = { item: ThumbItem; resolve: (v: T) => void }

function rig(o: { stored?: (i: ThumbItem) => { url: string | null; sharp: boolean } } = {}) {
  const sharp: (Pending<string | null> & { group: number })[] = []
  const storedAsked: string[] = []
  const shown: HoverShow[] = []
  let drops = 0
  const hp = new HoverPreview({
    stored: async (i) => {
      storedAsked.push(i.path)
      return o.stored?.(i) ?? { url: `stored:${i.path}`, sharp: false }
    },
    sharp: (i, group) => new Promise((resolve) => void sharp.push({ item: i, group, resolve })),
    drop: () => void drops++,
    ready: async () => ({ width: 400, height: 300 }),
    show: (s) => void shown.push(s)
  })
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return { hp, sharp, storedAsked, shown, drops: () => drops, flush }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('timing', () => {
  it('rests 150 ms before showing; the sharp request after 100 ms', () => {
    expect(HOVER_MS).toBe(150)
    expect(SHARP_AFTER_MS).toBe(100)
  })

  it('a pointer that sweeps over an item faster than 100 ms asks for nothing', async () => {
    const r = rig()
    for (const p of ['a', 'b', 'c', 'd']) {
      r.hp.enter([item(p)])
      await vi.advanceTimersByTimeAsync(SHARP_AFTER_MS - 1)
    }
    r.hp.leave()
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.sharp).toEqual([])
    expect(r.storedAsked).toEqual([])
    expect(r.shown).toEqual([])
    expect(r.drops()).toBe(0)
  })

  it('review M1: a pointer moving every 60 ms across 20 items for 5 s starts no read', async () => {
    const r = rig()
    let x = 0
    for (let t = 0, n = 0; t < 5000; t += 60) {
      // A new item every 250 ms (an item crossed in about four moves).
      if (t % 240 === 0) r.hp.enter([item(`i${n++ % 20}`)], { x, y: 10 })
      x += 12
      await vi.advanceTimersByTimeAsync(60)
      r.hp.moved(x, 10)
    }
    expect(r.sharp).toEqual([])
    expect(r.storedAsked).toEqual([])
  })

  it('review M1: staying 300 ms on each of 20 items while still moving inside them starts no read', async () => {
    const r = rig()
    for (let n = 0; n < 20; n++) {
      r.hp.enter([item(`i${n}`)], { x: 0, y: 0 })
      for (let k = 1; k <= 5; k++) {
        await vi.advanceTimersByTimeAsync(60)
        r.hp.moved(k * 5, 0)
      }
    }
    expect(r.sharp).toEqual([])
  })

  it('review M1: a shake of under 3 px is still rest; resting then asks for exactly one item (a folder: its set at once)', async () => {
    const r = rig()
    r.hp.enter([item('a')], { x: 50, y: 50 })
    await vi.advanceTimersByTimeAsync(60)
    r.hp.moved(52, 51)
    await vi.advanceTimersByTimeAsync(40)
    expect(r.sharp.map((s) => s.item.path)).toEqual(['a'])
    // After it rested and showed, moving inside changes nothing (no second request, no new showing).
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.hp.moved(90, 90)
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.sharp).toHaveLength(1)
    expect(r.shown).toHaveLength(1)
    const f = rig()
    f.hp.enter(['d/1', 'd/2', 'd/3', 'd/4'].map(item), { x: 0, y: 0 })
    await vi.advanceTimersByTimeAsync(60)
    f.hp.moved(20, 0)
    await vi.advanceTimersByTimeAsync(99)
    expect(f.sharp).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(f.sharp.map((s) => s.item.path)).toEqual(['d/1', 'd/2', 'd/3', 'd/4'])
  })

  it('review M1: a move between the sharp request and the showing puts off only the showing', async () => {
    const r = rig()
    r.hp.enter([item('a')], { x: 0, y: 0 })
    await vi.advanceTimersByTimeAsync(SHARP_AFTER_MS + 20)
    expect(r.sharp).toHaveLength(1)
    r.hp.moved(30, 0)
    await vi.advanceTimersByTimeAsync(HOVER_MS - 1)
    expect(r.shown).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.shown.map((s) => s.url)).toEqual(['stored:a'])
    expect(r.sharp).toHaveLength(1)
  })

  it('leaving after the sharp request but before its answer drops it; nothing shows', async () => {
    const r = rig()
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(120)
    expect(r.sharp.map((s) => s.item.path)).toEqual(['a'])
    r.hp.leave()
    expect(r.drops()).toBe(1)
    r.sharp[0].resolve('sharp:a')
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.shown).toEqual([])
  })
})

describe('the stored picture at once, the sharp one in its place', () => {
  it('shows the stored picture at the rest time, then the sharp one replaces it (same box)', async () => {
    const r = rig()
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    expect(r.shown).toEqual([{ url: 'stored:a', index: 0, count: 1, replace: false, width: 400, height: 300 }])
    r.sharp[0].resolve('sharp:a')
    await r.flush()
    expect(r.shown[1]).toEqual({ url: 'sharp:a', index: 0, count: 1, replace: true, width: 400, height: 300 })
    // Answered: leaving drops nothing.
    r.hp.leave()
    expect(r.drops()).toBe(0)
  })

  it('a sharp one that fails (or gives up) leaves the stored one', async () => {
    const r = rig()
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.sharp[0].resolve(null)
    await r.flush()
    expect(r.shown.map((s) => s.url)).toEqual(['stored:a'])
  })

  it('a stored picture that already is the sharp one is shown once', async () => {
    const r = rig({ stored: () => ({ url: 'big:a', sharp: true }) })
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.sharp[0].resolve('big:a')
    await r.flush()
    expect(r.shown.map((s) => [s.url, s.replace])).toEqual([['big:a', false]])
  })

  it('with nothing stored, the sharp one shows when it comes', async () => {
    const r = rig({ stored: () => ({ url: null, sharp: false }) })
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    expect(r.shown).toEqual([])
    r.sharp[0].resolve('sharp:a')
    await r.flush()
    expect(r.shown.map((s) => [s.url, s.replace])).toEqual([['sharp:a', false]])
  })

  it('a sharp one that came before the rest time ended is shown at once, without the stored one', async () => {
    const r = rig()
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(SHARP_AFTER_MS)
    r.sharp[0].resolve('sharp:a')
    await vi.advanceTimersByTimeAsync(HOVER_MS - SHARP_AFTER_MS)
    expect(r.shown.map((s) => s.url)).toEqual(['sharp:a'])
    expect(r.storedAsked).toEqual([])
  })

  it('an answer for an item the pointer has left is never shown', async () => {
    const r = rig()
    r.hp.enter([item('a')])
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.hp.enter([item('b')])
    r.sharp[0].resolve('sharp:a')
    await r.flush()
    expect(r.shown.map((s) => s.url)).toEqual(['stored:a'])
  })
})

describe("a folder's pictures", () => {
  it('are asked for together (one group), the first shown at the rest time; the wheel shows the next at once', async () => {
    const r = rig()
    const four = ['d/1', 'd/2', 'd/3', 'd/4'].map(item)
    r.hp.enter(four)
    await vi.advanceTimersByTimeAsync(SHARP_AFTER_MS)
    expect(r.sharp.map((s) => s.item.path)).toEqual(['d/1', 'd/2', 'd/3', 'd/4'])
    expect(new Set(r.sharp.map((s) => s.group)).size).toBe(1)
    await vi.advanceTimersByTimeAsync(HOVER_MS - SHARP_AFTER_MS)
    expect(r.shown.map((s) => [s.url, s.index, s.count])).toEqual([['stored:d/1', 0, 4]])
    // The second's sharp one is in already: the wheel shows it at once.
    r.sharp[1].resolve('sharp:d/2')
    await r.flush()
    expect(await r.hp.step(1)).toBe('shown')
    expect(r.shown[1]).toMatchObject({ url: 'sharp:d/2', index: 1, replace: false })
    // The third: its stored one at once, the sharp one in its place.
    expect(await r.hp.step(1)).toBe('shown')
    expect(r.shown[2]).toMatchObject({ url: 'stored:d/3', index: 2 })
    r.sharp[2].resolve('sharp:d/3')
    await r.flush()
    expect(r.shown[3]).toMatchObject({ url: 'sharp:d/3', index: 2, replace: true })
    // Back to the first (its sharp one comes late: it replaces the stored one then).
    expect(await r.hp.step(-1)).toBe('shown')
    expect(await r.hp.step(-1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 0 })
    r.sharp[0].resolve('sharp:d/1')
    await r.flush()
    expect(r.shown[r.shown.length - 1]).toMatchObject({ url: 'sharp:d/1', index: 0, replace: true })
    // Down past the last: round to the first; up at the first: round to the last (both ways mirror).
    for (let i = 0; i < 3; i++) await r.hp.step(1)
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 3 })
    expect(await r.hp.step(1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 0 })
    expect(await r.hp.step(-1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 3 })
    r.sharp[3].resolve(null)
  })

  it('going round skips a picture that has none, and stays on the shown one when no other has a picture', async () => {
    const none = new Set(['d/2', 'd/3'])
    const r = rig({ stored: (i) => (none.has(i.path) ? { url: null, sharp: false } : { url: `stored:${i.path}`, sharp: false }) })
    r.hp.enter(['d/1', 'd/2', 'd/3', 'd/4'].map(item))
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.sharp[1].resolve(null)
    r.sharp[2].resolve(null)
    await r.flush()
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 0 })
    // 1 -> (2, 3 have none) -> 4 -> round -> 1
    expect(await r.hp.step(1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 3 })
    expect(await r.hp.step(1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 0 })
    expect(await r.hp.step(-1)).toBe('shown')
    expect(r.shown[r.shown.length - 1]).toMatchObject({ index: 3 })
  })

  it('no other picture has one: the step finds none and the shown one stays', async () => {
    const r = rig({ stored: (i) => (i.path === 'd/1' ? { url: 'stored:d/1', sharp: false } : { url: null, sharp: false }) })
    r.hp.enter(['d/1', 'd/2'].map(item))
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.sharp[1].resolve(null)
    await r.flush()
    const before = r.shown.length
    expect(await r.hp.step(1)).toBe('none')
    expect(await r.hp.step(-1)).toBe('none')
    expect(r.shown.length).toBe(before)
  })

  it('skips a picture that has none, stored or sharp', async () => {
    const r = rig({ stored: (i) => (i.path === 'd/1' ? { url: null, sharp: false } : { url: `stored:${i.path}`, sharp: false }) })
    r.hp.enter(['d/1', 'd/2'].map(item))
    await vi.advanceTimersByTimeAsync(HOVER_MS)
    r.sharp[0].resolve(null)
    await r.flush()
    expect(r.shown.map((s) => [s.url, s.index])).toEqual([['stored:d/2', 1]])
  })
})

describe('the box', () => {
  it('fits the picture into the preview size in its own shape: a 512 picture and its 1024 one get the same box', () => {
    expect(previewBox(512, 384, 768)).toEqual({ width: 768, height: 576 })
    expect(previewBox(1024, 768, 768)).toEqual({ width: 768, height: 576 })
    expect(previewBox(300, 600, 400)).toEqual({ width: 200, height: 400 })
    expect(previewBox(0, 0, 256)).toEqual({ width: 256, height: 256 })
  })
})
