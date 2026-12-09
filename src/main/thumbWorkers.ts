// The hidden worker windows that make thumbnail pictures (preload worker mode, src/preload/thumbWorker.ts):
// - the Windows way (`createThumbWorkers`): one window per slot, THUMB_SHELL_SLOTS of them, each making Windows'
//   thumbnail of a path (createThumbnailFromPath blocks its thread, so it runs in their renderers only);
// - the decode window (`createThumbDecoder`, v13.2): one window that decodes the bytes of picture files read straight
//   from rclone, several at a time. It gets bytes only, never a URL or the rc credentials.
// Both make the same pictures (WebP, the sizes asked). A window is made when it is first needed and closed after idleMs
// without work. A crashed or given-up window is replaced; a late answer from a dead one is never used. The decode window
// runs in Chromium's sandbox, in a partition of its own (review S7): it decodes pictures from anywhere and needs nothing
// from Node; the Windows-way windows can not (createThumbnailFromPath needs an unsandboxed renderer).
import { BrowserWindow, ipcMain } from 'electron'
import { THUMB_DECODE, THUMB_MADE, THUMB_MAKE, THUMB_WORKER_ARG, type Picture, type ThumbDone } from '../shared/thumbContract'
import { THUMB_SHELL_SLOTS, type Decoder, type ShellMaker } from './vault/thumbnails'
import { DECODE_MAX_PIXELS, WEBP_QUALITY } from './vault/thumbRules'

export const THUMB_IDLE_MS = 60_000
const PAGE = 'data:text/html,<!doctype html><title>thumbs</title>'

type Pending = { resolve: (done: ThumbDone) => void; reject: (e: Error) => void }

type Slot = {
  win: BrowserWindow | null
  ready: Promise<void> | null
  pending: Map<number, Pending>
  idle: ReturnType<typeof setTimeout> | null
}

/** `count` worker windows; request() sends one job to one of them and resolves with its answer (rejects when it died). */
function createPool(o: { preload: string; idleMs?: number; count: number; sandbox: boolean; partition: string }): {
  request(slot: number, channel: string, job: Record<string, unknown>): Promise<ThumbDone>
  discard(slot: number, why: string, crash: boolean): void
  closeAll(): void
} {
  const idleMs = o.idleMs ?? THUMB_IDLE_MS
  const slots: Slot[] = Array.from({ length: o.count }, () => ({ win: null, ready: null, pending: new Map(), idle: null }))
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
        partition: o.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: o.sandbox,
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
      p.resolve(done)
      if (s.pending.size === 0) armIdle(s)
      return
    }
  })

  return {
    request(slot, channel, job) {
      const s = slots[slot]
      if (!s) return Promise.reject(new Error('no such thumbnail worker'))
      clearIdle(s)
      const id = nextId++
      return new Promise<ThumbDone>((resolve, reject) => {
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
            try {
              win.webContents.send(channel, { ...job, id })
            } catch (err) {
              s.pending.delete(id)
              // request() stopped the idle clock for this job; with nothing else waiting the window is idle again.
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
    discard(slot, why, crash) {
      const s = slots[slot]
      if (s) discard(s, why, crash)
    },
    closeAll() {
      for (const s of slots) discard(s, 'thumbnail workers closed', false)
    }
  }
}

/** Only what a worker sent that is really a picture list: anything else is no answer. */
function picturesOf(done: ThumbDone): Picture[] | null {
  if (!Array.isArray(done.pictures)) return null
  return done.pictures.filter(
    (p): p is Picture =>
      !!p && typeof p.px === 'number' && typeof p.width === 'number' && typeof p.height === 'number' && p.data instanceof Uint8Array && p.data.length > 0
  )
}

/** The Windows way: Windows' thumbnail of a path on window `slot`, made into pictures of `sizes`. */
export function createThumbWorkers(o: { preload: string; idleMs?: number; count?: number }): ShellMaker & { closeAll(): void } {
  // One window for each thumbnail the scheduler makes at a time: with fewer, its later slots would have no worker.
  const pool = createPool({ preload: o.preload, idleMs: o.idleMs, count: o.count ?? THUMB_SHELL_SLOTS, sandbox: false, partition: 'cv-thumbs' })
  return {
    make: (slot, path, sizes) =>
      pool.request(slot, THUMB_MAKE, { path, sizes: [...sizes], quality: WEBP_QUALITY }).then((done) => {
        if (done.error) throw new Error('thumbnail could not be made into pictures')
        return picturesOf(done)
      }),
    reset: (slot) => pool.discard(slot, 'thumbnail worker was reset', true),
    closeAll: () => pool.closeAll()
  }
}

/** The decode window: the bytes of a picture file (read straight from rclone, or a PC copy) made into pictures of `sizes`. */
export function createThumbDecoder(o: { preload: string; idleMs?: number }): Decoder & { closeAll(): void } {
  const pool = createPool({ preload: o.preload, idleMs: o.idleMs, count: 1, sandbox: true, partition: 'cv-thumbs-decode' })
  return {
    decode: (bytes, type, sizes) =>
      pool.request(0, THUMB_DECODE, { bytes, type, sizes: [...sizes], quality: WEBP_QUALITY, maxPixels: DECODE_MAX_PIXELS }).then((done) => {
        const p = picturesOf(done)
        return p === null || p.length === 0 ? null : p
      }),
    reset: () => pool.discard(0, 'decode worker was reset', true),
    closeAll: () => pool.closeAll()
  }
}
