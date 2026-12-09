// v12.2 E: the app.log line of a batch that ended. It carries numbers only: no file, folder or batch name.
import { describe, expect, it } from 'vitest'
import { batchEndLine, clearMarks, etaErrorText, newTiming, noteProgress } from '../src/main/transfer/timing'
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

describe('v13 B1: how far the time left was off', () => {
  it('each of 25, 50 and 75 % is noted once, at the first read at or past it that shows a value', () => {
    const t = newTiming()
    noteProgress(t, 10, 100, 1_000)
    noteProgress(t, 24.9, 90, 2_000)
    expect(t.marks).toBeUndefined()
    // No value yet: the next read notes it.
    noteProgress(t, 25, null, 3_000)
    noteProgress(t, 26, 80, 4_000)
    noteProgress(t, 30, 70, 5_000)
    noteProgress(t, 55, 40, 50_000)
    noteProgress(t, 80, 20, 80_000)
    noteProgress(t, 99, 1, 99_000)
    expect(t.marks).toEqual([
      { percent: 25, shown: 80, at: 4_000 },
      { percent: 50, shown: 40, at: 50_000 },
      { percent: 75, shown: 20, at: 80_000 }
    ])
  })

  it('a read that is already past the next mark says nothing about the earlier one', () => {
    const t = newTiming()
    noteProgress(t, 60, 40, 1_000)
    expect(t.marks).toEqual([{ percent: 50, shown: 40, at: 1_000 }])
    noteProgress(t, 100, 0, 2_000)
    expect(t.marks).toEqual([{ percent: 50, shown: 40, at: 1_000 }])
  })

  it('the line of a batch that is done says the error of each in percent of the real time; + is too long', () => {
    const t = { ...newTiming(), checkMs: 0, sendMs: 100_000, transfers: 16 }
    noteProgress(t, 25, 84, 25_000)
    noteProgress(t, 50, 48.5, 50_000)
    noteProgress(t, 75, 35, 75_000)
    // Really left: 75, 50 and 25 s.
    expect(etaErrorText(t, 100_000)).toBe(' · 남은 시간 오차 25% +12% · 50% -3% · 75% +40%')
    expect(batchEndLine(batch(), t, 100_000)).toBe(
      '전송 묶음 끝: 올리기 완료 파일 24/24개 · 3.50 MB · 확인 0.0초 · 보내기 100.0초 · 동시 16 · 남은 시간 오차 25% +12% · 50% -3% · 75% +40%'
    )
    expect(batchEndLine(batch(), t, 100_000)).toMatch(/^[^A-Za-z]*MB[^A-Za-z]*$/)
  })

  it('nothing is said without marks, without the end, of a batch that failed or was cancelled, or of a rest under 2 seconds', () => {
    const t = newTiming()
    expect(etaErrorText(t, 5_000)).toBe('')
    noteProgress(t, 50, 10, 1_000)
    noteProgress(t, 75, 1, 9_500)
    expect(etaErrorText(t, 10_000)).toBe(' · 남은 시간 오차 50% +11%')
    expect(batchEndLine(batch(), t)).not.toContain('오차')
    expect(batchEndLine(batch({ status: 'failed' }), t, 10_000)).not.toContain('오차')
    expect(batchEndLine(batch({ status: 'cancelled' }), t, 10_000)).not.toContain('오차')
    // A new run of the batch starts them anew.
    clearMarks(t)
    expect(etaErrorText(t, 10_000)).toBe('')
  })
})
