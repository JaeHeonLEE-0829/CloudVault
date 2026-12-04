// The picker's [새 폴더] (spec 6): a folder made in the vault at once, unless one with the same name already exists.
import type { RcCaller } from '../rclone/client'
import { buildMkdir } from '../rclone/commands'
import { pairKey } from '../transfer/names'
import { listFs } from './mount'
import { sameNameText, sameNameTaken } from './changeRules'

export const FOLDER_NAME_EMPTY = '폴더 이름을 입력해 주세요.'
export const FOLDER_NAME_BAD = '폴더 이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
export const FOLDER_NAME_LONG = '폴더 이름은 200자를 넘을 수 없습니다.'

export const NAME_EMPTY = '이름을 입력해 주세요.'
export const NAME_BAD = '이름에 / 나 \\ 는 쓸 수 없고, . 이나 .. 만으로는 만들 수 없습니다.'
export const NAME_LONG = '이름은 200자를 넘을 수 없습니다.'

type NameTexts = { empty: string; bad: string; long: string }

/** The one set of rules for a folder's or a file's name; only the texts differ. Returns the trimmed name or throws. */
function check(name: unknown, t: NameTexts): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw new Error(t.empty)
  // A control character (U+0000-U+001F, U+007F) inside a name cannot be typed on purpose; it is refused with the
  // same text as the other names that cannot be used.
  // eslint-disable-next-line no-control-regex
  if (/[\\/\u0000-\u001f\u007f]/.test(n) || n === '.' || n === '..') throw new Error(t.bad)
  if ([...n].length > 200) throw new Error(t.long)
  return n
}

/** Trimmed name, or throws one of the three. */
export function checkFolderName(name: unknown): string {
  return check(name, { empty: FOLDER_NAME_EMPTY, bad: FOLDER_NAME_BAD, long: FOLDER_NAME_LONG })
}

/** Trimmed name or throws: the folder texts for a folder, NAME_* for a file (same rules). */
export function checkName(name: unknown, isDir: boolean): string {
  return isDir ? checkFolderName(name) : check(name, { empty: NAME_EMPTY, bad: NAME_BAD, long: NAME_LONG })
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

/**
 * The vault screen's [new folder here] (spec 7): lists `parent` on `fs` (files and folders; not found counts as empty);
 * a name that pairs with a listed one is refused, else the folder is made. `name` must have passed checkFolderName.
 */
export async function makeBrowserFolder(o: {
  rc: RcCaller
  fs: string
  parent: string
  name: string
  protectedRemotes: string[]
}): Promise<{ path: string }> {
  const list = await listFs(o.rc, o.fs, o.parent).catch((e) => {
    if (/directory not found/i.test(String(e?.message ?? e))) return []
    throw e
  })
  const taken = sameNameTaken(list, o.name)
  if (taken !== null) throw new Error(sameNameText(taken))
  const remote = o.parent ? `${o.parent.replace(/\/+$/, '')}/${o.name}` : o.name
  const cmd = buildMkdir({ fs: o.fs, remote, protectedRemotes: o.protectedRemotes })
  await o.rc(cmd.path, cmd.params)
  return { path: remote }
}
