// Texts and small pure helpers of the vault screen's new-folder, rename and move dialogs.
import type { MoveResult } from '../../../shared/types'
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
