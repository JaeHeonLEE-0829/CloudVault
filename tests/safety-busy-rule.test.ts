// v13.4 S4: the troubleshooting buttons never cut short something under way; they say why instead.
import { describe, expect, it } from 'vitest'
import { refusalFor, type ActiveWork } from '../src/main/safety/busyRule'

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
