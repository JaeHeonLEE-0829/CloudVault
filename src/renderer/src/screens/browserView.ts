// Texts and small pure helpers of the vault screen's new-folder, rename and move dialogs.
import type { DirEntry, MoveResult, ThumbItem, ThumbResult } from '../../../shared/types'
import { withRo } from '../../../shared/josa'
import { showsOnX, thumbKind, THUMB_LARGE_CSS, THUMB_SMALL_CSS } from '../../../shared/vaultNames'
import { directKind } from '../../../main/vault/thumbRules'
import { formatBytes, formatCount } from '../format'

/** A vault folder path as the screens write it: '' is the top of the vault. */
export const folderLabel = (path: string): string => (path === '' ? '보관함 맨 위' : path)

export const RENAME_TITLE = '이름 바꾸기'
export const MOVE_TITLE = '옮길 곳 고르기'
export const NEW_FOLDER_NAME = '새 폴더'

/** What the rename box selects first: a file's name up to its last '.', when that is not the first character; else all. */
export function stemRange(name: string, isDir: boolean): [number, number] {
  const dot = isDir ? -1 : name.lastIndexOf('.')
  return [0, dot > 0 ? dot : name.length]
}

// The particle rule lives in src/shared/josa.ts (the trash view and the main process use it too).
export { withRo }

/** '‘<folder>’로 n개를 옮깁니다.' (with the particle that fits the folder; the top is '‘보관함’으로'). */
export function moveLine(folder: string, count: number): string {
  return `${withRo(folder)} ${formatCount(count)}개를 옮깁니다.`
}

/** 'a.jpg', or 'a.jpg 외 2개'. */
export function itemsLabel(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names[0]} 외 ${formatCount(names.length - 1)}개`
}

/** 'n개 고름'. */
export function pickedLine(count: number): string {
  return `${formatCount(count)}개 고름`
}

/**
 * The status line while rows are picked: 'n개 고름 · <their sizes added>'. The size is left out when a folder is picked
 * (what it holds is not counted here) or a size is not known.
 */
export function selectionSummary(items: readonly { isDir: boolean; size: number }[]): string {
  const count = pickedLine(items.length)
  let bytes = 0
  for (const i of items) {
    if (i.isDir || !Number.isFinite(i.size) || i.size < 0) return count
    bytes += i.size
  }
  return `${count} · ${formatBytes(bytes)}`
}

/** Beside the move dialog's button while two or more items go one by one: how many are done (never above the total). */
export function movingText(done: number, total: number): string {
  return `옮기는 중… ${formatCount(Math.min(done, total))} / 총 ${formatCount(total)}개`
}

/** The height of one row of the lists (the folder's, the results' and the trash view's) for a list font size, in px. */
export function rowHeightFor(listFontPx: 13 | 14 | 16): 34 | 38 {
  return listFontPx >= 16 ? 38 : 34
}

/** spec 9: shown under the list when a move did not take everything. */
export function partialMoveLine(r: Pick<MoveResult, 'moved' | 'total'> & { failed: NonNullable<MoveResult['failed']> }): string {
  return `${formatCount(r.total)}개 중 ${formatCount(r.moved)}개를 옮겼습니다. 옮기지 못한 것: ${r.failed.name} — ${r.failed.error}`
}

/** How long the mouse rests on an item before its preview shows (v13.3 P1: 400 → 150; the stored picture shows at once). */
export const HOVER_MS = 150
/**
 * How long it rests before the sharp picture is asked for (v13.3 P1): a pointer sweeping over tiles faster than this
 * starts no Drive read; a request whose item was left before it started is dropped (hoverPreview.ts).
 */
export const SHARP_AFTER_MS = 100

/** The css box of a picture of `width` × `height` shown at a preview of `size`: its long side `size`, its shape kept. */
export function previewBox(width: number, height: number, size: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: size, height: size }
  const f = size / Math.max(width, height)
  return { width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)) }
}
/** A pause in scrolling before the rows then in view are asked for thumbnails. */
export const THUMB_WANT_DELAY_MS = 150

/** The css size thumbnails are asked for: the tile size in the icon view, else the list's 32. */
export const thumbCss = (tile: number | undefined): number => tile ?? THUMB_SMALL_CSS

/** Whether a result was made for the size asked for now (a late one made for the old size is not shown). */
export const takesThumb = (r: Pick<ThumbResult, 'css'>, tile: number | undefined): boolean => r.css === thumbCss(tile)

/** The renderer map's key: the file's path, size and modTime, and the css size the thumbnail is made for. */
export const thumbKey = (e: { path: string; size: number; modTime: string }, css: number = THUMB_SMALL_CSS): string => `${e.path}
${e.size}
${e.modTime}
${css}`

/** How many thumbnails the renderer keeps for one folder visit. */
export const THUMB_MAP_MAX = 600

/**
 * The thumbnail map cut to `max` entries: the oldest (insertion order) go first, never one whose key is in `keep` (the
 * rows in view), so it may stay above `max` while more than that are in view. Returns `map` itself when it fits.
 */
export function capThumbs<V>(map: ReadonlyMap<string, V>, keep: ReadonlySet<string>, max: number = THUMB_MAP_MAX): ReadonlyMap<string, V> {
  let excess = map.size - max
  if (excess <= 0) return map
  const out = new Map<string, V>()
  for (const [k, v] of map) {
    if (excess > 0 && !keep.has(k)) excess--
    else out.set(k, v)
  }
  return out
}

/**
 * Whether a thumbnail can be asked for now (v13.2): a file of a kind thumbKind knows that the app reads straight from
 * rclone (the same rule the main process's scheduler uses: directKind) needs no drive; every other kind needs the
 * drive connected (mounted) and a name on it.
 */
export function thumbAskable(e: Pick<DirEntry, 'name' | 'path' | 'size' | 'isDir'>, mounted: boolean): boolean {
  if (e.isDir || thumbKind(e.name) === null) return false
  return directKind(e.name, e.size) || (mounted && showsOnX(e.path))
}

/** The visible entries to ask a small thumbnail for: askable files (thumbAskable), not yet answered (by thumbKey). */
export function thumbWants(
  visible: readonly DirEntry[],
  known: ReadonlyMap<string, string | null>,
  css: number = THUMB_SMALL_CSS,
  mounted: boolean = true
): ThumbItem[] {
  const out: ThumbItem[] = []
  for (const e of visible) {
    if (!thumbAskable(e, mounted) || known.has(thumbKey(e, css))) continue
    out.push({ path: e.path, size: e.size, modTime: e.modTime })
  }
  return out
}

/** Whether a want must go to the main process: always when it names rows; an empty one only when the last sent was not empty. */
export function shouldSendWants(items: readonly ThumbItem[], lastSentEmpty: boolean): boolean {
  return items.length > 0 || !lastSentEmpty
}

/** Where the preview box (`box` px square, the picture plus its frame) goes: 16 px right of and below the cursor, flipped left / up when it would leave the window, never nearer than 8 px to an edge. */
export function previewPlace(
  cursor: { x: number; y: number },
  view: { width: number; height: number },
  box: number = THUMB_LARGE_CSS + 8
): { left: number; top: number } {
  const place = (at: number, size: number): number => {
    let v = at + 16
    if (v + box + 8 > size) v = at - 16 - box
    return Math.max(8, v)
  }
  return { left: place(cursor.x, view.width), top: place(cursor.y, view.height) }
}

/**
 * The css size the preview picture is shown at (v13.1 A1): the chosen size, but never more than the window has room for
 * (8 px to each edge, and the box's own 8 px frame), so the box never leaves the window. Never below 64.
 */
export function previewShown(css: number, view: { width: number; height: number }): number {
  const room = Math.min(view.width, view.height) - 16 - 8
  return Math.max(64, Math.min(css, room))
}

/**
 * What a wheel step does while a folder's preview shows picture `index` of `count` (v13.1 A2, v13.8 A): down = next, up =
 * previous, and the pictures go round (the one after the last is the first, the one before the first is the last), so the
 * wheel never closes the preview and the list does not scroll in either case. One picture only: nothing moves ('stay').
 * No movement (deltaY 0) is left to the page.
 */
export function folderWheel(index: number, count: number, deltaY: number): 'pass' | 'next' | 'prev' | 'stay' {
  if (deltaY === 0 || !Number.isFinite(deltaY)) return 'pass'
  if (count <= 1) return 'stay'
  return deltaY > 0 ? 'next' : 'prev'
}

/** The `1 / 4` mark of a folder preview that has more than one picture; null for a single one. */
export const folderPreviewMark = (index: number, count: number): string | null => (count > 1 ? `${index + 1} / ${count}` : null)

/**
 * What to do about the control that last had the keyboard focus in the list screen, checked after every render:
 * 'keep' (it still has the focus, or a hidden screen / an open dialog makes this the wrong moment: look again next
 * render), 'focus' (it is gone, disabled or no longer focused, and the focus is on nothing: give it to the list) or
 * 'forget' (it lost the focus but the user has put it somewhere else meanwhile: leave it).
 * `dialogOpen` is asked last: it is a document query, and most renders end before it.
 */
export function listFocusAction(p: {
  controlGone: boolean
  controlDisabled: boolean
  controlFocused: boolean
  focusOnNothing: boolean
  dialogOpen: () => boolean
  onDisplay: boolean
}): 'keep' | 'focus' | 'forget' {
  if (!p.onDisplay) return 'keep'
  // A button that has just been disabled keeps the focus until the browser moves it, later: not lost yet.
  if (p.controlFocused) return 'keep'
  if (p.dialogOpen()) return 'keep'
  return p.focusOnNothing ? 'focus' : 'forget'
}

/** One row of the list at the largest list font, in px: what a page scroll keeps in view when no row height is given. */
export const LIST_ROW_PX = 38

/**
 * Where Space / Shift+Space scroll the focused list box to (scrollTop): a page (the visible height minus one row of
 * `rowHeight`) down or up, clamped to the content; null for any other key and for Ctrl, Alt or Meta. The arrow,
 * Home / End and page keys select instead (arrowTarget).
 */
export function listScrollTarget(k: {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  scrollTop: number
  viewHeight: number
  contentHeight: number
  rowHeight?: number
}): number | null {
  if (k.ctrlKey || k.altKey || k.metaKey) return null
  if (k.key !== ' ') return null
  const max = Math.max(0, k.contentHeight - k.viewHeight)
  const row = k.rowHeight ?? LIST_ROW_PX
  const page = Math.max(row, k.viewHeight - row)
  const to = k.shiftKey ? k.scrollTop - page : k.scrollTop + page
  return Math.min(max, Math.max(0, to))
}

/**
 * The item a navigation key moves the selection to (an index into the `count` items shown `columns` to a row; the list
 * is 1 column), or null for any other key or no items. Up / Down go a row, Left / Right one item (only with several
 * columns), Home / End the ends, PageUp / PageDown `pageItems` (at least a row); clamped. No current item (`index` null)
 * starts at the first item, End at the last.
 */
export function arrowTarget(p: {
  key: string
  index: number | null
  count: number
  columns: number
  pageItems: number
  /**
   * v13.10 B: grouped lines (headers between them, a group starting a new line): the item `lines` lines away from
   * `index` (groupView.stepLines). Up / Down go one line, PageUp / PageDown `pageItems / columns` lines.
   */
  vstep?: (index: number, lines: number) => number
}): number | null {
  const { key, index, count, columns } = p
  if (count <= 0) return null
  if (p.vstep !== undefined && index !== null) {
    const page = Math.max(1, Math.floor(p.pageItems / Math.max(1, columns)))
    if (key === 'ArrowUp') return p.vstep(index, -1)
    if (key === 'ArrowDown') return p.vstep(index, 1)
    if (key === 'PageUp') return p.vstep(index, -page)
    if (key === 'PageDown') return p.vstep(index, page)
  }
  let step: number
  switch (key) {
    case 'ArrowUp':
      step = -columns
      break
    case 'ArrowDown':
      step = columns
      break
    case 'ArrowLeft':
      if (columns <= 1) return null
      step = -1
      break
    case 'ArrowRight':
      if (columns <= 1) return null
      step = 1
      break
    case 'PageUp':
      step = -Math.max(columns, p.pageItems)
      break
    case 'PageDown':
      step = Math.max(columns, p.pageItems)
      break
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
  if (index === null) return 0
  return Math.min(count - 1, Math.max(0, index + step))
}

/** The scrollTop that brings the row [rowTop, rowTop + rowHeight) into the view with the least movement. */
export function scrollToShow(scrollTop: number, viewHeight: number, rowTop: number, rowHeight: number): number {
  if (rowTop < scrollTop) return rowTop
  if (rowTop + rowHeight > scrollTop + viewHeight) return rowTop + rowHeight - viewHeight
  return scrollTop
}

/**
 * Where the kind badge of a thumbnail goes (v13 A4): the bottom-left corner of the picture itself, which is drawn
 * whole inside a square box (object-fit: contain). In percent of the box, from its left and its bottom edge.
 */
export function badgeInset(naturalWidth: number, naturalHeight: number): { left: number; bottom: number } {
  if (!(naturalWidth > 0) || !(naturalHeight > 0)) return { left: 0, bottom: 0 }
  const round = (v: number): number => Math.round(v * 10) / 10
  if (naturalWidth >= naturalHeight) return { left: 0, bottom: round((1 - naturalHeight / naturalWidth) * 50) }
  return { left: round((1 - naturalWidth / naturalHeight) * 50), bottom: 0 }
}

/** The pictures on a folder's tile (v13 A5): by folder path; an empty list is a folder known to have none. */
export type FolderPreviews = ReadonlyMap<string, readonly ThumbItem[]>

/** How many folders one question to the main process names. */
export const PREVIEW_ASK_MAX = 200

/** The folders in view whose pictures are not known yet (vault folders only: a path with a backslash is none). */
export function previewWants(visible: readonly DirEntry[], known: FolderPreviews): string[] {
  const out: string[] = []
  for (const e of visible) {
    if (!e.isDir || e.path.includes(String.fromCharCode(92)) || known.has(e.path)) continue
    out.push(e.path)
    if (out.length >= PREVIEW_ASK_MAX) break
  }
  return out
}

/** Forgets the pictures of folders the app changed; the same map when it holds none of them. */
export function dropPreviews(known: FolderPreviews, folders: readonly string[]): FolderPreviews {
  if (!folders.some((f) => known.has(f))) return known
  const next = new Map(known)
  for (const f of folders) next.delete(f)
  return next
}

/** The pictures of the folders in view as entries of their own: what thumbnails are asked for, after the files in view. */
export function previewEntries(visible: readonly DirEntry[], known: FolderPreviews): DirEntry[] {
  const out: DirEntry[] = []
  for (const e of visible) {
    if (!e.isDir) continue
    for (const item of known.get(e.path) ?? []) {
      out.push({ name: item.path.slice(item.path.lastIndexOf('/') + 1), path: item.path, isDir: false, size: item.size, modTime: item.modTime })
    }
  }
  return out
}
