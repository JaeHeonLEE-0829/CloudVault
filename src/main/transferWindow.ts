// Where the transfer window (spec 5.3) opens: where the user left it, as long as that place is still on a display.

export type Bounds = { x: number; y: number; width: number; height: number }

export const TRANSFER_WINDOW = { width: 520, height: 640, minWidth: 400, minHeight: 320 } as const

/** The top strip of the window, where its title bar is: it has to be on a display for the window to be moved. */
const GRIP_PX = 40

/** How much of the top strip's width one display must show for the saved place to be kept (a sliver can not be grabbed). */
export const MIN_VISIBLE_PX = 100

const finite = (b: Bounds): boolean => [b.x, b.y, b.width, b.height].every((v) => typeof v === 'number' && Number.isFinite(v))

/** Whether display `d` shows at least MIN_VISIBLE_PX of the strip's width, and any of its height. */
function showsEnough(strip: Bounds, d: Bounds): boolean {
  const wide = Math.min(strip.x + strip.width, d.x + d.width) - Math.max(strip.x, d.x)
  return wide >= MIN_VISIBLE_PX && strip.y < d.y + d.height && d.y < strip.y + strip.height
}

/**
 * The saved place when one display shows the top strip of the window (its first 40 px) at least 100 px wide; else
 * the saved size (the default when nothing usable was saved) without a position. Never smaller than the minimum.
 */
export function placeTransferWindow(
  saved: Bounds | undefined,
  displays: Bounds[]
): { width: number; height: number; x?: number; y?: number } {
  // settings.json can be edited by hand: anything that is not a place counts as nothing saved.
  if (!saved || !finite(saved)) return { width: TRANSFER_WINDOW.width, height: TRANSFER_WINDOW.height }
  const width = Math.max(saved.width, TRANSFER_WINDOW.minWidth)
  const height = Math.max(saved.height, TRANSFER_WINDOW.minHeight)
  const strip = { x: saved.x, y: saved.y, width, height: GRIP_PX }
  return displays.some((d) => showsEnough(strip, d)) ? { x: saved.x, y: saved.y, width, height } : { width, height }
}
