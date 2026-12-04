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
