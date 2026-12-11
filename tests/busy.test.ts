import { describe, expect, it } from 'vitest'
import { isBusy, quitLines, shouldAutoShow, type Work } from '../src/main/busy'

const none: Work = { transfers: 0, xdrivePending: 0, xdriveCopying: 0, migrating: false, verifying: false, backingUp: false, restoring: false, pendingDeletes: 0 }

describe('work under way when the app is quit, the PC shuts down or sleeps', () => {
  it('is busy when anything is under way', () => {
    expect(isBusy(none)).toBe(false)
    for (const w of [
      { transfers: 1 },
      { xdrivePending: 2 },
      { xdriveCopying: 1 },
      { migrating: true },
      { verifying: true },
      { backingUp: true },
      { pendingDeletes: 1 }
    ]) {
      expect(isBusy({ ...none, ...w })).toBe(true)
    }
  })

  it('says what happens to each thing when the app is quit', () => {
    expect(quitLines(none, 'X:')).toEqual([])
    // With the letter X: the sentences are those of v11, character for character.
    expect(
      quitLines({ transfers: 2, xdrivePending: 3, xdriveCopying: 1, migrating: true, verifying: true, backingUp: true, restoring: false, pendingDeletes: 1 }, 'X:')
    ).toEqual([
      '전송 2개가 끝나지 않았습니다. 다음에 앱을 켜면 이어서 합니다.',
      'X: 드라이브에 넣은 파일 3개가 아직 올라가지 않았습니다. 다음에 앱을 켤 때 이어서 올라갑니다.',
      '탐색기가 아직 X: 에 복사하고 있는 파일이 1개 있습니다. 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.',
      'MEGA에서 옮기는 중입니다. 멈추고, 다음에 앱을 켜면 이어서 합니다.',
      '검증하는 중입니다. 멈추며, 다시 시작해야 합니다.',
      '이 PC에 저장하는 중입니다. 멈추며, 같은 폴더를 다시 고르면 이어서 받습니다.',
      '삭제 예정 1개는 취소됩니다 (지워지지 않습니다).'
    ])
    expect(quitLines({ ...none, xdriveCopying: 2 }, 'X:')).toHaveLength(1)
  })

  it('names the drive by the configured letter', () => {
    expect(quitLines({ ...none, xdrivePending: 3, xdriveCopying: 1 }, 'Y:')).toEqual([
      'Y: 드라이브에 넣은 파일 3개가 아직 올라가지 않았습니다. 다음에 앱을 켤 때 이어서 올라갑니다.',
      '탐색기가 아직 Y: 에 복사하고 있는 파일이 1개 있습니다. 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.'
    ])
  })

  it('counts a restore from the trash as work under way', () => {
    expect(isBusy({ ...none, restoring: true })).toBe(true)
    expect(quitLines({ ...none, restoring: true }, 'X:')).toEqual(['휴지통에서 복원하거나 완전히 삭제하는 중입니다. 하던 항목까지만 하고 멈춥니다.'])
    const all = quitLines({ transfers: 2, xdrivePending: 3, xdriveCopying: 1, migrating: true, verifying: true, backingUp: true, restoring: true, pendingDeletes: 1 }, 'X:')
    expect(all.slice(-3)).toEqual(['이 PC에 저장하는 중입니다. 멈추며, 같은 폴더를 다시 고르면 이어서 받습니다.', '휴지통에서 복원하거나 완전히 삭제하는 중입니다. 하던 항목까지만 하고 멈춥니다.', '삭제 예정 1개는 취소됩니다 (지워지지 않습니다).'])
  })

  it('opens the transfer window by itself once for each burst of activity', () => {
    const o = { active: true, windowOpen: false, closedThisBurst: false, enabled: true }
    expect(shouldAutoShow(o)).toBe(true)
    expect(shouldAutoShow({ ...o, windowOpen: true })).toBe(false)
    expect(shouldAutoShow({ ...o, closedThisBurst: true })).toBe(false)
    expect(shouldAutoShow({ ...o, enabled: false })).toBe(false)
    expect(shouldAutoShow({ ...o, active: false })).toBe(false)
  })
})

describe('v13.9 review M4: a playback cache action', () => {
  it('counts as work under way when quitting, with its own line', () => {
    expect(isBusy({ ...none, cacheAction: true })).toBe(true)
    expect(isBusy({ ...none, cacheAction: false })).toBe(false)
    expect(quitLines({ ...none, cacheAction: true }, 'X:')).toEqual(['재생 캐시를 바꾸거나 비우는 중입니다. 안전한 곳에서 멈춘 뒤 끕니다 (1분까지 기다립니다).'])
  })
})
