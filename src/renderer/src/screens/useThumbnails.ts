// Small thumbnails for the rows in view, and large ones on request. The main process answers from memory at once
// or makes them later (`vault:thumbnail`); a null url means "no thumbnail for this file".
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DirEntry, ThumbItem, ThumbResult } from '../../../shared/types'
import { call, subscribe } from '../api'
import { NO_PROGRESS, progressAnswer, progressAsk, progressBgAnswer, progressBgAsk, progressReset, thumbName, type ThumbProgress } from './thumbProgress'
import { backgroundPlan, backgroundWants, orderSignature, type BackgroundSent } from './thumbBackground'
import { THUMB_MAP_MAX, THUMB_WANT_DELAY_MS, capThumbs, shouldSendWants, takesThumb, thumbCss, thumbKey, thumbWants } from './browserView'

const NO_ENTRIES: readonly DirEntry[] = []

/** How long after a failed or timed-out thumbnail the rows are asked for again (a little after the main process's give-up memory ends). */
const THUMB_RETRY_MS = 25_000
const THUMB_RETRIES = 3

const scaleNow = (): number => window.devicePixelRatio || 1

export function useThumbnails(o: {
  folder: string
  visible: readonly DirEntry[]
  enabled: boolean
  /** The css size of a large-icon tile; without it the 32 px list thumbnails. A change forgets what is known. */
  tile?: number
  /** v13.2: whether the drive is connected: the kinds that need it (videos, …) are asked for only then; pictures never need it. */
  mounted?: boolean
  /**
   * v13.2 T3: every entry of the folder on display, in display order, with the range `visible` was cut from: what lies
   * outside that range is asked for as background work (sent once per folder / order / tile size). Left out: none.
   */
  all?: readonly DirEntry[]
  range?: readonly [number, number]
}): {
  small: ReadonlyMap<string, string | null>
  large: (entry: ThumbItem, css?: number, group?: number) => Promise<string | null>
  stored: (entry: ThumbItem, css?: number) => Promise<{ url: string | null; sharp: boolean }>
  dropLarge: () => void
  /** What was asked for and answered, for the progress line and its log (v13.1 A3). */
  progress: ThumbProgress
  /** v13.2: until when (epoch ms) thumbnail reads are stopped after Google refused them; null when they are not. */
  pausedUntil: number | null
} {
  const { folder, visible, enabled, tile, mounted = true, all = NO_ENTRIES, range = [0, 0] } = o
  const [small, setSmall] = useState<ReadonlyMap<string, string | null>>(() => new Map())
  const [progress, setProgress] = useState<ThumbProgress>(NO_PROGRESS)
  const [pausedUntil, setPausedUntil] = useState<number | null>(null)
  useEffect(() => subscribe('vault:thumbPause', (p) => setPausedUntil(p.until)), [])
  const known = useRef<ReadonlyMap<string, string | null>>(small)
  known.current = small
  // Bumped whenever the answers on display stop being valid (another folder, another tile size, or switched off).
  const epoch = useRef(0)
  // Whether the main process's list of waiting requests is empty as far as we know (true after a reset).
  const mainEmpty = useRef(true)
  // Counts the wants sent, so that an answer knows whether it is still the latest.
  const sends = useRef(0)

  // The tile size asked for now: a result made for another size is never taken.
  const tileNow = useRef(tile)
  tileNow.current = tile

  // The rows in view now: their thumbnails are never the ones dropped to stay within THUMB_MAP_MAX.
  const visibleNow = useRef(visible)
  visibleNow.current = visible

  // The folder's whole list and the viewport, for the background list; its fingerprint says when the list is new.
  const allNow = useRef(all)
  allNow.current = all
  const rangeNow = useRef(range)
  rangeNow.current = range
  const bgSig = useMemo(() => orderSignature(all), [all])
  // What background list was sent in this visit of the folder (null: none yet), and a tick that asks the timer to look again.
  const bgSent = useRef<BackgroundSent>(null)
  const [bgTick, setBgTick] = useState(0)
  // Rows whose thumbnail failed or timed out are asked for again after THUMB_RETRY_MS, at most THUMB_RETRIES times per visit.
  const retries = useRef(0)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const put = useCallback((results: readonly ThumbResult[]) => {
    const taken = results.filter((r) => takesThumb(r, tileNow.current))
    if (taken.length === 0) return
    setProgress((p) =>
      progressAnswer(
        p,
        taken.map((r) => ({ key: thumbKey(r, r.css), name: thumbName(r.path), outcome: r.outcome, ms: r.ms, background: r.background === true }))
      )
    )
    // A worker that died, or a read that timed out, says nothing about the file (a video of the drive often times out
    // while many are read at once): counted and logged, but not remembered as "no thumbnail", and asked for again later.
    // A background result is counted and logged only: the renderer keeps no pictures of files that are not in view.
    const again = (r: ThumbResult): boolean => r.outcome === 'failed' || r.outcome === 'timeout'
    if (retryTimer.current === null && retries.current < THUMB_RETRIES && taken.some((r) => again(r) && r.background !== true)) {
      retries.current++
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null
        setBgTick((t) => t + 1)
      }, THUMB_RETRY_MS)
    }
    const keep = taken.filter((r) => !again(r) && r.background !== true)
    if (keep.length === 0) return
    setSmall((prev) => {
      const next = new Map(prev)
      for (const r of keep) next.set(thumbKey(r, r.css), r.url)
      if (next.size <= THUMB_MAP_MAX) return next
      const css = thumbCss(tileNow.current)
      return capThumbs(next, new Set(visibleNow.current.map((e) => thumbKey(e, css))), THUMB_MAP_MAX)
    })
  }, [])

  // A new folder, a new tile size, or switched off: forget the answers and drop what the main process was still waiting to make.
  useEffect(() => {
    setSmall((prev) => (prev.size === 0 ? prev : new Map()))
    setProgress(progressReset)
    if (!enabled) return
    const mine = ++epoch.current
    mainEmpty.current = true
    bgSent.current = null
    retries.current = 0
    const off = subscribe('vault:thumbnail', (r) => {
      if (epoch.current === mine && r.folder === folder) put([r])
    })
    // Background answers come counted, a few times a second at most (review S1): no pictures, one log update per batch.
    const offBg = subscribe('vault:thumbBackground', (b) => {
      if (epoch.current !== mine || b.folder !== folder || b.css !== thumbCss(tileNow.current)) return
      setProgress((p) => progressBgAnswer(p, b.done, b.log))
    })
    return () => {
      off()
      offBg()
      if (retryTimer.current !== null) clearTimeout(retryTimer.current)
      retryTimer.current = null
      epoch.current++
      call('vault:wantThumbnails', { folder, scale: scaleNow(), items: [], background: [] }).catch(() => undefined)
    }
  }, [folder, enabled, tile, put])

  // The rows in view, after a pause in scrolling; with them, when the folder (or its order, or the tile size) is new,
  // the rest of the folder as the background list (T3). The list is not sent again while the view only scrolls.
  useEffect(() => {
    if (!enabled) return
    const mine = epoch.current
    const css = thumbCss(tile)
    // The list is for the folder on display only (not for search results or favourites: `all` is left out there).
    const bgKey = bgSig === '' ? '' : `${folder}\n${css}\n${mounted}\n${bgSig}`
    const plan = bgKey === '' ? { send: false, waitMs: 0 } : backgroundPlan(bgSent.current, bgKey, Date.now())
    // A list that changed soon after the last one (files arriving) waits; the rows in view go at once.
    const retry = plan.send && plan.waitMs > 0 ? setTimeout(() => setBgTick((t) => t + 1), plan.waitMs) : undefined
    const timer = setTimeout(() => {
      const items = thumbWants(visible, known.current, css, mounted)
      const sendBg = plan.send && plan.waitMs === 0
      // The folder's list is no longer on display (a search began in it): what the main process still holds is dropped.
      const clearBg = bgKey === '' && bgSent.current !== null
      // Always replace what the main process still waits for with the rows in view now, "none" included.
      if (!shouldSendWants(items, mainEmpty.current) && !sendBg && !clearBg) return
      // A send that names rows makes the main list non-empty at once. A "none" counts as sent only once it was taken
      // (and nothing was sent after it): one that failed is sent again with the next rows in view.
      const sent = ++sends.current
      const none = items.length === 0
      const background = sendBg
        ? backgroundWants(allNow.current, rangeNow.current, known.current, css, mounted)
        : clearBg
          ? []
          : undefined
      setProgress((p) => {
        const asked = progressAsk(
          p,
          items.map((i) => thumbKey(i, css))
        )
        return background === undefined ? asked : progressBgAsk(asked, background.length)
      })
      if (sendBg) bgSent.current = { key: bgKey, at: Date.now() }
      else if (clearBg) bgSent.current = null
      if (!none) mainEmpty.current = false
      call('vault:wantThumbnails', {
        folder,
        scale: scaleNow(),
        items,
        ...(tile === undefined ? {} : { tile }),
        ...(background === undefined ? {} : { background })
      }).then(
        (results) => {
          if (none && sends.current === sent && epoch.current === mine) mainEmpty.current = true
          if (epoch.current === mine) put(results.filter((r) => r.folder === folder))
        },
        () => {
          // The request did not get through: the round is over unless a newer request began (and the list goes again).
          if (sends.current === sent && epoch.current === mine) {
            if (background !== undefined) bgSent.current = null
            setProgress(progressReset)
          }
        }
      )
    }, THUMB_WANT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      if (retry !== undefined) clearTimeout(retry)
    }
  }, [folder, enabled, tile, visible, mounted, bgSig, bgTick, put])

  // The sharp preview (may read the file; the calls of one hover share `group`), the stored one shown at once meanwhile
  // (v13.3 P1, never a read), and the drop of what was asked for when the pointer left.
  const large = useCallback(
    (entry: ThumbItem, css?: number, group?: number): Promise<string | null> =>
      call('vault:largeThumbnail', {
        folder,
        scale: scaleNow(),
        item: { path: entry.path, size: entry.size, modTime: entry.modTime },
        ...(css === undefined ? {} : { css }),
        ...(group === undefined ? {} : { group })
      }).catch(() => null),
    [folder]
  )
  const stored = useCallback(
    (entry: ThumbItem, css?: number): Promise<{ url: string | null; sharp: boolean }> =>
      call('vault:previewStored', {
        scale: scaleNow(),
        item: { path: entry.path, size: entry.size, modTime: entry.modTime },
        ...(css === undefined ? {} : { css })
      }).catch(() => ({ url: null, sharp: false })),
    []
  )
  const dropLarge = useCallback((): void => void call('vault:dropPreview').catch(() => undefined), [])

  return { small, large, stored, dropLarge, progress, pausedUntil }
}
