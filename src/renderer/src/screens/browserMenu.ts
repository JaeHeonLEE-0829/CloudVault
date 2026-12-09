// Which context-menu items and keys apply in the vault list (pure; the main process shows the menu).
import { isExecutableName } from '../../../shared/vaultNames'
import type { MenuChoice } from '../../../shared/types'
import { FAV_ADD, FAV_DELETE_FOLDER, FAV_MOVE_TO, FAV_ORIGIN, FAV_REMOVE } from './favoritesView'

export type MenuAction =
  | 'open'
  | 'download'
  | 'rename'
  | 'move'
  | 'delete'
  | 'newFolder'
  | 'uploadFiles'
  | 'uploadFolders'
  // v13: show in Explorer (an item, or the folder on display), open where it was downloaded to, favourites.
  | 'reveal'
  | 'revealFolder'
  | 'received'
  | 'favAdd'
  | 'favRemove'
  | 'favMove'
  | 'origin'
export type MenuEntry = { id: MenuAction; label: string; enabled: boolean }

const entry = (id: MenuAction, label: string, enabled = true): MenuEntry => ({ id, label, enabled })
const LINE: MenuChoice = { id: '', label: '', enabled: false, separator: true }

export const REVEAL = '탐색기에서 보기'
export const REVEAL_FOLDER = '이 폴더를 탐색기에서 열기'
export const RECEIVED = '받은 폴더 열기'

/** The tooltip of a row's [탐색기에서 보기]: with the drive it goes through, or why it can not be used. */
export function revealTitle(letter: string, mounted: boolean): string {
  return mounted ? `${REVEAL} (${letter})` : `${letter} 가 연결되어 있지 않습니다`
}

/** The tooltip of a row's [받은 폴더 열기]: with the folder on this PC. */
export function receivedTitle(folder: string): string {
  return `${RECEIVED} — ${folder}`
}

/**
 * What the menus of v13 need to know beside the picked rows. `mounted`: the app's drive is connected. `received`:
 * the one picked item has a place it was downloaded to. `starred`: how many of the picked items are favourites.
 * `targets`: where a favourite can be put (the top first; favoritesView.favTargets).
 */
export type MenuContext = {
  mounted: boolean
  received: boolean
  starred: 'all' | 'some' | 'none'
  targets: readonly { id: string; label: string }[]
}

/** A chosen menu id as the action and what it names (`favAdd:<folder>`, `favMove:<folder>`). */
export function menuChoice(id: string): { action: MenuAction; arg: string | null } {
  const cut = id.indexOf(':')
  return cut < 0 ? { action: id as MenuAction, arg: null } : { action: id.slice(0, cut) as MenuAction, arg: id.slice(cut + 1) }
}

const targetsMenu = (action: 'favAdd' | 'favMove', label: string, targets: MenuContext['targets']): MenuChoice => ({
  id: action,
  label,
  enabled: targets.length > 0,
  ...(targets.length > 0 ? { submenu: targets.map((t) => ({ id: `${action}:${t.id}`, label: t.label, enabled: true })) } : {})
})

/** The favourites lines of a menu over vault items: add (into which folder), and take out when any is registered. */
function favLines(ctx: MenuContext): MenuChoice[] {
  const lines: MenuChoice[] = []
  if (ctx.starred !== 'all') lines.push(targetsMenu('favAdd', FAV_ADD, ctx.targets))
  if (ctx.starred !== 'none') lines.push(entry('favRemove', FAV_REMOVE))
  return lines
}

/**
 * spec 4: over the picked rows (one or several), or over empty space (null). With `ctx` (v13): the lines to show an
 * item in Explorer, to open where it was downloaded to, and for the favourites.
 */
export function menuFor(picked: readonly { name: string; isDir: boolean }[] | null): MenuEntry[]
export function menuFor(picked: readonly { name: string; isDir: boolean }[] | null, ctx: MenuContext): MenuChoice[]
export function menuFor(picked: readonly { name: string; isDir: boolean }[] | null, ctx?: MenuContext): MenuChoice[] {
  if (ctx !== undefined) {
    if (picked === null || picked.length === 0) {
      return [...menuFor(null), LINE, entry('revealFolder', REVEAL_FOLDER, ctx.mounted)]
    }
    if (picked.length > 1) {
      return [entry('download', '내려받기'), LINE, ...favLines(ctx), LINE, entry('move', '옮기기'), entry('delete', '삭제')]
    }
    const [open, download, rename, move, del] = menuFor(picked)
    return [
      open,
      download,
      LINE,
      entry('reveal', REVEAL, ctx.mounted),
      entry('received', RECEIVED, ctx.received),
      LINE,
      ...favLines(ctx),
      LINE,
      rename,
      move,
      del
    ]
  }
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

/**
 * The menu of the favourites view: over picked lines, or over empty space (null). `folders`: how many of the picked
 * lines are folders of the favourites; `items`: the registered vault items among them, `missing` of which are not in
 * the vault any more (those can only be taken out).
 */
export function favMenuFor(
  picked: { folders: number; items: readonly { name: string; isDir: boolean }[]; missing: number } | null,
  ctx: Pick<MenuContext, 'mounted' | 'received' | 'targets'>
): MenuChoice[] {
  if (picked === null || picked.folders + picked.items.length + picked.missing === 0) return [entry('newFolder', '새 폴더')]
  const total = picked.folders + picked.items.length + picked.missing
  const moveTo = targetsMenu('favMove', FAV_MOVE_TO, ctx.targets)
  if (total === 1 && picked.folders === 1) {
    return [entry('open', '열기'), entry('rename', '이름 바꾸기'), moveTo, LINE, { id: 'favRemove', label: FAV_DELETE_FOLDER, enabled: true }]
  }
  if (total === 1 && picked.missing === 1) return [entry('favRemove', FAV_REMOVE)]
  if (total === 1) {
    const one = picked.items[0]
    return [
      entry('open', '열기', one.isDir || !isExecutableName(one.name)),
      entry('origin', FAV_ORIGIN),
      entry('download', '내려받기'),
      LINE,
      entry('reveal', REVEAL, ctx.mounted),
      entry('received', RECEIVED, ctx.received),
      LINE,
      moveTo,
      entry('favRemove', FAV_REMOVE)
    ]
  }
  return [entry('download', '내려받기', picked.items.length > 0 && picked.folders === 0 && picked.missing === 0), LINE, moveTo, entry('favRemove', FAV_REMOVE)]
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
