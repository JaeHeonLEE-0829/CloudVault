// v13.9 A (review fixes M1, M2, S1, S2): the order of steps of a change of the playback cache's place or limits, with
// everything that touches rclone, the drive or the disk handed in (index.ts wires it; tests/playback-cache-change.test.ts
// runs it with fakes).
//
//  1. let go of the drive (unmount all);
//  2. place change: the OLD place must hold nothing that may still upload (Dirty or unreadable vfsMeta records) — looked
//     at after the unmount, so a write that slipped in after the busy check is seen; else the drive comes back on the
//     old place and nothing changes (M2);
//  3. the new values in memory, rclone restarted, it must name the new place, the drive back on it;
//  4. any failure in 3: the old values back, rclone restarted on them (and when even that fails, the daemon's own
//     recovery brings rclone and the drive back: S1). Of the new place only a CloudVault-cache folder made for this
//     attempt goes, and only when it holds no file (M1). The sentences carry fixed words and an error code, never
//     rclone's text (which can name the path: S2);
//  5. success: saved; the old place's part of our remote goes when it still holds nothing to upload.
import { samePathKey, within } from './playbackCache'

export type ChangeDeps = {
  placeChange: boolean
  /** The root rclone uses now (config/paths). */
  oldRoot: string
  /** The root asked for (null: rclone's own place). */
  newRoot: string | null
  /** <newRoot> did not exist before this attempt (the write probe made it). */
  createdNewRoot: boolean
  /** The drive was connected, or wanted: it is connected again after each restart. */
  wanted: boolean
  unmountAll: () => Promise<void>
  /** Records that may still upload under a root's vfsMeta part; throws when they can not be read. */
  dirty: (root: string) => number
  /** The new values into memory / the old ones back. */
  apply: () => void
  revert: () => void
  /** Stops and starts rclone; resolves to the cache root it names. */
  restart: () => Promise<string>
  connect: () => Promise<void>
  /** The mounted drive's cache folder (vfs/stats diskCache.path), null when it does not say. */
  drivePath: () => Promise<string | null>
  running: () => boolean
  /** The daemon's own recovery (keepStarting, then the drive back): when even the way back could not start rclone. */
  recover: () => void
  save: () => void
  /** Our remote's parts of a root no longer in use (cacheDisk.removeParts with dropEmpty). */
  removeOld: (root: string) => void
  /** cacheDisk.dropIfNoFiles. */
  dropIfNoFiles: (root: string) => boolean
  log: (line: string) => void
}

export const CHANGE_TEXT = {
  dirtyOld: '아직 올라가지 않았을 수 있는 파일이 있어 위치를 바꾸지 않았습니다. 다 올라간 뒤 다시 눌러 주세요.',
  failed: (why: string) => `새 설정으로 바꾸지 못해 원래대로 되돌렸습니다: ${why.replace(/\.$/, '')}.`,
  leftAtNew: ' 새 위치에 남은 파일은 지우지 않고 그대로 두었습니다.',
  recovering: ' rclone 을 다시 시작하는 중입니다. 잠시 기다려 주세요.',
  oldKept: '예전 위치에 아직 올라가지 않았을 수 있는 파일이 있어 그곳의 캐시는 지우지 않고 두었습니다.',
  oldNotRemoved: (code: string) => `예전 위치의 캐시를 다 지우지 못했습니다 (${code}). 남은 것은 그대로 두었습니다.`
}

type Step = 'restart' | 'place' | 'connect' | 'verify'
const STEP_TEXT: Record<Step, string> = {
  restart: 'rclone 을 새 설정으로 시작하지 못했습니다',
  place: 'rclone 이 새 위치를 쓰지 않았습니다',
  connect: '드라이브를 다시 연결하지 못했습니다',
  verify: '드라이브의 캐시가 새 위치에 있지 않습니다'
}

/** An error's code when it has one of the plain kind (ENOENT, EPERM …), else null: never its message. */
export function errorCode(e: unknown): string | null {
  const c = (e as { code?: unknown } | null | undefined)?.code
  return typeof c === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(c) ? c : null
}

/**
 * A sentence the app itself made for the screen and attached to an error (`safeText`): no path in it, so it may be
 * shown as it is (the letter-taken case of a reconnect).
 */
export function safeTextOf(e: unknown): string | null {
  const t = (e as { safeText?: unknown } | null | undefined)?.safeText
  return typeof t === 'string' && t !== '' ? t : null
}

/** An error carrying a sentence that may be shown as it is. */
export function safeError(text: string): Error {
  return Object.assign(new Error(text), { safeText: text })
}

const withCode = (text: string, e: unknown): string => {
  const safe = safeTextOf(e)
  if (safe) return safe
  const c = errorCode(e)
  return c ? `${text} (${c})` : text
}

function dirtyOf(dirty: (root: string) => number, root: string): number {
  try {
    return dirty(root)
  } catch {
    return -1
  }
}

/** Runs a change (see the head of this file). Resolves to a note for the screen, or null; throws the sentence. */
export async function runCacheChange(d: ChangeDeps): Promise<string | null> {
  await d.unmountAll()
  if (d.placeChange) {
    const n = dirtyOf(d.dirty, d.oldRoot)
    if (n !== 0) {
      d.log(`재생 캐시 위치 바꾸지 않음: 예전 위치에 올라가지 않았을 수 있는 기록 ${n < 0 ? '(읽지 못함)' : `${n}개`}`)
      // The same rclone, the same place: the drive comes back and uploads them.
      if (d.wanted) {
        try {
          await d.connect()
        } catch (e) {
          d.log(withCode('재생 캐시: 드라이브를 다시 연결하지 못함', e))
        }
      }
      throw new Error(CHANGE_TEXT.dirtyOld)
    }
  }
  d.apply()
  let step: Step = 'restart'
  let rootNow = ''
  try {
    const root = await d.restart()
    rootNow = root
    step = 'place'
    if (d.newRoot !== null && samePathKey(root) !== samePathKey(d.newRoot)) throw new Error('place')
    if (d.wanted) {
      step = 'connect'
      await d.connect()
      step = 'verify'
      const p = await d.drivePath()
      if (p !== null && !within(p, root)) throw new Error('verify')
    }
  } catch (e) {
    const why = withCode(STEP_TEXT[step], e)
    d.log(`재생 캐시 바꾸기 실패, 원래대로 되돌림: ${why}`)
    d.revert()
    let extra = ''
    try {
      await d.restart()
      if (d.wanted) await d.connect()
    } catch (e2) {
      d.log(withCode('재생 캐시: 되돌린 뒤 다시 시작하지 못함', e2))
      if (!d.running()) {
        d.recover()
        extra = CHANGE_TEXT.recovering
      }
    }
    if (d.placeChange && d.newRoot !== null && samePathKey(d.newRoot) !== samePathKey(d.oldRoot)) {
      // Only a folder made for this attempt, and only with no file in it; a place that already held a cache, or
      // anything the drive wrote meanwhile, stays as it is.
      const gone = d.createdNewRoot && d.dropIfNoFiles(d.newRoot)
      if (!gone && d.createdNewRoot) extra += CHANGE_TEXT.leftAtNew
    }
    throw new Error(CHANGE_TEXT.failed(why) + extra)
  }
  d.save()
  if (!d.placeChange) return null
  return removeOldPlace(d, rootNow)
}

function removeOldPlace(d: ChangeDeps, rootNow: string): string | null {
  if (samePathKey(d.oldRoot) === samePathKey(rootNow)) return null
  const n = dirtyOf(d.dirty, d.oldRoot)
  if (n !== 0) {
    d.log(`재생 캐시: 예전 위치에 올라가지 않았을 수 있는 기록 ${n < 0 ? '(읽지 못함)' : `${n}개`} - 지우지 않고 둠`)
    return CHANGE_TEXT.oldKept
  }
  try {
    d.removeOld(d.oldRoot)
  } catch (e) {
    const code = errorCode(e) ?? '알 수 없음'
    d.log(`재생 캐시: 예전 위치를 다 지우지 못함: ${code}`)
    return CHANGE_TEXT.oldNotRemoved(code)
  }
  return null
}

// ---- [캐시 비우기] (sandbox pass 1, fault 1) ----
//
// A file held open on the drive kept one cache file locked by rclone itself after the unmount: it could not be removed,
// and the mount after that found the cache unreadable and ran without it (CacheMode off) until rclone was restarted.
// So the clear goes the way a change goes: let go of the drive, stop rclone (every handle on the cache goes with the
// process), remove, start rclone again in any case, bring the drive back, and check that it runs with its cache (full);
// if not, rclone is restarted once more.

export type ClearDeps = {
  /** The cache root rclone uses now. */
  root: string
  wanted: boolean
  unmountAll: () => Promise<void>
  dirty: (root: string) => number
  stop: () => Promise<void>
  /** Starts rclone; resolves to the cache root it names. */
  start: () => Promise<string>
  /** Our remote's parts of the root; throws the first failure (what it could remove is gone). */
  remove: (root: string) => void
  connect: () => Promise<void>
  /** Whether the mounted drive runs with the full cache (vfs/stats opt.CacheMode); null when it does not say. */
  cacheFull: () => Promise<boolean | null>
  running: () => boolean
  recover: () => void
  log: (line: string) => void
}

export const CLEAR_TEXT = {
  dirty: '아직 올라가지 않았을 수 있는 파일이 있어 비우지 않았습니다. 잠시 뒤 다시 눌러 주세요.',
  partial: '일부 파일은 지우지 못했습니다 (사용 중). 나머지는 비웠습니다.',
  notStarted: 'rclone 을 다시 시작하지 못해 계속 다시 시도합니다. 잠시 기다려 주세요.',
  noCache: '드라이브의 재생 캐시를 다시 켜지 못했습니다. 설정 › 문제 해결에서 [rclone 다시 시작] 을 눌러 주세요.',
  notConnected: '드라이브를 다시 연결하지 못했습니다. 설정 › 문제 해결에서 [드라이브 다시 연결] 을 눌러 주세요.'
}

/** Runs a clear. Resolves to a note when nothing was removed on purpose (null when cleared); throws the sentence. */
export async function runCacheClear(d: ClearDeps): Promise<string | null> {
  await d.unmountAll()
  const n = dirtyOf(d.dirty, d.root)
  if (n !== 0) {
    d.log(`재생 캐시 비우지 않음: 올라가지 않았을 수 있는 기록 ${n < 0 ? '(읽지 못함)' : `${n}개`}`)
    if (d.wanted) {
      try {
        await d.connect()
      } catch (e) {
        d.log(withCode('재생 캐시: 드라이브를 다시 연결하지 못함', e))
        throw new Error(safeTextOf(e) ?? CLEAR_TEXT.notConnected)
      }
    }
    return CLEAR_TEXT.dirty
  }
  await d.stop()
  let partial = false
  try {
    d.remove(d.root)
    d.log('재생 캐시 비움')
  } catch (e) {
    partial = true
    d.log(withCode('재생 캐시를 다 비우지 못함', e))
  }
  // rclone (and the drive, with its cache) come back whatever happened above.
  const startOrRecover = async (): Promise<void> => {
    try {
      await d.start()
    } catch (e) {
      d.log(withCode('재생 캐시: rclone 을 다시 시작하지 못함', e))
      if (!d.running()) d.recover()
      throw new Error(CLEAR_TEXT.notStarted)
    }
  }
  await startOrRecover()
  if (d.wanted) {
    for (let attempt = 1; ; attempt++) {
      try {
        await d.connect()
      } catch (e) {
        d.log(withCode('재생 캐시: 드라이브를 다시 연결하지 못함', e))
        throw new Error(safeTextOf(e) ?? CLEAR_TEXT.notConnected)
      }
      const full = await d.cacheFull().catch(() => null)
      if (full !== false) break
      d.log(`재생 캐시: 드라이브가 캐시 없이 연결됨 (${attempt}번째) - rclone 다시 시작`)
      if (attempt >= 2) throw new Error(CLEAR_TEXT.noCache)
      await d.unmountAll()
      await d.stop()
      await startOrRecover()
    }
  }
  if (partial) throw new Error(CLEAR_TEXT.partial)
  return null
}
