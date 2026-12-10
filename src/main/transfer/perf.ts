// What each performance level (설정 > 전송 > 성능; v13 B3) gives rclone beside the number of files at once (pace.ts).
// Every value is from the measurement on the real vault of 2026-12-08 (raw\2026-12-08-v13\measure-report.md).
//
// The bound behind all of it: Google counts an allowance per user and minute (325,000 units; a download call costs
// 200, so about 27 a second) and refuses LATE - a fast run draws no refusal itself, the next run does. A content
// comparison makes one download call per pair. So no setting here averages more than about 27 pairs a second:
// 빠르게 is the fastest setting that stayed clean when it was held for minutes (19 pairs a second), and 최대 uses the
// fastest setting measured (63-82 pairs a second) only in bursts of at most 1,000 pairs a minute and a half.
import type { TransferDirection } from '../../shared/types'
import type { DateOnlyChoice, PerfLevel } from '../../shared/uiPrefs'

/**
 * The Drive pacer of the transfer daemon, as environment variables of `rclone rcd`: rclone reads
 * RCLONE_DRIVE_<OPTION> as the default of every Google Drive remote it makes. 보통: rclone's own (100 ms, burst 100),
 * which holds small uploads at about 5 files a second however many go at once; 빠르게 and 최대: 10 ms / burst 200
 * (7.26 files/s at 16, 12.43 at 32). They hold from the daemon's start, so a change of level shows at the next start
 * of the app.
 */
export function daemonPacerEnv(level: PerfLevel): Record<string, string> {
  if (level === 'normal') return {}
  return { RCLONE_DRIVE_PACER_MIN_SLEEP: '10ms', RCLONE_DRIVE_PACER_BURST: '200' }
}

/** A content comparison of at most this many pairs may use the burst setting at 최대. */
export const BURST_MAX_PAIRS = 1000
/** ... and the pairs compared that way within this long count against it (Google's minute, and half a minute for its lateness). */
export const BURST_WINDOW_MS = 90_000

/** `--checkers` and the Drive pacer of one `rclone cryptcheck`. The pacer is always named: the process inherits the daemon's environment. */
const CHECK_FLAGS = {
  normal: ['--checkers', '16', '--drive-pacer-min-sleep', '100ms', '--drive-pacer-burst', '100'],
  fast: ['--checkers', '32', '--drive-pacer-min-sleep', '50ms', '--drive-pacer-burst', '100'],
  burst: ['--checkers', '128', '--drive-pacer-min-sleep', '1ms', '--drive-pacer-burst', '400']
} as const

/** Pairs a second each setting gave (11.03, 19.24 held over 3,000 pairs, 63.04 the slower of two short runs). */
const CHECK_RATE = { normal: 11, fast: 19, burst: 63 } as const

/** The pairs compared with the burst setting, by time: what 최대 has drawn of Google's allowance lately. */
export type BurstBudget = { used: { at: number; pairs: number }[] }

export function newBurstBudget(): BurstBudget {
  return { used: [] }
}

function burstUsed(budget: BurstBudget, now: number): number {
  budget.used = budget.used.filter((u) => now - u.at < BURST_WINDOW_MS)
  return budget.used.reduce((n, u) => n + u.pairs, 0)
}

type CheckSetting = keyof typeof CHECK_FLAGS

/** Which setting a comparison of `pairs` pairs runs with; `budget` (최대 only) is asked, not changed. */
function checkSetting(level: PerfLevel, pairs: number, budget: BurstBudget | undefined, now: number): CheckSetting {
  if (level === 'normal') return 'normal'
  if (level !== 'max') return 'fast'
  const used = budget ? burstUsed(budget, now) : 0
  if (pairs > 0 && used + pairs <= BURST_MAX_PAIRS) return 'burst'
  // While burst pairs count against Google's minute, what follows them goes at 보통's pace: 1,000 burst pairs and 빠르게
  // for the rest of the minute would be about 1,840 downloads, over the 1,625 Google allows; with 보통 it is about 1,490.
  return used > 0 ? 'normal' : 'fast'
}

/**
 * The flags of a `cryptcheck` of `pairs` pairs. At 최대 a list that fits what is left of the burst allowance runs with
 * the burst setting and is written into `budget`; a longer one runs as 빠르게, and one that comes within a minute and
 * a half of a burst runs as 보통.
 */
export function cryptcheckFlags(level: PerfLevel, pairs: number, budget?: BurstBudget, now: number = Date.now()): string[] {
  const setting = checkSetting(level, pairs, budget, now)
  if (setting === 'burst') budget?.used.push({ at: now, pairs })
  return [...CHECK_FLAGS[setting]]
}

/** Large files are read from the disk at about this rate while they are compared. Not measured: a careful guess for the estimate only. */
const COMPARE_READ_BYTES_PER_S = 100 * 1024 * 1024

/** Pairs a second a comparison of `pairs` pairs is expected to make at a level (the time left of a check starts from it). */
export function comparePairsPerSecond(level: PerfLevel, pairs: number, budget?: BurstBudget, now: number = Date.now()): number {
  return CHECK_RATE[checkSetting(level, pairs, budget, now)]
}

/**
 * How long comparing `pairs` pairs of `bytes` bytes in all is expected to take, in seconds: the pairs at the level's
 * rate, plus reading the PC's files.
 */
export function compareSeconds(level: PerfLevel, pairs: number, bytes: number, budget?: BurstBudget, now: number = Date.now()): number {
  if (pairs <= 0) return 0
  return pairs / comparePairsPerSecond(level, pairs, budget, now) + Math.max(0, bytes) / COMPARE_READ_BYTES_PER_S
}

/** A check that would compare more pairs than this asks first (when the setting is to ask) ... */
export const ASK_ABOVE_PAIRS = 200
/** ... and so does one that is expected to take longer than this. */
export const ASK_ABOVE_SECONDS = 60

export function isLongCompare(pairs: number, seconds: number): boolean {
  return pairs > ASK_ABOVE_PAIRS || seconds > ASK_ABOVE_SECONDS
}

/**
 * What a pre-check does with the `pairs` files (of `bytes` in all) it would have to compare by content, by the setting
 * 날짜만 다른 파일: 항상 내용 비교 compares, 항상 같은 파일로 보기 skips them as already there, and 물어보기 compares a
 * short list and asks about a long one (isLongCompare), with the count and the seconds comparing is expected to take.
 */
export function dateOnlyDecision(
  setting: DateOnlyChoice,
  level: PerfLevel,
  found: { pairs: number; bytes: number },
  budget?: BurstBudget,
  now: number = Date.now()
): 'compare' | 'same' | { ask: { count: number; seconds: number } } {
  if (setting === 'compare' || setting === 'same') return setting
  const seconds = compareSeconds(level, found.pairs, found.bytes, budget, now)
  return isLongCompare(found.pairs, seconds) ? { ask: { count: found.pairs, seconds } } : 'compare'
}

/**
 * How a download is split into streams (rclone's `_config`): at 빠르게 and 최대 files of 64 MiB and more come in 4
 * streams (a file downloaded alone went 1.5 times as fast; with 4 files on their way the line is full either way).
 * 보통 and every upload: rclone's own.
 */
export function downloadStreams(level: PerfLevel, direction: TransferDirection): { streams: number; cutoffBytes: number } | undefined {
  if (direction !== 'down' || level === 'normal') return undefined
  return { streams: 4, cutoffBytes: 64 * 1024 * 1024 }
}

/**
 * How fast thumbnails read from Drive at each level (v13.2 T1; raw\2026-12-09-v13.2\measure-report.md): `atOnce`
 * reads at a time, at most `perSecond` started a second over time, `burst` at once after a quiet while. One read costs
 * three Drive calls (a lookup, the metadata, the download). 보통 keeps rclone's own pacer, which holds it to about 4-5
 * a second whatever the number; 빠르게 and 최대 stay below the ~16 a second Google allowed over minutes (33 a second
 * were refused after one). Followed at once when the level changes (the pacer itself only from the next start).
 * Background work gets half of `perSecond` and of `atOnce` at most (thumbnails.ts).
 */
export type ThumbRate = { atOnce: number; perSecond: number; burst: number }
export const THUMB_RATE_BY_LEVEL: Record<PerfLevel, ThumbRate> = {
  normal: { atOnce: 16, perSecond: 5, burst: 30 },
  fast: { atOnce: 32, perSecond: 10, burst: 60 },
  max: { atOnce: 48, perSecond: 14, burst: 80 }
}
export const thumbRate = (level: PerfLevel): ThumbRate => THUMB_RATE_BY_LEVEL[level] ?? THUMB_RATE_BY_LEVEL.normal

/**
 * v13.6 M2: how many files of one folder a move or a merge inside the vault sends at once (vault/move.ts `pool`). Each
 * file is three Drive calls in a row (two lookups and the move), so several at once mostly fill the waits; the Drive
 * pacer of the daemon still spaces the calls, and rclone backs off by itself when Google slows writes. Not measured on
 * the drive: the log line `보관함 옮김 … (N초, 초당 x.x개)` tells the real rate after install. Folders always go one at a time.
 */
export const MOVE_POOL_BY_LEVEL: Record<PerfLevel, number> = { normal: 4, fast: 6, max: 8 }
export const movePool = (level: PerfLevel): number => MOVE_POOL_BY_LEVEL[level] ?? MOVE_POOL_BY_LEVEL.normal
