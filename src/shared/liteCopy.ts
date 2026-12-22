// v13.19: lightweight copies of videos (480p / 720p H.264 MP4), the rules both ends of the vault agree on.
//
// How a copy is tied to its original WITHOUT any plaintext metadata on Google Drive:
//   - Google Drive only ever sees rclone crypt's encrypted name and encrypted bytes (standard filename
//     encryption, base32hex, NaCl SecretBox 64 KiB chunks). There is no appProperties, description or
//     other Drive field written, and no manifest file beside the vault.
//   - A copy lives in the SAME vault folder as its original, under the original's full name with a fixed
//     suffix:  `<original name>.__cv<quality>.s<source size in base36>.mp4`
//     e.g.       `여행.mp4`  →  `여행.mp4.__cv480p.s1a2b3c.mp4`
//     The suffix holds the quality and the size of the original it was made from, in the E2EE name
//     namespace only (decryptable only with the vault keys). The name is the one shared "manifest" the
//     desktop and the iOS app both already read: every vault listing gives it, encrypted on Drive.
//   - Both apps hide names that match the pattern from browsing, search and the name index; a player finds
//     the copies of its video by computing the expected names in the same folder.
//   - A copy whose own source is gone (or whose recorded source size no longer matches, or which is older
//     than a changed source) is stale / orphan and is cleaned up together with its source.
//
// The rclone crypt name limit: a name segment is EME-encrypted in 16-byte blocks and base32-encoded, so a
// plaintext segment of at most 143 UTF-8 bytes stays within Drive's 255-byte name limit.
import { thumbKind } from './vaultNames'

export const LITE_QUALITIES = ['480p', '720p'] as const
export type LiteQuality = (typeof LITE_QUALITIES)[number]

/** Longest plaintext name segment rclone crypt's standard filename encryption takes safely. */
export const LITE_MAX_NAME_BYTES = 143

/** What the suffix starts with (`__cv` is reserved; user files carrying the full pattern are treated as copies). */
export const LITE_TAG = '.__cv'
/** A copy is always an MP4 so that both players recognise it by its extension (H.264 + AAC, fragmented MP4). */
export const LITE_EXT = '.mp4'

export type LiteCompanion = {
  /** The full vault name of the original, e.g. `여행.mp4`. */
  sourceName: string
  quality: LiteQuality
  /** Size in bytes of the original the copy was made from. */
  sourceSize: number
}

const SIZE36 = (n: number): string => Math.floor(n).toString(36)

/** Whether `name` is one of our copies (a reserved marker, video extension `.mp4`). */
export function isCompanionName(name: string): boolean {
  return parseCompanionName(name) !== null
}

/**
 * Reads a copy's name; null when `name` is not one. Canonical only: a size in base36 must be written the way
 * `toString(36)` writes it (no leading zeros, lower case), so that one original has exactly one name per quality.
 */
export function parseCompanionName(name: string): LiteCompanion | null {
  if (typeof name !== 'string' || !name.endsWith(LITE_EXT)) return null
  const body = name.slice(0, -LITE_EXT.length)
  const at = body.lastIndexOf(LITE_TAG)
  if (at <= 0) return null
  const sourceName = body.slice(0, at)
  const rest = body.slice(at + LITE_TAG.length)
  const m = /^(480p|720p)\.s([0-9a-z]+)$/.exec(rest)
  if (!m) return null
  const quality = m[1] as LiteQuality
  const sizeText = m[2]
  if (!/^[1-9a-z][0-9a-z]*$/.test(sizeText)) return null
  const sourceSize = parseInt(sizeText, 36)
  if (!Number.isSafeInteger(sourceSize) || sourceSize <= 0) return null
  if (SIZE36(sourceSize) !== sizeText) return null
  if (sourceName === '' || isCompanionPattern(sourceName)) return null
  return { sourceName, quality, sourceSize }
}

/** Cheap test of the reserved suffix (also true for malformed names that carry the marker and `.mp4`). */
function isCompanionPattern(name: string): boolean {
  return name.includes(LITE_TAG) && name.endsWith(LITE_EXT)
}

/** The name of the copy of `sourceName` at `quality`, made from a source of `sourceSize` bytes. */
export function companionName(sourceName: string, quality: LiteQuality, sourceSize: number): string {
  return `${sourceName}${LITE_TAG}${quality}.s${SIZE36(sourceSize)}${LITE_EXT}`
}

/** Whether a name fits rclone crypt's name limit. */
export function companionNameFits(name: string): boolean {
  return new TextEncoder().encode(name).length <= LITE_MAX_NAME_BYTES
}

/**
 * v13.21: whether a vault item can be the source of lightweight copies at all: a video by extension that is not a
 * copy itself. Unlike canMakeLiteCopy it asks nothing of the size or the name's length, so a video whose copies
 * already exist (from an older size, or a long name) still counts as a source in the right-click menu.
 */
export function isLiteSourceName(name: string, isDir: boolean): boolean {
  if (isDir) return false
  return thumbKind(name) === 'video' && !isCompanionName(name) && !name.includes(LITE_TAG)
}

/** Whether a source item may get a lightweight copy: a video (by extension), not a copy itself, with a size. */
export function canMakeLiteCopy(name: string, isDir: boolean, size: number, quality?: LiteQuality): boolean {
  if (!(Number.isFinite(size) && size > 0)) return false
  if (!isLiteSourceName(name, isDir)) return false
  const list = quality === undefined ? LITE_QUALITIES : [quality]
  return list.some((q) => companionNameFits(companionName(name, q, size)))
}

/** Why a lightweight copy can not be made of this file at this quality, or null when it can. */
export const LITE_REFUSAL = {
  notVideo: '동영상 파일만 경량 사본을 만들 수 있습니다.',
  copyItself: '이미 경량 사본인 파일이라 경량 사본을 만들 수 없습니다.',
  empty: '빈 파일은 변환할 수 없습니다.',
  tooLong: '파일 이름이 너무 길어 사본 이름을 만들 수 없습니다. 이름을 조금 줄인 뒤 다시 시도하세요.'
} as const

export function makeCopyRefusal(name: string, isDir: boolean, size: number, quality: LiteQuality): string | null {
  if (isDir || thumbKind(name) !== 'video') return LITE_REFUSAL.notVideo
  if (name.includes(LITE_TAG)) return LITE_REFUSAL.copyItself
  if (!(Number.isFinite(size) && size > 0)) return LITE_REFUSAL.empty
  if (!companionNameFits(companionName(name, quality, size))) return LITE_REFUSAL.tooLong
  return null
}

/** The paths of all copies of the video at `sourcePath` (as far as their names go). */
export function companionPathsFor(sourcePath: string, sourceSize: number): { quality: LiteQuality; path: string }[] {
  const i = sourcePath.lastIndexOf('/')
  const dir = i < 0 ? '' : sourcePath.slice(0, i)
  const name = i < 0 ? sourcePath : sourcePath.slice(i + 1)
  return LITE_QUALITIES.map((quality) => ({
    quality,
    path: dir === '' ? companionName(name, quality, sourceSize) : `${dir}/${companionName(name, quality, sourceSize)}`
  }))
}

/** How a stored copy stands against the original it names (from the original's current listing entry). */
export type CompanionStanding = 'current' | 'stale' | 'orphan'

/** Slack before a later source modified time makes a copy stale (see companionStanding). */
export const STALE_SLACK_MS = 2 * 60 * 1000

/**
 * - `orphan`: the original named by the copy is not in the folder any more.
 * - `stale`: the original is there but is no longer the file the copy was made of (size differs, or its
 *   modified time is clearly later than the copy's — replaced after the copy was made).
 * - `current`: the copy still describes that original.
 */
export function companionStanding(
  copy: { name: string; modTimeMs?: number },
  source: { size: number; modTimeMs?: number } | null,
  now = Date.now()
): CompanionStanding {
  const parsed = parseCompanionName(copy.name)
  if (parsed === null) return 'orphan'
  if (source === null) return 'orphan'
  if (source.size !== parsed.sourceSize) return 'stale'
  // A source written later than the copy was is not the one it was made of. A couple of minutes of slack for
  // clocks and for the times Drive / rclone round when storing them.
  if (
    typeof source.modTimeMs === 'number' &&
    typeof copy.modTimeMs === 'number' &&
    Number.isFinite(source.modTimeMs) &&
    Number.isFinite(copy.modTimeMs) &&
    // A source dated in the future (a camera clock set wrong) is not "written after the copy": leave it alone.
    source.modTimeMs <= now + STALE_SLACK_MS &&
    source.modTimeMs > copy.modTimeMs + STALE_SLACK_MS
  ) {
    return 'stale'
  }
  return 'current'
}

type Listed = { name: string; isDir: boolean; size: number; modTimeMs?: number }

const findSource = (copy: LiteCompanion, entries: readonly Listed[]): Listed | null => {
  for (const e of entries) {
    if (!e.isDir && e.name === copy.sourceName && e.size > 0) return e
  }
  return null
}

/**
 * The copies in one folder listing that are stale or orphaned: their original is not beside them, or the
 * original there is another file now. `entries` is the complete listing of that one folder.
 */
export function staleCompanionNames(entries: readonly Listed[]): string[] {
  const out: string[] = []
  for (const e of entries) {
    if (e.isDir) continue
    const parsed = parseCompanionName(e.name)
    if (parsed === null) continue
    const source = findSource(parsed, entries)
    if (companionStanding(e, source) !== 'current') out.push(e.name)
  }
  return out
}

/** The copies of `sourceName` in one folder listing (for delete / rename / move). */
export function companionNamesOfSource(sourceName: string, entries: readonly { name: string; isDir: boolean }[]): string[] {
  const out: string[] = []
  for (const e of entries) {
    if (e.isDir) continue
    const parsed = parseCompanionName(e.name)
    if (parsed !== null && parsed.sourceName === sourceName) out.push(e.name)
  }
  return out
}

/**
 * Where each copy of `oldSourceName` goes when its original is renamed or moved to a path whose name is
 * `newSourceName`: the same quality and recorded source size, under the new source name. `entries` is the
 * listing of the folder the original is leaving. A copy that already carries the new name (a case-only
 * rename) stays as it is.
 */
export function renameCompanionPairs(
  oldSourceName: string,
  newSourceName: string,
  entries: readonly { name: string; isDir: boolean }[]
): { fromName: string; toName: string }[] {
  const pairs: { fromName: string; toName: string }[] = []
  for (const name of companionNamesOfSource(oldSourceName, entries)) {
    const parsed = parseCompanionName(name) as LiteCompanion
    const toName = companionName(newSourceName, parsed.quality, parsed.sourceSize)
    pairs.push({ fromName: name, toName })
  }
  return pairs
}

/**
 * Files the name index, the browser and search must not show: lightweight copies belong to their original.
 * Applied in main before a vault listing reaches the index or the window.
 */
export function shownInVault<T extends { name: string }>(entries: readonly T[]): T[] {
  return entries.filter((e) => !isCompanionName(e.name))
}

// ---------------------------------------------------------------------------------------------------------------------
// v13.20: a batch over the vault (설정 › 영상 경량 사본): the whole vault or one folder, one quality at a time.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Which videos a batch covers: the whole vault, one vault folder (its sub-folders included), or the items picked in the
 * vault's right-click menu (v13.24: picked videos and/or folders — every video below a picked folder is covered).
 */
export type LiteBatchScope =
  | { kind: 'all' }
  | { kind: 'folder'; path: string }
  | { kind: 'pick'; paths: string[]; folders: string[] }

export type LiteBatchPhase = 'idle' | 'scanning' | 'running' | 'pausing' | 'paused' | 'stopping' | 'done' | 'cancelled' | 'failed'

export type LiteBatchFailure = { path: string; reason: string }

/** v13.22: one video being converted right now (a batch converts up to its concurrency at once). */
export type LiteActiveCopy = { path: string; bytes: number }

/** How a batch stands. Kept by main; the settings card shows it and the event 'lite:batch' pushes every change. */
export type LiteBatchState = {
  phase: LiteBatchPhase
  /** What the run covers (null before the first run). */
  scope: LiteBatchScope | null
  quality: LiteQuality | null
  /** Videos found for the run: the ones still to convert plus the ones skipped. */
  total: number
  /** Videos whose copy was made. */
  done: number
  /** Videos skipped: a valid copy already exists, or no copy name fits. */
  skipped: number
  /** v13.24: skipped videos whose current copy already exists (이미 있음). */
  skippedExisting: number
  /** v13.24: skipped videos whose copy name would exceed rclone crypt's 143-byte limit (이름 너무 김). */
  skippedTooLong: number
  /** v13.24: skipped videos that are empty (빈 파일). */
  skippedEmpty: number
  /** Videos whose copy failed. */
  failed: number
  /** Videos handled so far (done + skipped + failed). */
  handled: number
  /** Vault path of the video being converted right now (the first of `active`), else null. */
  current: string | null
  /** Bytes of the encrypted copy streamed for the video being converted (`current`). */
  currentBytes: number
  /** v13.22: every video being converted right now, with the bytes streamed for each (empty when none). */
  active?: LiteActiveCopy[]
  /** Why the run itself could not go on (phase 'failed'). */
  error: string | null
  /** The most recent single-video failures (newest last). */
  failures: LiteBatchFailure[]
  startedAt: number | null
  endedAt: number | null
}

/** No batch has run yet (the card's first look, before anything started). */
export const IDLE_LITE_BATCH: LiteBatchState = {
  phase: 'idle',
  scope: null,
  quality: null,
  total: 0,
  done: 0,
  skipped: 0,
  skippedExisting: 0,
  skippedTooLong: 0,
  skippedEmpty: 0,
  failed: 0,
  handled: 0,
  current: null,
  currentBytes: 0,
  active: [],
  error: null,
  failures: [],
  startedAt: null,
  endedAt: null
}

/** One entry of a vault listing as a batch scan sees it (paths relative to the vault's top). */
export type LiteScanEntry = { name: string; path: string; isDir: boolean; size: number; modTimeMs?: number }

export type LiteScanPlan = {
  /** Videos still without a valid copy, in path order. */
  todo: { path: string; name: string; size: number }[]
  /** Video paths skipped: a valid copy already exists, the file is empty, or the name can not hold a copy name. */
  skip: string[]
  /** v13.24: why the videos in `skip` were skipped (the three counts sum to `skip.length`). */
  skippedExisting: number
  skippedTooLong: number
  skippedEmpty: number
}

/**
 * v13.24: which of a listing's videos a batch covers (a right-click selection): the picked video paths, and everything
 * below the picked folders. Absent: every video in the listing.
 */
export type LiteBatchFilter = { paths?: readonly string[]; folders?: readonly string[] }

/**
 * From one listing of the vault (or of one folder inside it), the videos a batch at `quality` still has to convert
 * and the ones it skips. A copy counts as existing only when it is `current` for its original (same size, and not older
 * than the original's last change); copies are themselves never taken for videos.
 *
 * v13.24: with `filter`, only the picked videos (`paths`) and the videos below the picked folders (`folders`) are
 * planned; the rest of the listing is used only to find their copies. The skipped videos are counted by reason.
 */
export function planLiteBatch(entries: readonly LiteScanEntry[], quality: LiteQuality, filter?: LiteBatchFilter): LiteScanPlan {
  const byPath = new Map<string, LiteScanEntry>()
  for (const e of entries) if (!e.isDir) byPath.set(e.path, e)
  const pickedPaths = filter?.paths === undefined ? null : new Set(filter.paths)
  const pickedFolders = filter?.folders ?? []
  const inScope = (path: string): boolean => {
    if (filter === undefined) return true
    if (pickedPaths?.has(path) === true) return true
    return pickedFolders.some((f) => path.startsWith(`${f}/`))
  }
  const videos = entries
    .filter((e) => !e.isDir && thumbKind(e.name) === 'video' && !isCompanionName(e.name) && !e.name.includes(LITE_TAG))
    .filter((e) => inScope(e.path))
    .sort((a, b) => a.path.localeCompare(b.path, 'ko', { numeric: true }))
  const todo: LiteScanPlan['todo'] = []
  const skip: string[] = []
  let skippedExisting = 0
  let skippedTooLong = 0
  let skippedEmpty = 0
  for (const s of videos) {
    if (!(Number.isFinite(s.size) && s.size > 0)) {
      skip.push(s.path)
      skippedEmpty++
      continue
    }
    if (!companionNameFits(companionName(s.name, quality, s.size))) {
      skip.push(s.path)
      skippedTooLong++
      continue
    }
    const i = s.path.lastIndexOf('/')
    const dir = i < 0 ? '' : s.path.slice(0, i)
    const cName = companionName(s.name, quality, s.size)
    const copy = byPath.get(dir === '' ? cName : `${dir}/${cName}`)
    if (
      copy &&
      companionStanding({ name: copy.name, modTimeMs: copy.modTimeMs }, { size: s.size, modTimeMs: s.modTimeMs }) === 'current'
    ) {
      skip.push(s.path)
      skippedExisting++
      continue
    }
    todo.push({ path: s.path, name: s.name, size: s.size })
  }
  return { todo, skip, skippedExisting, skippedTooLong, skippedEmpty }
}

// ---------------------------------------------------------------------------------------------------------------------
// v13.21: cleaning up the lightweight copies in a scope (설정 › 영상 경량 사본 › 경량 사본 정리).
// ---------------------------------------------------------------------------------------------------------------------

export type LiteCleanupPhase = 'idle' | 'scanning' | 'running' | 'pausing' | 'paused' | 'stopping' | 'done' | 'cancelled' | 'failed'

export type LiteCleanupFailure = { path: string; reason: string }

/** How a cleanup run stands. Kept by main; the settings card shows it and the event 'lite:cleanup' pushes every change. */
export type LiteCleanupState = {
  phase: LiteCleanupPhase
  /** What the run covers (null before the first run). */
  scope: LiteBatchScope | null
  /** Copies found in the scope. */
  total: number
  /** Copies moved to the Drive trash. */
  deleted: number
  /** Deleted copies whose original video was not in the folder any more (원본 없음). */
  orphan: number
  /** Copies whose delete failed. */
  failed: number
  /** Copies handled so far (deleted + failed). */
  handled: number
  /** Vault path of the copy being deleted right now, else null. */
  current: string | null
  /** Why the run itself could not go on (phase 'failed'). */
  error: string | null
  /** The most recent single-copy failures (newest last). */
  failures: LiteCleanupFailure[]
  startedAt: number | null
  endedAt: number | null
}

/** No cleanup has run yet. */
export const IDLE_LITE_CLEANUP: LiteCleanupState = {
  phase: 'idle',
  scope: null,
  total: 0,
  deleted: 0,
  orphan: 0,
  failed: 0,
  handled: 0,
  current: null,
  error: null,
  failures: [],
  startedAt: null,
  endedAt: null
}

/** One lightweight copy to remove, with how it stands against the original named in its own name. */
export type LiteCleanupItem = {
  path: string
  name: string
  sourceName: string
  standing: CompanionStanding
}

export type LiteCleanupPlan = {
  /** Every valid lightweight copy in the scope, in path order. */
  todo: LiteCleanupItem[]
  /** How many of `todo` have no original in their folder any more (standing 'orphan'). */
  orphan: number
  /** The size of `todo` together. */
  bytes: number
}

/** What the question before a cleanup shows: how many copies would go, their size, and how many have no original. */
export type LiteCleanupPreview = { count: number; bytes: number; orphan: number }

/**
 * From one listing of the vault (or of one folder inside it), the lightweight copies a cleanup removes, in path
 * order. Only names parseCompanionName accepts are copies: every other file (originals, pictures, names that merely
 * carry the suffix) is never taken.
 */
export function planLiteCleanup(entries: readonly LiteScanEntry[]): LiteCleanupPlan {
  const byPath = new Map<string, LiteScanEntry>()
  for (const e of entries) if (!e.isDir) byPath.set(e.path, e)
  const todo: LiteCleanupItem[] = []
  let bytes = 0
  for (const e of entries) {
    if (e.isDir) continue
    const parsed = parseCompanionName(e.name)
    if (parsed === null) continue
    const i = e.path.lastIndexOf('/')
    const dir = i < 0 ? '' : e.path.slice(0, i)
    const src = byPath.get(dir === '' ? parsed.sourceName : `${dir}/${parsed.sourceName}`)
    const source = src && !src.isDir && src.size > 0 ? { size: src.size, modTimeMs: src.modTimeMs } : null
    const standing = companionStanding({ name: e.name, modTimeMs: e.modTimeMs }, source)
    todo.push({ path: e.path, name: e.name, sourceName: parsed.sourceName, standing })
    bytes += e.size
  }
  todo.sort((a, b) => a.path.localeCompare(b.path, 'ko', { numeric: true }))
  return { todo, orphan: todo.filter((t) => t.standing === 'orphan').length, bytes }
}
