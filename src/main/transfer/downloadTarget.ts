// Where an asked-for download goes: straight into the folder the user chose in the settings, or after asking. Never
// into the vault's own drive: what lands there is uploaded into the vault again (spec 3.1 A90).
import { win32 } from 'node:path'
import { driveLetter } from '../../shared/vaultNames'

/** Shown when a folder for downloads lies on the vault's drive. `letter`: the drive as the user knows it ('X:'). */
export const INSIDE_MOUNT = (letter: string): string =>
  `${letter} 드라이브 안의 폴더로는 받을 수 없습니다. 받은 파일이 다시 보관함으로 올라갑니다. 다른 폴더를 골라 주세요.`

/** A Windows path without the long-path prefix: '\\?\X:\a' -> 'X:\a'. */
const plain = (p: string): string => p.trim().replace(/^\\\\\?\\(?!UNC\\)/i, '')

/**
 * Whether folder `dir` lies on the vault's drive: only the letter is compared, in any case, whether the drive is
 * connected or not ('X:', 'x:\', 'X:\받은 파일', '\\?\x:\a' with the mount point 'X:'). A mount point that is not a
 * drive letter (a folder) holds `dir` when `dir` is that folder or lies under it.
 */
export function insideMount(dir: string, mountPoint: string): boolean {
  const mount = driveLetter(mountPoint)
  const path = plain(dir)
  if (mount === '' || path === '') return false
  if (/^[A-Z]:$/.test(mount)) return path.slice(0, 2).toUpperCase() === mount
  const lower = (p: string): string => win32.normalize(p).replace(/[\\/]+$/, '').toLowerCase()
  const outer = lower(plain(mount))
  const inner = lower(path)
  return inner === outer || inner.startsWith(outer + '\\')
}

/**
 * Direct only when a folder is chosen, still is a folder (a missing one, or one that cannot be checked, asks) and does
 * not lie on the vault's drive (`mountPoint`; such a saved folder asks, like one that is gone).
 */
export async function downloadChoice(
  dir: string | null,
  isDir: (p: string) => Promise<boolean>,
  mountPoint: string
): Promise<{ kind: 'direct'; dir: string } | { kind: 'ask' }> {
  if (!dir || insideMount(dir, mountPoint)) return { kind: 'ask' }
  try {
    return (await isDir(dir)) ? { kind: 'direct', dir } : { kind: 'ask' }
  } catch {
    return { kind: 'ask' }
  }
}
