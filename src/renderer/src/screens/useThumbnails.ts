// Small thumbnails for the rows in view, and large ones on request. The main process answers from memory at once
// or makes them later (`vault:thumbnail`); a null url means "no thumbnail for this file".
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirEntry, ThumbItem, ThumbResult } from '../../../shared/types'
import { call, subscribe } from '../api'
import { NO_PROGRESS, progressAnswer, progressAsk, progressReset, thumbName, type ThumbProgress } from './thumbProgress'
import { THUMB_MAP_MAX, THUMB_WANT_DELAY_MS, capThumbs, shouldSendWants, takesThumb, thumbCss, thumbKey, thumbWants } from './browserView'

const scaleNow = (): number => window.devicePixelRatio || 1

export function useThumbnails(o: {
  folder: string
  visible: readonly DirEntry[]
  enabled: boolean
  /** The css size of a large-icon tile; without it the 32 px list thumbnails. A change forgets what is known. */
  tile?: number
}): {
  small: ReadonlyMap<string, string | null>
  large: (entry: ThumbItem, css?: number) => Promise<string | null>
  /** What was asked for and answered, for the progress line and its log (v13.1 A3). */
  progress: ThumbProgress
  /** v13.2: until when (epoch ms) thumbnail reads are stopped after Google refused them; null when they are not. */
  pausedUntil: number | null
} {
  const { folder, visible, enabled, tile } = o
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

  const put = useCallback((results: readonly ThumbResult[]) => {
    const taken = results.filter((r) => takesThumb(r, tileNow.current))
    if (taken.length === 0) return
    setProgress((p) =>
      progressAnswer(
        p,
        taken.map((r) => ({ key: thumbKey(r, r.css), name: thumbName(r.path), outcome: r.outcome, ms: r.ms }))
      )
    )
    // A worker that died says nothing about the file: counted and logged, but not remembered as "no thumbnail".
    const keep = taken.filter((r) => r.outcome !== 'failed')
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
    const off = subscribe('vault:thumbnail', (r) => {
      if (epoch.current === mine && r.folder === folder) put([r])
    })
    return () => {
      off()
      epoch.current++
      call('vault:wantThumbnails', { folder, scale: scaleNow(), items: [] }).catch(() => undefined)
    }
  }, [folder, enabled, tile, put])

  // The rows in view, after a pause in scrolling.
  useEffect(() => {
    if (!enabled) return
    const mine = epoch.current
    const timer = setTimeout(() => {
      const items = thumbWants(visible, known.current, thumbCss(tile))
      // Always replace what the main process still waits for with the rows in view now, "none" included.
      if (!shouldSendWants(items, mainEmpty.current)) return
      // A send that names rows makes the main list non-empty at once. A "none" counts as sent only once it was taken
      // (and nothing was sent after it): one that failed is sent again with the next rows in view.
      const sent = ++sends.current
      const none = items.length === 0
      const css = thumbCss(tile)
      setProgress((p) =>
        progressAsk(
          p,
          items.map((i) => thumbKey(i, css))
        )
      )
      if (!none) mainEmpty.current = false
      call('vault:wantThumbnails', { folder, scale: scaleNow(), items, ...(tile === undefined ? {} : { tile }) }).then(
        (results) => {
          if (none && sends.current === sent && epoch.current === mine) mainEmpty.current = true
          if (epoch.current === mine) put(results.filter((r) => r.folder === folder))
        },
        () => {
          // The request did not get through: the round is over unless a newer request began.
          if (sends.current === sent && epoch.current === mine) setProgress(progressReset)
        }
      )
    }, THUMB_WANT_DELAY_MS)
    return () => clearTimeout(timer)
  }, [folder, enabled, tile, visible, put])

  const large = useCallback(
    (entry: ThumbItem, css?: number): Promise<string | null> =>
      call('vault:largeThumbnail', {
        folder,
        scale: scaleNow(),
        item: { path: entry.path, size: entry.size, modTime: entry.modTime },
        ...(css === undefined ? {} : { css })
      }).catch(() => null),
    [folder]
  )

  return { small, large, progress, pausedUntil }
}
