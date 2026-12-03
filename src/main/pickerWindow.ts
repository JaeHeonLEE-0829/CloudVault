// Where an '올릴 곳 고르기' window (spec 5) opens: by the transfer window's rule (where the user left one, as long as
// that place is still on a display), and a little lower and further right for every one that is already open. Only
// the places the user gives one are kept.
import { placeSavedWindow, type Bounds } from './transferWindow'

export const PICKER_WINDOW = { width: 520, height: 600, minWidth: 400, minHeight: 420 } as const

/** How far each picker window that is already open moves the next one, down and to the right. */
export const PICKER_OFFSET_PX = 24

/** Whether `b` lies wholly within display `d`. */
const within = (b: Bounds, d: Bounds): boolean =>
  b.x >= d.x && b.y >= d.y && b.x + b.width <= d.x + d.width && b.y + b.height <= d.y + d.height

/**
 * placeTransferWindow's rule with the picker's size; then, with `openCount` picker windows already open, moved
 * openCount × 24 px down and to the right of the saved place, or of the middle of `displays[0]` when no place is kept
 * (the caller puts the primary display first: a window without a place opens in its middle). Not moved when the moved
 * window would not lie wholly within one display.
 */
export function placePickerWindow(
  saved: Bounds | undefined,
  displays: Bounds[],
  openCount: number
): { width: number; height: number; x?: number; y?: number } {
  const place = placeSavedWindow(saved, displays, PICKER_WINDOW)
  const step = Number.isInteger(openCount) && openCount > 0 ? openCount * PICKER_OFFSET_PX : 0
  if (step === 0) return place
  const { width, height } = place
  const first: Bounds | undefined = displays[0]
  const from =
    place.x !== undefined && place.y !== undefined
      ? { x: place.x, y: place.y }
      : first
        ? { x: first.x + Math.floor((first.width - width) / 2), y: first.y + Math.floor((first.height - height) / 2) }
        : undefined
  if (!from) return place
  const moved = { x: from.x + step, y: from.y + step, width, height }
  return displays.some((d) => within(moved, d)) ? moved : place
}

/**
 * Whether a picker window's place `now` is one to keep: only when it differs from `last`, the place the window opened
 * at and then the last place kept from it. Windows moves and resizes a window while it shows it; kept, the place of a
 * picker opened offset beside another would become the kept place, and each further one would creep on by the offset.
 */
export function pickerPlaceChanged(last: Bounds, now: Bounds): boolean {
  return now.x !== last.x || now.y !== last.y || now.width !== last.width || now.height !== last.height
}
