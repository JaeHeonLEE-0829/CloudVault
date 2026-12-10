// v13.4 S2: a window's page that dies is loaded again at most 3 times in 5 minutes, then the plain page shows and
// nothing more happens by itself; a hung page is ended after 20 s unless it answers; the plain page's two buttons.
import { describe, expect, it } from 'vitest'
import {
  BEAT_GAP_MS,
  BEAT_HANG_MS,
  BEAT_MS,
  beatAnswered,
  beatTick,
  newBeat,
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
  const state = { loading: false }
  const w: GuardedWindow = {
    isDestroyed: () => destroyed,
    on: (e: string, fn: () => void) => void (handlers[e] ??= []).push(fn),
    webContents: {
      isDestroyed: () => destroyed,
      isLoading: () => state.loading,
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
    state,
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

function guarded(o: { quitting?: () => boolean; ping?: () => Promise<unknown> } = {}) {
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
    ...(o.ping ? { ping: o.ping } : {}),
    ...f.clock
  })
  return { f, st, log, pageLoads: () => pageLoads, troubles: () => troubles }
}

/** A page the test can freeze: while frozen its pings never settle. */
function page() {
  let frozen = false
  const waiting: (() => void)[] = []
  return {
    ping: (): Promise<unknown> =>
      frozen ? new Promise<void>((resolve) => void waiting.push(resolve)) : Promise.resolve(0),
    freeze: () => void (frozen = true),
    thaw: () => {
      frozen = false
      for (const r of waiting.splice(0)) r()
    }
  }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('the heartbeat rule', () => {
  const idle = { loading: false, paused: false }
  it('pings every tick, and calls a page hung after 30 s without any answer', () => {
    let st = newBeat()
    const actions: string[] = []
    for (const t of [10, 20, 30, 40, 50].map((s) => s * 1000)) {
      const r = beatTick(st, t, idle)
      st = r.st
      actions.push(r.action)
    }
    expect(actions).toEqual(['ping', 'ping', 'ping', 'hung', 'ping'])
  })
  it('an answer starts the count again', () => {
    let st = beatTick(newBeat(), 10_000, idle).st
    st = beatTick(st, 20_000, idle).st
    st = beatAnswered(st)
    st = beatTick(st, 30_000, idle).st
    expect(beatTick(st, 40_000, idle).action).toBe('ping')
    expect(beatTick(beatTick(st, 40_000, idle).st, 60_000, idle).action).toBe('hung')
  })
  it('a long gap between ticks (the PC slept, main stalled) counts nothing that went unanswered before it', () => {
    let st = beatTick(newBeat(), 10_000, idle).st
    st = beatTick(st, 20_000, idle).st
    // Asleep for an hour: no answer, and still no hang right after waking.
    const woke = beatTick(st, 20_000 + BEAT_GAP_MS + 3_600_000, idle)
    expect(woke.action).toBe('ping')
    expect(woke.st.waitingSince).toBe(20_000 + BEAT_GAP_MS + 3_600_000)
  })
  it('a loading page or a paused guard (the plain page, quitting) is not counted', () => {
    let st = beatTick(newBeat(), 10_000, idle).st
    st = beatTick(st, 20_000, idle).st
    const loading = beatTick(st, 45_000, { loading: true, paused: false })
    expect(loading).toEqual({ st: { lastTick: 45_000, waitingSince: null }, action: 'none' })
    expect(beatTick(st, 45_000, { loading: false, paused: true }).action).toBe('none')
    expect([BEAT_MS, BEAT_HANG_MS]).toEqual([10_000, 30_000])
  })
})

describe('guardWindow with the heartbeat', () => {
  it('a frozen page (no unresponsive event at all) is ended after ~30 s and loaded again', async () => {
    const p = page()
    const g = guarded({ ping: p.ping })
    for (let i = 0; i < 3; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(0)
    p.freeze()
    for (let i = 0; i < 4; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(1)
    g.f.advance(1000)
    expect(g.pageLoads()).toBe(1)
    expect(g.log.some((l) => l.includes('답하지 않아'))).toBe(true)
  })

  it('a page that answers, one that is loading, and a window on the plain page are never reloaded by it', async () => {
    const p = page()
    const g = guarded({ ping: p.ping })
    for (let i = 0; i < 10; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(0)
    // A long load (a slow first paint) with pings that would not be answered.
    p.freeze()
    g.f.state.loading = true
    for (let i = 0; i < 10; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(0)
    g.f.state.loading = false
    p.thaw()
    for (let i = 0; i < 10; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(0)
  })

  it('a page frozen for good: three reloads, then the plain page, and the heartbeat stops counting', async () => {
    const p = page()
    p.freeze()
    const g = guarded({ ping: p.ping })
    for (let i = 0; i < 40; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.pageLoads()).toBe(3)
    expect(g.st.fallback).toBe(true)
    const crashes = g.f.crashed()
    for (let i = 0; i < 20; i++) {
      g.f.advance(BEAT_MS)
      await flush()
    }
    expect(g.f.crashed()).toBe(crashes)
  })
})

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
