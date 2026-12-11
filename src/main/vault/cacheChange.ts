// v13.9 A (review fixes M1-M3, S1, S2, S7, N9, N11; sandbox fault 1): the order of steps of a change of the playback
// cache's place or limits, and of [캐시 비우기], with everything that touches rclone, the drive or the disk handed in
// (index.ts wires it; tests/playback-cache-change.test.ts runs it with fakes).
//
// A change:
//  1. let go of the drive, and make sure it is gone (rclone has no mount and the letter is not there): a drive that is
//     still there could still be written to, so the action stops there, with nothing changed (M3);
//  2. place change: the OLD place must hold nothing that may still upload (Dirty or unreadable vfsMeta records); else
//     the drive comes back and nothing changes (M2);
//  3. rclone stopped — from here nothing can write to any cache — and (place change) the old place looked at AGAIN: a
//     write that slipped in before the stop is seen; then rclone starts on the old place, the drive comes back, and
//     nothing changes (M3). So no file waiting to upload is ever left behind at a place rclone no longer uses (N9);
//  4. the new values in memory, rclone started, it must name the new place, the drive back on it, its cache inside it,
//     and the settings saved (N11: a save that fails counts as a failure of the change);
//  5. any failure in 4: the drive let go of, rclone stopped, the old values back, rclone started on them, the drive back
//     (and when rclone does not start, the daemon's own recovery: S1). Of the new place only a CloudVault-cache folder
//     made for this attempt goes, and only when it holds no file (M1). Files the short-lived mount on the new place took
//     and that did not upload are said (N9). The sentences carry fixed words and an error code, never rclone's text (S2);
//  6. success: the old place's part of our remote goes when it still holds nothing to upload.
// rclone ending by itself during an action is not restarted beside it (S7, `restartOnExit`): the action stops and starts
// rclone itself, and when it ends with rclone not running, index.ts starts the daemon's recovery.
import { samePathKey, within } from './playbackCache'

/** What every cache action is handed. */
type Base = {
  /** The drive was connected, or wanted: it is connected again after each start. */
  wanted: boolean
  unmountAll: () => Promise<void>
  /** No mount of ours and the letter gone (after unmountAll). */
  unmounted: () => Promise<boolean>
  /** Records that may still upload under a root's vfsMeta part; throws when they can not be read. */
  dirty: (root: string) => number
  stop: () => Promise<void>
  /** Starts rclone with the values in memory; resolves to the cache root it names. */
  start: () => Promise<string>
  connect: () => Promise<void>
  running: () => boolean
  /**
   * Review M4: the app is quitting. From then on the action starts no rclone and mounts nothing (shutdown() waits for it
   * and then stops rclone itself), and removes nothing: it ends where it is.
   */
  quitting: () => boolean
  /** The daemon's own recovery (keepStarting, then the drive back): when rclone could not be started. */
  recover: () => void
  log: (line: string) => void
}

export type ChangeDeps = Base & {
  placeChange: boolean
  /** The root rclone uses now (config/paths). */
  oldRoot: string
  /** The root asked for (null: rclone's own place). */
  newRoot: string | null
  /** <newRoot> did not exist before this attempt (the write probe made it). */
  createdNewRoot: boolean
  /** The new values into memory / the old ones back. */
  apply: () => void
  revert: () => void
  /** The mounted drive's cache folder (vfs/stats diskCache.path), null when it does not say. */
  drivePath: () => Promise<string | null>
  /** Saves the settings; throws when it could not. */
  save: () => void
  /** Our remote's parts of a root no longer in use (cacheDisk.removeParts with dropEmpty). */
  removeOld: (root: string) => void
  /** cacheDisk.dropIfNoFiles. */
  dropIfNoFiles: (root: string) => boolean
}

export const CHANGE_TEXT = {
  stillMounted: '드라이브를 떼어 내지 못해 아무것도 바꾸지 않았습니다. 드라이브의 파일을 쓰는 프로그램을 닫은 뒤 다시 눌러 주세요.',
  dirtyOld: '아직 올라가지 않았을 수 있는 파일이 있어 위치를 바꾸지 않았습니다. 드라이브가 연결되어 있어야 올라가니, 연결된 상태에서 다 올라간 뒤 다시 눌러 주세요.',
  failed: (why: string) => `새 설정으로 바꾸지 못해 원래대로 되돌렸습니다: ${why.replace(/\.$/, '')}.`,
  leftAtNew: ' 새 위치에 남은 파일은 지우지 않고 그대로 두었습니다.',
  dirtyAtNew:
    ' 그동안 드라이브에 저장된 파일 중 아직 올라가지 않은 것이 새 위치에 남아 있습니다. 같은 위치로 다시 바꾸면 올라갑니다.',
  recovering: ' rclone 을 다시 시작하는 중입니다. 잠시 기다려 주세요.',
  driveOff: ' 드라이브는 다시 연결하지 못했습니다. [연결] 을 눌러 주세요.',
  oldKept: '예전 위치에 아직 올라가지 않았을 수 있는 파일이 있어 그곳의 캐시는 지우지 않고 두었습니다.',
  oldNotRemoved: (code: string) => `예전 위치의 캐시를 다 지우지 못했습니다 (${code}). 남은 것은 그대로 두었습니다.`
}

type Step = 'start' | 'place' | 'connect' | 'verify' | 'save'
const STEP_TEXT: Record<Step, string> = {
  start: 'rclone 을 새 설정으로 시작하지 못했습니다',
  place: 'rclone 이 새 위치를 쓰지 않았습니다',
  connect: '드라이브를 다시 연결하지 못했습니다',
  verify: '드라이브의 캐시가 새 위치에 있지 않습니다',
  save: '설정을 저장하지 못했습니다'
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

const countWords = (n: number): string => (n < 0 ? '(읽지 못함)' : `${n}개`)

/**
 * Review S7: whether rclone that ended by itself is brought back by the daemon's recovery now. Not while quitting, not
 * while a cache action runs (it stops and starts rclone itself; index.ts recovers after it when rclone is not running),
 * and not beside a recovery already under way.
 */
export function restartOnExit(o: { quitting: boolean; cacheActing: boolean; recovering: boolean }): boolean {
  return !o.quitting && !o.cacheActing && !o.recovering
}

/** The sentence of an action that ended because the app is quitting. */
export const QUIT_TEXT = '앱을 끄는 중이라 재생 캐시 작업을 여기서 멈췄습니다. 아무것도 지우지 않았습니다.'

/** Review M4: ends the action here when the app is quitting. */
function stopIfQuitting(d: Base): void {
  if (d.quitting()) {
    d.log('재생 캐시: 앱을 끄는 중이라 여기서 멈춤')
    throw new Error(QUIT_TEXT)
  }
}

/** Starts rclone; when it can not, the daemon's recovery takes over. False then (and always while quitting). */
async function startOrRecover(d: Base, what: string): Promise<boolean> {
  if (d.quitting()) return false
  try {
    await d.start()
    return true
  } catch (e) {
    d.log(withCode(`재생 캐시: ${what} rclone 을 시작하지 못함`, e))
    if (!d.running() && !d.quitting()) d.recover()
    return false
  }
}

/** Connects the drive when it was wanted; false when that failed (logged with a code only). */
async function connectIfWanted(d: Base): Promise<boolean> {
  if (!d.wanted) return true
  if (d.quitting()) return false
  try {
    await d.connect()
    return true
  } catch (e) {
    d.log(withCode('재생 캐시: 드라이브를 다시 연결하지 못함', e))
    return false
  }
}

/**
 * Steps 1 (both actions): the drive let go of and confirmed gone. Not gone: the drive is still there (and rclone still
 * runs): nothing else is done and the action is refused.
 */
async function letGo(d: Base): Promise<void> {
  await d.unmountAll()
  let gone = false
  try {
    gone = await d.unmounted()
  } catch {
    gone = false
  }
  if (!gone) {
    d.log('재생 캐시: 드라이브를 떼어 내지 못해 그만둠')
    // Still mounted: nothing to connect; a drive half gone is brought back if it can be.
    if (!d.running()) await startOrRecover(d, '그만둔 뒤')
    await connectIfWanted(d)
    stopIfQuitting(d)
    throw new Error(CHANGE_TEXT.stillMounted)
  }
  stopIfQuitting(d)
}

/** Runs a change (see the head of this file). Resolves to a note for the screen, or null; throws the sentence. */
export async function runCacheChange(d: ChangeDeps): Promise<string | null> {
  await letGo(d)
  if (d.placeChange) {
    const n = dirtyOf(d.dirty, d.oldRoot)
    if (n !== 0) {
      d.log(`재생 캐시 위치 바꾸지 않음: 예전 위치에 올라가지 않았을 수 있는 기록 ${countWords(n)}`)
      // The same rclone, the same place: the drive comes back and uploads them.
      if (!d.running()) await startOrRecover(d, '그만둔 뒤')
      await connectIfWanted(d)
      throw new Error(CHANGE_TEXT.dirtyOld)
    }
  }
  await d.stop()
  // Quitting: rclone stays stopped, nothing switches.
  stopIfQuitting(d)
  if (d.placeChange) {
    // Nothing can write any more: a record that came in after the first look is seen now (M3).
    const n = dirtyOf(d.dirty, d.oldRoot)
    if (n !== 0) {
      d.log(`재생 캐시 위치 바꾸지 않음 (멈춘 뒤): 예전 위치에 올라가지 않았을 수 있는 기록 ${countWords(n)}`)
      stopIfQuitting(d)
      const up = await startOrRecover(d, '그만둔 뒤')
      if (up) await connectIfWanted(d)
      throw new Error(CHANGE_TEXT.dirtyOld + (up ? '' : CHANGE_TEXT.recovering))
    }
  }
  d.apply()
  let step: Step = 'start'
  let rootNow = ''
  let newRunning = false
  try {
    stopIfQuitting(d)
    rootNow = await d.start()
    newRunning = true
    step = 'place'
    if (d.newRoot !== null && samePathKey(rootNow) !== samePathKey(d.newRoot)) throw new Error('place')
    if (d.wanted) {
      step = 'connect'
      stopIfQuitting(d)
      await d.connect()
      step = 'verify'
      const p = await d.drivePath()
      if (p !== null && !within(p, rootNow)) throw new Error('verify')
    }
    step = 'save'
    stopIfQuitting(d)
    d.save()
  } catch (e) {
    if (d.quitting()) {
      // Review M4: the old values back in memory (nothing saved them; a save at quitting keeps the old place), nothing
      // started, mounted or removed: shutdown() stops whatever rclone runs.
      d.revert()
      d.log('재생 캐시: 앱을 끄는 중이라 바꾸지 않고 멈춤')
      throw new Error(QUIT_TEXT)
    }
    const why = withCode(STEP_TEXT[step], e)
    d.log(`재생 캐시 바꾸기 실패, 원래대로 되돌림: ${why}`)
    let extra = ''
    // Let go of the new place's drive and stop its rclone before looking at what it took.
    if (newRunning) {
      try {
        await d.unmountAll()
      } catch {
        /* the stop below lets go of it too */
      }
      await d.stop()
    }
    // The place the new rclone used: the chosen one, or (back to the default) the one it named (review pass 3).
    const usedRoot = d.newRoot ?? (rootNow !== '' ? rootNow : null)
    const newPlace = d.placeChange && usedRoot !== null && samePathKey(usedRoot) !== samePathKey(d.oldRoot) ? usedRoot : null
    const dirtyNew = newPlace !== null && newRunning ? dirtyOf(d.dirty, newPlace) : 0
    d.revert()
    const up = await startOrRecover(d, '되돌린 뒤')
    if (!up) extra += CHANGE_TEXT.recovering
    else if (!(await connectIfWanted(d))) extra += CHANGE_TEXT.driveOff
    if (newPlace !== null) {
      if (dirtyNew !== 0) {
        d.log(`재생 캐시: 새 위치에 올라가지 않았을 수 있는 기록 ${countWords(dirtyNew)} - 그대로 둠`)
        extra += CHANGE_TEXT.dirtyAtNew
      } else if (d.newRoot !== null && d.createdNewRoot && !d.dropIfNoFiles(newPlace)) {
        // Only a folder made for this attempt, and only with no file in it; a place that already held a cache stays.
        extra += CHANGE_TEXT.leftAtNew
      }
    }
    throw new Error(CHANGE_TEXT.failed(why) + extra)
  }
  // Quitting right after the save: the change stands; the old place is left for now (nothing removed after quitting).
  if (!d.placeChange || d.quitting()) return null
  return removeOldPlace(d, rootNow)
}

function removeOldPlace(d: ChangeDeps, rootNow: string): string | null {
  if (samePathKey(d.oldRoot) === samePathKey(rootNow)) return null
  const n = dirtyOf(d.dirty, d.oldRoot)
  if (n !== 0) {
    d.log(`재생 캐시: 예전 위치에 올라가지 않았을 수 있는 기록 ${countWords(n)} - 지우지 않고 둠`)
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

// ---- [캐시 비우기] (sandbox pass 1, fault 1; review M3) ----
//
// A file held open on the drive kept one cache file locked by rclone itself after the unmount: it could not be removed,
// and the mount after that found the cache unreadable and ran without it (CacheMode off) until rclone was restarted.
// So the clear goes the way a change goes: let go of the drive (confirmed gone), records that may still upload looked
// at, rclone stopped (its handles on the cache go with the process; nothing can write any more), looked at AGAIN, then
// removed, rclone started again in any case, the drive back, and it must run with its cache (full); if not, rclone is
// restarted once more.

export type ClearDeps = Base & {
  /** The cache root rclone uses now. */
  root: string
  /** Our remote's parts of the root; throws the first failure (what it could remove is gone). */
  remove: (root: string) => void
  /** Whether the mounted drive runs with the full cache (vfs/stats opt.CacheMode); null when it does not say. */
  cacheFull: () => Promise<boolean | null>
}

export const CLEAR_TEXT = {
  stillMounted: '드라이브를 떼어 내지 못해 비우지 않았습니다. 드라이브의 파일을 쓰는 프로그램을 닫은 뒤 다시 눌러 주세요.',
  dirty: '아직 올라가지 않았을 수 있는 파일이 있어 비우지 않았습니다. 드라이브가 연결되어 있어야 올라가니, 연결된 상태에서 다 올라간 뒤 다시 눌러 주세요.',
  partial: '일부 파일은 지우지 못했습니다 (사용 중). 나머지는 비웠습니다.',
  notStarted: 'rclone 을 다시 시작하지 못해 계속 다시 시도합니다. 잠시 기다려 주세요.',
  noCache: '드라이브의 재생 캐시를 다시 켜지 못했습니다. 설정 › 문제 해결에서 [rclone 다시 시작] 을 눌러 주세요.',
  notConnected: '드라이브를 다시 연결하지 못했습니다. 설정 › 문제 해결에서 [드라이브 다시 연결] 을 눌러 주세요.'
}

/** Runs a clear. Resolves to a note when nothing was removed on purpose (null when cleared); throws the sentence. */
export async function runCacheClear(d: ClearDeps): Promise<string | null> {
  try {
    await letGo(d)
  } catch (e) {
    throw e instanceof Error && e.message === CHANGE_TEXT.stillMounted ? new Error(CLEAR_TEXT.stillMounted) : e
  }
  const before = dirtyOf(d.dirty, d.root)
  if (before !== 0) {
    d.log(`재생 캐시 비우지 않음: 올라가지 않았을 수 있는 기록 ${countWords(before)}`)
    if (!d.running()) await startOrRecover(d, '그만둔 뒤')
    await connectOrThrow(d)
    return CLEAR_TEXT.dirty
  }
  await d.stop()
  // Quitting: rclone stays stopped and nothing is removed.
  stopIfQuitting(d)
  // Nothing can write any more: a record that came in after the first look is seen now (M3).
  const after = dirtyOf(d.dirty, d.root)
  let partial = false
  if (after !== 0) {
    d.log(`재생 캐시 비우지 않음 (멈춘 뒤): 올라가지 않았을 수 있는 기록 ${countWords(after)}`)
  } else {
    try {
      d.remove(d.root)
      d.log('재생 캐시 비움')
    } catch (e) {
      partial = true
      d.log(withCode('재생 캐시를 다 비우지 못함', e))
    }
  }
  // rclone (and the drive, with its cache) come back whatever happened above.
  if (!(await startOrRecover(d, '비운 뒤'))) throw new Error(d.quitting() ? QUIT_TEXT : CLEAR_TEXT.notStarted)
  if (d.wanted) {
    for (let attempt = 1; ; attempt++) {
      await connectOrThrow(d)
      const full = await d.cacheFull().catch(() => null)
      if (full !== false) break
      d.log(`재생 캐시: 드라이브가 캐시 없이 연결됨 (${attempt}번째) - rclone 다시 시작`)
      if (attempt >= 2) throw new Error(CLEAR_TEXT.noCache)
      await d.unmountAll()
      await d.stop()
      if (!(await startOrRecover(d, '비운 뒤'))) throw new Error(d.quitting() ? QUIT_TEXT : CLEAR_TEXT.notStarted)
    }
  }
  if (after !== 0) return CLEAR_TEXT.dirty
  if (partial) throw new Error(CLEAR_TEXT.partial)
  return null
}

async function connectOrThrow(d: Base): Promise<void> {
  if (!d.wanted) return
  stopIfQuitting(d)
  try {
    await d.connect()
  } catch (e) {
    d.log(withCode('재생 캐시: 드라이브를 다시 연결하지 못함', e))
    throw new Error(safeTextOf(e) ?? CLEAR_TEXT.notConnected)
  }
}
