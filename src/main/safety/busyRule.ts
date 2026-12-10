// The rule of the troubleshooting screen's buttons (v13.4 S4): none runs while it would cut short something under way;
// it says why instead. Waiting or asking batches are not cut by a restart (they wait again after it), nor are batches
// that safe mode holds back: only work that is moving now counts.
import type { SafetyAction } from '../../shared/safety'
import type { MigrationPhase } from '../../shared/types'

/**
 * Review S4: whether the MEGA migration is copying now (what a restart would cut). One that safe mode or a restore held
 * back is not looping, whatever its saved phase says; one waiting for MEGA's quota only sleeps (a restart keeps it waiting).
 */
export function migrationMoving(o: { phase: MigrationPhase; held: boolean }): boolean {
  return !o.held && o.phase === 'running'
}

/**
 * Review S4: whether quitting pauses the migration (its pause() saves 'paused' when it is not looping, and stops a loop).
 * Our hold, or our own restart (safety buttons, a restore, a heal) while it is not copying, leave its saved state as it
 * is — a held or quota-waiting migration resumes after the restart as after any start. The tray's 종료 still pauses it.
 */
export function pauseMigrationAtQuit(o: { phase: MigrationPhase; held: boolean; ourRestart: boolean }): boolean {
  if (o.held) return false
  if (o.ourRestart && o.phase !== 'running') return false
  return true
}

export type ActiveWork = {
  /** Transfer batches being checked or sent now. */
  sending: number
  /** Files of the drive letter waiting or uploading, and files Explorer is still copying into it. */
  xdrivePending: number
  xdriveCopying: number
  migrating: boolean
  verifying: boolean
  /** The decrypted copy of the vault to this PC (이 PC에 저장). */
  backingUp: boolean
  /** A restore or delete-for-good run of the bin. */
  binRun: boolean
  /** Deletes waiting their ten seconds or being sent. */
  deletes: number
  /** A move or rename in the vault. */
  moving: boolean
  /** v13.7: archive jobs before their upload (a restart of rclone or of the app would cut them). */
  extracting?: number
}

const AFTER = '끝난 뒤 다시 눌러 주세요.'

/** The sentence for the first thing `action` would cut short, or null when it may run now. `letter`: 'X:'. */
export function refusalFor(action: SafetyAction, w: ActiveWork, letter: string): string | null {
  const all = action === 'restart-rclone' || action === 'restore' || action === 'restart-app'
  if (action === 'resume-move') return w.moving ? `옮기기나 이름 바꾸기가 진행 중이라 지금은 이어서 할 수 없습니다. ${AFTER}` : null
  if (all && w.sending > 0) return `전송 ${w.sending}개가 진행 중이라 지금은 할 수 없습니다. 전송이 끝나거나 일시정지한 뒤 다시 눌러 주세요.`
  if (w.xdriveCopying > 0) return `탐색기가 ${letter} 에 복사하는 중이라 지금은 할 수 없습니다. 복사가 끝난 뒤 다시 눌러 주세요.`
  if (w.xdrivePending > 0) return `${letter} 에 넣은 파일 ${w.xdrivePending}개가 아직 올라가는 중이라 지금은 할 수 없습니다. 다 올라간 뒤 다시 눌러 주세요.`
  if (w.moving) return `옮기기나 이름 바꾸기가 진행 중이라 지금은 할 수 없습니다. ${AFTER}`
  if (!all) return null
  if ((w.extracting ?? 0) > 0) return `압축을 푸는 중이라 지금은 할 수 없습니다. 끝나거나 멈춘 뒤 다시 눌러 주세요.`
  if (w.migrating) return 'MEGA에서 옮기는 중이라 지금은 할 수 없습니다. 일시정지한 뒤 다시 눌러 주세요.'
  if (w.verifying) return `검증하는 중이라 지금은 할 수 없습니다. ${AFTER}`
  if (w.backingUp) return `이 PC에 저장하는 중이라 지금은 할 수 없습니다. ${AFTER}`
  if (w.binRun) return `휴지통에서 복원하거나 지우는 중이라 지금은 할 수 없습니다. ${AFTER}`
  if (w.deletes > 0) return `삭제 예정이거나 지우는 중인 항목이 있어 지금은 할 수 없습니다. ${AFTER}`
  return null
}
