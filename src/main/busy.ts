// Work under way that quitting the app, shutting the PC down or sleeping would cut short (spec 5.8), and when the
// transfer window opens by itself (spec 5.3).

/**
 * `transfers`: unfinished batches of the transfer queue. `xdrivePending`: files of X: waiting or uploading.
 * `xdriveCopying`: files Explorer is still copying into X:. `restoring`: a restore from the Drive trash is running.
 * `pendingDeletes`: deletes not sent yet.
 */
export type Work = {
  transfers: number
  xdrivePending: number
  xdriveCopying: number
  migrating: boolean
  verifying: boolean
  backingUp: boolean
  restoring: boolean
  pendingDeletes: number
  /** v13.7: archive jobs before their upload (received, checked, asking or extracted now, or waiting for their turn). */
  extracting?: number
  /** v13.9 review M4: a change or clear of the playback cache (quitting waits for it, 1 minute at most). */
  cacheAction?: boolean
  /** Moving, renaming or merging inside the vault. */
  moving?: boolean
  /** Lightweight copies being made or cleaned up (paused ones too: their queue is lost). */
  lite?: boolean
}

export function isBusy(w: Work): boolean {
  return (
    w.transfers > 0 ||
    w.xdrivePending > 0 ||
    w.xdriveCopying > 0 ||
    w.migrating ||
    w.verifying ||
    w.backingUp ||
    w.restoring ||
    w.pendingDeletes > 0 ||
    (w.extracting ?? 0) > 0 ||
    w.cacheAction === true ||
    w.moving === true ||
    w.lite === true
  )
}

/** One sentence for each thing under way, in the order of spec 5.8. `letter`: the vault drive as the user knows it ('X:'). */
export function quitLines(w: Work, letter: string): string[] {
  const lines: string[] = []
  if (w.transfers > 0) lines.push(`전송 ${w.transfers}개가 끝나지 않았습니다. 다음에 앱을 켜면 이어서 합니다.`)
  if (w.xdrivePending > 0) {
    lines.push(`${letter} 드라이브에 넣은 파일 ${w.xdrivePending}개가 아직 올라가지 않았습니다. 다음에 앱을 켤 때 이어서 올라갑니다.`)
  }
  if (w.xdriveCopying > 0) {
    lines.push(
      `탐색기가 아직 ${letter} 에 복사하고 있는 파일이 ${w.xdriveCopying}개 있습니다. 그 복사는 실패하고, 그 파일은 올라가지 않습니다. 나중에 다시 넣어야 합니다.`
    )
  }
  if (w.migrating) lines.push('MEGA에서 옮기는 중입니다. 멈추고, 다음에 앱을 켜면 이어서 합니다.')
  if (w.verifying) lines.push('검증하는 중입니다. 멈추며, 다시 시작해야 합니다.')
  if (w.backingUp) lines.push('이 PC에 저장하는 중입니다. 멈추며, 같은 폴더를 다시 고르면 이어서 받습니다.')
  if (w.restoring) lines.push('휴지통에서 복원하거나 완전히 삭제하는 중입니다. 하던 항목까지만 하고 멈춥니다.')
  if (w.pendingDeletes > 0) lines.push(`삭제 예정 ${w.pendingDeletes}개는 취소됩니다 (지워지지 않습니다).`)
  if ((w.extracting ?? 0) > 0) {
    lines.push(`압축 풀기 ${w.extracting}개가 끝나지 않았습니다. 멈추며, 다음에 다시 풀어야 합니다 (압축 파일은 그대로입니다).`)
  }
  if (w.cacheAction === true) lines.push('재생 캐시를 바꾸거나 비우는 중입니다. 안전한 곳에서 멈춘 뒤 끕니다 (1분까지 기다립니다).')
  if (w.moving === true) lines.push('보관함 안에서 항목을 옮기거나 이름을 바꾸는 중입니다. 일부만 옮겨진 채로 멈출 수 있습니다.')
  if (w.lite === true) lines.push('경량 사본을 만들거나 정리하는 중입니다. 끝낸 것은 그대로 두고 멈추며, 남은 것은 다시 시작해야 합니다.')
  return lines
}

/**
 * Whether the transfer window should open by itself now: there is activity, the window is not open, the user has
 * not closed it during this burst of activity, and the setting allows it.
 */
export function shouldAutoShow(o: { active: boolean; windowOpen: boolean; closedThisBurst: boolean; enabled: boolean }): boolean {
  return o.enabled && o.active && !o.windowOpen && !o.closedThisBurst
}
