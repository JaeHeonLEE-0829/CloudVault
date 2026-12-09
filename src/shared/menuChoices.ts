// What a native menu asked for by a window may hold ('vault:menu'). Pure; checked in main before anything is built.
import type { MenuChoice } from './types'

export const MENU_MAX_ITEMS = 24
/** A submenu lists the favourite folders, of which there may be FAV_MAX_FOLDERS. */
export const MENU_MAX_SUB = 600
export const MENU_MAX_LABEL = 120
const MENU_MAX_ID = 40

function lineOk(i: unknown, sub: boolean): boolean {
  const c = i as MenuChoice | null | undefined
  if (!c || typeof c !== 'object') return false
  if (typeof c.id !== 'string' || c.id.length > MENU_MAX_ID) return false
  if (typeof c.label !== 'string' || c.label.length > MENU_MAX_LABEL || typeof c.enabled !== 'boolean') return false
  if (c.submenu === undefined) return true
  // One level only.
  if (sub || !Array.isArray(c.submenu) || c.submenu.length < 1 || c.submenu.length > MENU_MAX_SUB) return false
  return c.submenu.every((s) => lineOk(s, true))
}

/** Whether `items` is a menu main may show: 1 to MENU_MAX_ITEMS lines, not separators alone, submenus one level deep. */
export function menuChoicesOk(items: unknown): items is MenuChoice[] {
  return (
    Array.isArray(items) &&
    items.length >= 1 &&
    items.length <= MENU_MAX_ITEMS &&
    items.every((i) => lineOk(i, false)) &&
    // Not lines alone: a menu nothing can be chosen from is not shown.
    items.some((i) => i.separator !== true)
  )
}

/** A label cut to what a menu line takes (the end is what tells two long ways apart, so the start is cut). */
export function menuLabel(text: string): string {
  const chars = [...text]
  return chars.length <= 80 ? text : `…${chars.slice(chars.length - 79).join('')}`
}
