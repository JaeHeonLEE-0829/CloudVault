// Which context-menu items and keys apply in the vault list (pure; the main process shows the menu).
import { isExecutableName } from '../../../shared/vaultNames'
import { LITE_QUALITIES, canMakeLiteCopy, isLiteSourceName } from '../../../shared/liteCopy'
import type { MenuChoice } from '../../../shared/types'
import { extractMenu } from '../../../shared/archiveNames'
import { menuLabel } from './extractView'
import { HIDE } from './hiddenView'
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
  // v13.5: the properties window (속성).
  | 'properties'
  // v13.7: extract the picked archives.
  | 'extract'
  // v13.19: a lightweight copy of a video (480p / 720p).
  | 'liteCopy'
  // v13.21: removes the lightweight copies linked to the picked videos (only when the folders have some).
  | 'liteDelete'
  // v13.11: a search result: its folder, with it selected there.
  | 'locate'
  // Hides the picked items on this PC (숨기기).
  | 'hide'
export type MenuEntry = { id: MenuAction; label: string; enabled: boolean }

const entry = (id: MenuAction, label: string, enabled = true): MenuEntry => ({ id, label, enabled })
const LINE: MenuChoice = { id: '', label: '', enabled: false, separator: true }

export const REVEAL = '탐색기에서 보기'
export const REVEAL_FOLDER = '이 폴더를 탐색기에서 열기'
export const RECEIVED = '받은 폴더 열기'
/** v13.5: the last line of every menu over items; over empty space it is the folder on display. */
export const PROPERTIES = '속성'
export const PROPERTIES_HERE = '이 폴더의 속성'
/** v13.11: the first line of the menu over search results. */
export const LOCATE = '보관함 위치로 이동'
/** v13.19: the submenu that makes a lightweight copy (one video, or v13.24 several picked videos / folders). */
export const LITE_COPY = '경량 사본 만들기'
/** v13.24: the same line while a lightweight copy batch is already running (shown disabled). */
export const LITE_COPY_BUSY = '경량 사본 만들기 (실행 중)'
export const LITE_COPY_QUALITY: Record<string, string> = { '480p': '480p — 가볍게', '720p': '720p — 더 선명하게' }
/** v13.21: removes the lightweight copies linked to the picked video(s); shown only when copies exist. */
export const LITE_DELETE = '경량 사본 지우기'

/**
 * v13.24: whether the menu offers a lightweight copy: one video whose copy name fits (v13.19), one folder (the videos
 * below it are scanned), or several picked rows that include at least one video or folder.
 */
function liteCopyOptions(picked: readonly { name: string; isDir: boolean; size?: number }[]): readonly string[] {
  if (picked.length === 0) return []
  if (picked.length === 1) {
    const one = picked[0]
    if (one.isDir) return LITE_QUALITIES
    const size = typeof one.size === 'number' ? one.size : 0
    return LITE_QUALITIES.filter((q) => canMakeLiteCopy(one.name, one.isDir, size, q))
  }
  // Several rows: a batch over the picked videos and folders tells per video what it skipped and why, so both
  // qualities are offered whenever at least one of them is a video or a folder.
  return picked.some((p) => p.isDir || isLiteSourceName(p.name, p.isDir)) ? LITE_QUALITIES : []
}

/** v13.24: while a batch runs the line is shown disabled (`busy`: ctx.liteRunning); otherwise the qualities apply. */
function liteCopyLines(picked: readonly { name: string; isDir: boolean; size?: number }[], busy = false): MenuChoice[] {
  const options = liteCopyOptions(picked)
  if (options.length === 0) return []
  return [
    {
      id: 'liteCopy',
      label: busy ? LITE_COPY_BUSY : LITE_COPY,
      enabled: !busy,
      submenu: options.map((q) => ({ id: `liteCopy:${q}`, label: LITE_COPY_QUALITY[q] ?? q, enabled: !busy }))
    }
  ]
}

/**
 * v13.21: `경량 사본 지우기` when the folders of the picked videos really have copies (`ctx.liteCopies` — counted by
 * main through 'vault:liteCopies'); nothing when they have none (or the count was not asked for).
 */
function liteDeleteLines(ctx: MenuContext): MenuChoice[] {
  return (ctx.liteCopies ?? 0) > 0 ? [entry('liteDelete', LITE_DELETE, true)] : []
}

/** v13.7: the line `압축 풀기…` above `속성` when every picked item is an archive; disabled (with the reason in its label) when it can not be extracted as picked. */
function extractLines(picked: readonly { name: string; isDir: boolean; path?: string }[]): MenuChoice[] {
  const m = extractMenu(picked.map((p) => ({ path: p.path ?? p.name, isDir: p.isDir })))
  return m.show ? [entry('extract', menuLabel(m.enabled, m.reason), m.enabled)] : []
}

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
  /** v13.11: the menu is over search results: [보관함 위치로 이동] leads it (for the item right-clicked). */
  results?: boolean
  /** v13.21: how many lightweight copies linked to the picked videos exist in their folders (0 or absent: no line). */
  liteCopies?: number
  /** v13.24: a lightweight copy batch (or cleanup) is running now: 경량 사본 만들기 is shown disabled with a note. */
  liteRunning?: boolean
  /** The picked items can be hidden (not inside a hidden folder: they are hidden already). */
  hide?: boolean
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

const hideLines = (ctx: Pick<MenuContext, 'hide'>): MenuChoice[] => (ctx.hide === true ? [entry('hide', HIDE)] : [])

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
export function menuFor(picked: readonly { name: string; isDir: boolean; path?: string; size?: number }[] | null): MenuEntry[]
export function menuFor(picked: readonly { name: string; isDir: boolean; path?: string; size?: number }[] | null, ctx: MenuContext): MenuChoice[]
export function menuFor(picked: readonly { name: string; isDir: boolean; path?: string; size?: number }[] | null, ctx?: MenuContext): MenuChoice[] {
  if (ctx !== undefined) {
    if (picked === null || picked.length === 0) {
      return [...menuFor(null), LINE, entry('revealFolder', REVEAL_FOLDER, ctx.mounted), LINE, entry('properties', PROPERTIES_HERE)]
    }
    const locate: MenuChoice[] = ctx.results === true ? [entry('locate', LOCATE), LINE] : []
    const liteBusy = ctx.liteRunning === true
    if (picked.length > 1) {
      return [
        ...locate,
        entry('download', '내려받기'),
        LINE,
        ...favLines(ctx),
        ...hideLines(ctx),
        LINE,
        entry('move', '옮기기'),
        entry('delete', '삭제'),
        ...liteCopyLines(picked, liteBusy),
        ...liteDeleteLines(ctx),
        LINE,
        ...extractLines(picked),
        entry('properties', PROPERTIES)
      ]
    }
    const [open, download, rename, move, del] = menuFor(picked)
    return [
      ...locate,
      open,
      download,
      ...liteCopyLines(picked, liteBusy),
      ...liteDeleteLines(ctx),
      LINE,
      entry('reveal', REVEAL, ctx.mounted),
      entry('received', RECEIVED, ctx.received),
      LINE,
      ...favLines(ctx),
      ...hideLines(ctx),
      LINE,
      rename,
      move,
      del,
      LINE,
      ...extractLines(picked),
      entry('properties', PROPERTIES)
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
  ctx: Pick<MenuContext, 'mounted' | 'received' | 'targets' | 'hide'>
): MenuChoice[] {
  if (picked === null || picked.folders + picked.items.length + picked.missing === 0) return [entry('newFolder', '새 폴더'), LINE, entry('properties', PROPERTIES_HERE)]
  const total = picked.folders + picked.items.length + picked.missing
  const moveTo = targetsMenu('favMove', FAV_MOVE_TO, ctx.targets)
  if (total === 1 && picked.folders === 1) {
    return [
      entry('open', '열기'),
      entry('rename', '이름 바꾸기'),
      moveTo,
      LINE,
      { id: 'favRemove', label: FAV_DELETE_FOLDER, enabled: true },
      LINE,
      entry('properties', PROPERTIES)
    ]
  }
  if (total === 1 && picked.missing === 1) return [entry('favRemove', FAV_REMOVE), LINE, entry('properties', PROPERTIES)]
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
      entry('favRemove', FAV_REMOVE),
      ...hideLines(ctx),
      LINE,
      entry('properties', PROPERTIES)
    ]
  }
  return [
    entry('download', '내려받기', picked.items.length > 0 && picked.folders === 0 && picked.missing === 0),
    LINE,
    moveTo,
    entry('favRemove', FAV_REMOVE),
    // Only vault items that are still there can be hidden, not the favourites' own folders.
    ...(picked.folders === 0 && picked.missing === 0 ? hideLines(ctx) : []),
    LINE,
    entry('properties', PROPERTIES)
  ]
}

/** 올리기 ▾ (spec 5). */
export function uploadMenu(): MenuEntry[] {
  return [entry('uploadFiles', '파일…'), entry('uploadFolders', '폴더…')]
}

export type KeyAction = 'open' | 'rename' | 'delete' | 'selectAll' | 'clear' | 'properties'

/**
 * spec 2: Enter (one picked) open, F2 (one) rename, Delete (any) delete, Ctrl+A select all (not with Shift), Escape clear,
 * Alt+Enter properties (any number picked, none = the folder on display); other Alt keys and others null.
 */
export function keyAction(
  e: { key: string; ctrlKey: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  pickedCount: number
): KeyAction | null {
  // Alt+Enter: the properties of what is picked (of the folder on display when nothing is). Other Alt keys are not ours.
  if (e.altKey) return e.key === 'Enter' && !e.ctrlKey && e.metaKey !== true && e.shiftKey !== true ? 'properties' : null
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

/**
 * v13.5 W3: the vault path to tell main when a menu is shown for exactly one item outside the folder view (search
 * results, the favourites) and it offers [탐색기에서 보기]: main then reads that item's folder into the drive. Otherwise
 * undefined (in the folder view the folder on display is warmed already).
 */
export function revealOfMenu(items: readonly MenuChoice[], over: readonly { path: string }[], folderView: boolean): string | undefined {
  if (folderView || over.length !== 1) return undefined
  const offers = items.some((i) => i.id === 'reveal' && i.enabled)
  return offers && !over[0].path.includes(String.fromCharCode(92)) ? over[0].path : undefined
}

/**
 * v13.5 F2: the menu of the favourites toolbar's [옮기기]: the same '다른 즐겨찾기 폴더로' choice as the right-click menu
 * (its folders are a submenu: there may be hundreds). `targets`: favoritesView.favTargets.
 */
export function favMoveMenu(targets: MenuContext['targets']): MenuChoice[] {
  return [targetsMenu('favMove', FAV_MOVE_TO, targets)]
}

/** v13.5 R3: what the window says while a click on show-in-Explorer / open-folder / open-file has not been answered. */
export const OPENING_EXPLORER = '탐색기를 여는 중…'
export const OPENING_FILE = '파일을 여는 중…'

/** The line for what is handed to Windows now (keys are 'reveal:<path>', 'folder:<path>', 'open:<path>'). */
export function shellBusyText(keys: readonly string[]): string {
  return keys.some((k) => k.startsWith('reveal:') || k.startsWith('folder:')) ? OPENING_EXPLORER : OPENING_FILE
}
