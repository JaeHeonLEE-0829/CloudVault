// The hidden worker windows (one per slot, THUMB_CONCURRENCY of them) that make Windows thumbnails:
// createThumbnailFromPath blocks its thread, so it runs in their renderers only (preload worker mode). A window is made
// when its slot first needs it and closed after idleMs without work. A crashed or given-up worker is replaced; a late
// answer from a dead one is never used.
import { BrowserWindow, ipcMain } from 'electron'
import { THUMB_MADE, THUMB_MAKE, THUMB_WORKER_ARG, type ThumbDone, type ThumbJob } from '../shared/thumbContract'
import { THUMB_CONCURRENCY, type ThumbMaker } from './vault/thumbnails'

export const THUMB_IDLE_MS = 60_000
const PAGE = 'data:text/html,<!doctype html><title>thumbs</title>'

type Pending = { resolve: (url: string | null) => void; reject: (e: Error) => void }

type Slot = {
  win: BrowserWindow | null
  ready: Promise<void> | null
  pending: Map<number, Pending>
  idle: ReturnType<typeof setTimeout> | null
}

export function createThumbWorkers(o: { preload: string; idleMs?: number; count?: number }): ThumbMaker & { closeAll(): void } {
  const idleMs = o.idleMs ?? THUMB_IDLE_MS
  // One window for each thumbnail the scheduler makes at a time: with fewer, its later slots would have no worker.
  const slots: Slot[] = Array.from({ length: o.count ?? THUMB_CONCURRENCY }, () => ({
    win: null,
    ready: null,
    pending: new Map(),
    idle: null
  }))
  let nextId = 1

  const clearIdle = (s: Slot): void => {
    if (s.idle) clearTimeout(s.idle)
    s.idle = null
  }

  const rejectAll = (s: Slot, why: string): void => {
    const all = [...s.pending.values()]
    s.pending.clear()
    for (const p of all) p.reject(new Error(why))
  }

  /** Drops the slot's window (if any) and fails what waited on it. */
  const discard = (s: Slot, why: string, crash: boolean): void => {
    clearIdle(s)
    const w = s.win
    s.win = null
    s.ready = null
    rejectAll(s, why)
    if (!w) return
    try {
      if (!w.isDestroyed()) {
        if (crash) {
          try {
            w.webContents.forcefullyCrashRenderer()
          } catch {
            /* already gone */
          }
        }
        w.destroy()
      }
    } catch {
      /* the window is going away anyway */
    }
  }

  const armIdle = (s: Slot): void => {
    clearIdle(s)
    s.idle = setTimeout(() => {
      s.idle = null
      if (s.pending.size === 0) discard(s, 'idle', false)
    }, idleMs)
    ;(s.idle as { unref?: () => void }).unref?.()
  }

  const open = (s: Slot): Promise<void> => {
    if (s.win && s.ready) return s.ready
    const win = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      focusable: false,
      paintWhenInitiallyHidden: false,
      webPreferences: {
        preload: o.preload,
        partition: 'cv-thumbs',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        additionalArguments: [THUMB_WORKER_ARG]
      }
    })
    s.win = win
    const wc = win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('will-redirect', (e) => e.preventDefault())
    wc.on('render-process-gone', () => {
      if (s.win === win) discard(s, 'thumbnail worker crashed', false)
      else if (!win.isDestroyed()) win.destroy()
    })
    win.on('closed', () => {
      if (s.win === win) discard(s, 'thumbnail worker closed', false)
    })
    const ready = new Promise<void>((resolve, reject) => {
      wc.once('did-finish-load', () => resolve())
      wc.once('did-fail-load', () => reject(new Error('thumbnail worker did not load')))
    })
    s.ready = ready
    // Only this fixed page is ever loaded.
    wc.loadURL(PAGE).catch(() => undefined)
    return ready
  }

  ipcMain.on(THUMB_MADE, (e, done: ThumbDone) => {
    if (!done || typeof done.id !== 'number') return
    for (const s of slots) {
      if (!s.win || s.win.isDestroyed() || e.sender !== s.win.webContents) continue
      const p = s.pending.get(done.id)
      if (!p) return
      s.pending.delete(done.id)
      p.resolve(typeof done.url === 'string' ? done.url : null)
      if (s.pending.size === 0) armIdle(s)
      return
    }
  })

  return {
    make(slot, xPath, px) {
      const s = slots[slot]
      if (!s) return Promise.reject(new Error('no such thumbnail worker'))
      clearIdle(s)
      const id = nextId++
      return new Promise<string | null>((resolve, reject) => {
        s.pending.set(id, { resolve, reject })
        let ready: Promise<void>
        try {
          ready = open(s)
        } catch (err) {
          s.pending.delete(id)
          reject(err instanceof Error ? err : new Error(String(err)))
          return
        }
        const win = s.win
        ready.then(
          () => {
            if (s.win !== win || !win || win.isDestroyed() || !s.pending.has(id)) return
            const job: ThumbJob = { id, path: xPath, px }
            try {
              win.webContents.send(THUMB_MAKE, job)
            } catch (err) {
              s.pending.delete(id)
              // make() stopped the idle clock for this job; with nothing else waiting the window is idle again.
              if (s.pending.size === 0) armIdle(s)
              reject(err instanceof Error ? err : new Error(String(err)))
            }
          },
          (err) => {
            if (s.win === win) discard(s, 'thumbnail worker did not load', false)
            else if (s.pending.delete(id)) reject(err instanceof Error ? err : new Error(String(err)))
          }
        )
      })
    },
    reset(slot) {
      const s = slots[slot]
      if (s) discard(s, 'thumbnail worker was reset', true)
    },
    closeAll() {
      for (const s of slots) discard(s, 'thumbnail workers closed', false)
    }
  }
}
