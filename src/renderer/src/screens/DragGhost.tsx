// The drag ghost (v12.4): what follows the mouse while rows or tiles of the vault list are dragged. It is an element of
// the page (fixed, no mouse events), not the browser's own drag picture, so it can say where a drop would go and shows
// in a capture of the window. What it shows is decided in dragView.ts; this file only draws and places it.
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '../ui'
import { EntryIcon } from './EntryArt'
import { GHOST_FLY_MS, flightEnd, ghostPlace, leftWindow, type GhostView } from './dragView'

export type GhostShown = { view: GhostView; thumb: string | null }

export type DragGhostHandle = {
  /** The drag starts with the mouse here (the ghost itself is drawn a moment later). */
  at: (x: number, y: number) => void
  /** Dropped on the folder that fills `box`: the ghost shrinks into it. Without motion when the user asked for none. */
  flyTo: (box: { left: number; top: number; width: number; height: number }) => void
}

/** How long after the drag left the window the ghost hides, unless the drag is back by then. */
const AWAY_MS = 80

const place = (el: HTMLElement, p: { x: number; y: number }, scale = 1): void => {
  el.style.transform = `translate3d(${Math.round(p.x)}px, ${Math.round(p.y)}px, 0)${scale === 1 ? '' : ` scale(${scale})`}`
}

/**
 * `drag`: what is dragged now (null: nothing). `hint`: the line under it while it is over a folder it may go into.
 * `mark`: the no-drop sign while it is not.
 */
export const DragGhost = forwardRef<DragGhostHandle, { drag: GhostShown | null; hint: string | null; mark: string | null }>(function DragGhost(
  { drag, hint, mark },
  ref
) {
  const el = useRef<HTMLDivElement>(null)
  /** Where the ghost's corner is (set from the mouse before the element exists, too). */
  const point = useRef({ x: 0, y: 0 })
  const last = useRef<GhostShown | null>(null)
  if (drag !== null) last.current = drag
  /** After a drop: what flies, and where to. */
  const [flying, setFlying] = useState<{ shown: GhostShown; to: { x: number; y: number } } | null>(null)

  useImperativeHandle(
    ref,
    () => ({
      at: (x, y) => {
        point.current = ghostPlace(x, y)
        if (el.current) place(el.current, point.current)
      },
      flyTo: (box) => {
        if (last.current === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
        setFlying({ shown: last.current, to: flightEnd(box) })
      }
    }),
    []
  )

  // While something is dragged the ghost follows the drag (a drag sends no mouse moves), and hides outside the window.
  useEffect(() => {
    if (drag === null) return
    let away: ReturnType<typeof setTimeout> | undefined
    const over = (e: DragEvent): void => {
      clearTimeout(away)
      away = undefined
      point.current = ghostPlace(e.clientX, e.clientY)
      const g = el.current
      if (!g) return
      g.classList.remove('is-away')
      place(g, point.current)
    }
    const leave = (e: DragEvent): void => {
      if (!leftWindow({ related: e.relatedTarget !== null, x: e.clientX, y: e.clientY }, { width: window.innerWidth, height: window.innerHeight })) return
      // Between two elements the next `dragover` comes at once and keeps the ghost; outside the window none comes.
      clearTimeout(away)
      away = setTimeout(() => el.current?.classList.add('is-away'), AWAY_MS)
    }
    window.addEventListener('dragover', over, true)
    window.addEventListener('dragleave', leave, true)
    return () => {
      clearTimeout(away)
      window.removeEventListener('dragover', over, true)
      window.removeEventListener('dragleave', leave, true)
    }
  }, [drag])

  // A new drag: the ghost is where the mouse is, whole, and nothing of an earlier flight is left on it.
  useLayoutEffect(() => {
    const g = el.current
    if (drag === null || !g) return
    setFlying(null)
    g.style.transition = 'none'
    g.style.opacity = ''
    g.classList.remove('is-away')
    place(g, point.current)
  }, [drag])

  // Dropped: it shrinks towards the folder and is gone.
  useLayoutEffect(() => {
    const g = el.current
    if (flying === null || drag !== null || !g) return
    place(g, point.current)
    // The start is laid out before the move is asked for, so that the move is drawn.
    void g.offsetWidth
    g.style.transition = `transform ${GHOST_FLY_MS}ms ease-in, opacity ${GHOST_FLY_MS}ms ease-in`
    place(g, flying.to, 0.2)
    g.style.opacity = '0'
    const t = setTimeout(() => setFlying(null), GHOST_FLY_MS + 30)
    return () => clearTimeout(t)
  }, [flying, drag])

  const shown = drag ?? flying?.shown ?? null
  if (shown === null) return null
  const { view, thumb } = shown
  const live = drag !== null
  return (
    <div ref={el} className={cx('drag-ghost', view.stacked && 'is-stack', live && mark !== null && 'is-no', live && hint !== null && 'is-ok')} aria-hidden="true">
      <div className="dg-card">
        <span className="dg-icon">{thumb !== null ? <img src={thumb} alt="" draggable={false} /> : <EntryIcon entry={view} />}</span>
        <span className="dg-name">{view.name}</span>
        {live && mark !== null && <span className="dg-no">{mark}</span>}
        {view.badge !== null && <span className="dg-badge">{view.badge}</span>}
      </div>
      {live && hint !== null && <div className="dg-hint">{hint}</div>}
    </div>
  )
})
