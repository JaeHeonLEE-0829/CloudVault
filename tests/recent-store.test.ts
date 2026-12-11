// v13.10 review fixes: the recent searches owned by main in their own file, kept out of the backups (M1, S1); the
// grouped layout made once per change (S3); a search scope that is gone (note).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RECENT_FILE, RecentStore, type RecentPrefs } from '../src/main/search/recentStore'
import { BackupStore, restorePlan } from '../src/main/safety/backups'
import { NOT_BACKED_UP, STATE_FILES } from '../src/main/safety/stateFiles'
import { NameIndex } from '../src/main/search/nameIndex'
import { layoutMemo, rectLines, type Group } from '../src/renderer/src/screens/groupView'
import type { DirEntry } from '../src/shared/types'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-recent-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function rig(prefs: RecentPrefs = { searchHistory: true, recentMax: 4 }) {
  const dir = tmp()
  const file = path.join(dir, RECENT_FILE)
  const p = { ...prefs }
  const store = new RecentStore(file, () => p)
  const onDisk = (): unknown => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null)
  return { dir, file, p, store, onDisk }
}

describe('RecentStore (main owns the list)', () => {
  it('adds on top without repeats, keeps the count, and writes its own file', () => {
    const r = rig()
    expect(r.store.list()).toEqual([])
    for (const q of ['a', 'b', 'c', 'd', 'e']) r.store.add(q)
    expect(r.store.add(' C ')).toEqual(['C', 'e', 'd', 'b'])
    expect(r.onDisk()).toEqual({ version: 1, items: ['C', 'e', 'd', 'b'] })
    // A new store (the next start) reads it back.
    expect(new RecentStore(r.file, () => r.p).list()).toEqual(['C', 'e', 'd', 'b'])
  })

  it('applies every operation to the list it holds: a remove then an add never puts the removed one back (review S1)', () => {
    const r = rig()
    r.store.add('c')
    r.store.add('b')
    r.store.add('a')
    expect(r.store.remove('A')).toEqual(['b', 'c'])
    expect(r.store.add('b')).toEqual(['b', 'c'])
    r.store.clear()
    expect(r.store.add('x')).toEqual(['x'])
  })

  it('an add made while nothing was read yet keeps the stored list (a window before its first answer)', () => {
    const r = rig()
    fs.writeFileSync(r.file, JSON.stringify({ version: 1, items: ['old1', 'old2'] }))
    const fresh = new RecentStore(r.file, () => r.p)
    expect(fresh.add('new')).toEqual(['new', 'old1', 'old2'])
  })

  it('deletes the file when the list is cleared or the last one removed (review M1)', () => {
    const r = rig()
    r.store.add('이혼 서류')
    expect(fs.existsSync(r.file)).toBe(true)
    expect(r.store.clear()).toEqual([])
    expect(fs.existsSync(r.file)).toBe(false)
    r.store.add('one')
    r.store.remove('one')
    expect(fs.existsSync(r.file)).toBe(false)
  })

  it('deletes the file when recording is turned off, and keeps nothing while it is off (review M1)', () => {
    const r = rig()
    r.store.add('병원 영수증')
    r.p.searchHistory = false
    expect(r.store.sync()).toEqual([])
    expect(fs.existsSync(r.file)).toBe(false)
    expect(r.store.add('x')).toEqual([])
    expect(fs.existsSync(r.file)).toBe(false)
    r.p.searchHistory = true
    expect(r.store.list()).toEqual([])
  })

  it('at start with recording off, a file left behind is deleted', () => {
    const r = rig({ searchHistory: false, recentMax: 4 })
    fs.writeFileSync(r.file, JSON.stringify({ version: 1, items: ['left'] }))
    expect(r.store.sync()).toEqual([])
    expect(fs.existsSync(r.file)).toBe(false)
  })

  it('trims the file at once when the count goes down', () => {
    const r = rig({ searchHistory: true, recentMax: 6 })
    for (const q of ['a', 'b', 'c', 'd', 'e', 'f']) r.store.add(q)
    r.p.recentMax = 2
    expect(r.store.sync()).toEqual(['f', 'e'])
    expect(r.onDisk()).toEqual({ version: 1, items: ['f', 'e'] })
  })

  it('drops a broken file without copying it aside', () => {
    const r = rig()
    fs.writeFileSync(r.file, '{not json')
    expect(r.store.list()).toEqual([])
    expect(fs.readdirSync(r.dir)).toEqual([])
  })
})

describe('the backups never hold the recent searches (review M1)', () => {
  it('is not a state file and is named as kept out', () => {
    expect(NOT_BACKED_UP).toContain(RECENT_FILE)
    expect(STATE_FILES.map((f) => f.name)).not.toContain(RECENT_FILE)
  })

  it('a backup set made while the file exists does not copy it', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ui: { searchHistory: true } }))
    fs.writeFileSync(path.join(dir, RECENT_FILE), JSON.stringify({ version: 1, items: ['비밀 검색어'] }))
    const store = new BackupStore({ profile: dir, rcloneConf: () => null, app: '0', build: 'b' })
    const made = store.make('manual')!
    expect(made.manifest.files.map((f) => f.name)).toEqual(['settings.json'])
    const copied = fs.readdirSync(path.join(store.root, made.id))
    expect(copied).not.toContain(RECENT_FILE)
    for (const name of copied) expect(fs.readFileSync(path.join(store.root, made.id, name), 'utf8')).not.toContain('비밀 검색어')
  })

  it('a restore never puts it back, even when asked by name', () => {
    const plan = restorePlan({ files: [{ name: RECENT_FILE, bytes: 1, sha256: 'x', parsed: true }] }, { files: [RECENT_FILE] })
    expect(plan.put).toEqual([])
  })
})

describe('the grouped layout is made once per change (review S3)', () => {
  const e = (n: string): DirEntry => ({ name: n, path: n, isDir: false, size: 1, modTime: '' })
  const groups: Group<DirEntry>[] = [
    { id: 'g1', label: 'A', items: [e('a1'), e('a2')] },
    { id: 'g2', label: 'B', items: [e('b1')] }
  ]
  const folded = new Set<string>()

  it('gives the very same layout for the same groups, folds and numbers', () => {
    const of = layoutMemo<DirEntry>()
    const p = { columns: 3, headPx: 36, linePx: 100 }
    const first = of(groups, folded, p)
    expect(of(groups, folded, { ...p })).toBe(first)
    // The rectangle's lines of that layout are kept too.
    expect(rectLines(first, 6)).toBe(rectLines(first, 6))
    expect(rectLines(first, 0)).not.toBe(rectLines(first, 6))
  })

  it('makes a new one when anything it depends on changes', () => {
    const of = layoutMemo<DirEntry>()
    const p = { columns: 3, headPx: 36, linePx: 100 }
    const first = of(groups, folded, p)
    expect(of(groups, new Set(['g1']), p)).not.toBe(first)
    const second = of(groups, folded, p)
    expect(of(groups, folded, { ...p, columns: 2 })).not.toBe(second)
    expect(of([...groups], folded, { ...p, columns: 2 })).not.toBe(of(groups, folded, { ...p, columns: 2 }))
    expect(of(groups, folded, { ...p, linePx: 120 }).height).toBe(36 * 2 + 120 * 2)
  })
})

describe('a search scope that is gone (note)', () => {
  it('knows a folder by its entry, by what is inside it, case and NFC ignored', () => {
    const ix = new NameIndex()
    ix.put('사진', { name: '사진', isDir: true, size: 0, modTime: '' }, 1)
    ix.put('사진/제주/a.jpg', { name: 'a.jpg', isDir: false, size: 1, modTime: '' }, 1)
    ix.put('Docs', { name: 'Docs', isDir: true, size: 0, modTime: '' }, 1)
    expect(ix.knowsFolder('사진')).toBe(true)
    expect(ix.knowsFolder('사진/제주')).toBe(true)
    expect(ix.knowsFolder('사진'.normalize('NFD'))).toBe(true)
    expect(ix.knowsFolder('docs')).toBe(true)
    expect(ix.knowsFolder('')).toBe(true)
    expect(ix.knowsFolder('사진/없음')).toBe(false)
    ix.remove('사진')
    expect(ix.knowsFolder('사진')).toBe(false)
    expect(ix.knowsFolder('사진/제주')).toBe(false)
  })
})
