// Which context-menu items and keys apply in the vault list (pure; the main process shows the menu).
import { isExecutableName } from '../../../shared/vaultNames'

export type MenuAction = 'open' | 'download' | 'rename' | 'move' | 'delete' | 'newFolder' | 'uploadFiles' | 'uploadFolders'
export type MenuEntry = { id: MenuAction; label: string; enabled: boolean }

const entry = (id: MenuAction, label: string, enabled = true): MenuEntry => ({ id, label, enabled })

/** spec 4: over the picked rows (one or several), or over empty space (null). */
export function menuFor(picked: readonly { name: string; isDir: boolean }[] | null): MenuEntry[] {
  if (picked === null || picked.length === 0) {
    return [entry('newFolder', '새 폴더'), entry('uploadFiles', '파일 올리기…'), entry('uploadFolders', '폴더 올리기…')]
  }
  if (picked.length > 1) {
    return [entry('download', '내려받기'), entry('move', '옮기기'), entry('delete', '삭제')]
  }
  const one = picked[0]
  return [
    entry('open', '열기', one.isDir || !isExecutableName(one.name)),
    entry('download', '내려받기'),
    entry('rename', '이름 바꾸기'),
    entry('move', '옮기기'),
    entry('delete', '삭제')
  ]
}

/** 올리기 ▾ (spec 5). */
export function uploadMenu(): MenuEntry[] {
  return [entry('uploadFiles', '파일…'), entry('uploadFolders', '폴더…')]
}

export type KeyAction = 'open' | 'rename' | 'delete' | 'selectAll' | 'clear'

/**
 * spec 2: Enter (one picked) open, F2 (one) rename, Delete (any) delete, Ctrl+A select all (not with Shift), Escape clear;
 * Alt and others null.
 */
export function keyAction(
  e: { key: string; ctrlKey: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  pickedCount: number
): KeyAction | null {
  if (e.altKey) return null
  const mod = e.ctrlKey || e.metaKey === true
  if (mod) return e.key.toLowerCase() === 'a' && e.shiftKey !== true ? 'selectAll' : null
  switch (e.key) {
    case 'Enter':
      return pickedCount === 1 ? 'open' : null
    case 'F2':
      return pickedCount === 1 ? 'rename' : null
    case 'Delete':
      return pickedCount >= 1 ? 'delete' : null
    case 'Escape':
      return 'clear'
    default:
      return null
  }
}
