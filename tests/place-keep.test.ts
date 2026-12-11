// v13.11: Back / Forward / Up keep the place; the home button; 보관함 위치로 이동; the transfer notes' timer.
import { describe, expect, it } from 'vitest'
import {
  HOME_TITLE,
  arrivalStep,
  canHome,
  goBack,
  goForward,
  goHome,
  keepLeft,
  keptArrival,
  matchPicks,
  mayTakeFocus,
  navKey,
  placeKey,
  restoreScroll,
  startHistory,
  upStep,
  visit,
  type Arrival,
  type History,
  type Place
} from '../src/renderer/src/screens/folderHistory'
import { ITEM_GONE, NONE_LANDED, SOME_GONE, leaveSearch, locateTarget, typeInSearch } from '../src/renderer/src/screens/searchView'
import { LOCATE, menuFor, type MenuContext } from '../src/renderer/src/screens/browserMenu'
import { unfoldFor, type Group } from '../src/renderer/src/screens/groupView'
import { NOTE_CLOSE, dueIn, noteClock, noteClosable, pauseClock, resumeClock } from '../src/renderer/src/screens/noteView'
import { DEFAULT_UI_PREFS, mergeUiPrefs } from '../src/shared/uiPrefs'

const folder = (path: string): Place => ({ kind: 'folder', path })
const key = (k: string, o: Partial<{ altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  metaKey: false,
  ...o
})

describe('keepLeft: the place left keeps how it was left', () => {
  it('stamps the place left when it goes behind (a visit) or ahead (Back)', () => {
    const h0 = visit(startHistory(''), folder('A'))
    const h1 = keepLeft(h0, visit(h0, folder('A/F')), { scrollTop: 840, item: 'A/F' })
    expect(h1.back[h1.back.length - 1]).toEqual({ kind: 'folder', path: 'A', keep: { scrollTop: 840, item: 'A/F' } })
    expect(h1.here).toEqual(folder('A/F'))
    const h2 = keepLeft(h1, goBack(h1)!, { scrollTop: 30, item: 'A/F/x.jpg' })
    expect(h2.here).toEqual({ kind: 'folder', path: 'A', keep: { scrollTop: 840, item: 'A/F' } })
    expect(h2.forward[0]).toEqual({ kind: 'folder', path: 'A/F', keep: { scrollTop: 30, item: 'A/F/x.jpg' } })
    // Forward lands on the stamped place again.
    expect(goForward(h2)!.here.keep).toEqual({ scrollTop: 30, item: 'A/F/x.jpg' })
  })

  it('changes nothing for a step that did not move, or without a keep', () => {
    const h = startHistory('A')
    expect(keepLeft(h, h, { scrollTop: 1, item: null })).toBe(h)
    const next = visit(h, folder('B'))
    expect(keepLeft(h, next, null)).toBe(next)
  })

  it('a fresh place has no keep: a click into a folder starts at the top with nothing picked', () => {
    const h = keepLeft(startHistory('A'), visit(startHistory('A'), folder('A/F')), { scrollTop: 100, item: 'A/F' })
    expect(h.here.keep).toBeUndefined()
    expect(keptArrival(h.here, false)).toBeNull()
  })
})

describe('what Back / Forward / Up select', () => {
  it('Back: the remembered item and offset', () => {
    const p: Place = { kind: 'folder', path: 'A', keep: { scrollTop: 840, item: 'A/F' } }
    expect(keptArrival(p, false)).toEqual({ key: placeKey(p), picks: ['A/F'], scroll: 840, say: null, focus: 'take', armed: false })
    expect(keptArrival({ ...p, keep: { scrollTop: 12, item: null } }, true, 'keep')).toEqual({ key: placeKey(p), picks: [], scroll: 12, say: null, focus: 'keep', armed: true })
  })

  it('Up: the folder above with the folder just left to be selected (no offset: centred)', () => {
    const h = startHistory('A/B/F')
    expect(upStep(h)).toEqual({ history: visit(h, folder('A/B')), pick: 'A/B/F' })
    expect(upStep(startHistory('A'))!.pick).toBe('A')
    expect(upStep(startHistory(''))).toBeNull()
    // A search goes up to its folder, with nothing chosen.
    expect(upStep({ back: [], here: { kind: 'search', query: 'q', from: 'X' }, forward: [] })!.pick).toBeNull()
  })

  it('Esc out of a search brings the folder back as it was left', () => {
    let h: History = startHistory('A')
    h = keepLeft(h, typeInSearch(h, 'cat'), { scrollTop: 400, item: 'A/cat.jpg' })
    const out = leaveSearch(h)
    expect(out.here).toEqual({ kind: 'folder', path: 'A', keep: { scrollTop: 400, item: 'A/cat.jpg' } })
    expect(out.back).toEqual([])
  })

  it('placeKey tells places apart', () => {
    const keys = [
      placeKey(folder('A')),
      placeKey(folder('B')),
      placeKey({ kind: 'search', query: 'q', from: 'A' }),
      placeKey({ kind: 'search', query: 'q', from: 'A', whole: true }),
      placeKey({ kind: 'favorites', folderId: null, from: 'A' }),
      placeKey({ kind: 'favorites', folderId: 'f1', from: 'A' })
    ]
    expect(new Set(keys).size).toBe(keys.length)
    // How it was left is not part of what it is.
    expect(placeKey({ kind: 'folder', path: 'A', keep: { scrollTop: 1, item: null } })).toBe(placeKey(folder('A')))
  })
})

describe('arrivalStep: waits for the place own list', () => {
  const a: Arrival = { key: placeKey(folder('A')), picks: ['A/F'], scroll: 100, say: null, focus: 'take', armed: false }
  const at = (o: Partial<{ key: string; status: 'loading' | 'loaded' | 'error' }> = {}) => ({ key: a.key, status: 'loaded' as const, ...o })
  it('nothing to do without one', () => {
    expect(arrivalStep(null, at())).toEqual({ arrival: null, apply: false })
  })
  it('waits for the read to start, then to end, then applies once', () => {
    expect(arrivalStep(a, at())).toEqual({ arrival: a, apply: false })
    const armed = arrivalStep(a, at({ status: 'loading' }))
    expect(armed).toEqual({ arrival: { ...a, armed: true }, apply: false })
    expect(arrivalStep(armed.arrival, at())).toEqual({ arrival: null, apply: true })
  })
  it('applies at once when the list on display is already the place own', () => {
    expect(arrivalStep({ ...a, armed: true }, at())).toEqual({ arrival: null, apply: true })
  })
  it('is dropped at another place, or when the list could not be read', () => {
    expect(arrivalStep({ ...a, armed: true }, at({ key: placeKey(folder('B')) }))).toEqual({ arrival: null, apply: false })
    expect(arrivalStep(a, at({ status: 'error' }))).toEqual({ arrival: null, apply: false })
  })
})

describe('matchPicks', () => {
  it('finds the items by their exact path only, and counts the missing (review N1)', () => {
    const paths = ['A/Photo.JPG', 'A/photo.jpg', 'A/b']
    expect(matchPicks(['A/b'], paths)).toEqual({ found: ['A/b'], missing: 0 })
    expect(matchPicks(['A/gone', 'A/b', 'A/b'], paths)).toEqual({ found: ['A/b'], missing: 1 })
    // Photo.JPG gone: its other-case twin is not taken for it.
    expect(matchPicks(['A/Photo.JPG'], ['A/photo.jpg'])).toEqual({ found: [], missing: 1 })
    expect(matchPicks([], paths)).toEqual({ found: [], missing: 0 })
  })
})

describe('mayTakeFocus (review M1)', () => {
  const at = (o: Partial<Parameters<typeof mayTakeFocus>[1]> = {}) => ({ focused: 'other' as const, dialogOpen: false, menuOpen: false, ...o })
  it('emptying the search box restores the folder without taking the focus from the box', () => {
    let h: History = startHistory('A')
    h = keepLeft(h, typeInSearch(h, 'abc'), { scrollTop: 400, item: 'A/x' })
    const out = typeInSearch(h, '')
    // The folder comes back as it was left; the arrival made for it keeps the focus where it is.
    expect(out.here).toEqual({ kind: 'folder', path: 'A', keep: { scrollTop: 400, item: 'A/x' } })
    const quiet = keptArrival(out.here, true, 'keep')!
    expect(mayTakeFocus(quiet.focus, at({ focused: 'search' }))).toBe(false)
    expect(mayTakeFocus(quiet.focus, at())).toBe(false)
  })
  it('Esc or a step of the user own takes it, from the search box too', () => {
    expect(mayTakeFocus('take', at({ focused: 'search' }))).toBe(true)
    expect(mayTakeFocus('take', at())).toBe(true)
  })
  it('never while another text box, a dialog or a menu has it', () => {
    expect(mayTakeFocus('take', at({ focused: 'text' }))).toBe(false)
    expect(mayTakeFocus('take', at({ dialogOpen: true }))).toBe(false)
    expect(mayTakeFocus('take', at({ menuOpen: true }))).toBe(false)
  })
})

describe('restoreScroll', () => {
  const view = { viewHeight: 300, contentHeight: 3000 }
  it('the remembered offset when it shows the item (the list as it was)', () => {
    expect(restoreScroll({ saved: 840, item: { top: 900, height: 30 }, ...view })).toBe(840)
  })
  it('the nearest offset that shows the item when the list changed', () => {
    expect(restoreScroll({ saved: 840, item: { top: 1500, height: 30 }, ...view })).toBe(1230)
    expect(restoreScroll({ saved: 840, item: { top: 600, height: 30 }, ...view })).toBe(600)
  })
  it('the old offset clamped when the item is gone', () => {
    expect(restoreScroll({ saved: 5000, item: null, ...view })).toBe(2700)
    expect(restoreScroll({ saved: 120, item: null, ...view })).toBe(120)
  })
  it('with nothing remembered: the top when the item is in view there, else the item centred', () => {
    expect(restoreScroll({ saved: null, item: { top: 60, height: 30 }, ...view })).toBe(0)
    expect(restoreScroll({ saved: null, item: { top: 1500, height: 30 }, ...view })).toBe(1365)
    expect(restoreScroll({ saved: null, item: { top: 2990, height: 10 }, ...view })).toBe(2700)
  })
})

describe('unfoldFor', () => {
  const g = (id: string, ...paths: string[]): Group<{ path: string }> => ({ id, label: id, items: paths.map((path) => ({ path })) })
  const groups = [g('a', 'x', 'y'), g('b', 'z'), g('c', 'w')]
  it('unfolds only the folded groups holding the items', () => {
    expect(unfoldFor(groups, new Set(['b', 'c']), ['z'])).toEqual(new Set(['c']))
    expect(unfoldFor(groups, new Set(['b']), ['x'])).toBeNull()
    expect(unfoldFor(groups, new Set(), ['z'])).toBeNull()
  })
})

describe('the home button', () => {
  it('is off at the top of the vault only', () => {
    expect(canHome(folder(''))).toBe(false)
    expect(canHome(folder('A'))).toBe(true)
    expect(canHome({ kind: 'search', query: 'q', from: '' })).toBe(true)
    expect(canHome({ kind: 'favorites', folderId: null, from: '' })).toBe(true)
  })
  it('goes to the top as a step (Back returns), and nowhere at the top', () => {
    const h = startHistory('A/B')
    const out = goHome(h)
    expect(out.here).toEqual(folder(''))
    expect(goBack(out)!.here).toEqual(folder('A/B'))
    expect(goHome(startHistory(''))).toEqual(startHistory(''))
  })
  it('Alt+Home, and its tooltip', () => {
    expect(navKey(key('Home', { altKey: true }))).toBe('home')
    expect(navKey(key('Home'))).toBeNull()
    expect(navKey(key('Home', { altKey: true, ctrlKey: true }))).toBeNull()
    expect(HOME_TITLE).toBe('보관함 처음으로 (Alt+Home)')
  })
})

describe('보관함 위치로 이동', () => {
  const ctx = (o: Partial<MenuContext> = {}): MenuContext => ({ mounted: true, received: false, starred: 'none', targets: [], ...o })
  it('leads the menu over search results, for one item or several', () => {
    const one = menuFor([{ name: 'x.jpg', isDir: false, path: 'A/x.jpg' }], ctx({ results: true }))
    expect(one[0]).toEqual({ id: 'locate', label: LOCATE, enabled: true })
    const dir = menuFor([{ name: 'F', isDir: true, path: 'A/F' }], ctx({ results: true }))
    expect(dir[0].id).toBe('locate')
    const many = menuFor(
      [
        { name: 'a', isDir: false, path: 'A/a' },
        { name: 'b', isDir: true, path: 'B/b' }
      ],
      ctx({ results: true })
    )
    expect(many.filter((m) => m.id === 'locate')).toHaveLength(1)
    expect(many[0].id).toBe('locate')
  })
  it('is not in the folder view, nor over empty space', () => {
    expect(menuFor([{ name: 'x', isDir: false, path: 'A/x' }], ctx()).some((m) => m.id === 'locate')).toBe(false)
    expect(menuFor(null, ctx({ results: true })).some((m) => m.id === 'locate')).toBe(false)
  })
  it('goes to the folder that holds the item, a folder too, with it selected', () => {
    expect(locateTarget({ path: 'A/B/x.jpg', folder: 'A/B' })).toEqual({ folder: 'A/B', pick: 'A/B/x.jpg' })
    expect(locateTarget({ path: 'F', folder: '' })).toEqual({ folder: '', pick: 'F' })
    expect(ITEM_GONE).toBe('그 항목을 찾지 못했습니다.')
    expect(SOME_GONE).toBe('일부 항목을 찾지 못했습니다.')
    expect(NONE_LANDED).toBe('올린 항목을 찾지 못했습니다.')
  })
})

describe('the transfer notes: × and closing by themselves', () => {
  it('only notes that tell what was done close', () => {
    expect(noteClosable('queued')).toBe(true)
    expect(noteClosable('cancelled')).toBe(true)
    expect(noteClosable('busy')).toBe(false)
    expect(noteClosable('error')).toBe(false)
    expect(NOTE_CLOSE).toBe('알림 닫기')
  })
  it('closes after the chosen time, none when switched off', () => {
    expect(noteClock({ noteAutoHide: false, noteSeconds: 10 }, 0)).toBeNull()
    const c = noteClock({ noteAutoHide: true, noteSeconds: 10 }, 1000)!
    expect(dueIn(c, 1000)).toBe(10_000)
    expect(dueIn(c, 6000)).toBe(5000)
    expect(dueIn(c, 20_000)).toBe(0)
  })
  it('the time stops while the mouse is over it and goes on after', () => {
    let c = noteClock({ noteAutoHide: true, noteSeconds: 5 }, 0)!
    c = pauseClock(c, 2000)
    expect(dueIn(c, 60_000)).toBeNull()
    expect(pauseClock(c, 9000)).toBe(c)
    c = resumeClock(c, 60_000)
    expect(dueIn(c, 60_000)).toBe(3000)
    expect(resumeClock(c, 70_000)).toBe(c)
  })
  it('settings: on / 10 s by default, 5 · 10 · 20 · 30 s', () => {
    expect(DEFAULT_UI_PREFS.noteAutoHide).toBe(true)
    expect(DEFAULT_UI_PREFS.noteSeconds).toBe(10)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { noteAutoHide: false, noteSeconds: 30 })).toMatchObject({ noteAutoHide: false, noteSeconds: 30 })
    for (const bad of [0, 7, '10', null]) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { noteSeconds: bad, noteAutoHide: 'no' })).toMatchObject({ noteAutoHide: true, noteSeconds: 10 })
  })
})
