// The guard for a full disk (v13.4 S5). The free space of the drives that hold the profile, the thumbnail store and
// rclone's cache is looked at each minute (statfs: cheap). Under 5 GB: 'low' (a notice once, background thumbnails
// stop, the thumbnail store stops growing); under 2 GB: 'critical' (a standing banner, thumbnail writes stop). A level is
// left only HYSTERESIS above its mark, so a disk that hovers at the mark does not flap; back above, everything resumes.
// For a test window, CLOUDVAULT_TEST_FREE_FILE may name a text file holding a number of GB that replaces every reading
// (read at each look); without that variable nothing but statfs is ever read.
import { readFileSync, statfsSync } from 'node:fs'
import path from 'node:path'
import type { DiskLevel, DiskState } from '../../shared/safety'

const GiB = 1024 ** 3
export const LOW_BYTES = 5 * GiB
export const CRITICAL_BYTES = 2 * GiB
export const HYSTERESIS = 512 * 1024 ** 2
export const DISK_LOOK_MS = 60 * 1000

const RANK: Record<DiskLevel, number> = { ok: 0, low: 1, critical: 2 }

/** The level of one drive after a reading, from its level before. Unknown free space keeps the level. */
export function nextLevel(prev: DiskLevel, free: number | null): DiskLevel {
  if (free === null || !Number.isFinite(free)) return prev
  if (free < CRITICAL_BYTES) return 'critical'
  if (prev === 'critical' && free < CRITICAL_BYTES + HYSTERESIS) return 'critical'
  if (free < LOW_BYTES) return 'low'
  if (prev !== 'ok' && free < LOW_BYTES + HYSTERESIS) return 'low'
  return 'ok'
}

export const worse = (a: DiskLevel, b: DiskLevel): DiskLevel => (RANK[a] >= RANK[b] ? a : b)

/** The drive root of a Windows path ('C:'), or the path itself elsewhere. */
export function driveOf(p: string): string {
  const m = /^([A-Za-z]):/.exec(p)
  return m ? `${m[1].toUpperCase()}:` : path.parse(p).root || p
}

export function statfsFree(dir: string): number | null {
  try {
    const st = statfsSync(dir)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    return null
  }
}

/** The test override (see the head of this file); undefined when it is not set or does not read as a number. */
export function testFree(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const file = env.CLOUDVAULT_TEST_FREE_FILE
  if (!file) return undefined
  try {
    const gb = Number(readFileSync(file, 'utf8').trim())
    return Number.isFinite(gb) && gb >= 0 ? gb * GiB : undefined
  } catch {
    return undefined
  }
}

export type DiskGuardDeps = {
  /** The folders to watch (profile, thumbs, rclone's cache once known); read at each look. */
  dirs: () => string[]
  /** Called when the overall level changed (never on the first look when it is 'ok'). */
  onChange: (s: DiskState, before: DiskLevel) => void
  free?: (dir: string) => number | null
  lookMs?: number
}

export class DiskGuard {
  private levels = new Map<string, DiskLevel>()
  private state: DiskState = { level: 'ok', drive: null, freeBytes: null }
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: DiskGuardDeps) {}

  get now(): DiskState {
    return this.state
  }

  /** Free bytes of the drive holding `dir` (the test override applies), null when it can not be asked. */
  freeOf(dir: string): number | null {
    const fake = testFree()
    if (fake !== undefined) return fake
    return (this.deps.free ?? statfsFree)(dir)
  }

  /** One look at every drive; the overall level is the worst. Never throws. */
  look(): DiskState {
    try {
      const byDrive = new Map<string, string>()
      for (const d of this.deps.dirs()) if (d) byDrive.set(driveOf(d), d)
      // The worst level, and of the drives at it the one with the least room.
      let pick: { letter: string; level: DiskLevel; free: number | null } | null = null
      for (const [letter, dir] of byDrive) {
        const free = this.freeOf(dir)
        const level = nextLevel(this.levels.get(letter) ?? 'ok', free)
        this.levels.set(letter, level)
        const r = { letter, level, free }
        if (!pick || RANK[level] > RANK[pick.level] || (RANK[level] === RANK[pick.level] && (free ?? Infinity) < (pick.free ?? Infinity))) pick = r
      }
      const before = this.state.level
      this.state = pick ? { level: pick.level, drive: pick.letter, freeBytes: pick.free } : { level: 'ok', drive: null, freeBytes: null }
      if (this.state.level !== before) {
        try {
          this.deps.onChange(this.state, before)
        } catch {
          /* a listener's failure is not the guard's */
        }
      }
    } catch {
      /* the next look tries again */
    }
    return this.state
  }

  start(): void {
    if (this.timer) return
    this.look()
    this.timer = setInterval(() => this.look(), this.deps.lookMs ?? DISK_LOOK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

/**
 * Why `bytes` can not be written to the drive holding `dir` now (a download that would certainly fail half-way), or
 * null. Only when the free space is known and smaller: nothing is refused on a guess.
 */
export function noRoomText(o: { bytes: number; free: number | null; drive: string }): string | null {
  if (o.free === null || !(o.bytes > o.free)) return null
  const gb = (n: number): string => (n >= GiB ? `${(n / GiB).toFixed(1)}GB` : `${Math.max(1, Math.round(n / 1024 ** 2))}MB`)
  return `${o.drive} 드라이브에 빈 공간이 부족해 받지 않았습니다 (필요 ${gb(o.bytes)}, 남은 공간 ${gb(o.free)}). 공간을 비운 뒤 [다시 시도] 를 눌러 주세요.`
}
