// v12 (B49) / v13.2: the hidden thumbnail worker windows of the main process, with Electron replaced by a stand-in: a
// window whose job could not be sent is idle again and is closed after the idle time, like one that finished its work;
// the decode window gets the bytes (never a URL or the rc credentials) and its answer is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FakeWindow = { destroyed: boolean; sent: { channel: string; job: Record<string, unknown> }[]; webContents: unknown }
const h = vi.hoisted(() => ({
  wins: [] as { destroyed: boolean; sent: { channel: string; job: Record<string, unknown> }[]; webContents: unknown }[],
  sendThrows: false,
  options: [] as { webPreferences: Record<string, unknown> }[],
  made: [] as ((e: { sender: unknown }, done: unknown) => void)[]
}))

vi.mock('electron', () => {
  class BrowserWindow {
    destroyed = false
    sent: { channel: string; job: Record<string, unknown> }[] = []
    webContents = {
      setWindowOpenHandler: (): void => undefined,
      on: (): void => undefined,
      // The fixed page loads at once.
      once: (event: string, cb: () => void): void => {
        if (event === 'did-finish-load') queueMicrotask(cb)
      },
      loadURL: async (): Promise<void> => undefined,
      forcefullyCrashRenderer: (): void => undefined,
      send: (channel: string, job: Record<string, unknown>): void => {
        if (h.sendThrows) throw new Error('Object has been destroyed')
        this.sent.push({ channel, job })
      }
    }
    constructor(options: { webPreferences: Record<string, unknown> }) {
      h.wins.push(this)
      h.options.push(options)
    }
    on(): void {}
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  return { BrowserWindow, ipcMain: { on: (_c: string, l: (e: { sender: unknown }, done: unknown) => void): void => void h.made.push(l) } }
})

import { createThumbDecoder, createThumbWorkers } from '../src/main/thumbWorkers'
import { THUMB_DECODE, THUMB_MAKE } from '../src/shared/thumbContract'

const wins = h.wins as FakeWindow[]
/** An answer from window `w`, to every pool's listener (each takes only its own windows'). */
const answer = (w: FakeWindow, done: unknown): void => {
  for (const l of h.made) l({ sender: w.webContents }, done)
}

beforeEach(() => {
  vi.useFakeTimers()
  wins.length = 0
  h.options.length = 0
  h.made.length = 0
  h.sendThrows = false
})
afterEach(() => {
  vi.useRealTimers()
})

describe('thumbnail worker windows', () => {
  it('closes a window after the idle time when its only job could not be sent', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', idleMs: 1000 })
    h.sendThrows = true
    await expect(workers.make(0, 'X:\\a.jpg', [64])).rejects.toThrow('Object has been destroyed')
    expect(wins).toHaveLength(1)
    expect(wins[0].destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(999)
    expect(wins[0].destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(wins[0].destroyed).toBe(true)
  })

  it('keeps the window while another job still waits on it, and while a sent job has not answered', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', idleMs: 1000 })
    // The first job is sent and waits for its answer; the second can not be sent.
    const first = workers.make(0, 'X:\\a.jpg', [64])
    first.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(wins[0].sent).toHaveLength(1)
    h.sendThrows = true
    await expect(workers.make(0, 'X:\\b.jpg', [64])).rejects.toThrow('Object has been destroyed')
    await vi.advanceTimersByTimeAsync(5000)
    expect(wins).toHaveLength(1)
    expect(wins[0].destroyed).toBe(false)
    workers.closeAll()
    await expect(first).rejects.toThrow('thumbnail workers closed')
    expect(wins[0].destroyed).toBe(true)
  })

  it('sends the path and the sizes, and gives back the pictures (null: Windows has none; an encode error rejects)', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', count: 4 })
    const a = workers.make(2, 'X:\\f\\a.mp4', [64, 256, 512])
    await vi.advanceTimersByTimeAsync(0)
    expect(wins).toHaveLength(1)
    const job = wins[0].sent[0]
    expect(job.channel).toBe(THUMB_MAKE)
    expect(job.job).toMatchObject({ path: 'X:\\f\\a.mp4', sizes: [64, 256, 512], quality: 0.8 })
    const pic = { px: 64, width: 64, height: 36, type: 'image/webp', data: Uint8Array.from([1]) }
    // Something that is no picture is left out.
    answer(wins[0], { id: job.job.id, pictures: [pic, { px: 'x' }] })
    await expect(a).resolves.toEqual([pic])
    const b = workers.make(2, 'X:\\f\\b.mp4', [64])
    await vi.advanceTimersByTimeAsync(0)
    answer(wins[0], { id: wins[0].sent[1].job.id, pictures: null })
    await expect(b).resolves.toBeNull()
    const c = workers.make(2, 'X:\\f\\c.mp4', [64])
    await vi.advanceTimersByTimeAsync(0)
    answer(wins[0], { id: wins[0].sent[2].job.id, pictures: null, error: true })
    await expect(c).rejects.toThrow()
    workers.closeAll()
  })
})

describe('the decode window', () => {
  it('is one window that gets the bytes, the type and the sizes, several jobs at once', async () => {
    const decoder = createThumbDecoder({ preload: 'preload.js' })
    const bytes = Uint8Array.from([1, 2, 3])
    const a = decoder.decode(bytes, 'image/png', [64, 256, 512])
    const b = decoder.decode(Uint8Array.from([4]), 'image/jpeg', [64])
    await vi.advanceTimersByTimeAsync(0)
    expect(wins).toHaveLength(1)
    expect(wins[0].sent.map((s) => s.channel)).toEqual([THUMB_DECODE, THUMB_DECODE])
    const sent = wins[0].sent[0].job
    expect(sent).toMatchObject({ bytes, type: 'image/png', sizes: [64, 256, 512] })
    // Bytes only: nothing that names where they came from.
    expect(Object.keys(sent).sort()).toEqual(['bytes', 'id', 'maxPixels', 'quality', 'sizes', 'type'])
    // A decoded picture over the cap is dropped in the window (review S6).
    expect(sent.maxPixels).toBe(100_000_000)
    answer(wins[0], { id: wins[0].sent[1].job.id, pictures: null })
    await expect(b).resolves.toBeNull()
    const pic = { px: 512, width: 512, height: 384, type: 'image/webp', data: Uint8Array.from([9]) }
    answer(wins[0], { id: sent.id, pictures: [pic] })
    await expect(a).resolves.toEqual([pic])
    decoder.closeAll()
  })

  it('an answer from another window is not taken; a reset fails what waited and makes a new window', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', count: 1 })
    const decoder = createThumbDecoder({ preload: 'preload.js' })
    const shellJob = workers.make(0, 'X:\\a.jpg', [64])
    shellJob.catch(() => undefined)
    const d = decoder.decode(Uint8Array.from([1]), 'image/png', [64])
    await vi.advanceTimersByTimeAsync(0)
    const [shellWin, decodeWin] = wins
    // The decode job's id answered from the shell window: not the decoder's.
    answer(shellWin, { id: decodeWin.sent[0].job.id, pictures: [] })
    decoder.reset()
    await expect(d).rejects.toThrow('decode worker was reset')
    expect(decodeWin.destroyed).toBe(true)
    const again = decoder.decode(Uint8Array.from([2]), 'image/png', [64])
    await vi.advanceTimersByTimeAsync(0)
    expect(wins).toHaveLength(3)
    answer(wins[2], { id: wins[2].sent[0].job.id, pictures: [] })
    await expect(again).resolves.toBeNull()
    workers.closeAll()
    decoder.closeAll()
  })

  it('review S7: the decode window runs sandboxed in a partition of its own; the Windows-way windows can not', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', count: 1 })
    const decoder = createThumbDecoder({ preload: 'preload.js' })
    workers.make(0, 'X:\a.jpg', [64]).catch(() => undefined)
    decoder.decode(Uint8Array.from([1]), 'image/png', [64]).catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    const [shell, decode] = h.options.map((o) => o.webPreferences)
    expect(decode).toMatchObject({ sandbox: true, partition: 'cv-thumbs-decode', contextIsolation: true, nodeIntegration: false })
    expect(shell).toMatchObject({ sandbox: false, partition: 'cv-thumbs', contextIsolation: true, nodeIntegration: false })
    workers.closeAll()
    decoder.closeAll()
  })
})
