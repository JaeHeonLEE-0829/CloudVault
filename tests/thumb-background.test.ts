// v13.2 T3: the background list of the open folder (order from the viewport outward, sent once per folder / order).
import { describe, expect, it } from 'vitest'
import {
  BG_RESEND_GAP_MS,
  THUMB_BACKGROUND_MAX,
  backgroundPlan,
  backgroundWants,
  orderSignature,
  outwardOrder
} from '../src/renderer/src/screens/thumbBackground'
import { thumbKey } from '../src/renderer/src/screens/browserView'

const e = (name: string, size = 5, isDir = false) => ({ name, path: name, isDir, size, modTime: '2024-01-01T00:00:00Z' })

describe('outwardOrder', () => {
  it('goes from the viewport outward: the nearest after, the nearest before, and so on', () => {
    expect(outwardOrder(10, 4, 6)).toEqual([6, 3, 7, 2, 8, 1, 9, 0])
  })
  it('goes on with the side that is left when one is used up', () => {
    expect(outwardOrder(8, 0, 2)).toEqual([2, 3, 4, 5, 6, 7])
    expect(outwardOrder(8, 6, 8)).toEqual([5, 4, 3, 2, 1, 0])
  })
  it('names every index outside the viewport once, and tolerates a viewport outside the list', () => {
    const o = outwardOrder(50, 20, 30)
    expect(new Set(o).size).toBe(40)
    expect(o.some((i) => i >= 20 && i < 30)).toBe(false)
    expect(outwardOrder(3, 5, 9)).toEqual([2, 1, 0])
    expect(outwardOrder(0, 0, 0)).toEqual([])
    expect(outwardOrder(3, 0, 3)).toEqual([])
  })
})

describe('backgroundWants', () => {
  it('lists the askable files outside the viewport in display order from the viewport outward', () => {
    const all = [e('a.jpg'), e('b.txt'), e('c.png'), e('d.png'), e('e.png'), e('dir.png', 5, true), e('g.png'), e('h.webp')]
    // The viewport shows c and d (2..4).
    const out = backgroundWants(all, [2, 4], new Map(), 32, true).map((i) => i.path)
    // alternating: e (4), b (1, text: no), dir (5, folder: no), a (0), g (6), h (7)
    expect(out).toEqual(['e.png', 'a.jpg', 'g.png', 'h.webp'])
  })
  it('leaves out files already answered, and videos / pictures that need the drive while it is not connected', () => {
    const all = [e('a.png'), e('b.mp4'), e('c.png'), e('d.heic')]
    const known = new Map<string, string | null>([[thumbKey(all[2], 32), 'data:x']])
    expect(backgroundWants(all, [0, 0], known, 32, true).map((i) => i.path)).toEqual(['a.png', 'b.mp4', 'd.heic'])
    expect(backgroundWants(all, [0, 0], known, 32, false).map((i) => i.path)).toEqual(['a.png'])
  })
  it('stops at the cap', () => {
    const all = Array.from({ length: 50 }, (_, i) => e(`f${i}.png`))
    expect(backgroundWants(all, [0, 0], new Map(), 32, true, 7)).toHaveLength(7)
    expect(THUMB_BACKGROUND_MAX).toBe(30_000)
  })
})

describe('orderSignature / backgroundPlan', () => {
  it('changes with the files and their order, not with anything else', () => {
    const a = [{ path: 'a' }, { path: 'b' }, { path: 'c' }]
    expect(orderSignature(a)).toBe(orderSignature([{ path: 'a' }, { path: 'b' }, { path: 'c' }]))
    expect(orderSignature(a)).not.toBe(orderSignature([{ path: 'c' }, { path: 'b' }, { path: 'a' }]))
    expect(orderSignature(a)).not.toBe(orderSignature(a.slice(0, 2)))
    expect(orderSignature([])).toBe('')
  })
  it('sends the list once: not while the view only scrolls, again when its key changes, but not sooner than the gap', () => {
    expect(backgroundPlan(null, 'k1', 1000)).toEqual({ send: true, waitMs: 0 })
    expect(backgroundPlan({ key: 'k1', at: 1000 }, 'k1', 99_000)).toEqual({ send: false, waitMs: 0 })
    expect(backgroundPlan({ key: 'k1', at: 1000 }, 'k2', 1500)).toEqual({ send: true, waitMs: BG_RESEND_GAP_MS - 500 })
    expect(backgroundPlan({ key: 'k1', at: 1000 }, 'k2', 1000 + BG_RESEND_GAP_MS)).toEqual({ send: true, waitMs: 0 })
  })
})
