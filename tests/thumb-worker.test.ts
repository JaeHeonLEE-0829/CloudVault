// The loop of a thumbnail worker window (preload worker mode), with Electron's parts and the encoder replaced: Windows'
// thumbnail of a path, or the bytes of a picture file, become the stored pictures (v13.2); each answer by its own id.
import { describe, expect, it } from 'vitest'
import { fitWithin } from '../src/preload/thumbEncode'
import { runThumbWorker } from '../src/preload/thumbWorker'
import { THUMB_DECODE, THUMB_MADE, THUMB_MAKE, type Picture, type ThumbDone } from '../src/shared/thumbContract'

type Img = { isEmpty(): boolean; toPNG(): Uint8Array }

function rig(o: {
  make?: (path: string, size: { width: number; height: number }) => Promise<Img>
  encode?: (blob: Blob, sizes: readonly number[], quality: number, maxPixels?: number) => Promise<Picture[]>
}) {
  const listeners = new Map<string, (e: unknown, job: unknown) => void>()
  const sent: Array<{ channel: string; done: ThumbDone }> = []
  const encoded: Array<{ type: string; bytes: number[]; sizes: readonly number[]; quality: number }> = []
  runThumbWorker({
    ipcRenderer: {
      on: (channel, l) => void listeners.set(channel, l),
      send: (channel, done) => void sent.push({ channel, done })
    },
    nativeImage: { createThumbnailFromPath: o.make ?? (async () => img(false)) },
    encode:
      o.encode ??
      (async (blob, sizes, quality) => {
        encoded.push({ type: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())], sizes, quality })
        return sizes.map((px) => ({ px, width: px, height: px, type: 'image/webp', data: new Uint8Array([px & 255]) }))
      })
  })
  const make = (j: { id: number; path: string; sizes: number[]; quality?: number }): void =>
    listeners.get(THUMB_MAKE)!({}, { quality: 0.8, ...j })
  const decode = (j: { id: number; bytes: Uint8Array; type: string; sizes: number[] }): void =>
    listeners.get(THUMB_DECODE)!({}, { quality: 0.8, ...j })
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 10))
  return { make, decode, sent, encoded, settle }
}

const img = (empty: boolean, png: number[] = [137, 80, 78, 71]): Img => ({ isEmpty: () => empty, toPNG: () => Uint8Array.from(png) })

describe('thumbnail worker loop', () => {
  it("asks Windows at the biggest size and makes its PNG into the pictures of every size", async () => {
    const calls: Array<[string, { width: number; height: number }]> = []
    const r = rig({
      make: async (p, s) => {
        calls.push([p, s])
        return img(false, [1, 2, 3])
      }
    })
    r.make({ id: 7, path: 'X:\\a.mp4', sizes: [64, 256, 512] })
    await r.settle()
    expect(calls).toEqual([['X:\\a.mp4', { width: 512, height: 512 }]])
    expect(r.encoded).toEqual([{ type: 'image/png', bytes: [1, 2, 3], sizes: [64, 256, 512], quality: 0.8 }])
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0].channel).toBe(THUMB_MADE)
    expect(r.sent[0].done.id).toBe(7)
    expect(r.sent[0].done.pictures?.map((p) => p.px)).toEqual([64, 256, 512])
  })

  it('answers null when the image is empty, and an error when Windows fails (it may work next time)', async () => {
    const r = rig({
      make: async (p) => {
        if (p.endsWith('\\bad.png')) throw new Error('no thumbnail')
        return img(true)
      }
    })
    r.make({ id: 1, path: 'X:\\bad.png', sizes: [64] })
    r.make({ id: 2, path: 'X:\\empty.png', sizes: [64] })
    await r.settle()
    expect(r.sent.map((s) => s.done)).toEqual([
      { id: 1, pictures: null, error: true },
      { id: 2, pictures: null }
    ])
    expect(r.encoded).toEqual([])
  })

  it("says so when Windows' thumbnail could not be made into pictures", async () => {
    const r = rig({ encode: async () => Promise.reject(new Error('canvas')) })
    r.make({ id: 3, path: 'X:\\a.jpg', sizes: [64] })
    await r.settle()
    expect(r.sent.map((s) => s.done)).toEqual([{ id: 3, pictures: null, error: true }])
  })

  it('passes the pixel cap of a decode job to the encoder (review S6)', async () => {
    const caps: (number | undefined)[] = []
    const r = rig({
      encode: async (_b, sizes, _q, maxPixels) => {
        caps.push(maxPixels)
        return sizes.map((px) => ({ px, width: px, height: px, type: 'image/webp', data: new Uint8Array([1]) }))
      }
    })
    r.decode({ id: 9, bytes: Uint8Array.from([1]), type: 'image/png', sizes: [64], maxPixels: 1000 } as never)
    await r.settle()
    expect(caps).toEqual([1000])
  })

  it('decodes the bytes of a picture file with its type; bytes it can not decode answer null', async () => {
    const r = rig({})
    r.decode({ id: 4, bytes: Uint8Array.from([9, 8, 7]), type: 'image/webp', sizes: [64, 256] })
    await r.settle()
    expect(r.encoded).toEqual([{ type: 'image/webp', bytes: [9, 8, 7], sizes: [64, 256], quality: 0.8 }])
    expect(r.sent[0].done.pictures?.map((p) => p.px)).toEqual([64, 256])
    const bad = rig({ encode: async () => Promise.reject(new Error('InvalidStateError')) })
    bad.decode({ id: 5, bytes: Uint8Array.from([0]), type: 'image/png', sizes: [64] })
    await bad.settle()
    expect(bad.sent.map((s) => s.done)).toEqual([{ id: 5, pictures: null }])
  })

  it('answers overlapping jobs each by its own id', async () => {
    const releases: Array<() => void> = []
    const r = rig({
      make: (p) =>
        new Promise<Img>((res) => {
          releases.push(() => res(img(false, [p.length])))
        })
    })
    r.make({ id: 1, path: 'one', sizes: [64] })
    r.make({ id: 2, path: 'three', sizes: [64] })
    releases[1]()
    await r.settle()
    releases[0]()
    await r.settle()
    expect(r.sent.map((s) => s.done.id)).toEqual([2, 1])
    expect(r.encoded.map((e) => e.bytes)).toEqual([[5], [3]])
  })
})

describe('the size of each picture', () => {
  it('keeps the long side within the size and the shape, never scales up, at least 1 px', () => {
    expect(fitWithin(4000, 3000, 512)).toEqual({ width: 512, height: 384 })
    expect(fitWithin(3000, 4000, 64)).toEqual({ width: 48, height: 64 })
    expect(fitWithin(300, 200, 512)).toEqual({ width: 300, height: 200 })
    expect(fitWithin(512, 512, 512)).toEqual({ width: 512, height: 512 })
    expect(fitWithin(10000, 10, 64)).toEqual({ width: 64, height: 1 })
  })
})
