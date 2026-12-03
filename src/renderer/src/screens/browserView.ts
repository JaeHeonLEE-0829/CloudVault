// Texts and small pure helpers of the vault screen's new-folder, rename and move dialogs.
import type { DirEntry, MoveResult, ThumbItem } from '../../../shared/types'
import { showsOnX, thumbKind, THUMB_LARGE_CSS } from '../../../shared/vaultNames'
import { formatCount } from '../format'
import { ROOT_LABEL } from './pickerView'

export const RENAME_TITLE = '이름 바꾸기'
export const MOVE_TITLE = '옮길 곳 고르기'
export const NEW_FOLDER_NAME = '새 폴더'

/** What the rename box selects first: a file's name up to its last '.', when that is not the first character; else all. */
export function stemRange(name: string, isDir: boolean): [number, number] {
  const dot = isDir ? -1 : name.lastIndexOf('.')
  return [0, dot > 0 ? dot : name.length]
}

/** '‘<folder | 보관함 맨 위>’로 n개를 옮깁니다.' */
export function moveLine(folder: string, count: number): string {
  return `‘${folder === '' ? ROOT_LABEL : folder}’로 ${formatCount(count)}개를 옮깁니다.`
}

/** 'a.jpg', or 'a.jpg 외 2개'. */
export function itemsLabel(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names[0]} 외 ${formatCount(names.length - 1)}개`
}

/** 'n개 고름'. */
export function pickedLine(count: number): string {
  return `${formatCount(count)}개 고름`
}

/** spec 9: shown under the list when a move did not take everything. */
export function partialMoveLine(r: Required<MoveResult>): string {
  return `${formatCount(r.total)}개 중 ${formatCount(r.moved)}개를 옮겼습니다. 옮기지 못한 것: ${r.failed.name} — ${r.failed.error}`
}

/** How long the mouse stays on a row before its large thumbnail is asked for. */
export const HOVER_MS = 400
/** A pause in scrolling before the rows then in view are asked for thumbnails. */
export const THUMB_WANT_DELAY_MS = 150

export const thumbKey = (e: { path: string; size: number; modTime: string }): string => `${e.path}
${e.size}
${e.modTime}`

/** The visible entries to ask a small thumbnail for: files thumbKind knows, that show on X:, not yet answered (by thumbKey). */
export function thumbWants(visible: readonly DirEntry[], known: ReadonlyMap<string, string | null>): ThumbItem[] {
  const out: ThumbItem[] = []
  for (const e of visible) {
    if (e.isDir || thumbKind(e.name) === null || !showsOnX(e.path) || known.has(thumbKey(e))) continue
    out.push({ path: e.path, size: e.size, modTime: e.modTime })
  }
  return out
}

/** Whether a want must go to the main process: always when it names rows; an empty one only when the last sent was not empty. */
export function shouldSendWants(items: readonly ThumbItem[], lastSentEmpty: boolean): boolean {
  return items.length > 0 || !lastSentEmpty
}

/** Where the preview box (`box` px square) goes: 16 px right of and below the cursor, flipped left / up when it would leave the window, never nearer than 8 px to an edge. */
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
 * What to do about the control that last had the keyboard focus in the list screen, checked after every render:
 * 'keep' (it is still there, or a dialog / a hidden screen makes this the wrong moment: look again next render),
 * 'focus' (it went away and the focus is on nothing: give it to the list) or 'forget' (it went away but the user
 * has put the focus somewhere else meanwhile: leave it).
 */
export function listFocusAction(p: {
  controlGone: boolean
  focusOnNothing: boolean
  dialogOpen: boolean
  onDisplay: boolean
}): 'keep' | 'focus' | 'forget' {
  if (!p.controlGone || p.dialogOpen || !p.onDisplay) return 'keep'
  return p.focusOnNothing ? 'focus' : 'forget'
}
