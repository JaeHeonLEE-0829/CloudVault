// What the main process tells the user about the vault drive (X:): the text of its notifications, the question
// before it is disconnected, and the notice after the PC wakes up with work under way (spec 5.1, 5.8).
import type { XDriveNotice } from './xdrive'

const TITLE = 'X: 드라이브'

export function xdriveNoticeText(n: XDriveNotice): { title: string; body: string } {
  switch (n.kind) {
    case 'all-uploaded':
      return { title: TITLE, body: `파일 ${n.count}개가 모두 올라갔습니다` }
    case 'failing': {
      const what = n.names.length === 1 ? `‘${n.names[0]}’을` : `파일 ${n.names.length}개를`
      return { title: TITLE, body: `${what} 올리지 못하고 있습니다 (${n.tries}번 시도). 계속 다시 시도합니다.` }
    }
    case 'out-of-space':
      return { title: TITLE, body: '임시 보관 공간(C:)이 부족해 올리기가 멈췄습니다' }
    case 'interrupted':
      return { title: TITLE, body: `복사가 끊긴 파일 ${n.count}개는 올리지 않았습니다. 다시 넣어 주세요.` }
  }
}

/**
 * What disconnecting the drive now would delay (`pending`: files waiting or uploading) or lose (`writing`: files
 * Explorer is still copying in), one sentence each; null when nothing.
 */
export function unmountWarning(o: { pending: number; writing: number }): string | null {
  const lines: string[] = []
  if (o.pending > 0) {
    lines.push(`X: 드라이브에 넣은 파일 ${o.pending}개가 아직 올라가지 않았습니다. 지금 해제하면 다음에 X: 를 연결할 때 이어서 올라갑니다.`)
  }
  if (o.writing > 0) {
    lines.push(
      `탐색기가 아직 X: 에 복사하고 있는 파일이 ${o.writing}개 있습니다. 지금 해제하면 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.`
    )
  }
  return lines.length ? lines.join('\n') : null
}

/** Shown once when the PC wakes up from a sleep it went into with work under way. */
export function wakeNotice(): { title: string; body: string } {
  return { title: 'CloudVault', body: '절전에서 돌아왔습니다. 전송을 이어 갑니다.' }
}
