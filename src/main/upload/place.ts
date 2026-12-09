// Where the upload dialogs start (v13 B4): the PC folder of the last pick in '올릴 파일 고르기' / '올릴 폴더 고르기',
// while the setting 마지막으로 올린 위치 기억 is on. Pure rules; the main process shows the dialogs (index.ts).
import path from 'node:path'

/**
 * The folder a pick came from: the folder that holds the first picked file or folder. Undefined for a pick that names
 * nothing, or a drive's root (it has no folder above it: the dialog then starts in the root itself).
 */
export function pickedSourceDir(paths: readonly string[]): string | undefined {
  const first = paths[0]
  if (typeof first !== 'string' || first === '') return undefined
  const dir = path.win32.dirname(first)
  return dir === '' || dir === '.' ? undefined : dir
}

/**
 * The dialog's starting folder: the remembered one while the setting is on and the folder is still there, else none
 * (the system's own choice). `isDir` says whether a path is a folder now.
 */
export function uploadDialogStart(remember: boolean, last: string | undefined, isDir: (p: string) => boolean): string | undefined {
  if (!remember || typeof last !== 'string' || last === '') return undefined
  try {
    return isDir(last) ? last : undefined
  } catch {
    return undefined
  }
}

/**
 * Where the right-click picker's folder tree starts: the vault folder of the last confirmed upload while the setting
 * is on and it is a vault path, else the top (''). The remembered folder itself is kept either way.
 */
export function pickerStartFolder(remember: boolean, last: unknown, isVaultPath: (p: unknown) => p is string): string {
  return remember && isVaultPath(last) ? last : ''
}
