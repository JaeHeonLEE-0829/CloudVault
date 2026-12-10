// v13.4 S4: the troubleshooting buttons never cut short something under way; they say why instead.
import { describe, expect, it } from 'vitest'
import { migrationMoving, pauseMigrationAtQuit, refusalFor, type ActiveWork } from '../src/main/safety/busyRule'

const idle: ActiveWork = { sending: 0, xdrivePending: 0, xdriveCopying: 0, migrating: false, verifying: false, backingUp: false, binRun: false, deletes: 0, moving: false }

describe('the busy rule', () => {
  it('nothing under way: every action may run', () => {
    for (const a of ['reconnect-drive', 'restart-rclone', 'restore', 'restart-app', 'resume-move'] as const) expect(refusalFor(a, idle, 'X:')).toBeNull()
  })
  it('a transfer being sent stops restarts, not a reconnect of the drive (transfers do not go through it)', () => {
    const w = { ...idle, sending: 2 }
    expect(refusalFor('restart-rclone', w, 'X:')).toContain('전송 2개')
    expect(refusalFor('restore', w, 'X:')).toContain('전송 2개')
    expect(refusalFor('restart-app', w, 'X:')).toContain('전송 2개')
    expect(refusalFor('reconnect-drive', w, 'X:')).toBeNull()
  })
  it('the drive uploading or being copied into stops everything that would cut it, with the letter', () => {
    expect(refusalFor('reconnect-drive', { ...idle, xdrivePending: 3 }, 'Y:')).toBe('Y: 에 넣은 파일 3개가 아직 올라가는 중이라 지금은 할 수 없습니다. 다 올라간 뒤 다시 눌러 주세요.')
    expect(refusalFor('restart-app', { ...idle, xdriveCopying: 1 }, 'Y:')).toContain('탐색기가 Y: 에 복사하는 중')
  })
  it('a move stops a reconnect, restarts and a second resume', () => {
    const w = { ...idle, moving: true }
    for (const a of ['reconnect-drive', 'restart-rclone', 'restore', 'restart-app', 'resume-move'] as const) expect(refusalFor(a, w, 'X:')).not.toBeNull()
  })
  it('the MEGA migration counts as moving only while it copies and is not held (review S4)', () => {
    expect(migrationMoving({ phase: 'running', held: false })).toBe(true)
    expect(migrationMoving({ phase: 'running', held: true })).toBe(false)
    expect(migrationMoving({ phase: 'waiting-quota', held: false })).toBe(false)
    expect(migrationMoving({ phase: 'paused', held: false })).toBe(false)
  })

  it('quitting leaves a held migration, and one waiting for quota at our own restart, as saved (review S4)', () => {
    // Held by safe mode or a restore: never paused, whatever the quit.
    expect(pauseMigrationAtQuit({ phase: 'running', held: true, ourRestart: true })).toBe(false)
    expect(pauseMigrationAtQuit({ phase: 'running', held: true, ourRestart: false })).toBe(false)
    // Our restart: a waiting or idle migration keeps its phase; a copying one (refused before) is still stopped.
    expect(pauseMigrationAtQuit({ phase: 'waiting-quota', held: false, ourRestart: true })).toBe(false)
    expect(pauseMigrationAtQuit({ phase: 'idle', held: false, ourRestart: true })).toBe(false)
    expect(pauseMigrationAtQuit({ phase: 'running', held: false, ourRestart: true })).toBe(true)
    // The tray's 종료 pauses as ever.
    expect(pauseMigrationAtQuit({ phase: 'waiting-quota', held: false, ourRestart: false })).toBe(true)
  })

  it('the other work stops only what restarts', () => {
    for (const w of [{ migrating: true }, { verifying: true }, { backingUp: true }, { binRun: true }, { deletes: 1 }]) {
      const busy = { ...idle, ...w }
      expect(refusalFor('restart-app', busy, 'X:')).not.toBeNull()
      expect(refusalFor('restart-rclone', busy, 'X:')).not.toBeNull()
      expect(refusalFor('reconnect-drive', busy, 'X:')).toBeNull()
      expect(refusalFor('resume-move', busy, 'X:')).toBeNull()
    }
  })
})
