// What the vault screen asks the main process beside the listing (v13): the favourites, where items were downloaded
// to, the pictures on folder tiles, and what the index knows of registered favourites. Thin hooks; the rules are in
// the *View modules.
import { useEffect, useRef, useState } from 'react'
import { EMPTY_FAVORITES, type Favorites } from '../../../shared/favorites'
import type { DirEntry, DownloadMarks, FavoriteInfo } from '../../../shared/types'
import { call, subscribe } from '../api'
import { useLive } from '../useLive'
import { THUMB_WANT_DELAY_MS, dropPreviews, previewWants, type FolderPreviews } from './browserView'

// Module level: useLive needs a stable loader.
const getFavorites = (): Promise<Favorites> => call('favorites:get')
const getRecent = (): Promise<string[]> => call('recent:list')
const NO_RECENT: readonly string[] = []

/** v13.10 C: the recent searches, as main keeps them (empty until the first answer); main applies every change. */
export function useRecentSearches(): readonly string[] {
  return useLive('recent:changed', getRecent).state ?? NO_RECENT
}

/** The favourites of this PC, kept current by the main process (empty until the first answer). */
export function useFavorites(): { favorites: Favorites; error: string | null } {
  const live = useLive('favorites:changed', getFavorites)
  return { favorites: live.state ?? EMPTY_FAVORITES, error: live.error }
}

const NO_MARKS: DownloadMarks = { under: null, own: {} }

/**
 * Where the items on display were downloaded to: of one vault folder (`dir`), or of single items (`paths`: search
 * results, favourites). Asked again when a download is recorded. `key` says when the question changes.
 */
export function useDownloadMarks(query: { dir: string } | { paths: string[] } | null, key: string): DownloadMarks {
  const [marks, setMarks] = useState<DownloadMarks>(NO_MARKS)
  const [stamp, setStamp] = useState(0)
  useEffect(() => subscribe('downloads:changed', (e) => setStamp(e.at)), [])
  const asked = useRef(query)
  asked.current = query
  useEffect(() => {
    const q = asked.current
    if (q === null) {
      setMarks(NO_MARKS)
      return
    }
    let live = true
    call('downloads:for', q).then(
      (m) => {
        if (live) setMarks(m)
      },
      () => {
        if (live) setMarks(NO_MARKS)
      }
    )
    return () => {
      live = false
    }
  }, [key, stamp])
  return marks
}

/** The PC folder a vault item was downloaded to, or null. */
export function receivedFolder(marks: DownloadMarks, path: string): string | null {
  return marks.own[path] ?? marks.under
}

const NO_PREVIEWS: FolderPreviews = new Map()

/**
 * The first pictures of the folders in view (large-icon view, v13 A5): asked after a pause in scrolling, kept until
 * the app changes the folder, the list is read again (`resetKey`) or the index is built anew.
 */
export function useFolderPreviews(o: { visible: readonly DirEntry[]; enabled: boolean; resetKey: string }): FolderPreviews {
  const { visible, enabled, resetKey } = o
  const [known, setKnown] = useState<FolderPreviews>(NO_PREVIEWS)
  const knownNow = useRef(known)
  knownNow.current = known
  const epoch = useRef(0)
  // Counts the folders forgotten after a change: those in view are asked again without a scroll.
  const [dropped, setDropped] = useState(0)
  useEffect(() => {
    epoch.current++
    setKnown((k) => (k.size === 0 ? k : NO_PREVIEWS))
  }, [enabled, resetKey])
  useEffect(() => {
    if (!enabled) return
    return subscribe('vault:changed', (c) => {
      setKnown((k) => dropPreviews(k, c.folders))
      setDropped((n) => n + 1)
    })
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    const mine = epoch.current
    const timer = setTimeout(() => {
      const paths = previewWants(visible, knownNow.current)
      if (paths.length === 0) return
      call('vault:folderPreviews', { paths }).then(
        (found) => {
          if (epoch.current !== mine) return
          setKnown((k) => {
            const next = new Map(k)
            // A folder without an answer has no pictures (or there is no index): it is not asked again until a reset.
            for (const p of paths) next.set(p, [])
            for (const f of found) next.set(f.path, f.items)
            return next
          })
        },
        () => undefined
      )
    }, THUMB_WANT_DELAY_MS)
    return () => clearTimeout(timer)
  }, [visible, enabled, resetKey, dropped])
  return known
}

/** What the index knows of registered favourites (`paths`), asked again whenever `stamp` changes; null until answered. */
export function useFavoriteInfo(paths: readonly string[] | null, stamp: string): FavoriteInfo | null {
  const [info, setInfo] = useState<FavoriteInfo | null>(null)
  const key = paths === null ? null : paths.join('\n')
  const asked = useRef(paths)
  asked.current = paths
  useEffect(() => {
    const list = asked.current
    if (list === null) {
      setInfo(null)
      return
    }
    if (list.length === 0) {
      setInfo({ known: true, items: {} })
      return
    }
    let live = true
    call('favorites:info', { paths: [...list] }).then(
      (r) => {
        if (live) setInfo(r)
      },
      () => {
        if (live) setInfo({ known: false, items: {} })
      }
    )
    return () => {
      live = false
    }
  }, [key, stamp])
  return info
}
