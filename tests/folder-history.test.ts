import { describe, expect, it } from 'vitest'
import {
  HISTORY_MAX,
  NAV_TITLES,
  dropGone,
  goBack,
  goForward,
  isGoneError,
  navAllowed,
  navKey,
  navMouse,
  placePath,
  replaceHere,
  startHistory,
  upTarget,
  visit,
  type History,
  type Place
} from '../src/renderer/src/screens/folderHistory'

const folder = (path: string): Place => ({ kind: 'folder', path })
const key = (k: string, m: Partial<{ altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  shiftKey: false,
  metaKey: false,
  ...m
})

describe('folder history', () => {
  it('starts at a folder with nothing behind or ahead', () => {
    const h = startHistory('a')
    expect(h).toEqual({ back: [], here: folder('a'), forward: [] })
    expect(placePath(h.here)).toBe('a')
    expect(placePath({ kind: 'search', query: 'q', from: 'x' })).toBe('x')
  })

  it('visit clears the forward list and ignores the same place', () => {
    let h = visit(visit(startHistory(''), folder('a')), folder('a/b'))
    h = goBack(h) as History
    expect(h.forward).toEqual([folder('a/b')])
    const same = visit(h, folder('a'))
    expect(same).toBe(h)
    const moved = visit(h, folder('z'))
    expect(moved.forward).toEqual([])
    expect(moved.back).toEqual([folder(''), folder('a')])
    expect(moved.here).toEqual(folder('z'))
  })

  it('goBack and goForward go there and back, and give null at the ends', () => {
    const h0 = visit(visit(startHistory(''), folder('a')), folder('b'))
    expect(goForward(h0)).toBeNull()
    const h1 = goBack(h0) as History
    expect(h1.here).toEqual(folder('a'))
    const h2 = goBack(h1) as History
    expect(h2.here).toEqual(folder(''))
    expect(goBack(h2)).toBeNull()
    expect(goForward(h2)).toEqual(h1)
    expect(goForward(goForward(h2) as History)).toEqual(h0)
  })

  it('drops the oldest place past HISTORY_MAX', () => {
    let h = startHistory('')
    for (let i = 1; i <= HISTORY_MAX; i++) h = visit(h, folder(`f${i}`))
    expect(h.back.length).toBe(HISTORY_MAX)
    expect(h.back[0]).toEqual(folder(''))
    h = visit(h, folder('more'))
    expect(h.back.length).toBe(HISTORY_MAX)
    expect(h.back[0]).toEqual(folder('f1'))
  })

  it('replaceHere keeps back and forward', () => {
    const h = goBack(visit(visit(startHistory(''), folder('a')), folder('b'))) as History
    const r = replaceHere(h, folder('q'))
    expect(r.here).toEqual(folder('q'))
    expect(r.back).toEqual(h.back)
    expect(r.forward).toEqual(h.forward)
  })

  it('replaceHere drops the last back entry when it equals the new place', () => {
    const h = visit(visit(startHistory(''), folder('a')), { kind: 'search', query: 'q', from: 'a' })
    const r = replaceHere(h, folder('a'))
    expect(r.here).toEqual(folder('a'))
    expect(r.back).toEqual([folder('')])
    const s = replaceHere(visit(startHistory('x'), { kind: 'search', query: 'q', from: 'x' }), { kind: 'search', query: 'q', from: 'x' })
    expect(s.back).toEqual([folder('x')])
    expect(replaceHere(h, { kind: 'search', query: 'z', from: 'a' }).back).toEqual(h.back)
  })

  it('upTarget', () => {
    expect(upTarget(folder('a/b'))).toBe('a')
    expect(upTarget(folder('a'))).toBe('')
    expect(upTarget(folder(''))).toBeNull()
    expect(upTarget({ kind: 'search', query: 'q', from: 'x' })).toBe('x')
  })

  it('dropGone removes the folder and what is under it, not look-alikes', () => {
    let h = startHistory('')
    for (const p of ['a/b', 'a/b/c', 'a/bc', 'a', 'z']) h = visit(h, folder(p))
    h = goBack(h) as History
    const d = dropGone(h, 'a/b')
    const paths = [...d.back, ...d.forward].map(placePath)
    expect(paths).not.toContain('a/b')
    expect(paths).not.toContain('a/b/c')
    expect(paths).toContain('a/bc')
    expect(d.here).toEqual(h.here)
  })

  it('navKey', () => {
    expect(navKey(key('ArrowLeft', { altKey: true }))).toBe('back')
    expect(navKey(key('ArrowRight', { altKey: true }))).toBe('forward')
    expect(navKey(key('ArrowUp', { altKey: true }))).toBe('up')
    expect(navKey(key('Backspace'))).toBe('back')
    expect(navKey(key('Backspace', { ctrlKey: true }))).toBeNull()
    expect(navKey(key('ArrowLeft', { altKey: true, shiftKey: true }))).toBeNull()
    expect(navKey(key('ArrowLeft'))).toBeNull()
  })

  it('navMouse', () => {
    expect(navMouse(3)).toBe('back')
    expect(navMouse(4)).toBe('forward')
    for (const b of [0, 1, 2]) expect(navMouse(b)).toBeNull()
  })

  it('navAllowed', () => {
    const ok = { active: true, dialogOpen: false, textTarget: false, byKey: true }
    expect(navAllowed(ok)).toBe(true)
    expect(navAllowed({ ...ok, textTarget: true })).toBe(false)
    expect(navAllowed({ ...ok, textTarget: true, byKey: false })).toBe(true)
    expect(navAllowed({ ...ok, dialogOpen: true })).toBe(false)
    expect(navAllowed({ ...ok, active: false })).toBe(false)
  })

  it('isGoneError', () => {
    expect(isGoneError('directory not found')).toBe(true)
    expect(isGoneError('failed to list')).toBe(false)
  })

  it('has Korean titles', () => {
    expect(NAV_TITLES).toEqual({ back: '뒤로', forward: '앞으로', up: '위 폴더로', home: '보관함 처음으로' })
  })
})
