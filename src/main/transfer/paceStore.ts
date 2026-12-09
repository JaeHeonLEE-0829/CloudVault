// pace.json (v13 B1): what earlier batches learned about this PC's line and about Google's time per file, so that the
// next batch's time left starts near the truth instead of at the measured defaults (pace.ts). Numbers only: seconds
// per small file by direction and by how many go at once, and seconds per byte of large files by direction.
// A new file: v12.4 does not read it. One that is missing or unreadable is the defaults.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TransferDirection } from '../../shared/types'
import type { Learned, Priors } from './estimator'
import { SECONDS_PER_BYTE, secondsPerFile } from './pace'

export type PaceOf = { perFile: Record<string, number>; perByte?: number }
export type Pace = { version: 1; up: PaceOf; down: PaceOf }

export function emptyPace(): Pace {
  return { version: 1, up: { perFile: {} }, down: { perFile: {} } }
}

/** What a value may be: a file between 10 ms and 10 s, a line between 16 KiB/s and 1 GiB/s. */
const FILE_RANGE = [0.01, 10] as const
const BYTE_RANGE = [1 / (1024 * 1024 * 1024), 1 / (16 * 1024)] as const
/** How much of a newly learned value goes into the kept one (in the log: a value twice as large moves it by 23 %). */
const NEW_SHARE = 0.3

const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi

function paceOf(raw: unknown): PaceOf {
  const out: PaceOf = { perFile: {} }
  if (typeof raw !== 'object' || raw === null) return out
  const r = raw as { perFile?: unknown; perByte?: unknown }
  if (typeof r.perFile === 'object' && r.perFile !== null) {
    for (const [n, v] of Object.entries(r.perFile)) if (/^\d{1,3}$/.test(n) && inRange(v, FILE_RANGE)) out.perFile[n] = v
  }
  if (inRange(r.perByte, BYTE_RANGE)) out.perByte = r.perByte
  return out
}

/** The kept values, or the empty ones when the file is not there or does not read: whatever is out of range is left out. */
export function loadPace(file: string): Pace {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { up?: unknown; down?: unknown } | null
    return { version: 1, up: paceOf(raw?.up), down: paceOf(raw?.down) }
  } catch {
    return emptyPace()
  }
}

export function savePace(file: string, pace: Pace): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(pace, null, 2))
  renameSync(tmp, file)
}

const blend = (old: number | undefined, now: number): number => (old === undefined ? now : Math.exp((1 - NEW_SHARE) * Math.log(old) + NEW_SHARE * Math.log(now)))

/** The kept values with what a run learned (estimator.ts learned()) taken in. Returns the same object when nothing was learned. */
export function withLearned(pace: Pace, direction: TransferDirection, l: Learned): Pace {
  const perFile = l.perFile.filter((f) => inRange(f.seconds, FILE_RANGE))
  const perByte = inRange(l.perByte, BYTE_RANGE) ? l.perByte : undefined
  if (!perFile.length && perByte === undefined) return pace
  const of: PaceOf = { perFile: { ...pace[direction].perFile } }
  if (pace[direction].perByte !== undefined) of.perByte = pace[direction].perByte
  for (const f of perFile) of.perFile[String(f.transfers)] = blend(of.perFile[String(f.transfers)], f.seconds)
  if (perByte !== undefined) of.perByte = blend(of.perByte, perByte)
  return { ...pace, [direction]: of }
}

/** Seconds one small file takes with `transfers` at once: what was learned for exactly that number, else the measured default. */
export function paceSecondsPerFile(pace: Pace | undefined, direction: TransferDirection, transfers: number): number {
  return pace?.[direction].perFile[String(transfers)] ?? secondsPerFile(direction, transfers)
}

/** What a run's estimator starts from. */
export function priorsOf(pace: Pace | undefined, direction: TransferDirection): Priors {
  const perByte = pace?.[direction].perByte ?? SECONDS_PER_BYTE[direction]
  return { perByte: { small: perByte, big: perByte } }
}
