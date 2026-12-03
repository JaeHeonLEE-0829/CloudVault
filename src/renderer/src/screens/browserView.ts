// Texts and small pure helpers of the vault screen's new-folder, rename and move dialogs.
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
