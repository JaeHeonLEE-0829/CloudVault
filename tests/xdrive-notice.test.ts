import { describe, expect, it } from 'vitest'
import { CONNECT_REFUSED, clearElsewhereQuestion, driveTakenText, driveTitle, unmountWarning, wakeNotice, xdriveNoticeText } from '../src/main/vault/xdriveNotice'
import type { XDriveNotice } from '../src/main/vault/xdrive'
import { forget } from '../src/main/vault/mount'
import type { RcCaller } from '../src/main/rclone/client'

describe('what the X: drive tells the user', () => {
  it('words each notice', () => {
    // Spec 5.1 writes the two one-sentence notices (all uploaded, out of space) without a full stop.
    expect(xdriveNoticeText({ kind: 'all-uploaded', count: 3 }, 'X:')).toEqual({ title: 'X: 드라이브', body: '파일 3개가 모두 올라갔습니다' })
    expect(xdriveNoticeText({ kind: 'failing', names: ['a', 'b'], tries: 3 }, 'X:').body).toBe(
      '파일 2개를 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.'
    )
    expect(xdriveNoticeText({ kind: 'out-of-space' }, 'X:').body).toBe('임시 보관 공간이 부족해 올리기가 멈췄습니다')
    expect(xdriveNoticeText({ kind: 'interrupted', count: 2 }, 'X:').body).toBe(
      '복사가 끊긴 파일 2개는 올리지 않았습니다. 다시 넣어 주세요. 따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 디스크 공간을 차지합니다.'
    )
    expect(wakeNotice()).toEqual({ title: 'CloudVault', body: '절전에서 돌아왔습니다. 전송을 이어 갑니다.' })
  })

  it('fits 을/를 to the one name that is failing (spec 2.5 D89)', () => {
    const body = (name: string): string => xdriveNoticeText({ kind: 'failing', names: [name], tries: 3 }, 'X:').body
    expect(body('여행 사진')).toBe('‘여행 사진’을 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.')
    expect(body('메모')).toBe('‘메모’를 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.')
    expect(body('영상01.mkv')).toBe('‘영상01.mkv’을(를) 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.')
  })

  it('titles every notice with the configured letter', () => {
    expect(driveTitle('Y:')).toBe('Y: 드라이브')
    const notices: XDriveNotice[] = [
      { kind: 'all-uploaded', count: 1 },
      { kind: 'failing', names: ['a'], tries: 3 },
      { kind: 'out-of-space' },
      { kind: 'interrupted', count: 1 }
    ]
    for (const n of notices) expect(xdriveNoticeText(n, 'Y:').title).toBe('Y: 드라이브')
  })

  it('says what clearing the list leaves behind while the chosen cache place can not be used', () => {
    const q = clearElsewhereQuestion('E:\\cache\\cloudvault-interrupted')
    expect(q.message).toContain('그래도 목록을 지울까요?')
    expect(q.detail).toContain('지워지지 않고 다음 폴더에 남아 공간을 차지합니다.\nE:\\cache\\cloudvault-interrupted\n')
    expect(q.detail).toContain('기본 위치에 따로 옮겨 둔 파일이 있으면 지금 함께 지웁니다')
  })

  it('asks before disconnecting only when something would be delayed or lost', () => {
    expect(unmountWarning({ pending: 0, writing: 0 }, 'X:')).toBeNull()
    // With the letter X: the sentences are those of v11, character for character.
    expect(unmountWarning({ pending: 3, writing: 0 }, 'X:')).toBe(
      'X: 드라이브에 넣은 파일 3개가 아직 올라가지 않았습니다. 지금 해제하면 다음에 X: 를 연결할 때 이어서 올라갑니다.'
    )
    expect(unmountWarning({ pending: 0, writing: 1 }, 'X:')).toBe(
      '탐색기가 아직 X: 에 복사하고 있는 파일이 1개 있습니다. 지금 해제하면 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.'
    )
    expect(unmountWarning({ pending: 2, writing: 1 }, 'X:')!.split('\n')).toHaveLength(2)
    expect(unmountWarning({ pending: 2, writing: 1 }, 'Y:')).toBe(
      'Y: 드라이브에 넣은 파일 2개가 아직 올라가지 않았습니다. 지금 해제하면 다음에 Y: 를 연결할 때 이어서 올라갑니다.\n' +
        '탐색기가 아직 Y: 에 복사하고 있는 파일이 1개 있습니다. 지금 해제하면 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.'
    )
  })

  it('says why the drive was not connected after a failed look at its cache, with the configured letter', () => {
    expect(CONNECT_REFUSED.cacheUnread('X:', 'EPERM')).toBe('X: 임시 보관을 확인하지 못해 연결하지 않았습니다: EPERM')
    expect(CONNECT_REFUSED.notSetAside('X:', 'EBUSY')).toBe('복사가 끊긴 파일을 따로 옮기지 못해 X: 를 연결하지 않았습니다: EBUSY')
    expect(CONNECT_REFUSED.cacheUnread('Y:', 'EPERM')).toBe('Y: 임시 보관을 확인하지 못해 연결하지 않았습니다: EPERM')
    expect(CONNECT_REFUSED.notSetAside('Y:', 'EBUSY')).toBe('복사가 끊긴 파일을 따로 옮기지 못해 Y: 를 연결하지 않았습니다: EBUSY')
  })

  it('says why it did not connect a drive letter another program holds, with the configured letter', () => {
    expect(driveTakenText('X:')).toBe(
      'X: 를 다른 프로그램이 쓰고 있어 연결하지 않았습니다. 이전에 켠 rclone 이 남아 있을 수 있습니다. 작업 관리자에서 rclone.exe 를 끝내거나 PC 를 다시 시작한 뒤 다시 시도해 주세요.'
    )
    // The letter as the user knows it, however settings.json spells it.
    expect(driveTakenText('y:\\')).toBe(
      'Y: 를 다른 프로그램이 쓰고 있어 연결하지 않았습니다. 이전에 켠 rclone 이 남아 있을 수 있습니다. 작업 관리자에서 rclone.exe 를 끝내거나 PC 를 다시 시작한 뒤 다시 시도해 주세요.'
    )
  })
})

describe('telling the drive about a change the app made in the vault', () => {
  it('asks the vault VFS to forget the folder, and swallows any failure', async () => {
    const calls: [string, unknown][] = []
    const rc = (async (p: string, a?: unknown) => {
      calls.push([p, a])
      throw new Error('vfs not found') // what rclone answers while X: is not mounted
    }) as RcCaller
    await expect(forget(rc, 'gcrypt', '사진/2024')).resolves.toBeUndefined()
    expect(calls).toEqual([['vfs/forget', { fs: 'gcrypt:', dir: '사진/2024' }]])
  })
})
