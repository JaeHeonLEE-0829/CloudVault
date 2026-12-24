// The vault screen's folder history: back, forward and up, as pure functions.

/**
 * 'favorites' (v13 A6): the favourites, at their top (`folderId` null) or in one of their folders; `from` is the vault
 * folder that was on display before (the folder view behind it, as for a search).
 */
export type Place = (
  | { kind: 'folder'; path: string }
  /** v13.10 A: `whole` — the search goes over the whole vault, not only inside `from` (the chip was taken off). */
  | { kind: 'search'; query: string; from: string; whole?: boolean }
  | { kind: 'favorites'; folderId: string | null; from: string }
) & {
  /** v13.11: how the place was left (see PlaceKeep); set on the places behind and ahead, never on a place reached fresh. */
  keep?: PlaceKeep
}

/**
 * v13.11: what a place remembers of how it was left: the list's scroll offset (null: none, as for the folder Up goes
 * to) and the item last opened from it (or the one item picked when it was left otherwise), to be selected again.
 */
export type PlaceKeep = { scrollTop: number | null; item: string | null }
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

/**
 * Takes every place that shows a hidden folder (`hidden` tells) out of the history, so that no name of it can come
 * back on display: on display itself, the vault's top takes its place. The favourites stay, over the vault's top.
 */
export function dropHidden(h: History, hidden: (path: string) => boolean): History {
  if (![...h.back, h.here, ...h.forward].some((p) => hidden(placePath(p)))) return h
  const clean = (places: readonly Place[]): Place[] =>
    places
      .filter((p) => p.kind === 'favorites' || !hidden(placePath(p)))
      .map((p) => (p.kind === 'favorites' && hidden(p.from) ? { ...p, from: '' } : p))
      // Two equal places left side by side would be a dead step.
      .filter((p, i, all) => i === 0 || !samePlace(all[i - 1], p))
  const here = clean([h.here])[0] ?? { kind: 'folder', path: '' }
  const back = clean(h.back)
  const forward = clean(h.forward)
  if (back.length > 0 && samePlace(back[back.length - 1], here)) back.pop()
  if (forward.length > 0 && samePlace(forward[0], here)) forward.shift()
  return { back, here, forward }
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

/** v13.11: 'home' — the vault's top folder (the button right of [↑], Alt+Home). */
export type NavMove = 'back' | 'forward' | 'up' | 'home'

export function navKey(e: { key: string; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }): NavMove | null {
  if (e.ctrlKey || e.shiftKey || e.metaKey) return null
  if (e.altKey) {
    if (e.key === 'ArrowLeft') return 'back'
    if (e.key === 'ArrowRight') return 'forward'
    if (e.key === 'ArrowUp') return 'up'
    if (e.key === 'Home') return 'home'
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

export const NAV_TITLES: Record<NavMove, string> = { back: '뒤로', forward: '앞으로', up: '위 폴더로', home: '보관함 처음으로' }
/** v13.11: the home button's tooltip (the others show their name). */
export const HOME_TITLE = '보관함 처음으로 (Alt+Home)'

/** v13.11: the home button can be used anywhere but in the folder view of the vault's top. */
export function canHome(here: Place): boolean {
  return !(here.kind === 'folder' && here.path === '')
}

/** v13.11: [⌂]: the vault's top folder as an ordinary step (Back returns); at the top nothing changes. */
export function goHome(h: History): History {
  return canHome(h.here) ? visit(h, { kind: 'folder', path: '' }) : h
}

/**
 * v13.11: the place that was on display before a step (`before.here`) keeps `keep` wherever the step put it (behind,
 * or ahead after [뒤로]). A step that changed nothing, or no keep, gives `after` as it is.
 */
export function keepLeft(before: History, after: History, keep: PlaceKeep | null): History {
  if (keep === null || after === before || after.here === before.here) return after
  const stamp = (p: Place): Place => (p === before.here ? { ...p, keep } : p)
  return { back: after.back.map(stamp), here: after.here, forward: after.forward.map(stamp) }
}

/** v13.11: one key per place (its kind and what it shows), to tell whether the place on display is still the one meant. */
export function placeKey(p: Place): string {
  if (p.kind === 'folder') return `folder\n${p.path}`
  if (p.kind === 'favorites') return `favorites\n${p.folderId ?? ''}`
  return `search\n${p.query}\n${p.from}\n${p.whole === true ? 'all' : ''}`
}

/**
 * v13.11: what is selected once a place is shown: `picks` (vault paths) selected, the first scrolled into view (from
 * `scroll`, the remembered offset; null: centred when out of view), the list given the keyboard focus when `focus` is
 * 'take' (see mayTakeFocus; 'keep': the search was ended by emptying its box, the focus stays there, review M1). `say`:
 * what to say when picks are not found ('one': 그 항목을 찾지 못했습니다, 'some': 일부 항목을 찾지 못했습니다, 'none':
 * 올린 항목을 찾지 못했습니다, said even without picks). `armed`: the list on
 * display is already the place's own (until then it is the place before's). `reload`: read the folder again first (it
 * may hold what was just put there).
 */
export type Arrival = {
  key: string
  picks: string[]
  scroll: number | null
  say: 'one' | 'some' | 'none' | null
  focus: 'take' | 'keep'
  armed: boolean
  reload?: boolean
}

/** Back / Forward landed on a place that was left before: its remembered scroll and item. Null: nothing to restore. */
export function keptArrival(here: Place, armed: boolean, focus: Arrival['focus'] = 'take'): Arrival | null {
  const k = here.keep
  if (k === undefined) return null
  return { key: placeKey(here), picks: k.item === null ? [] : [k.item], scroll: k.scrollTop, say: null, focus, armed }
}

/**
 * Review M1: whether an arrival may give the list the keyboard focus now. Never for 'keep' (the search ended by emptying
 * its box), never while a dialog or a menu is open, never while another text box has it. From the search box only for an
 * ending the user chose (Esc, a step of their own: 'take').
 */
export function mayTakeFocus(focus: Arrival['focus'], at: { focused: 'search' | 'text' | 'other'; dialogOpen: boolean; menuOpen: boolean }): boolean {
  if (focus !== 'take' || at.dialogOpen || at.menuOpen) return false
  return at.focused !== 'text'
}

/**
 * One look at the arrival after a render: `apply` once the place's own list is there. Dropped when the screen is at
 * another place by now, or the list could not be read. `status`: of the place's list (a folder's listing, a search's
 * answer; the favourites are always 'loaded').
 */
export function arrivalStep(a: Arrival | null, at: { key: string; status: 'loading' | 'loaded' | 'error' }): { arrival: Arrival | null; apply: boolean } {
  if (a === null) return { arrival: null, apply: false }
  if (at.key !== a.key || at.status === 'error') return { arrival: null, apply: false }
  if (at.status === 'loading') return { arrival: a.armed ? a : { ...a, armed: true }, apply: false }
  return a.armed ? { arrival: null, apply: true } : { arrival: a, apply: false }
}

/**
 * v13.11: which of `wanted` the list holds (in the order wanted), and how many it does not. By the exact path only
 * (review N1): what main recorded is the name as written there.
 */
export function matchPicks(wanted: readonly string[], paths: readonly string[]): { found: string[]; missing: number } {
  const exact = new Set(paths)
  const found: string[] = []
  let missing = 0
  for (const w of wanted) {
    const hit = exact.has(w) ? w : undefined
    if (hit === undefined) missing++
    else if (!found.includes(hit)) found.push(hit)
  }
  return { found, missing }
}

/**
 * v13.11: the scroll offset to show a place at. `saved`: the remembered offset (null: none). `item`: where the item to
 * show stands (null: none, or not found). The saved offset, clamped, when it shows the item (or there is none); else the
 * nearest offset that shows it, from the saved one (the list changed meanwhile); with nothing saved, the item centred.
 */
export function restoreScroll(p: {
  saved: number | null
  item: { top: number; height: number } | null
  viewHeight: number
  contentHeight: number
}): number {
  const max = Math.max(0, p.contentHeight - p.viewHeight)
  const clamp = (v: number): number => Math.round(Math.min(max, Math.max(0, v)))
  const base = clamp(p.saved ?? 0)
  const it = p.item
  if (it === null) return base
  if (it.top >= base && it.top + it.height <= base + p.viewHeight) return base
  if (p.saved === null) return clamp(it.top - (p.viewHeight - it.height) / 2)
  return clamp(it.top < base ? it.top : it.top + it.height - p.viewHeight)
}

/**
 * v13.11: [↑] — the folder above, with the folder just left to be selected (a search's Up goes to its folder with
 * nothing chosen). Null: there is no folder above.
 */
export function upStep(h: History): { history: History; pick: string | null } | null {
  const up = upTarget(h.here)
  if (up === null) return null
  return { history: visit(h, { kind: 'folder', path: up }), pick: h.here.kind === 'folder' ? h.here.path : null }
}
