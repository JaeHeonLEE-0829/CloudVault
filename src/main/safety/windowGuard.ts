// When the page of one of the app's windows (main, transfers, picker) dies or hangs (v13.4 S2). A page that is gone is
// loaded again, at most RELOAD_LIMIT times in RELOAD_WINDOW_MS per window; after that the window shows a plain page
// with [다시 시도] and [문제 해결] instead, and nothing more happens by itself (no reload loop). A page that does not
// answer for HANG_MS after Chromium called it unresponsive is ended and so loaded again by the same rule, unless it
// answers meanwhile. The main process — the queue, the drive, everything under way — is not touched by any of it:
// the windows only show what the main process holds.
//
// The plain page has no script: its two buttons are links to `cloudvault-safety:` that the window never follows
// (will-navigate is stopped and handled here).

export const RELOAD_LIMIT = 3
export const RELOAD_WINDOW_MS = 5 * 60 * 1000
export const HANG_MS = 20 * 1000

/**
 * The heartbeat (sandbox review: Chromium's 'unresponsive' needs pending input and did not come for a frozen page in
 * the tray). Every BEAT_MS main asks the page for a trivial answer; a page that has answered nothing for BEAT_HANG_MS is
 * hung, and is ended and loaded again under the reload limit. Not counted: a page that is loading, a window showing the
 * plain page, and anything across a gap between two ticks longer than BEAT_GAP_MS (the PC slept, or main itself stalled).
 */
export const BEAT_MS = 10 * 1000
export const BEAT_HANG_MS = 30 * 1000
export const BEAT_GAP_MS = 25 * 1000

/** `waitingSince`: when the oldest ping that has had no answer since was sent (null: answered). */
export type BeatState = { lastTick: number | null; waitingSince: number | null }
export const newBeat = (): BeatState => ({ lastTick: null, waitingSince: null })

/** One tick of the heartbeat: send a ping, declare the page hung, or nothing (loading, paused). */
export function beatTick(st: BeatState, now: number, o: { loading: boolean; paused: boolean }): { st: BeatState; action: 'ping' | 'hung' | 'none' } {
  // A long gap since the last tick: whatever went unanswered meanwhile says nothing about the page.
  const gap = st.lastTick !== null && now - st.lastTick > BEAT_GAP_MS
  const waiting = gap ? null : st.waitingSince
  if (o.loading || o.paused) return { st: { lastTick: now, waitingSince: null }, action: 'none' }
  if (waiting !== null && now - waiting >= BEAT_HANG_MS) return { st: { lastTick: now, waitingSince: null }, action: 'hung' }
  return { st: { lastTick: now, waitingSince: waiting ?? now }, action: 'ping' }
}

/** The page answered a ping (any of them): it is alive. */
export const beatAnswered = (st: BeatState): BeatState => ({ ...st, waitingSince: null })
/** How long after a page died it is loaded again. */
const RELOAD_DELAY_MS = 300
export const SAFETY_SCHEME = 'cloudvault-safety'

export type WindowKind = 'main' | 'transfers' | 'picker'

/** Whether a page that died is loaded again, from the times of the automatic reloads before (within the window). */
export function reloadDecision(history: readonly number[], now: number): { action: 'reload' | 'fallback'; history: number[] } {
  const recent = history.filter((t) => now - t >= 0 && now - t < RELOAD_WINDOW_MS)
  if (recent.length >= RELOAD_LIMIT) return { action: 'fallback', history: recent }
  return { action: 'reload', history: [...recent, now] }
}

const TITLE: Record<WindowKind, string> = { main: 'CloudVault', transfers: 'CloudVault 전송', picker: 'CloudVault — 올릴 곳 고르기' }

/** The plain page shown when a window's page died too often. No script, nothing loaded from anywhere. */
export function fallbackHtml(kind: WindowKind): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${TITLE[kind]}</title>
<style>
:root{color-scheme:light dark;font-family:"Segoe UI","Malgun Gothic",sans-serif}
body{margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:Canvas;color:CanvasText}
main{max-width:30rem;padding:2rem;line-height:1.6}
h1{font-size:1.25rem;margin:0 0 .75rem}
p{margin:0 0 1.25rem;opacity:.85}
a{display:inline-block;padding:.5rem 1.1rem;margin-right:.5rem;border-radius:6px;border:1px solid GrayText;color:CanvasText;text-decoration:none}
a.primary{background:#2563eb;border-color:#2563eb;color:#fff}
</style></head><body><main>
<h1>화면을 표시하지 못했습니다</h1>
<p>화면이 여러 번 멈춰 자동으로 다시 불러오기를 멈췄습니다. 전송과 드라이브 연결은 그대로 진행됩니다.</p>
<a class="primary" href="${SAFETY_SCHEME}:retry">다시 시도</a><a href="${SAFETY_SCHEME}:troubleshoot">문제 해결</a>
</main></body></html>`
}

export const fallbackUrl = (kind: WindowKind): string => `data:text/html;charset=utf-8,${encodeURIComponent(fallbackHtml(kind))}`

/** The button of the plain page a navigation stands for, or null for any other navigation. */
export function fallbackAction(url: unknown): 'retry' | 'troubleshoot' | null {
  if (typeof url !== 'string' || !url.toLowerCase().startsWith(`${SAFETY_SCHEME}:`)) return null
  const what = url.slice(SAFETY_SCHEME.length + 1).replace(/^\/+/, '').toLowerCase()
  return what.startsWith('retry') ? 'retry' : what.startsWith('troubleshoot') ? 'troubleshoot' : null
}

/** The parts of a BrowserWindow the guard uses (a fake in the tests). */
export type GuardedWindow = {
  isDestroyed(): boolean
  on(event: 'unresponsive' | 'responsive' | 'closed', fn: () => void): unknown
  webContents: {
    isDestroyed(): boolean
    isLoading(): boolean
    on(event: 'render-process-gone', fn: (e: unknown, details: { reason: string; exitCode?: number }) => void): unknown
    on(event: 'will-navigate', fn: (e: { preventDefault(): void; url?: string }, url?: string) => void): unknown
    forcefullyCrashRenderer(): void
    loadURL(url: string): Promise<void>
  }
}

export type GuardDeps = {
  kind: WindowKind
  /** Loads the window's own page again (as when it was opened). */
  load: () => void
  /** While the app quits nothing is reloaded. */
  quitting: () => boolean
  /** A line for app.log (no names). */
  log: (line: string) => void
  /** [문제 해결] on the plain page. */
  troubleshoot: () => void
  /** A page died or hung (for the crash log); never throws into the guard. */
  gone?: (reason: string) => void
  now?: () => number
  hangMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  /**
   * The heartbeat's question to the page (index.ts: a trivial script run in it). It settles when the page's thread
   * answers; a hung page never answers. A rejection counts as an answer (the page is there, or is changing). Without it
   * there is no heartbeat.
   */
  ping?: () => Promise<unknown>
}

/** What the guard of one window holds; returned for the tests. */
export type GuardState = { history: number[]; fallback: boolean; hang: unknown; beat: BeatState }

const KIND_TEXT: Record<WindowKind, string> = { main: '주 창', transfers: '전송 창', picker: '올릴 곳 고르기 창' }

export function guardWindow(w: GuardedWindow, d: GuardDeps): GuardState {
  const now = d.now ?? Date.now
  const setTimer = d.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = d.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const st: GuardState = { history: [], fallback: false, hang: null, beat: newBeat() }
  let closed = false
  const alive = (): boolean => !w.isDestroyed() && !w.webContents.isDestroyed() && !d.quitting()
  const log = (line: string): void => {
    try {
      d.log(line)
    } catch {
      /* logging never stops the guard */
    }
  }
  const stopHang = (): void => {
    if (st.hang !== null) clearTimer(st.hang)
    st.hang = null
  }
  const load = (): void => {
    try {
      if (alive()) d.load()
    } catch (e) {
      log(`${KIND_TEXT[d.kind]} 화면 다시 불러오기 실패: ${String((e as Error)?.message ?? e)}`)
    }
  }

  w.webContents.on('render-process-gone', (_e, details) => {
    stopHang()
    st.beat = newBeat()
    const reason = String(details?.reason ?? 'unknown')
    // A page that ended by itself (the window closing) is nothing to mend.
    if (reason === 'clean-exit' || !alive()) return
    try {
      d.gone?.(reason)
    } catch {
      /* only for the log */
    }
    if (st.fallback) {
      // The plain page itself went: it is left as it is (nothing loops).
      log(`${KIND_TEXT[d.kind]}: 안내 화면도 끝남 (${reason})`)
      return
    }
    const r = reloadDecision(st.history, now())
    st.history = r.history
    if (r.action === 'reload') {
      log(`${KIND_TEXT[d.kind]} 화면이 끝나 다시 불러옴 (${reason}, ${r.history.length}/${RELOAD_LIMIT})`)
      setTimer(load, RELOAD_DELAY_MS)
      return
    }
    st.fallback = true
    log(`${KIND_TEXT[d.kind]} 화면이 5분 안에 ${RELOAD_LIMIT}번 넘게 끝나 안내 화면을 보여 줌 (${reason})`)
    setTimer(() => {
      try {
        if (alive()) void w.webContents.loadURL(fallbackUrl(d.kind)).catch(() => undefined)
      } catch {
        /* the window is going away */
      }
    }, RELOAD_DELAY_MS)
  })

  w.on('unresponsive', () => {
    if (st.hang !== null || !alive()) return
    st.hang = setTimer(() => {
      st.hang = null
      if (!alive()) return
      log(`${KIND_TEXT[d.kind]} 화면이 ${Math.round((d.hangMs ?? HANG_MS) / 1000)}초 넘게 응답하지 않아 다시 불러옴`)
      try {
        // Ends the page's process: 'render-process-gone' follows, and the rule above loads it again.
        w.webContents.forcefullyCrashRenderer()
      } catch {
        /* the window is going away */
      }
    }, d.hangMs ?? HANG_MS)
  })
  w.on('responsive', stopHang)
  w.on('closed', () => {
    closed = true
    stopHang()
  })

  // The heartbeat: one question every BEAT_MS (re-armed each time, so a stalled main thread makes one late tick, which
  // beatTick reads as a gap).
  if (d.ping) {
    const ping = d.ping
    const tick = (): void => {
      if (closed || w.isDestroyed()) return
      let loading = true
      try {
        loading = w.webContents.isDestroyed() || w.webContents.isLoading()
      } catch {
        loading = true
      }
      const r = beatTick(st.beat, now(), { loading, paused: st.fallback || d.quitting() })
      st.beat = r.st
      if (r.action === 'ping') {
        try {
          void ping().then(
            () => void (st.beat = beatAnswered(st.beat)),
            () => void (st.beat = beatAnswered(st.beat))
          )
        } catch {
          st.beat = beatAnswered(st.beat)
        }
      } else if (r.action === 'hung' && alive()) {
        log(`${KIND_TEXT[d.kind]} 화면이 ${Math.round(BEAT_HANG_MS / 1000)}초 넘게 답하지 않아 다시 불러옴`)
        try {
          // 'render-process-gone' follows, and the rule above loads it again (within the reload limit).
          w.webContents.forcefullyCrashRenderer()
        } catch {
          /* the window is going away */
        }
      }
      setTimer(tick, BEAT_MS)
    }
    setTimer(tick, BEAT_MS)
  }

  w.webContents.on('will-navigate', (e, url) => {
    const action = fallbackAction(e?.url ?? url)
    if (action === null) return
    e.preventDefault()
    if (action === 'retry') {
      // The user's own try: the automatic ones start counting again.
      st.history = []
      st.fallback = false
      log(`${KIND_TEXT[d.kind]}: 안내 화면에서 다시 시도`)
      load()
      return
    }
    log(`${KIND_TEXT[d.kind]}: 안내 화면에서 문제 해결`)
    st.history = []
    st.fallback = false
    try {
      d.troubleshoot()
    } catch {
      /* nothing opens this time */
    }
  })
  return st
}
