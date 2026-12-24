// Hidden items: the pure rules of hidden.json — hiding and showing again, what each view shows, how the app's own moves are
// followed, the reading of a stored file, and that going back to an older backup shows nothing hidden since.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BackupStore, applyRestore } from '../src/main/safety/backups'
import { judgeBytes, stateFile } from '../src/main/safety/stateFiles'
import { EMPTY_HIDDEN, applyHiddenMove, hideItems, insideCount, isHidden, maskDeletes, parseHidden, shownIn, unhideItems } from '../src/shared/hidden'

const file = (p: string) => ({ path: p, isDir: false })
const dir = (p: string) => ({ path: p, isDir: true })
const paths = (h: { items: { path: string }[] }): string[] => h.items.map((i) => i.path)
const sample = hideItems(EMPTY_HIDDEN, [dir('사진/비밀'), file('문서/a.txt')], 100)

describe('hiding', () => {
  it('hides the item itself and everything inside a hidden folder, nothing that only begins alike', () => {
    for (const p of ['사진/비밀', '사진/비밀/x.jpg', '사진/비밀/안/y.jpg', '문서/a.txt']) expect(isHidden(sample, p)).toBe(true)
    for (const p of ['', '사진', '사진/비밀2', '사진/비밀2/x.jpg', '비밀', '문서/a.txt2', '문서/A.txt']) expect(isHidden(sample, p)).toBe(false)
  })

  it('keeps the time of one hidden already, and one inside a hidden folder as its own entry', () => {
    expect(hideItems(sample, [dir('사진/비밀'), file('')], 200)).toBe(sample)
    const h = hideItems(sample, [file('사진/비밀/x.jpg'), file('사진/비밀/x.jpg')], 200)
    expect(paths(h)).toEqual(['사진/비밀', '문서/a.txt', '사진/비밀/x.jpg'])
    // The folder is shown again: the one hidden by itself stays hidden.
    const open = unhideItems(h, ['사진/비밀'])
    expect(isHidden(open, '사진/비밀')).toBe(false)
    expect(isHidden(open, '사진/비밀/x.jpg')).toBe(true)
    expect(unhideItems(h, ['없음'])).toBe(h)
  })

  it('counts what is hidden inside folders, each once, not the folders themselves', () => {
    const h = hideItems(sample, [file('사진/비밀/x.jpg')], 200)
    expect(insideCount(h, ['사진'])).toBe(2)
    expect(insideCount(h, ['사진', '사진/비밀'])).toBe(2)
    expect(insideCount(h, ['사진/비밀'])).toBe(1)
    expect(insideCount(h, ['사진/비', '문서/a.txt'])).toBe(0)
  })
})

describe('what a view shows', () => {
  it('an ordinary folder never shows hidden items, unlocked or not', () => {
    for (const unlocked of [false, true]) {
      const shows = shownIn(sample, unlocked, '사진')
      expect(shows('사진/비밀')).toBe(false)
      expect(shows('사진/b.jpg')).toBe(true)
    }
  })

  it('a hidden folder shows everything while unlocked, one hidden by itself too, and nothing while locked', () => {
    const h = hideItems(sample, [file('사진/비밀/x.jpg')], 200)
    expect(shownIn(h, true, '사진/비밀')('사진/비밀/x.jpg')).toBe(true)
    expect(shownIn(h, true, '사진/비밀/안')('사진/비밀/안/y.jpg')).toBe(true)
    expect(shownIn(h, false, '사진/비밀')('사진/비밀/z.jpg')).toBe(false)
  })
})

describe('maskDeletes', () => {
  const away = (p: string): boolean => isHidden(sample, p)

  it('keeps the id and the time to take it back, not the name, the path or the reason', () => {
    const [d, other] = maskDeletes(
      [
        { id: '1', path: '사진/비밀/x.jpg', name: 'x.jpg', isDir: false, commitAt: 5 },
        { id: '2', path: '사진/b.jpg', name: 'b.jpg', isDir: false, commitAt: 5 }
      ],
      away
    )
    expect(d).toMatchObject({ id: '1', name: '숨긴 항목', isDir: false, commitAt: 5 })
    expect(JSON.stringify(d)).not.toMatch(/x\.jpg|비밀/)
    expect(d.path).not.toBe('')
    expect(other).toEqual({ id: '2', path: '사진/b.jpg', name: 'b.jpg', isDir: false, commitAt: 5 })
    const [o] = maskDeletes([{ path: '문서/a.txt', name: 'a.txt', ok: false, error: '문서/a.txt: 거절' }], away)
    expect(JSON.stringify(o)).not.toMatch(/a\.txt/)
    expect(o.ok).toBe(false)
  })
})

describe('applyHiddenMove', () => {
  it('follows a moved item and what lies under a moved folder', () => {
    expect(paths(applyHiddenMove(sample, '문서/a.txt', '문서/b.txt'))).toEqual(['사진/비밀', '문서/b.txt'])
    expect(paths(applyHiddenMove(sample, '사진', '옛 사진'))).toEqual(['옛 사진/비밀', '문서/a.txt'])
    expect(applyHiddenMove(sample, '문서/a', '문서/c')).toBe(sample)
  })

  it('an entry already at the new place gives way', () => {
    const h = applyHiddenMove(sample, '사진/비밀', '문서/a.txt')
    expect(h.items).toEqual([{ path: '문서/a.txt', isDir: true, at: 100 }])
  })
})

describe('hidden.json', () => {
  it('drops broken and repeated entries, and reads nothing else', () => {
    const raw = { version: 1, items: [null, { path: '', isDir: true }, { path: 'a' }, { path: 'a', isDir: true, at: 'x' }, { path: 'a', isDir: false, at: 3 }, 7] }
    expect(parseHidden(raw).items).toEqual([{ path: 'a', isDir: true, at: 0 }])
    expect(parseHidden({ version: 2, items: [] })).toBe(EMPTY_HIDDEN)
    expect(parseHidden(JSON.parse(JSON.stringify(sample)))).toEqual(sample)
  })

  it('is a state file that is put back by itself', () => {
    const f = stateFile('hidden.json')!
    expect(f.heal).toBe('auto')
    expect(judgeBytes(f, Buffer.from(JSON.stringify(sample)))).toBe('ok')
    expect(judgeBytes(f, Buffer.from('{}'))).toBe('other')
  })
})

describe('a restore of an older backup', () => {
  const made: string[] = []
  afterEach(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  it('keeps what was hidden since then', () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-hidden-'))
    made.push(profile)
    const at = path.join(profile, 'hidden.json')
    let t = 1_000_000
    const store = new BackupStore({ profile, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    fs.writeFileSync(at, JSON.stringify(sample))
    const old = store.make('daily')!
    t += 60_000
    fs.writeFileSync(at, JSON.stringify(hideItems(unhideItems(sample, ['문서/a.txt']), [file('새것.txt')], 300)))
    const r = applyRestore(store, { version: 1, set: old.id, files: ['hidden.json'], rcloneConf: false, at: t }, { profile, confNow: null })
    expect(r.put).toEqual(['hidden.json'])
    expect(paths(parseHidden(JSON.parse(fs.readFileSync(at, 'utf8'))))).toEqual(['사진/비밀', '문서/a.txt', '새것.txt'])
  })
})
