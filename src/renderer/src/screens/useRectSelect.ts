// v13.8 C: the pointer side of selecting by a rectangle in the vault screen's item area. The rules (what the rectangle
// touches, the three modes, the edge speed) are in rectSelectView.ts; this hook only follows the mouse, scrolls the area
// near its edges and moves the rectangle's element. It starts only on empty space, so dragging items, dropping files
// from Windows, the context menu and the keyboard are left as they were.
import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import type { Selection } from './selection'
import {
  applyRect,
  boxOf,
  clampPoint,
  contentHeight,
  edgeScrollSpeed,
  layoutAllows,
  endOfDrag,
  layoutSignature,
  mayStartRect,
  pickedNow,
  restoreBase,
  movedFar,
  rectMode,
  touchedIndexes,
  touchedKey,
  type Point,
  type RectLayout,
  type RectMode
} from './rectSelectView'

/** What the hook needs of the screen right now (read at the press, so it is never out of date). */
export type RectEnv = {
  /** The layout of the items in the area (null: nothing to select); `width` is the scroller's client width. */
  layout: (width: number) => RectLayout | null
  /** The paths of the items, in the order of the layout. */
  order: readonly string[]
  selection: Selection
  setSelection: (s: Selection) => void
  /** The drag has begun (more than a few px): an open hover preview is closed. */
  onBegin: () => void
}

type Drag = {
  scroller: HTMLElement
  layout: RectLayout
  order: readonly string[]
  base: Selection
  mode: RectMode
  /** Where the button went down: in the content's coordinates, and in the window's. */
  start: Point
  pressed: Point
  pointer: Point
  began: boolean
  key: string | null
  /** The order and layout the key was worked out for: when either changes, the selection is worked out again. */
  seen: { order: readonly string[]; layout: string } | null
}

/** About how long Windows waits for the second click of a double-click. */
const DOUBLE_CLICK_MS = 500

export function useRectSelect(body: RefObject<HTMLElement | null>, rectEl: RefObject<HTMLElement | null>, getEnv: () => RectEnv) {
  /** True while a rectangle is being dragged: the hover preview stays shut. */
  const active = useRef(false)
  const env = useRef(getEnv)
  env.current = getEnv
  // The handlers are made once: they are added to and taken off the window by identity, and only read refs.
  const parts = useRef<{ onMouseDown: (e: ReactMouseEvent<HTMLElement>) => void; stop: () => void } | null>(null)
  if (parts.current === null) {
    let drag: Drag | null = null
    let frame = 0

    const place = (d: Drag, box: { left: number; top: number; right: number; bottom: number }): void => {
      const el = rectEl.current
      const b = body.current
      if (!el || !b) return
      const sr = d.scroller.getBoundingClientRect()
      const br = b.getBoundingClientRect()
      el.style.left = `${box.left + sr.left - br.left}px`
      el.style.top = `${box.top - d.scroller.scrollTop + sr.top - br.top}px`
      el.style.width = `${box.right - box.left}px`
      el.style.height = `${box.bottom - box.top}px`
    }

    const update = (): void => {
      const d = drag
      if (!d) return
      if (!d.began) {
        if (!movedFar(d.pressed, d.pointer)) return
        d.began = true
        active.current = true
        body.current?.classList.add('is-rect-selecting')
        if (rectEl.current) rectEl.current.hidden = false
        env.current().onBegin()
      }
      // The items and the layout as they are NOW (the list can change under a drag: an upload lands, a resize, a sort).
      const en = env.current()
      const now = en.layout(d.scroller.clientWidth)
      if (!d.scroller.isConnected || !layoutAllows(d.layout, now) || now === null) return finish(false)
      d.layout = now
      d.order = en.order
      const sr = d.scroller.getBoundingClientRect()
      const height = Math.max(d.scroller.scrollHeight, contentHeight(d.layout))
      const to = clampPoint({ x: d.pointer.x - sr.left, y: d.pointer.y - sr.top + d.scroller.scrollTop }, d.scroller.clientWidth, height)
      const box = boxOf(d.start, to)
      place(d, box)
      const key = touchedKey(touchedIndexes(d.layout, box))
      const sig = layoutSignature(d.layout)
      if (key === d.key && d.seen !== null && d.seen.order === d.order && d.seen.layout === sig) return
      d.key = key
      d.seen = { order: d.order, layout: sig }
      en.setSelection(pickedNow(d.layout, d.order, box, d.base, d.mode))
    }

    const loop = (): void => {
      const d = drag
      if (!d || !d.began) return
      const sr = d.scroller.getBoundingClientRect()
      const speed = edgeScrollSpeed(d.pointer.y, sr.top, sr.bottom)
      if (speed !== 0) d.scroller.scrollTop += speed
      // The rectangle keeps its start in the content and follows the pointer, also while the content moves under it.
      update()
      frame = requestAnimationFrame(loop)
    }

    const onMove = (e: MouseEvent): void => {
      const d = drag
      if (!d) return
      // The button was let go where we could not see it.
      if (e.buttons === 0) return finish(false)
      d.pointer = { x: e.clientX, y: e.clientY }
      const was = d.began
      update()
      if (!was && d.began) frame = requestAnimationFrame(loop)
    }
    const onUp = (): void => finish(false)
    const onBlur = (): void => finish(false)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish(true, true)
    }

    function finish(cancel: boolean, buttonDown = false): void {
      const d = drag
      drag = null
      cancelAnimationFrame(frame)
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup', onUp, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      if (rectEl.current) rectEl.current.hidden = true
      body.current?.classList.remove('is-rect-selecting')
      active.current = false
      if (!d || !d.began) return
      // Esc: the selection is as it was when the drag began.
      if (cancel) env.current().setSelection(restoreBase(d.base, env.current().order))
      const plan = endOfDrag({ began: d.began, cancel, buttonDown })
      // Esc with the button still down: the click that ends it comes later, wherever the pointer is then.
      if (plan === 'after-release') {
        // Review pass 2: the wait ends with that release only. If the release never reaches this window (Alt+Tab, a
        // system prompt), a blur or the next press drops the wait, so no later, unrelated click is eaten.
        const drop = (): void => {
          window.removeEventListener('mouseup', onRelease, true)
          window.removeEventListener('mousedown', drop, true)
          window.removeEventListener('blur', drop)
        }
        const onRelease = (): void => {
          drop()
          swallowAfter()
        }
        window.addEventListener('mouseup', onRelease, true)
        window.addEventListener('mousedown', drop, true)
        window.addEventListener('blur', drop)
        return
      }
      armSwallow()
    }

    // The click that follows a drag (it ends over some other element, or it was cancelled with Esc and the button is let go
    // later) must not clear or change what was just selected; nor may a quick press on a row after it count as a
    // double-click and open the item (the double-click within the double-click time is not passed on).
    function swallow(ev: Event): void {
      ev.stopPropagation()
      ev.preventDefault()
    }
    function armSwallow(): void {
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, true), 0)
      window.addEventListener('dblclick', swallow, true)
      setTimeout(() => window.removeEventListener('dblclick', swallow, true), DOUBLE_CLICK_MS)
    }
    function swallowAfter(): void {
      armSwallow()
    }

    const onMouseDown = (e: ReactMouseEvent<HTMLElement>): void => {
      const area = body.current
      const target = e.target
      if (!area || !(target instanceof Element) || drag !== null) return
      const scroller = area.querySelector<HTMLElement>('.vlist')
      if (!scroller || !scroller.contains(target)) return
      const sr = scroller.getBoundingClientRect()
      const en = env.current()
      const layout = en.layout(scroller.clientWidth)
      const ok = mayStartRect({
        button: e.button,
        hasItems: layout !== null && layout.count > 0,
        // A tile, or (list) the icon and the name of a row: the item's own handle. The rest of a row starts a rectangle.
        onItem: target.closest('.browser-name, .grid-tile') !== null,
        onControl: target.closest('button, a, input, select, textarea, [role="button"]') !== null,
        onScrollbar: e.clientX >= sr.left + scroller.clientWidth || e.clientY >= sr.top + scroller.clientHeight
      })
      if (!ok || layout === null) return
      // No text selection and no native drag from empty space; the list still takes the keyboard.
      e.preventDefault()
      area.focus({ preventScroll: true })
      drag = {
        scroller,
        layout,
        order: en.order,
        base: en.selection,
        mode: rectMode({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }),
        start: { x: e.clientX - sr.left, y: e.clientY - sr.top + scroller.scrollTop },
        pressed: { x: e.clientX, y: e.clientY },
        pointer: { x: e.clientX, y: e.clientY },
        began: false,
        key: null,
        seen: null
      }
      window.addEventListener('mousemove', onMove, true)
      window.addEventListener('mouseup', onUp, true)
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('blur', onBlur)
    }

    parts.current = { onMouseDown, stop: () => finish(false) }
  }

  // Never left running: the screen goes away mid-drag.
  useEffect(() => () => parts.current?.stop(), [])

  return { onMouseDown: parts.current.onMouseDown, active }
}
