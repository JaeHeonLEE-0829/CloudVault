// What the main process tells the user and Windows about the transfer queue: the text of the notifications (a
// batch is done, failed, cancelled or asks a question; the Google sign-in expired), when to show the sign-in
// one, and when the PC has to stay awake.
import type { TransferBatch, TransferState } from '../../shared/types'

/** The verbs of a direction: the action, what was sent ("190개 올림") and what stays ("이미 올라간"). */
const WORDS = {
  up: { action: '올리기', sent: '올림', stays: '올라간' },
  down: { action: '내려받기', sent: '받음', stays: '받은' }
} as const

/**
 * Title and body for the notification of `b`. 'asking' may come more than once for one batch (a file that
 * conflicts only later is asked about again): its text names only the files waiting for the answer now.
 */
export function noticeText(b: TransferBatch): { title: string; body: string } {
  const w = WORDS[b.direction]
  const name = `‘${b.name}’`
  const sent = `${b.doneFiles}개 ${w.sent}` + (b.skipped ? `, ${b.skipped}개는 이미 있어 건너뜀` : '')
  switch (b.status) {
    case 'done':
      return {
        title: `${name} ${w.action} 끝`,
        body: b.doneFiles === 0 && b.skipped > 0 && b.failed === 0 ? `모두 이미 있어 건너뜀 (${b.skipped}개)` : sent
      }
    case 'failed': {
      const [first] = b.failedNames
      const others = Math.max(b.failed, b.failedNames.length) - 1
      const why = first ? `실패: ${first}` + (others > 0 ? ` 외 ${others}개` : '') : (b.error ?? '')
      return {
        title: b.failed ? `${name} ${w.action} — 실패 ${b.failed}개` : `${name} ${w.action} 실패`,
        body: why ? `${sent}. ${why}` : sent
      }
    }
    case 'cancelled':
      return {
        title: `${name} ${w.action} 취소됨`,
        body: b.doneFiles ? `이미 ${w.stays} ${b.doneFiles}개는 그대로 있습니다` : `${w.stays} 파일은 없습니다`
      }
    case 'asking':
      // v13 B3: the question about files that differ in the date only.
      if (b.dateOnly) return { title: `날짜만 다른 파일 ${b.dateOnly.count}개`, body: `${name} — 내용까지 비교할지 골라 주세요` }
      return { title: `같은 이름 파일 ${b.conflicts?.length ?? 0}개`, body: `${name} — 어떻게 할지 골라 주세요` }
    default:
      // The queue tells about no other status.
      return { title: '', body: '' }
  }
}

/** The notification when the transfers stop for an expired Google sign-in. */
export function loginNotice(): { title: string; body: string } {
  return {
    title: 'Google 로그인이 만료되었습니다',
    body: '전송을 멈췄습니다. ‘연결 설정’에서 다시 로그인하면 이어집니다.'
  }
}

/**
 * Whether a lane needs the sign-in in `now` that did not in `before` (the blocks of the previous update). Both
 * lanes stop together, so one expiry is told once; updates while they wait tell nothing new.
 */
export function newlyNeedsLogin(before: TransferState['blocked'], now: TransferState['blocked']): boolean {
  return (['up', 'down'] as const).some((d) => now?.[d] === 'needs-login' && before?.[d] !== 'needs-login')
}

/** The notification when the transfers start to rest because Google Drive can not be reached. */
export function offlineNotice(): { title: string; body: string } {
  return { title: '인터넷 연결이 끊겨 전송을 쉬고 있습니다.', body: '연결되면 이어서 보냅니다.' }
}

/**
 * Whether a rest for a lost connection has begun: `now` rests and the previous update (`before`) did not. One rest is
 * told once however often it asks again; a rest that was lifted and begins again is told again.
 */
export function newlyOffline(before: boolean, now: TransferState): boolean {
  return !before && now.offline !== undefined
}

/**
 * Whether the PC must not go to sleep: a batch is being checked or sent (hours, for a big upload), or the queue rests
 * for a lost connection with a batch waiting (asleep, it could not go on when the connection is back). A batch that
 * waits for anything else (a pause, the daily limit) does not keep the PC awake.
 */
export function needsAwake(s: TransferState): boolean {
  if (s.batches.some((b) => b.status === 'scanning' || b.status === 'running')) return true
  return s.offline !== undefined && s.batches.some((b) => b.status === 'waiting')
}
