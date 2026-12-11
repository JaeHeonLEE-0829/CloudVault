// The vault screen's folder history: back, forward and up, as pure functions.

/**
 * 'favorites' (v13 A6): the favourites, at their top (`folderId` null) or in one of their folders; `from` is the vault
 * folder that was on display before (the folder view behind it, as for a search).
 */
export type Place =
  | { kind: 'folder'; path: string }
  /** v13.10 A: `whole` — the search goes over the whole vault, not only inside `from` (the chip was taken off). */
  | { kind: 'search'; query: string; from: string; whole?: boolean }
  | { kind: 'favorites'; folderId: string | null; from: string }
export type History = { readonly back: readonly Place[]; readonly here: Place; readonly forward: readonly Place[] }

/** How many places are kept behind the current one. */
export const HISTORY_MAX = 100

export function startHistory(path: string): History {
  return { back: [], here: { kind: 'folder', path }, forward: [] }
}

/** The folder a place shows (a search shows results over the folder it started from). */
export function placePath(p: Place): string {
  return p.kind === 'folder' ? p.path : p.from
}

function samePlace(a: Place, b: Place): boolean {
  if (a.kind === 'folder') return b.kind === 'folder' && a.path === b.path
  if (a.kind === 'favorites') return b.kind === 'favorites' && a.folderId === b.folderId
  return b.kind === 'search' && a.query === b.query && a.from === b.from && (a.whole === true) === (b.whole === true)
}

/** Goes to a new place: the current one moves behind, what was ahead is forgotten. The same place changes nothing. */
export function visit(h: History, to: Place): History {
  if (samePlace(h.here, to)) return h
  const back = [...h.back, h.here]
  return { back: back.length > HISTORY_MAX ? back.slice(back.length - HISTORY_MAX) : back, here: to, forward: [] }
}

/** Swaps the current place without touching what is ahead; a last back entry equal to the new place is dropped (it would be a dead step). */
export function replaceHere(h: History, to: Place): History {
  const last = h.back[h.back.length - 1]
  const back = last !== undefined && samePlace(last, to) ? h.back.slice(0, -1) : h.back
  return { back, here: to, forward: h.forward }
}

export function goBack(h: History): History | null {
  if (h.back.length === 0) return null
  return { back: h.back.slice(0, -1), here: h.back[h.back.length - 1], forward: [h.here, ...h.forward] }
}

export function goForward(h: History): History | null {
  if (h.forward.length === 0) return null
  return { back: [...h.back, h.here], here: h.forward[0], forward: h.forward.slice(1) }
}

/**
 * The folder one level up: '' at depth 1, null at the top; a search goes back to the folder it started from. The
 * favourites have folders of their own: null here (see favoritesUp).
 */
export function upTarget(here: Place): string | null {
  if (here.kind === 'search') return here.from
  if (here.kind === 'favorites') return null
  if (here.path === '') return null
  const cut = here.path.lastIndexOf('/')
  return cut < 0 ? '' : here.path.slice(0, cut)
}

/** Takes the folder `gone` and everything under it out of back and forward. */
export function dropGone(h: History, gone: string): History {
  const keep = (p: Place): boolean => !(p.kind === 'folder' && (p.path === gone || p.path.startsWith(`${gone}/`)))
  return { back: h.back.filter(keep), here: h.here, forward: h.forward.filter(keep) }
}

/** Shows the favourites (their top, or one of their folders) over the folder on display. */
export function visitFavorites(h: History, folderId: string | null): History {
  return visit(h, { kind: 'favorites', folderId, from: placePath(h.here) })
}

/**
 * The vault folder `gone` no longer exists while it is the one behind the place on display: it leaves the history and
 * the nearest folder above it takes its place (the favourites stay on display, over that folder).
 */
export function leaveGone(h: History, gone: string): History {
  if (placePath(h.here) !== gone) return h
  const up = upTarget({ kind: 'folder', path: gone })
  if (up === null) return h
  return replaceHere(dropGone(h, gone), h.here.kind === 'favorites' ? { ...h.here, from: up } : { kind: 'folder', path: up })
}

export type NavMove = 'back' | 'forward' | 'up'

export function navKey(e: { key: string; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }): NavMove | null {
  if (e.ctrlKey || e.shiftKey || e.metaKey) return null
  if (e.altKey) {
    if (e.key === 'ArrowLeft') return 'back'
    if (e.key === 'ArrowRight') return 'forward'
    if (e.key === 'ArrowUp') return 'up'
    return null
  }
  return e.key === 'Backspace' ? 'back' : null
}

/** The mouse's side buttons: 3 is back, 4 is forward. */
export function navMouse(button: number): NavMove | null {
  if (button === 3) return 'back'
  if (button === 4) return 'forward'
  return null
}

export function navAllowed(p: { active: boolean; dialogOpen: boolean; textTarget: boolean; byKey: boolean }): boolean {
  if (!p.active || p.dialogOpen) return false
  // Keys belong to a text box (Backspace and Alt+arrows edit text there); the mouse buttons do not.
  return !(p.byKey && p.textTarget)
}

export function isGoneError(message: string): boolean {
  return /directory not found/i.test(message)
}

export const NAV_TITLES: Record<NavMove, string> = { back: '뒤로', forward: '앞으로', up: '위 폴더로' }
