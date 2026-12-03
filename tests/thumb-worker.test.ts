import { describe, expect, it } from 'vitest'
import { runThumbWorker } from '../src/preload/thumbWorker'
import { THUMB_MADE, THUMB_MAKE, type ThumbDone, type ThumbJob } from '../src/shared/thumbContract'

type Img = { isEmpty(): boolean; toDataURL(): string }

function rig(make: (path: string, size: { width: number; height: number }) => Promise<Img>) {
  let listener: ((e: unknown, job: ThumbJob) => void) | undefined
  const sent: Array<{ channel: string; done: ThumbDone }> = []
  runThumbWorker({
    ipcRenderer: {
      on: (channel, l) => {
        if (channel === THUMB_MAKE) listener = l
      },
      send: (channel, done) => void sent.push({ channel, done })
    },
    nativeImage: { createThumbnailFromPath: make }
  })
  const job = (j: ThumbJob): void => listener!({}, j)
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 10))
  return { job, sent, settle }
}

const img = (empty: boolean, url = 'data:image/png;base64,AAA'): Img => ({ isEmpty: () => empty, toDataURL: () => url })

describe('thumbnail worker loop', () => {
  it("answers a job with Windows' thumbnail as a PNG data URL at px × px", async () => {
    const calls: Array<[string, { width: number; height: number }]> = []
    const r = rig(async (p, s) => {
      calls.push([p, s])
      return img(false)
    })
    r.job({ id: 7, path: 'X:\\a.png', px: 64 })
    await r.settle()
    expect(calls).toEqual([['X:\\a.png', { width: 64, height: 64 }]])
    expect(r.sent).toEqual([{ channel: THUMB_MADE, done: { id: 7, url: 'data:image/png;base64,AAA' } }])
  })

  it('answers null when Windows has none (it rejects) or the image is empty', async () => {
    const threw: string[] = []
    const r = rig(async (p) => {
      if (p.endsWith('\\bad.png')) {
        threw.push(p)
        throw new Error('no thumbnail')
      }
      return img(true)
    })
    r.job({ id: 1, path: 'X:\\bad.png', px: 32 })
    r.job({ id: 2, path: 'X:\\empty.png', px: 32 })
    await r.settle()
    // The rejection branch really ran (an empty image would not have thrown).
    expect(threw).toEqual(['X:\\bad.png'])
    expect(r.sent.map((s) => s.done)).toEqual([
      { id: 1, url: null },
      { id: 2, url: null }
    ])
  })

  it('answers overlapping jobs each by its own id', async () => {
    const releases: Array<() => void> = []
    const r = rig(
      (p) =>
        new Promise<Img>((res) => {
          releases.push(() => res(img(false, `data:image/png;base64,${p}`)))
        })
    )
    r.job({ id: 1, path: 'one', px: 32 })
    r.job({ id: 2, path: 'two', px: 32 })
    releases[1]()
    await r.settle()
    releases[0]()
    await r.settle()
    expect(r.sent.map((s) => s.done)).toEqual([
      { id: 2, url: 'data:image/png;base64,two' },
      { id: 1, url: 'data:image/png;base64,one' }
    ])
  })
})
