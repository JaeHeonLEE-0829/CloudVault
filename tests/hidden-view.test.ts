// 숨기기 in the window: the texts, the menus, the delete questions, and the history without hidden places.
import { describe, expect, it } from 'vitest'
import { favMenuFor, menuFor, type MenuContext } from '../src/renderer/src/screens/browserMenu'
import { dropHidden, startHistory, type History, type Place } from '../src/renderer/src/screens/folderHistory'
import { hiddenInsideLine, hiddenMenu, hiddenRows, hidLine, underHidden, unhideAllText, unlockText } from '../src/renderer/src/screens/hiddenView'
import { deleteDialog, manyDeleteDialog } from '../src/renderer/src/screens/vaultView'
import { menuChoicesOk } from '../src/shared/menuChoices'

const folder = (path: string): Place => ({ kind: 'folder', path })
const file = (name: string) => ({ name, isDir: false })
const ids = (m: { id: string; separator?: boolean }[]): string[] => m.map((e) => (e.separator ? '—' : e.id))

describe('underHidden', () => {
  it('covers the item and what is inside it, segment by segment', () => {
    expect(underHidden('a', ['a'])).toBe(true)
    expect(underHidden('a/b/c', ['a'])).toBe(true)
    expect(underHidden('ab', ['a'])).toBe(false)
    expect(underHidden('', ['a'])).toBe(false)
    expect(underHidden('a', [])).toBe(false)
  })
})

describe('dropHidden', () => {
  const hidden = (p: string): boolean => underHidden(p, ['x/s'])

  it('leaves a history without hidden places as it is', () => {
    const h: History = { back: [folder('')], here: folder('x'), forward: [folder('x/other')] }
    expect(dropHidden(h, hidden)).toBe(h)
  })

  it('takes the hidden folder on display, and every place in it, out: the top takes its place', () => {
    const h: History = {
      back: [folder('x'), folder('x/s'), { kind: 'search', query: 'q', from: 'x/s/in' }],
      here: folder('x/s/in'),
      forward: [folder('x/s/in/deep'), folder('y')]
    }
    expect(dropHidden(h, hidden)).toEqual({ back: [folder('x')], here: folder(''), forward: [folder('y')] })
  })

  it('leaves no dead step where the places on both sides are the same', () => {
    const h: History = { back: [folder('x'), folder('x/s'), folder('x')], here: folder('x/s'), forward: [] }
    expect(dropHidden(h, hidden).back).toEqual([folder('x')])
    expect(dropHidden({ back: [folder('')], here: folder('x/s'), forward: [folder('')] }, hidden)).toEqual(startHistory(''))
  })

  it('keeps the favourites on display, over the top instead of the hidden folder', () => {
    const h: History = { back: [folder('x/s')], here: { kind: 'favorites', folderId: null, from: 'x/s' }, forward: [] }
    expect(dropHidden(h, hidden)).toEqual({ back: [], here: { kind: 'favorites', folderId: null, from: '' }, forward: [] })
  })
})

describe('the hidden list', () => {
  it('shows folders first by name, with the folder each is in', () => {
    const rows = hiddenRows([
      { path: 'b/나.txt', isDir: false, at: 1 },
      { path: '가.txt', isDir: false, at: 3 },
      { path: 'a/c/폴더', isDir: true, at: 2 }
    ])
    expect(rows.map((r) => [r.name, r.folder, r.isDir])).toEqual([
      ['폴더', 'a/c', true],
      ['가.txt', '', false],
      ['나.txt', 'b', false]
    ])
  })

  it('its menu opens one, unhides any, and passes the check of the main process', () => {
    expect(ids(hiddenMenu(1, 3))).toEqual(['open', 'unhide', '—', 'unhideAll'])
    expect(hiddenMenu(2, 3)[0].enabled).toBe(false)
    expect(hiddenMenu(0, 0)).toEqual([{ id: 'unhideAll', label: '모두 숨김 해제', enabled: false }])
    for (const m of [hiddenMenu(1, 1), hiddenMenu(0, 0)]) expect(menuChoicesOk(m)).toBe(true)
  })

  it('says how the ask for the identity ended', () => {
    expect(unlockText(null)).toBeNull()
    expect(unlockText('ok')).toBeNull()
    expect(unlockText('not-set-up')).toBe('이 PC에 Windows Hello가 설정돼 있지 않습니다. PIN을 만들면 숨김 파일을 볼 수 있습니다.')
    expect(new Set((['cancelled', 'failed', 'busy', 'not-set-up', 'blocked'] as const).map(unlockText)).size).toBe(5)
    expect(hidLine(1)).toBe('1개를 숨겼습니다. ‘숨김 파일’에서 볼 수 있습니다.')
    expect(unhideAllText(1200)).toBe('1,200개 항목이 원래 폴더에 다시 보입니다.')
  })
})

describe('숨기기 in the menus', () => {
  const ctx: MenuContext = { mounted: true, received: true, starred: 'some', targets: [{ id: 'top', label: '맨 위' }], hide: true }

  it('stands in the group above 삭제, for one item, several, and in the results', () => {
    for (const m of [menuFor([file('a.txt')], ctx), menuFor([file('a'), file('b')], ctx), menuFor([file('a.mp4')], { ...ctx, results: true, liteCopies: 1 })]) {
      const at = ids(m).indexOf('hide')
      expect(at).toBeGreaterThan(0)
      expect(ids(m)[at + 1]).toBe('—')
      expect(ids(m).indexOf('delete')).toBeGreaterThan(at)
      expect(m[at].label).toBe('숨기기')
      expect(menuChoicesOk(m)).toBe(true)
    }
  })

  it('is not offered inside a hidden folder, nor over empty space', () => {
    expect(ids(menuFor([file('a.txt')], { ...ctx, hide: false }))).not.toContain('hide')
    expect(ids(menuFor(null, ctx))).not.toContain('hide')
  })

  it('in the favourites is offered for vault items only', () => {
    expect(ids(favMenuFor({ folders: 0, items: [file('a')], missing: 0 }, ctx))).toContain('hide')
    expect(ids(favMenuFor({ folders: 0, items: [file('a'), file('b')], missing: 0 }, ctx))).toContain('hide')
    expect(ids(favMenuFor({ folders: 1, items: [], missing: 0 }, ctx))).not.toContain('hide')
    expect(ids(favMenuFor({ folders: 1, items: [file('a')], missing: 0 }, ctx))).not.toContain('hide')
    expect(ids(favMenuFor({ folders: 0, items: [], missing: 1 }, ctx))).not.toContain('hide')
  })
})

describe('deleting folders that hold hidden items', () => {
  it('tells how many go with them, only when there are any', () => {
    const dir = { name: '여행', isDir: true, size: 0 }
    expect(hiddenInsideLine(2)).toBe('안에 숨긴 항목 2개도 함께 지워집니다.')
    expect(deleteDialog(dir, { trash: true }, false, true, 2).lines[1]).toBe(hiddenInsideLine(2))
    expect(deleteDialog(dir, { trash: true }, false, true, 0).lines).toEqual(deleteDialog(dir, { trash: true }, false).lines)
    expect(manyDeleteDialog(3, true, false, 1).lines[0]).toBe(hiddenInsideLine(1))
    expect(manyDeleteDialog(3, true, false, 0)).toEqual(manyDeleteDialog(3, true, false))
  })
})
