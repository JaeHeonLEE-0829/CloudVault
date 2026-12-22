// What the main process tells the user about the vault drive (X:): the text of its notifications, the question
// before it is disconnected, and the notice after the PC wakes up with work under way (spec 5.1, 5.8). Every builder
// takes the drive letter as the user knows it (driveLetter(mountPoint)): none has a fixed 'X:'.
import { withEul } from '../../shared/josa'
import { driveLetter } from '../../shared/vaultNames'
import type { XDriveNotice } from './xdrive'

export { driveLetter }

/** The title of the drive's notifications: 'X: 드라이브'. */
export const driveTitle = (letter: string): string => `${letter} 드라이브`

export function xdriveNoticeText(n: XDriveNotice, letter: string): { title: string; body: string } {
  const title = driveTitle(letter)
  switch (n.kind) {
    case 'all-uploaded':
      return { title, body: `파일 ${n.count}개가 모두 올라갔습니다` }
    case 'failing': {
      const what = n.names.length === 1 ? withEul(n.names[0]) : `파일 ${n.names.length}개를`
      return { title, body: `${what} 올리지 못하고 있습니다 (${n.tries}번 시도). 계속 다시 시도합니다.` }
    }
    case 'out-of-space':
      return { title, body: '임시 보관 공간이 부족해 올리기가 멈췄습니다' }
    case 'interrupted':
      return {
        title,
        body:
          `복사가 끊긴 파일 ${n.count}개는 올리지 않았습니다. 다시 넣어 주세요. ` +
          '따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 디스크 공간을 차지합니다.'
      }
  }
}

/**
 * What disconnecting the drive now would delay (`pending`: files waiting or uploading) or lose (`writing`: files
 * Explorer is still copying in), one sentence each; null when nothing.
 */
export function unmountWarning(o: { pending: number; writing: number }, letter: string): string | null {
  const lines: string[] = []
  if (o.pending > 0) {
    lines.push(
      `${letter} 드라이브에 넣은 파일 ${o.pending}개가 아직 올라가지 않았습니다. 지금 해제하면 다음에 ${letter} 를 연결할 때 이어서 올라갑니다.`
    )
  }
  if (o.writing > 0) {
    lines.push(
      `탐색기가 아직 ${letter} 에 복사하고 있는 파일이 ${o.writing}개 있습니다. 지금 해제하면 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.`
    )
  }
  return lines.length ? lines.join('\n') : null
}

/**
 * The question before [목록 지우기] while the chosen cache place can not be used: the files set aside there (`folder`)
 * can not be deleted now, and the list is the only thing that names them.
 */
export function clearElsewhereQuestion(folder: string): { message: string; detail: string } {
  return {
    message: '고른 재생 캐시 위치를 지금 쓸 수 없습니다. 그래도 목록을 지울까요?',
    detail:
      '지금 지우면 어떤 파일을 다시 넣어야 하는지 이 목록으로 확인할 수 없습니다. ' +
      `고른 위치에 따로 옮겨 둔 파일은 지워지지 않고 다음 폴더에 남아 공간을 차지합니다.\n${folder}\n\n` +
      '이번에 기본 위치에 따로 옮겨 둔 파일이 있으면 지금 함께 지웁니다.\n\n' +
      '드라이브를 다시 연결하고 앱을 다시 켠 뒤 지우면 고른 위치의 파일까지 함께 정리됩니다.'
  }
}

/** Why the app did not connect the drive: its look at the drive's cache, or setting the cut-off copies aside, failed. */
export const CONNECT_REFUSED = {
  cacheUnread: (letter: string, why: string): string => `${letter} 임시 보관을 확인하지 못해 연결하지 않았습니다: ${why}`,
  notSetAside: (letter: string, why: string): string => `복사가 끊긴 파일을 따로 옮기지 못해 ${letter} 를 연결하지 않았습니다: ${why}`
} as const

/**
 * Why the drive was not connected: its letter is there although this app's rclone has no mount on it (an rclone
 * left from a run that ended without shutting down may still hold it, spec 5.1).
 */
export function driveTakenText(mountPoint: string): string {
  return (
    `${driveLetter(mountPoint)} 를 다른 프로그램이 쓰고 있어 연결하지 않았습니다. 이전에 켠 rclone 이 남아 있을 수 있습니다. ` +
    '작업 관리자에서 rclone.exe 를 끝내거나 PC 를 다시 시작한 뒤 다시 시도해 주세요.'
  )
}

/** Shown once when the PC wakes up from a sleep it went into with work under way. */
export function wakeNotice(): { title: string; body: string } {
  return { title: 'CloudVault', body: '절전에서 돌아왔습니다. 전송을 이어 갑니다.' }
}
