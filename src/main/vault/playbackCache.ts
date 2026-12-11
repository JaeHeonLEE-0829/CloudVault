// v13.9 A: the drive's playback cache (rclone's VFS cache): where it lives, how big and how old it may get. All of it
// reaches rclone through the daemon's environment (RCLONE_CACHE_DIR, RCLONE_VFS_CACHE_MAX_SIZE, RCLONE_VFS_CACHE_MAX_AGE):
// the drive is mounted through rc with flat options (vault/mount.ts, frozen), and such a mount takes the VFS options it
// does not name from there — checked on a scratch rcd + Q: mount (rclone 1.76, 12-11): config/paths, options/get and the
// mount's vfs/stats all showed the values, the cache files landed under the given folder, and a 4M limit evicted a file.
// Pure: what the settings mean, the environment, and why a chosen folder is refused. The disk work is in cacheDisk.ts.
import path from 'node:path'
import type { CacheMaxAge, Settings } from '../../shared/types'

/** The folder of our own inside a chosen one: we never mix with, or clear, anything else there. */
export const CACHE_SUBDIR = 'CloudVault-cache'

export const CACHE_MAX_GB_CHOICES: readonly number[] = [5, 10, 20, 50, 0]
/** 0 = no limit. */
export const DEFAULT_CACHE_MAX_GB = 10
export const CACHE_MAX_AGE_CHOICES: readonly CacheMaxAge[] = ['1h', '1d', '7d']
/** rclone's own default, and the behaviour before v13.9. */
export const DEFAULT_CACHE_MAX_AGE: CacheMaxAge = '1h'

/** Least free room on the drive of a chosen place (the disk guard's 'low' mark). */
export const PLACE_MIN_FREE = 5 * 1024 ** 3

/** The saved size limit in GB (0 = none); anything else in the file reads as the default. */
export function cacheMaxGB(s: Pick<Settings, 'playbackCacheMaxGB'>): number {
  const v = s.playbackCacheMaxGB
  return typeof v === 'number' && CACHE_MAX_GB_CHOICES.includes(v) ? v : DEFAULT_CACHE_MAX_GB
}

export function cacheMaxAge(s: Pick<Settings, 'playbackCacheMaxAge'>): CacheMaxAge {
  const v = s.playbackCacheMaxAge
  return typeof v === 'string' && (CACHE_MAX_AGE_CHOICES as readonly string[]).includes(v) ? (v as CacheMaxAge) : DEFAULT_CACHE_MAX_AGE
}

/** The chosen folder as saved (the parent of our CloudVault-cache), or null for rclone's own place. */
export function chosenPlace(s: Pick<Settings, 'playbackCacheDir'>): string | null {
  const v = s.playbackCacheDir
  return typeof v === 'string' && path.win32.isAbsolute(v) && v.trim() !== '' ? v : null
}

/** <chosen>\CloudVault-cache. */
export function cacheRootOf(chosen: string): string {
  return path.win32.join(chosen, CACHE_SUBDIR)
}

const AGE_ENV: Record<CacheMaxAge, string> = { '1h': '1h', '1d': '24h', '7d': '168h' }

/**
 * The daemon's environment for the cache. `root` null: RCLONE_CACHE_DIR is not set (rclone's own place, or whatever the
 * environment the app was started with names). The size and age are always set: 'off' is rclone's "no limit".
 */
export function cacheEnv(o: { root: string | null; maxGB: number; maxAge: CacheMaxAge }): Record<string, string> {
  return {
    ...(o.root ? { RCLONE_CACHE_DIR: o.root } : {}),
    RCLONE_VFS_CACHE_MAX_SIZE: o.maxGB > 0 ? `${o.maxGB}G` : 'off',
    RCLONE_VFS_CACHE_MAX_AGE: AGE_ENV[o.maxAge]
  }
}

/**
 * Review S3: a remote name that can only name a folder directly under rclone's vfs / vfsMeta: not empty, not '.' or
 * '..', no path separator and no ':'. Anything else (a broken or hostile settings.json) refuses every cache action that
 * would remove something.
 */
export function plainRemote(name: unknown): name is string {
  return typeof name === 'string' && name.trim() !== '' && name !== '.' && name !== '..' && !/[\\/:]/.test(name)
}

export const BAD_REMOTE_TEXT = '보관함 이름(설정의 vaultRemote)이 올바르지 않아 캐시를 건드리지 않았습니다.'

/** 'X:' of a Windows path, or null (a UNC path, a relative one). */
export function letterOf(p: string): string | null {
  const m = /^([A-Za-z]):/.exec(p)
  return m ? `${m[1].toUpperCase()}:` : null
}

/** Comparable form of a Windows path: no \\?\ prefix, no trailing separator, lower case. */
export function samePathKey(p: string): string {
  return path.win32.normalize(p.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '').toLowerCase()
}

/** `inner` is `outer` or inside it. */
export function within(inner: string, outer: string): boolean {
  const i = samePathKey(inner)
  const o = samePathKey(outer)
  return i === o || i.startsWith(o.endsWith('\\') ? o : `${o}\\`)
}

export type DriveKind = 'fixed' | 'removable' | 'network' | 'cdrom' | 'ram' | 'none' | 'unknown'

export type PlaceFacts = {
  /** The folder the user picked. */
  chosen: string
  /** The vault's drive letter ('X:') and the letters of every mount of our rclone. */
  mountLetters: readonly string[]
  /** The cache root in use now (rclone's config/paths), null when not known. */
  currentRoot: string | null
  vaultRemote: string
  /** What Windows says of the chosen folder's drive ('unknown' when it could not be asked: nothing is refused on that). */
  drive: DriveKind
  /** Free bytes of its drive, null when not known (nothing is refused on that). */
  freeBytes: number | null
  /** Whether <chosen>\CloudVault-cache could be made and a file written in it. */
  writable: boolean
}

/** Why the picked folder can not hold the playback cache (the sentence for the screen), or null. */
export function placeRefusal(f: PlaceFacts): string | null {
  const root = cacheRootOf(f.chosen)
  const letter = letterOf(f.chosen)
  if (f.chosen.startsWith('\\\\') || f.drive === 'network') return '네트워크 드라이브에는 둘 수 없습니다. 이 PC 의 드라이브에 있는 폴더를 골라 주세요.'
  if (letter === null) return '드라이브 문자가 있는 폴더를 골라 주세요.'
  if (f.mountLetters.some((m) => m.toUpperCase() === letter))
    return `${letter} 는 보관함 드라이브(또는 rclone 이 연결한 드라이브)라 그 안에는 둘 수 없습니다. 다른 드라이브의 폴더를 골라 주세요.`
  // Review N3: a USB drive pulled while the app runs would make the drive's writes fail.
  if (f.drive === 'removable') return `${letter} 는 이동식 드라이브라 둘 수 없습니다. PC 에 붙어 있는 드라이브의 폴더를 골라 주세요.`
  if (f.drive === 'cdrom' || f.drive === 'none') return `${letter} 에는 쓸 수 없습니다. 다른 드라이브의 폴더를 골라 주세요.`
  if (f.currentRoot) {
    if (samePathKey(root) === samePathKey(f.currentRoot)) return '이미 이 위치를 쓰고 있습니다.'
    // Review S4: one place inside the other, either way: removing one's parts (the old place after a change, or what a
    // failed change made) could reach the other's live cache.
    if (within(root, f.currentRoot) || within(f.currentRoot, root)) {
      return '지금 쓰는 캐시 폴더와 겹치는 곳에는 둘 수 없습니다. 다른 폴더를 골라 주세요.'
    }
  }
  if (f.freeBytes !== null && f.freeBytes < PLACE_MIN_FREE) return `${letter} 의 빈 공간이 5GB 보다 적어 쓸 수 없습니다. 다른 드라이브의 폴더를 골라 주세요.`
  // Last: the caller tries the write only when nothing else refused (it makes the CloudVault-cache folder).
  if (!f.writable) return '그 폴더에 쓸 수 없습니다. 다른 폴더를 골라 주세요.'
  return null
}

/** What `[System.IO.DriveInfo]::new('E').DriveType` printed (PowerShell), as a DriveKind. */
export function driveKindOf(printed: string): DriveKind {
  switch (printed.trim().toLowerCase()) {
    case 'fixed':
      return 'fixed'
    case 'removable':
      return 'removable'
    case 'network':
      return 'network'
    case 'cdrom':
      return 'cdrom'
    case 'ram':
      return 'ram'
    case 'norootdirectory':
      return 'none'
    default:
      return 'unknown'
  }
}

/**
 * The root for this run, decided once at start and after each change. A saved place that can not be used (its drive is
 * gone, it can not be written, it is on the vault's own letter) falls back to rclone's own place for this run: the
 * start is never held up by it. `usable` makes the folder and tries a write in it.
 */
export async function startPlace(
  s: Pick<Settings, 'playbackCacheDir' | 'mountPoint'>,
  usable: (root: string) => Promise<boolean>
): Promise<{ root: string | null; fellBack: boolean }> {
  const chosen = chosenPlace(s)
  if (chosen === null) return { root: null, fellBack: false }
  // Review N3: a network path from the file is never tried at start (it could hold the start for the SMB timeout).
  if (chosen.startsWith('\\\\')) return { root: null, fellBack: true }
  const root = cacheRootOf(chosen)
  const vaultLetter = letterOf(s.mountPoint)
  if (vaultLetter !== null && letterOf(chosen) === vaultLetter) return { root: null, fellBack: true }
  let ok = false
  try {
    ok = await usable(root)
  } catch {
    ok = false
  }
  return ok ? { root, fellBack: false } : { root: null, fellBack: true }
}

/** The settings card's line when the saved place could not be used at this start (also the start check's). */
export const FELL_BACK_TEXT = '고른 재생 캐시 위치를 이번 시작에 쓸 수 없어 기본 위치를 쓰고 있습니다 (드라이브가 빠졌거나 쓸 수 없음). 드라이브를 다시 연결하고 앱을 다시 켜면 고른 위치로 돌아갑니다.'

/** One line for app.log about a place, without a path: the kind and the drive letter only. */
export function placeWords(root: string | null, chosen: boolean): string {
  if (!chosen || root === null) return '기본 위치'
  return `고른 위치 (${letterOf(root) ?? '?'})`
}
