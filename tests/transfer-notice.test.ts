import { describe, expect, it } from 'vitest'
import { noticeText } from '../src/main/transfer/notice'
import type { TransferBatch } from '../src/shared/types'

function batch(over: Partial<TransferBatch>): TransferBatch {
  return {
    id: 'b1',
    direction: 'up',
    sources: ['C:\\사진\\2024 여행'],
    target: '',
    name: '2024 여행',
    status: 'done',
    plannedFiles: 0,
    plannedBytes: 0,
    doneFiles: 0,
    doneBytes: 0,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 1,
    ...over
  }
}

describe('noticeText', () => {
  it('tells what a finished upload sent and skipped', () => {
    expect(noticeText(batch({ status: 'done', doneFiles: 190, skipped: 3 }))).toEqual({
      title: '‘2024 여행’ 올리기 끝',
      body: '190개 올림, 3개는 이미 있어 건너뜀, 실패 0개'
    })
  })

  it('leaves out the skipped part when nothing was skipped', () => {
    expect(noticeText(batch({ status: 'done', doneFiles: 190 })).body).toBe('190개 올림, 실패 0개')
  })

  it('words a finished download as received', () => {
    expect(noticeText(batch({ direction: 'down', name: '계약서.pdf', status: 'done', doneFiles: 1 }))).toEqual({
      title: '‘계약서.pdf’ 내려받기 끝',
      body: '1개 받음, 실패 0개'
    })
  })

  it('counts the failures in the title and names the first failed file', () => {
    const n = noticeText(
      batch({ status: 'failed', doneFiles: 188, failed: 2, failedNames: ['a.txt', 'b.txt'], error: '2개 파일을 보내지 못했습니다.' })
    )
    expect(n.title).toBe('‘2024 여행’ 올리기 — 실패 2개')
    expect(n.body).toContain('a.txt')
    expect(n.body).toBe('188개 올림. 실패: a.txt 외 1개')
  })

  it('gives the error of a failed batch that knows no file names', () => {
    const n = noticeText(batch({ status: 'failed', doneFiles: 5, skipped: 1, failed: 7, error: 'Google Drive 저장 공간이 부족합니다.' }))
    expect(n.body).toBe('5개 올림, 1개는 이미 있어 건너뜀. Google Drive 저장 공간이 부족합니다.')
  })

  it('does not count zero failures in the title of a batch that failed as a whole', () => {
    const n = noticeText(batch({ status: 'failed', doneFiles: 3, error: '보내던 작업이 멈췄는지 확인하지 못했습니다.' }))
    expect(n.title).toBe('‘2024 여행’ 올리기 실패')
    expect(n.body).toBe('3개 올림. 보내던 작업이 멈췄는지 확인하지 못했습니다.')
  })

  it('says that what a cancelled upload sent stays', () => {
    expect(noticeText(batch({ status: 'cancelled', doneFiles: 12 }))).toEqual({
      title: '‘2024 여행’ 올리기 취소됨',
      body: '이미 올라간 12개는 그대로 있습니다'
    })
  })

  it('says so when a cancelled batch had sent nothing yet', () => {
    expect(noticeText(batch({ status: 'cancelled' })).body).toBe('올라간 파일은 없습니다')
    expect(noticeText(batch({ direction: 'down', status: 'cancelled' })).body).toBe('받은 파일은 없습니다')
    expect(noticeText(batch({ direction: 'down', status: 'cancelled', doneFiles: 4 })).body).toBe('이미 받은 4개는 그대로 있습니다')
  })

  it('asks about the conflicting names', () => {
    const conflicts = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']
    expect(noticeText(batch({ status: 'asking', conflicts }))).toEqual({
      title: '같은 이름 파일 4개',
      body: '‘2024 여행’ — 어떻게 할지 골라 주세요'
    })
  })

  it('counts only the names waiting now when a batch asks again', () => {
    // Under 'replace', a file that conflicts only later sends the batch back to 'asking' with just that file.
    const n = noticeText(batch({ status: 'asking', policy: undefined, doneFiles: 190, conflicts: ['e.jpg'] }))
    expect(n.title).toBe('같은 이름 파일 1개')
  })
})
