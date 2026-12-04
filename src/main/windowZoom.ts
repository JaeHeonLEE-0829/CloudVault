// Windows that grow with the zoom setting: at 125 % the same screens need 125 % of the room, so a window's least size
// is its base minimum times the zoom, and a window already smaller than that is grown (never shrunk) to fit.
import type { Bounds } from './transferWindow'

/** The main window's size when nothing else decides, and the least it may be at 100 % zoom. */
export const MAIN_WINDOW = { width: 1120, height: 760, minWidth: 960, minHeight: 700 } as const

type Min = { minWidth: number; minHeight: number }

/** The least size at `zoom` percent: base x zoom, rounded up, but never more than the work area. */
export function zoomedMin(base: Min, zoom: number, work: Bounds): Min {
  return {
    minWidth: Math.min(Math.ceil((base.minWidth * zoom) / 100), work.width),
    minHeight: Math.min(Math.ceil((base.minHeight * zoom) / 100), work.height)
  }
}

/**
 * `b` grown to `min` where it is smaller (never shrunk, and not past the work area), moved only as far as needed to
 * lie within the work area. null when it was big enough: such a window is left as it is.
 */
export function grownBounds(b: Bounds, min: Min, work: Bounds): Bounds | null {
  const width = b.width < min.minWidth ? Math.min(min.minWidth, work.width) : b.width
  const height = b.height < min.minHeight ? Math.min(min.minHeight, work.height) : b.height
  if (width === b.width && height === b.height) return null
  const x = Math.max(work.x, Math.min(b.x, work.x + work.width - width))
  const y = Math.max(work.y, Math.min(b.y, work.y + work.height - height))
  return { x, y, width, height }
}
