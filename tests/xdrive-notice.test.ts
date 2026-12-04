import { describe, expect, it } from 'vitest'
import { driveTakenText, unmountWarning, wakeNotice, xdriveNoticeText } from '../src/main/vault/xdriveNotice'
import { forget } from '../src/main/vault/mount'
import type { RcCaller } from '../src/main/rclone/client'

describe('what the X: drive tells the user', () => {
  it('words each notice', () => {
    // Spec 5.1 writes the two one-sentence notices (all uploaded, out of space) without a full stop.
    expect(xdriveNoticeText({ kind: 'all-uploaded', count: 3 })).toEqual({ title: 'X: 드라이브', body: '파일 3개가 모두 올라갔습니다' })
    expect(xdriveNoticeText({ kind: 'failing', names: ['영상01.mkv'], tries: 3 }).body).toBe(
      '‘영상01.mkv’을 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.'
    )
    expect(xdriveNoticeText({ kind: 'failing', names: ['a', 'b'], tries: 3 }).body).toBe(
      '파일 2개를 올리지 못하고 있습니다 (3번 시도). 계속 다시 시도합니다.'
    )
    expect(xdriveNoticeText({ kind: 'out-of-space' }).body).toBe('임시 보관 공간(C:)이 부족해 올리기가 멈췄습니다')
    expect(xdriveNoticeText({ kind: 'interrupted', count: 2 }).body).toBe(
      '복사가 끊긴 파일 2개는 올리지 않았습니다. 다시 넣어 주세요. 따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 C: 공간을 차지합니다.'
    )
    expect(wakeNotice()).toEqual({ title: 'CloudVault', body: '절전에서 돌아왔습니다. 전송을 이어 갑니다.' })
  })

  it('asks before disconnecting only when something would be delayed or lost', () => {
    expect(unmountWarning({ pending: 0, writing: 0 })).toBeNull()
    expect(unmountWarning({ pending: 3, writing: 0 })).toBe(
      'X: 드라이브에 넣은 파일 3개가 아직 올라가지 않았습니다. 지금 해제하면 다음에 X: 를 연결할 때 이어서 올라갑니다.'
    )
    expect(unmountWarning({ pending: 0, writing: 1 })).toBe(
      '탐색기가 아직 X: 에 복사하고 있는 파일이 1개 있습니다. 지금 해제하면 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.'
    )
    expect(unmountWarning({ pending: 2, writing: 1 })!.split('\n')).toHaveLength(2)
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
