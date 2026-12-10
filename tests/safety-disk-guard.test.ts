// v13.4 S5: the free-space levels with hysteresis, the worst drive, the test override, and the sentence of a download
// that can not fit (only when the free space is known and smaller: nothing refused on a guess).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CRITICAL_BYTES, DiskGuard, HYSTERESIS, LOW_BYTES, driveOf, nextLevel, noRoomText, testFree } from '../src/main/safety/diskGuard'
import type { DiskLevel, DiskState } from '../src/shared/safety'

const GB = 1024 ** 3

describe('levels', () => {
  it('under 5 GB low, under 2 GB critical', () => {
    expect(nextLevel('ok', 10 * GB)).toBe('ok')
    expect(nextLevel('ok', LOW_BYTES - 1)).toBe('low')
    expect(nextLevel('ok', CRITICAL_BYTES - 1)).toBe('critical')
    expect(nextLevel('low', CRITICAL_BYTES - 1)).toBe('critical')
  })
  it('a level is left only a margin above its mark (no flapping)', () => {
    expect(nextLevel('low', LOW_BYTES + 1)).toBe('low')
    expect(nextLevel('low', LOW_BYTES + HYSTERESIS)).toBe('ok')
    expect(nextLevel('critical', CRITICAL_BYTES + 1)).toBe('critical')
    expect(nextLevel('critical', CRITICAL_BYTES + HYSTERESIS)).toBe('low')
    expect(nextLevel('critical', LOW_BYTES + HYSTERESIS)).toBe('ok')
  })
  it('a reading that failed keeps the level', () => {
    expect(nextLevel('low', null)).toBe('low')
    expect(nextLevel('ok', Number.NaN)).toBe('ok')
  })
  it('a series hovering at the mark changes once', () => {
    let level: DiskLevel = 'ok'
    const seen: DiskLevel[] = []
    for (const free of [6, 4.9, 5.1, 4.95, 5.2, 5.4, 5.6].map((g) => g * GB)) {
      const next = nextLevel(level, free)
      if (next !== level) seen.push(next)
      level = next
    }
    expect(seen).toEqual(['low', 'ok'])
  })
})

describe('DiskGuard', () => {
  it('watches each drive once, reports the worst, tells changes only', () => {
    const free: Record<string, number | null> = { 'C:\\profile': 10 * GB, 'D:\\cache': 10 * GB }
    const changes: [DiskState, DiskLevel][] = []
    const g = new DiskGuard({ dirs: () => ['C:\\profile', 'C:\\profile\\thumbs', 'D:\\cache'], free: (d) => free[d] ?? free['C:\\profile'], onChange: (s, b) => changes.push([s, b]) })
    expect(g.look()).toEqual({ level: 'ok', drive: 'C:', freeBytes: 10 * GB })
    expect(changes).toEqual([])
    free['D:\\cache'] = 1 * GB
    expect(g.look()).toEqual({ level: 'critical', drive: 'D:', freeBytes: 1 * GB })
    free['D:\\cache'] = 2.2 * GB
    expect(g.look().level).toBe('critical')
    free['D:\\cache'] = 9 * GB
    expect(g.look().level).toBe('ok')
    expect(changes.map(([s, b]) => [b, s.level])).toEqual([
      ['ok', 'critical'],
      ['critical', 'ok']
    ])
  })
  it('a listener that throws does not stop the guard', () => {
    let free = 10 * GB
    const g = new DiskGuard({ dirs: () => ['C:\\p'], free: () => free, onChange: () => { throw new Error('x') } })
    free = GB
    expect(g.look().level).toBe('critical')
  })
})

describe('the test override', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })
  it('is read only when CLOUDVAULT_TEST_FREE_FILE names a file holding a number of GB', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-free-'))
    dirs.push(d)
    const f = path.join(d, 'free.txt')
    fs.writeFileSync(f, '1.5\n')
    expect(testFree({ CLOUDVAULT_TEST_FREE_FILE: f })).toBe(1.5 * GB)
    expect(testFree({})).toBeUndefined()
    fs.writeFileSync(f, 'lots')
    expect(testFree({ CLOUDVAULT_TEST_FREE_FILE: f })).toBeUndefined()
  })
})

describe('a download that can not fit', () => {
  it('is refused with the needed and the free room, only when both are known and it is bigger', () => {
    expect(noRoomText({ bytes: 3 * GB, free: 1 * GB, drive: 'E:' })).toBe(
      'E: 드라이브에 빈 공간이 부족해 받지 않았습니다 (필요 3.0GB, 남은 공간 1.0GB). 공간을 비운 뒤 [다시 시도] 를 눌러 주세요.'
    )
    expect(noRoomText({ bytes: 3 * GB, free: null, drive: 'E:' })).toBeNull()
    expect(noRoomText({ bytes: GB, free: GB, drive: 'E:' })).toBeNull()
    expect(noRoomText({ bytes: 5 * 1024 ** 2, free: 1024 ** 2, drive: 'E:' })).toContain('필요 5MB, 남은 공간 1MB')
  })
  it('names the drive by its letter', () => {
    expect(driveOf('e:\\Downloads\\x')).toBe('E:')
    expect(driveOf('C:/a')).toBe('C:')
  })
})
