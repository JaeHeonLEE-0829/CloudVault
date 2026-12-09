import { describe, expect, it } from 'vitest'
import { keyAction, menuFor, uploadMenu } from '../src/renderer/src/screens/browserMenu'

const file = (name: string) => ({ name, isDir: false })
const ids = (m: { id: string }[]): string[] => m.map((e) => e.id)
const labels = (m: { label: string }[]): string[] => m.map((e) => e.label)
const key = (k: string, extra: object = {}) => ({ key: k, ctrlKey: false, ...extra })

describe('menuFor', () => {
  it('one file offers open, download, rename, move, delete, all on', () => {
    const m = menuFor([file('a.txt')])
    expect(ids(m)).toEqual(['open', 'download', 'rename', 'move', 'delete'])
    expect(labels(m)).toEqual(['열기', '내려받기', '이름 바꾸기', '옮기기', '삭제'])
    expect(m.every((e) => e.enabled)).toBe(true)
  })

  it('an executable file keeps open but dims it', () => {
    for (const name of ['SETUP.EXE', 'a.appref-ms']) {
      const m = menuFor([file(name)])
      expect(m[0]).toEqual({ id: 'open', label: '열기', enabled: false })
      expect(m.slice(1).every((e) => e.enabled)).toBe(true)
    }
  })

  it('a folder named tools.exe can still be opened', () => {
    expect(menuFor([{ name: 'tools.exe', isDir: true }])[0].enabled).toBe(true)
  })

  it('several rows offer download, move, delete', () => {
    const m = menuFor([file('a'), file('b')])
    expect(labels(m)).toEqual(['내려받기', '옮기기', '삭제'])
    expect(m.every((e) => e.enabled)).toBe(true)
  })

  it('empty space offers new folder and uploads', () => {
    const m = menuFor(null)
    expect(ids(m)).toEqual(['newFolder', 'uploadFiles', 'uploadFolders'])
    expect(labels(m)).toEqual(['새 폴더', '파일 올리기…', '폴더 올리기…'])
  })

  it('no picked rows at all is the empty-space menu too (B8)', () => {
    expect(menuFor([])).toEqual(menuFor(null))
    expect(menuFor([]).every((e) => e.enabled)).toBe(true)
  })

  it('uploadMenu lists files and folders', () => {
    const m = uploadMenu()
    expect(ids(m)).toEqual(['uploadFiles', 'uploadFolders'])
    expect(labels(m)).toEqual(['파일…', '폴더…'])
  })
})

describe('keyAction', () => {
  it('Enter opens only one picked row', () => {
    expect(keyAction(key('Enter'), 1)).toBe('open')
    expect(keyAction(key('Enter'), 2)).toBeNull()
  })
  it('F2 renames only one picked row', () => {
    expect(keyAction(key('F2'), 1)).toBe('rename')
    expect(keyAction(key('F2'), 2)).toBeNull()
  })
  it('Delete needs at least one picked row', () => {
    expect(keyAction(key('Delete'), 0)).toBeNull()
    expect(keyAction(key('Delete'), 3)).toBe('delete')
  })
  it('Ctrl+A selects all, even with nothing picked', () => {
    expect(keyAction(key('a', { ctrlKey: true }), 0)).toBe('selectAll')
    expect(keyAction(key('A', { ctrlKey: true }), 2)).toBe('selectAll')
    expect(keyAction(key('a'), 0)).toBeNull()
  })
  it('Ctrl+Shift+A does nothing (B4): only plain Ctrl+A selects all', () => {
    expect(keyAction(key('A', { ctrlKey: true, shiftKey: true }), 0)).toBeNull()
    expect(keyAction(key('a', { ctrlKey: true, shiftKey: true }), 3)).toBeNull()
    expect(keyAction(key('a', { ctrlKey: true, shiftKey: false }), 3)).toBe('selectAll')
  })
  it('the Meta key counts as Ctrl (B5)', () => {
    expect(keyAction(key('a', { metaKey: true }), 0)).toBe('selectAll')
    expect(keyAction(key('A', { metaKey: true }), 2)).toBe('selectAll')
    expect(keyAction(key('a', { metaKey: true, shiftKey: true }), 0)).toBeNull()
    expect(keyAction(key('a', { metaKey: false }), 0)).toBeNull()
  })
  it('Ctrl or Meta with any other key does nothing, not even what the key does alone (B5)', () => {
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(keyAction(key('Enter', mod), 1)).toBeNull()
      expect(keyAction(key('F2', mod), 1)).toBeNull()
      expect(keyAction(key('Delete', mod), 3)).toBeNull()
      expect(keyAction(key('Escape', mod), 0)).toBeNull()
      expect(keyAction(key('c', mod), 1)).toBeNull()
    }
  })
  it('Escape clears', () => {
    expect(keyAction(key('Escape'), 0)).toBe('clear')
  })
  it('Alt combinations are ignored', () => {
    expect(keyAction(key('Enter', { altKey: true }), 1)).toBeNull()
  })
})

describe('menus of v13 (show in Explorer, where it was downloaded, favourites)', async () => {
  const { favMenuFor, menuChoice, receivedTitle, revealTitle } = await import('../src/renderer/src/screens/browserMenu')
  const targets = [
    { id: 'top', label: '맨 위' },
    { id: 'f1', label: '여행' }
  ]
  const ctx = { mounted: true, received: false, starred: 'none', targets } as const
  const shown = (m: { label: string; separator?: boolean }[]): string[] => m.map((e) => (e.separator ? '—' : e.label))

  it('one item: show in Explorer, the downloaded place (dimmed without a record), add to the favourites', () => {
    const m = menuFor([file('a.txt')], ctx)
    expect(shown(m)).toEqual(['열기', '내려받기', '—', '탐색기에서 보기', '받은 폴더 열기', '—', '즐겨찾기에 추가', '—', '이름 바꾸기', '옮기기', '삭제'])
    expect(m.find((e) => e.id === 'received')?.enabled).toBe(false)
    expect(menuFor([file('a.txt')], { ...ctx, received: true }).find((e) => e.id === 'received')?.enabled).toBe(true)
    expect(m.find((e) => e.id === 'favAdd')?.submenu).toEqual([
      { id: 'favAdd:top', label: '맨 위', enabled: true },
      { id: 'favAdd:f1', label: '여행', enabled: true }
    ])
  })

  it('show in Explorer is dimmed while the drive is not connected', () => {
    expect(menuFor([file('a.txt')], { ...ctx, mounted: false }).find((e) => e.id === 'reveal')?.enabled).toBe(false)
    expect(menuFor(null, { ...ctx, mounted: false }).find((e) => e.id === 'revealFolder')?.enabled).toBe(false)
  })

  it('a registered item offers taking it out instead; a mixed pick offers both', () => {
    expect(shown(menuFor([file('a.txt')], { ...ctx, starred: 'all' }))).toContain('즐겨찾기에서 빼기')
    expect(shown(menuFor([file('a.txt')], { ...ctx, starred: 'all' }))).not.toContain('즐겨찾기에 추가')
    expect(shown(menuFor([file('a'), file('b')], { ...ctx, starred: 'some' }))).toEqual(['내려받기', '—', '즐겨찾기에 추가', '즐겨찾기에서 빼기', '—', '옮기기', '삭제'])
  })

  it('empty space also opens the folder on display in Explorer', () => {
    expect(shown(menuFor(null, ctx))).toEqual(['새 폴더', '파일 올리기…', '폴더 올리기…', '—', '이 폴더를 탐색기에서 열기'])
  })

  it('the favourites view: a folder of its own, a registered item, a missing one, several, empty space', () => {
    const f = { mounted: true, received: true, targets }
    expect(shown(favMenuFor({ folders: 1, items: [], missing: 0 }, f))).toEqual(['열기', '이름 바꾸기', '다른 즐겨찾기 폴더로', '—', '즐겨찾기 폴더 지우기'])
    expect(shown(favMenuFor({ folders: 0, items: [file('a.jpg')], missing: 0 }, f))).toEqual([
      '열기',
      '원래 위치로 가기',
      '내려받기',
      '—',
      '탐색기에서 보기',
      '받은 폴더 열기',
      '—',
      '다른 즐겨찾기 폴더로',
      '즐겨찾기에서 빼기'
    ])
    expect(shown(favMenuFor({ folders: 0, items: [], missing: 1 }, f))).toEqual(['즐겨찾기에서 빼기'])
    const many = favMenuFor({ folders: 1, items: [file('a')], missing: 0 }, f)
    expect(shown(many)).toEqual(['내려받기', '—', '다른 즐겨찾기 폴더로', '즐겨찾기에서 빼기'])
    expect(many[0].enabled).toBe(false)
    expect(favMenuFor({ folders: 0, items: [file('a'), file('b')], missing: 0 }, f)[0].enabled).toBe(true)
    expect(shown(favMenuFor(null, f))).toEqual(['새 폴더'])
    expect(favMenuFor({ folders: 0, items: [file('setup.exe')], missing: 0 }, f)[0].enabled).toBe(false)
  })

  it('reads a chosen id', () => {
    expect(menuChoice('open')).toEqual({ action: 'open', arg: null })
    expect(menuChoice('favAdd:top')).toEqual({ action: 'favAdd', arg: 'top' })
    expect(menuChoice('favMove:f1')).toEqual({ action: 'favMove', arg: 'f1' })
  })

  it('tooltips of the row buttons', () => {
    expect(revealTitle('X:', true)).toBe('탐색기에서 보기 (X:)')
    expect(revealTitle('X:', false)).toBe('X: 가 연결되어 있지 않습니다')
    expect(receivedTitle('C:\\받기')).toBe('받은 폴더 열기 — C:\\받기')
  })

  it('every menu passes the check of the main process', async () => {
    const { menuChoicesOk } = await import('../src/shared/menuChoices')
    expect(menuChoicesOk(menuFor([file('a.txt')], ctx))).toBe(true)
    expect(menuChoicesOk(menuFor(null, ctx))).toBe(true)
    expect(menuChoicesOk(favMenuFor({ folders: 1, items: [], missing: 0 }, ctx))).toBe(true)
    // No folder to put it in (never the case: the top is always a target) dims the line rather than breaking the menu.
    expect(menuChoicesOk(menuFor([file('a.txt')], { ...ctx, targets: [] }))).toBe(true)
  })
})
