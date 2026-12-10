// v13.4 S2: a window's page that dies is loaded again at most 3 times in 5 minutes, then the plain page shows and
// nothing more happens by itself; a hung page is ended after 20 s unless it answers; the plain page's two buttons.
import { describe, expect, it } from 'vitest'
import {
  HANG_MS,
  RELOAD_LIMIT,
  RELOAD_WINDOW_MS,
  fallbackAction,
  fallbackHtml,
  fallbackUrl,
  guardWindow,
  reloadDecision,
  type GuardedWindow
} from '../src/main/safety/windowGuard'

describe('the reload limit', () => {
  it('three reloads within five minutes, then the plain page', () => {
    let h: number[] = []
    const actions: string[] = []
    for (const t of [0, 1000, 2000, 3000]) {
      const r = reloadDecision(h, t)
      h = r.history
      actions.push(r.action)
    }
    expect(actions).toEqual(['reload', 'reload', 'reload', 'fallback'])
    expect(RELOAD_LIMIT).toBe(3)
  })
  it('reloads older than five minutes no longer count', () => {
    const r = reloadDecision([0, 1000, 2000], RELOAD_WINDOW_MS + 1500)
    expect(r.action).toBe('reload')
    expect(r.history).toEqual([2000, RELOAD_WINDOW_MS + 1500])
  })
})

describe('the plain page', () => {
  it('has the two buttons as links that are never followed, and no script', () => {
    const html = fallbackHtml('main')
    expect(html).toContain('다시 시도')
    expect(html).toContain('문제 해결')
    expect(html).not.toMatch(/<script/i)
    expect(fallbackUrl('picker').startsWith('data:text/html;charset=utf-8,')).toBe(true)
  })
  it('reads its buttons back from a navigation, and nothing else', () => {
    expect(fallbackAction('cloudvault-safety:retry')).toBe('retry')
    expect(fallbackAction('CLOUDVAULT-SAFETY://troubleshoot')).toBe('troubleshoot')
    expect(fallbackAction('https://example.com/cloudvault-safety:retry')).toBeNull()
    expect(fallbackAction('file:///C:/app/index.html')).toBeNull()
    expect(fallbackAction(undefined)).toBeNull()
  })
})

/** A fake BrowserWindow with a manual clock and timers. */
function fakeWindow() {
  const handlers: Record<string, ((...a: any[]) => void)[]> = {}
  const wcHandlers: Record<string, ((...a: any[]) => void)[]> = {}
  const timers: { at: number; fn: () => void; id: number }[] = []
  let now = 0
  let nextId = 1
  const loads: string[] = []
  let crashed = 0
  let destroyed = false
  const w: GuardedWindow = {
    isDestroyed: () => destroyed,
    on: (e: string, fn: () => void) => void (handlers[e] ??= []).push(fn),
    webContents: {
      isDestroyed: () => destroyed,
      on: (e: string, fn: (...a: any[]) => void) => void (wcHandlers[e] ??= []).push(fn),
      forcefullyCrashRenderer: () => {
        crashed++
        for (const f of wcHandlers['render-process-gone'] ?? []) f({}, { reason: 'killed' })
      },
      loadURL: async (url: string) => void loads.push(url.slice(0, 22))
    } as GuardedWindow['webContents']
  }
  const advance = (ms: number): void => {
    now += ms
    for (;;) {
      const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers.splice(timers.indexOf(due), 1)
      due.fn()
    }
  }
  return {
    w,
    loads,
    crashed: () => crashed,
    destroy: () => void (destroyed = true),
    emit: (e: string) => (handlers[e] ?? []).forEach((f) => f()),
    gone: (reason = 'crashed') => (wcHandlers['render-process-gone'] ?? []).forEach((f) => f({}, { reason })),
    navigate: (url: string) => {
      let prevented = false
      for (const f of wcHandlers['will-navigate'] ?? []) f({ url, preventDefault: () => void (prevented = true) }, url)
      return prevented
    },
    advance,
    clock: {
      now: () => now,
      setTimer: (fn: () => void, ms: number) => {
        const id = nextId++
        timers.push({ at: now + ms, fn, id })
        return id
      },
      clearTimer: (id: unknown) => {
        const i = timers.findIndex((t) => t.id === id)
        if (i >= 0) timers.splice(i, 1)
      }
    }
  }
}

function guarded(o: { quitting?: () => boolean } = {}) {
  const f = fakeWindow()
  const log: string[] = []
  let pageLoads = 0
  let troubles = 0
  const st = guardWindow(f.w, {
    kind: 'main',
    load: () => void pageLoads++,
    quitting: o.quitting ?? (() => false),
    log: (l) => void log.push(l),
    troubleshoot: () => void troubles++,
    ...f.clock
  })
  return { f, st, log, pageLoads: () => pageLoads, troubles: () => troubles }
}

describe('guardWindow', () => {
  it('a page that dies is loaded again three times, then the plain page shows, then nothing more', () => {
    const g = guarded()
    for (let i = 0; i < 3; i++) {
      g.f.gone()
      g.f.advance(1000)
    }
    expect(g.pageLoads()).toBe(3)
    expect(g.f.loads).toEqual([])
    g.f.gone()
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(3)
    expect(g.f.loads).toEqual(['data:text/html;charset'])
    expect(g.st.fallback).toBe(true)
    // The plain page itself dying is left alone: no loop.
    g.f.gone()
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(3)
    expect(g.f.loads).toHaveLength(1)
    expect(g.log.some((l) => l.includes('안내 화면'))).toBe(true)
  })

  it('[다시 시도] loads the page and the automatic reloads count again from zero; [문제 해결] asks for the screen', () => {
    const g = guarded()
    for (let i = 0; i < 4; i++) {
      g.f.gone()
      g.f.advance(1000)
    }
    expect(g.f.navigate('cloudvault-safety:retry')).toBe(true)
    expect(g.pageLoads()).toBe(4)
    expect(g.st).toMatchObject({ history: [], fallback: false })
    g.f.gone()
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(5)
    expect(g.f.navigate('cloudvault-safety:troubleshoot')).toBe(true)
    expect(g.troubles()).toBe(1)
    // Any other navigation is not the guard's.
    expect(g.f.navigate('https://example.com/')).toBe(false)
  })

  it('a page that ends cleanly, a destroyed window or a quitting app is left alone', () => {
    let quitting = false
    const g = guarded({ quitting: () => quitting })
    g.f.gone('clean-exit')
    g.f.advance(1000)
    quitting = true
    g.f.gone()
    g.f.advance(1000)
    quitting = false
    g.f.destroy()
    g.f.gone()
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(0)
  })

  it('a page unresponsive for 20 s is ended and loaded again; one that answers meanwhile is not', () => {
    const g = guarded()
    g.f.emit('unresponsive')
    g.f.advance(HANG_MS - 1000)
    g.f.emit('responsive')
    g.f.advance(5000)
    expect(g.f.crashed()).toBe(0)
    g.f.emit('unresponsive')
    // A second report while waiting starts no second timer.
    g.f.emit('unresponsive')
    g.f.advance(HANG_MS)
    expect(g.f.crashed()).toBe(1)
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(1)
    expect(g.log.some((l) => l.includes('응답하지 않아'))).toBe(true)
  })
})
