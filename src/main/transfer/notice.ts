// Text of the Windows notification the app shows when a batch is done, failed, cancelled or asks a question.
import type { TransferBatch } from '../../shared/types'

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
      return { title: `${name} ${w.action} 끝`, body: `${sent}, 실패 ${b.failed}개` }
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
      return { title: `같은 이름 파일 ${b.conflicts?.length ?? 0}개`, body: `${name} — 어떻게 할지 골라 주세요` }
    default:
      // The queue tells about no other status.
      return { title: '', body: '' }
  }
}
