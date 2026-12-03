// The picker's [새 폴더] (spec 6): a folder made in the vault at once, unless one with the same name already exists.
import type { RcCaller } from '../rclone/client'
import { buildMkdir } from '../rclone/commands'
import { pairKey } from '../transfer/names'
import { listFs } from './mount'

export const FOLDER_NAME_EMPTY = '폴더 이름을 입력해 주세요.'
export const FOLDER_NAME_BAD = '폴더 이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
export const FOLDER_NAME_LONG = '폴더 이름은 200자를 넘을 수 없습니다.'

export const NAME_EMPTY = '이름을 입력해 주세요.'
export const NAME_BAD = '이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
export const NAME_LONG = '이름은 200자를 넘을 수 없습니다.'

/** Trimmed name or throws: checkFolderName's texts for a folder, NAME_* for a file (same rules). */
export function checkName(name: unknown, isDir: boolean): string {
  if (isDir) return checkFolderName(name)
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw new Error(NAME_EMPTY)
  if (/[\\/]/.test(n) || n === '.' || n === '..') throw new Error(NAME_BAD)
  if ([...n].length > 200) throw new Error(NAME_LONG)
  return n
}

/** Trimmed name, or throws one of the three. */
export function checkFolderName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw new Error(FOLDER_NAME_EMPTY)
  if (/[\\/]/.test(n) || n === '.' || n === '..') throw new Error(FOLDER_NAME_BAD)
  if ([...n].length > 200) throw new Error(FOLDER_NAME_LONG)
  return n
}

/**
 * Lists `parent` (folders only) on `fs`; a folder whose name pairs (pairKey) with `name` is returned as existed;
 * otherwise the folder is made. `name` must have passed checkFolderName.
 */
export async function makeVaultFolder(o: {
  rc: RcCaller
  fs: string
  parent: string
  name: string
  protectedRemotes: string[]
}): Promise<{ path: string; existed: boolean }> {
  const key = pairKey(o.name)
  // A parent that does not exist yet has no folders: mkdir makes it with the new one.
  const list = await listFs(o.rc, o.fs, o.parent, true).catch((e) => {
    if (/directory not found/i.test(String(e?.message ?? e))) return []
    throw e
  })
  const same = list.find((e) => e.isDir && pairKey(e.name) === key)
  if (same) return { path: same.path, existed: true }
  const remote = o.parent ? `${o.parent.replace(/\/+$/, '')}/${o.name}` : o.name
  const cmd = buildMkdir({ fs: o.fs, remote, protectedRemotes: o.protectedRemotes })
  await o.rc(cmd.path, cmd.params)
  return { path: remote, existed: false }
}
