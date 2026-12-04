// v12 (B49): the hidden thumbnail worker windows of the main process, with Electron replaced by a stand-in: a window
// whose job could not be sent is idle again and is closed after the idle time, like one that finished its work.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FakeWindow = { destroyed: boolean; sent: unknown[] }
const h = vi.hoisted(() => ({ wins: [] as { destroyed: boolean; sent: unknown[] }[], sendThrows: false }))

vi.mock('electron', () => {
  class BrowserWindow {
    destroyed = false
    sent: unknown[] = []
    webContents = {
      setWindowOpenHandler: (): void => undefined,
      on: (): void => undefined,
      // The fixed page loads at once.
      once: (event: string, cb: () => void): void => {
        if (event === 'did-finish-load') queueMicrotask(cb)
      },
      loadURL: async (): Promise<void> => undefined,
      forcefullyCrashRenderer: (): void => undefined,
      send: (_channel: string, job: unknown): void => {
        if (h.sendThrows) throw new Error('Object has been destroyed')
        this.sent.push(job)
      }
    }
    constructor() {
      h.wins.push(this)
    }
    on(): void {}
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  return { BrowserWindow, ipcMain: { on: (): void => undefined } }
})

import { createThumbWorkers } from '../src/main/thumbWorkers'

const wins = h.wins as FakeWindow[]

beforeEach(() => {
  vi.useFakeTimers()
  wins.length = 0
  h.sendThrows = false
})
afterEach(() => {
  vi.useRealTimers()
})

describe('thumbnail worker windows', () => {
  it('closes a window after the idle time when its only job could not be sent', async () => {
    const workers = createThumbWorkers({ preload: 'preload.js', idleMs: 1000 })
    h.sendThrows = true
    await expect(workers.make(0, 'X:\\a.jpg', 96)).rejects.toThrow('Object has been destroyed')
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
    const first = workers.make(0, 'X:\\a.jpg', 96)
    first.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(wins[0].sent).toHaveLength(1)
    h.sendThrows = true
    await expect(workers.make(0, 'X:\\b.jpg', 96)).rejects.toThrow('Object has been destroyed')
    await vi.advanceTimersByTimeAsync(5000)
    expect(wins).toHaveLength(1)
    expect(wins[0].destroyed).toBe(false)
    workers.closeAll()
    await expect(first).rejects.toThrow('thumbnail workers closed')
    expect(wins[0].destroyed).toBe(true)
  })
})
