// v12.2 E: the app.log line of a batch that ended. It carries numbers only: no file, folder or batch name.
import { describe, expect, it } from 'vitest'
import { batchEndLine, newTiming } from '../src/main/transfer/timing'
import type { TransferBatch } from '../src/shared/types'

function batch(over: Partial<TransferBatch> = {}): TransferBatch {
  return {
    id: 'b', direction: 'up', sources: ['C:\\사진\\여름 휴가'], target: '가족/2026', name: '여름 휴가', status: 'done', plannedFiles: 92, plannedBytes: 3_670_016,
    doneFiles: 24, doneBytes: 3_670_016, skipped: 68, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...over
  }
}

describe('batchEndLine (E)', () => {
  it('says the direction, the status, the files sent of those to send, the size, the two times and the transfers', () => {
    const t = { ...newTiming(), checkMs: 39_520, sendMs: 11_040, transfers: 8 }
    expect(batchEndLine(batch(), t)).toBe('전송 묶음 끝: 올리기 완료 파일 24/24개 · 3.50 MB · 확인 39.5초 · 보내기 11.0초 · 동시 8')
  })

  it('a download, a failed and a cancelled batch', () => {
    const t = { ...newTiming(), checkMs: 460, sendMs: 1_322_000, transfers: 4 }
    expect(batchEndLine(batch({ direction: 'down', status: 'failed', plannedFiles: 2530, skipped: 0, doneFiles: 2528, doneBytes: 4_110_417_920 }), t)).toBe(
      '전송 묶음 끝: 내려받기 실패 파일 2528/2530개 · 3.83 GB · 확인 0.5초 · 보내기 1322.0초 · 동시 4'
    )
    expect(batchEndLine(batch({ status: 'cancelled', doneFiles: 0, doneBytes: 0 }), newTiming())).toBe(
      '전송 묶음 끝: 올리기 취소 파일 0/24개 · 0 B · 확인 0.0초 · 보내기 0.0초 · 동시 0'
    )
  })

  it('names nothing: not the batch, not its sources, not its target, not a failed file', () => {
    const b = batch({ status: 'failed', failedNames: ['비밀 문서.pdf'], error: '비밀 문서.pdf: 읽을 수 없음', conflicts: ['일기.txt'], keepBothNames: { '일기.txt': '일기 (2).txt' } })
    const line = batchEndLine(b, newTiming())
    for (const name of ['여름', '휴가', '사진', '가족', '2026', '비밀', '문서', '일기', 'pdf', 'txt', 'C:']) expect(line).not.toContain(name)
    // Whatever the batch holds, the line is the fixed words and numbers.
    expect(line).toMatch(/^전송 묶음 끝: (올리기|내려받기) (완료|실패|취소) 파일 \d+\/\d+개 · [\d.]+ (B|KB|MB|GB|TB|PB) · 확인 [\d.]+초 · 보내기 [\d.]+초 · 동시 \d+$/)
  })
})
