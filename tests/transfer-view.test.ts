import { describe, expect, it } from 'vitest'
import {
  RETRY_HINT,
  actionAriaLabel,
  batchActions,
  batchPercent,
  conflictPreview,
  conflictTexts,
  currentFilesText,
  failedNamesText,
  filesText,
  frontIds,
  laneNotices,
  limitText,
  navNote,
  parseLimit,
  queueButtons,
  showsProgress,
  statusText,
  statusTone
} from '../src/renderer/src/screens/transferView'
import type { TransferBatch, TransferDirection, TransferState, TransferStatus } from '../src/shared/types'

function batch(over: Partial<TransferBatch> = {}): TransferBatch {
  return {
    id: 'b1',
    direction: 'up',
    sources: ['C:\\사진\\2024 여행'],
    target: '',
    name: '2024 여행',
    status: 'waiting',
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

function state(over: Partial<TransferState> = {}): TransferState {
  return { batches: [], paused: false, blocked: {}, limits: {}, ...over }
}

function of(id: string, status: TransferStatus, direction: TransferDirection = 'up'): TransferBatch {
  return batch({ id, name: id, status, direction })
}

describe('batchPercent', () => {
  it('is the share of the planned bytes that was sent', () => {
    expect(batchPercent(batch({ plannedBytes: 200, doneBytes: 50 }))).toBe(25)
  })

  it('is complete when there is nothing to send', () => {
    expect(batchPercent(batch({ plannedBytes: 0, doneBytes: 0 }))).toBe(100)
  })

  it('never goes past 100', () => {
    expect(batchPercent(batch({ plannedBytes: 100, doneBytes: 130 }))).toBe(100)
  })
})

describe('filesText', () => {
  it('counts the files sent against the files that have to be sent', () => {
    expect(filesText(batch({ plannedFiles: 196, skipped: 3, doneFiles: 120 }))).toBe('120/193개')
  })

  it('groups large numbers', () => {
    expect(filesText(batch({ plannedFiles: 12000, doneFiles: 1500 }))).toBe('1,500/12,000개')
  })
})

describe('showsProgress', () => {
  it('shows the numbers once the first pre-check has fixed them', () => {
    expect(showsProgress(batch({ scannedAt: 5 }))).toBe(true)
    expect(showsProgress(batch({}))).toBe(false)
  })
})

describe('statusText', () => {
  it('words a waiting batch', () => {
    expect(statusText(batch({ status: 'waiting' }))).toBe('대기 중')
  })

  it('counts the content check while scanning', () => {
    expect(statusText(batch({ status: 'scanning', checking: { done: 3, total: 40 } }))).toBe(
      '같은 파일인지 확인하는 중 (3/40)'
    )
  })

  it('says only that it checks before the content check starts', () => {
    expect(statusText(batch({ status: 'scanning' }))).toBe('확인 중…')
  })

  it('counts the names waiting for an answer', () => {
    expect(statusText(batch({ status: 'asking', conflicts: ['a.txt', 'b.txt', 'c/d.txt'] }))).toBe(
      '답 필요: 같은 이름 3개'
    )
  })

  it('words a running batch', () => {
    expect(statusText(batch({ status: 'running' }))).toBe('진행 중')
  })

  it('words a finished batch', () => {
    expect(statusText(batch({ status: 'done', plannedFiles: 5, doneFiles: 4, skipped: 1 }))).toBe('완료')
  })

  it('tells a finished batch that only skipped files as skipped', () => {
    expect(statusText(batch({ status: 'done', plannedFiles: 5, skipped: 5 }))).toBe('건너뜀 (이미 있음)')
  })

  it('calls an empty finished batch done, not skipped', () => {
    expect(statusText(batch({ status: 'done', plannedFiles: 0 }))).toBe('완료')
  })

  it('gives the error of a failed batch', () => {
    expect(
      statusText(batch({ status: 'failed', failed: 2, failedNames: ['a.txt', 'b.txt'], error: '연결 끊김' }))
    ).toBe('실패 2개: 연결 끊김')
  })

  it('names the first failed file when there is no error', () => {
    expect(statusText(batch({ status: 'failed', failed: 2, failedNames: ['a.txt', 'b.txt'] }))).toBe('실패 2개: a.txt')
  })

  it('leaves out the count when no file failed', () => {
    expect(statusText(batch({ status: 'failed', failed: 0, error: 'Google Drive 저장 공간이 부족합니다.' }))).toBe(
      '실패: Google Drive 저장 공간이 부족합니다.'
    )
  })

  it('still counts when it knows no reason', () => {
    expect(statusText(batch({ status: 'failed', failed: 4 }))).toBe('실패 4개')
  })

  it('words a cancelled batch', () => {
    expect(statusText(batch({ status: 'cancelled' }))).toBe('취소됨')
  })
})

describe('statusTone', () => {
  it('colours each status', () => {
    expect(statusTone(batch({ status: 'asking' }))).toBe('warn')
    expect(statusTone(batch({ status: 'failed' }))).toBe('danger')
    expect(statusTone(batch({ status: 'done' }))).toBe('ok')
    expect(statusTone(batch({ status: 'running' }))).toBe('info')
    expect(statusTone(batch({ status: 'waiting' }))).toBe('neutral')
  })
})

describe('batchActions', () => {
  it('offers the buttons of each status', () => {
    expect(batchActions(batch({ status: 'waiting' }))).toEqual(['moveToFront', 'cancel'])
    expect(batchActions(batch({ status: 'scanning' }))).toEqual(['cancel'])
    expect(batchActions(batch({ status: 'running' }))).toEqual(['cancel'])
    expect(batchActions(batch({ status: 'asking' }))).toEqual(['choose', 'cancel'])
    expect(batchActions(batch({ status: 'failed' }))).toEqual(['retry'])
    expect(batchActions(batch({ status: 'done' }))).toEqual([])
    expect(batchActions(batch({ status: 'cancelled' }))).toEqual([])
  })
})

describe('actionAriaLabel', () => {
  it('puts the batch name before the button text', () => {
    expect(actionAriaLabel(batch({ name: '2024 여행' }), 'cancel')).toBe('‘2024 여행’ 취소')
    expect(actionAriaLabel(batch({ name: '보고서' }), 'moveToFront')).toBe('‘보고서’ 맨 앞으로')
    expect(actionAriaLabel(batch({ name: '보고서' }), 'choose')).toBe('‘보고서’ 선택하기')
    expect(actionAriaLabel(batch({ name: '보고서' }), 'retry')).toBe('‘보고서’ 다시 시도')
  })
})

describe('frontIds', () => {
  it('finds the waiting batch that runs next in each lane', () => {
    const s = state({
      batches: [of('u0', 'running'), of('u1', 'waiting'), of('d1', 'waiting', 'down'), of('u2', 'waiting'), of('d2', 'waiting', 'down')]
    })
    expect([...frontIds(s)].sort()).toEqual(['d1', 'u1'])
  })
})

describe('failedNamesText', () => {
  it('lists the first five failed names and counts the rest', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(failedNamesText(batch({ status: 'failed', failed: 30, failedNames: names }))).toBe(
      '실패한 파일: a, b, c, d, e 외 25개'
    )
  })

  it('lists them all when there are five or fewer', () => {
    expect(failedNamesText(batch({ status: 'failed', failed: 2, failedNames: ['a.txt', 'b.txt'] }))).toBe(
      '실패한 파일: a.txt, b.txt'
    )
  })

  it('counts the kept names when the count is lower', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f']
    expect(failedNamesText(batch({ status: 'failed', failed: 0, failedNames: names }))).toBe(
      '실패한 파일: a, b, c, d, e 외 1개'
    )
  })

  it('is nothing without names', () => {
    expect(failedNamesText(batch({ status: 'failed', failed: 3 }))).toBeNull()
  })
})

describe('RETRY_HINT', () => {
  it('is the advice for files that a retry does not fix', () => {
    expect(RETRY_HINT).toBe('다시 시도해도 같은 파일이 남으면 그 파일을 다시 넣어 주세요.')
  })
})

describe('conflictPreview', () => {
  it('shows the first ten names and counts the rest', () => {
    const names = Array.from({ length: 13 }, (_, i) => `f${i}.txt`)
    expect(conflictPreview(names)).toEqual({ names: names.slice(0, 10), more: 3 })
  })

  it('shows every name of a short list', () => {
    expect(conflictPreview(['a.txt', 'b.txt'])).toEqual({ names: ['a.txt', 'b.txt'], more: 0 })
  })

  it('copes with a missing list', () => {
    expect(conflictPreview(undefined)).toEqual({ names: [], more: 0 })
  })
})

describe('conflictTexts', () => {
  it('says that replacing on an upload overwrites the vault file with the PC file, and where the files go', () => {
    expect(conflictTexts(batch({ direction: 'up', target: '사진/2024' }))).toEqual({
      replace: '보관함 파일을 PC 파일로 바꾸기',
      explanation: '‘바꾸기’를 고르면 보관함에 있는 파일이 PC의 파일로 바뀝니다. 바뀐 파일은 되돌릴 수 없습니다.',
      destination: '받는 곳: 보관함/사진/2024'
    })
  })

  it('says that replacing on a download overwrites the PC file with the vault file, and where the files go', () => {
    expect(conflictTexts(batch({ direction: 'down', sources: ['사진/2024'], target: 'D:\\받은 파일' }))).toEqual({
      replace: 'PC 파일을 보관함 파일로 바꾸기',
      explanation: '‘바꾸기’를 고르면 PC에 있는 파일이 보관함의 파일로 바뀝니다. 바뀐 파일은 되돌릴 수 없습니다.',
      destination: '받는 곳: D:\\받은 파일'
    })
  })

  it('names the top of the vault as the destination of an upload into it', () => {
    expect(conflictTexts(batch({ direction: 'up', target: '' })).destination).toBe('받는 곳: 보관함 맨 위')
  })
})

describe('limitText', () => {
  it('names both limits', () => {
    expect(limitText({ uploadMBps: 5, downloadMBps: 10 })).toBe('속도 제한 중: 올리기 5MB/s · 내려받기 10MB/s')
  })

  it('names only the side that is limited', () => {
    expect(limitText({ uploadMBps: 0.5 })).toBe('속도 제한 중: 올리기 0.5MB/s')
    expect(limitText({ downloadMBps: 10 })).toBe('속도 제한 중: 내려받기 10MB/s')
  })

  it('is nothing without a limit', () => {
    expect(limitText({})).toBeNull()
  })

  it('is nothing while the limit is switched off, and shows it when on', () => {
    expect(limitText({ uploadMBps: 5 }, false)).toBeNull()
    expect(limitText({ uploadMBps: 5 }, true)).toBe('속도 제한 중: 올리기 5MB/s')
  })
})

describe('laneNotices', () => {
  it('asks for the sign-in once although both lanes wait for it', () => {
    expect(laneNotices(state({ blocked: { up: 'needs-login', down: 'needs-login' } }))).toEqual([
      {
        tone: 'warn',
        text: 'Google 로그인이 만료되었습니다 — ‘연결 설정’에서 다시 로그인한 뒤 [계속]을 누르세요.'
      }
    ])
  })

  it('tells when the daily limit is tried again', () => {
    const at = new Date(2026, 11, 1, 9, 5).getTime()
    expect(laneNotices(state({ blocked: { up: 'waiting-quota' }, quotaRetryAt: at }))).toEqual([
      {
        tone: 'warn',
        text: '오늘 올릴 수 있는 양을 다 썼습니다. 한도가 풀리면 저절로 이어집니다 (다음 시도 09:05).'
      }
    ])
  })

  it('leaves out the time it does not know', () => {
    expect(laneNotices(state({ blocked: { up: 'waiting-quota' } }))[0].text).toBe(
      '오늘 올릴 수 있는 양을 다 썼습니다. 한도가 풀리면 저절로 이어집니다.'
    )
  })

  it('says that the queue is paused', () => {
    expect(laneNotices(state({ paused: true }))).toEqual([{ tone: 'neutral', text: '일시정지됨' }])
  })

  it('is nothing for a queue that runs', () => {
    expect(laneNotices(state())).toEqual([])
  })
})

describe('queueButtons', () => {
  it('offers pause while the queue runs', () => {
    expect(queueButtons(state())).toEqual({ pause: true, resume: false, clear: false })
  })

  it('offers resume instead of pause while paused', () => {
    expect(queueButtons(state({ paused: true }))).toEqual({ pause: false, resume: true, clear: false })
  })

  it('offers resume for a blocked lane', () => {
    expect(queueButtons(state({ blocked: { up: 'waiting-quota' } })).resume).toBe(true)
    expect(queueButtons(state({ blocked: { up: 'needs-login', down: 'needs-login' } })).resume).toBe(true)
  })

  it('offers clearing once a batch has finished', () => {
    expect(queueButtons(state({ batches: [of('a', 'running'), of('b', 'cancelled')] })).clear).toBe(true)
    expect(queueButtons(state({ batches: [of('a', 'running'), of('b', 'asking')] })).clear).toBe(false)
  })
})

describe('parseLimit', () => {
  it('reads an empty field as no limit', () => {
    // null (not undefined) is what travels to the queue: an explicit "no limit for this direction".
    expect(parseLimit('')).toEqual({ ok: true, value: null })
    expect(parseLimit('  ')).toEqual({ ok: true, value: null })
  })

  it('reads MB/s within the allowed range', () => {
    expect(parseLimit('5')).toEqual({ ok: true, value: 5 })
    expect(parseLimit(' 0.1 ')).toEqual({ ok: true, value: 0.1 })
    expect(parseLimit('1000')).toEqual({ ok: true, value: 1000 })
    expect(parseLimit('2.5')).toEqual({ ok: true, value: 2.5 })
  })

  it('refuses what is not a plain number', () => {
    for (const text of ['abc', '5MB', '1e3', '-5', '0x10', '5,5']) {
      const r = parseLimit(text)
      expect(r.ok, text).toBe(false)
      if (!r.ok) expect(r.error).toBe('숫자로 적어 주세요. 제한하지 않으려면 칸을 비워 두세요.')
    }
  })

  it('refuses a number outside 0.1 to 1000', () => {
    for (const text of ['0', '0.05', '1000.5', '5000']) {
      const r = parseLimit(text)
      expect(r.ok, text).toBe(false)
      if (!r.ok) expect(r.error).toBe('0.1에서 1000 사이로 적어 주세요. 제한하지 않으려면 칸을 비워 두세요.')
    }
  })
})

describe('currentFilesText', () => {
  it('lists the files a batch is sending now', () => {
    expect(currentFilesText(batch({ status: 'running' }))).toBeNull()
    expect(
      currentFilesText(
        batch({
          status: 'running',
          current: [
            { name: 'IMG_0412.jpg', percent: 80 },
            { name: 'IMG_0413.jpg', percent: 10 }
          ],
          currentMore: 2
        })
      )
    ).toBe('지금 옮기는 파일: IMG_0412.jpg 80% · IMG_0413.jpg 10% · 외 2개')
    expect(currentFilesText(batch({ status: 'running', current: [{ name: 'a.bin', percent: 5 }] }))).toBe('지금 옮기는 파일: a.bin 5%')
  })

  it('is nothing between two jobs, when the list is empty', () => {
    expect(currentFilesText(batch({ status: 'running', current: [] }))).toBeNull()
  })
})

describe('navNote', () => {
  it('asks for an answer first', () => {
    expect(navNote(state({ batches: [of('a', 'running'), of('b', 'asking')], blocked: { up: 'waiting-quota' } }))).toEqual({
      text: '답 필요',
      tone: 'warn'
    })
  })

  it('tells about a lane that waits for the sign-in', () => {
    expect(navNote(state({ blocked: { up: 'needs-login', down: 'needs-login' } }))).toEqual({ text: '로그인 필요', tone: 'warn' })
  })

  it('tells about the daily limit', () => {
    expect(navNote(state({ blocked: { up: 'waiting-quota' } }))).toEqual({ text: '한도 대기', tone: 'warn' })
  })

  it('tells about failed batches', () => {
    expect(navNote(state({ batches: [of('a', 'done'), of('b', 'failed')] }))).toEqual({ text: '실패 있음', tone: 'warn' })
  })

  it('tells that the queue is paused', () => {
    expect(navNote(state({ paused: true, batches: [of('a', 'waiting')] }))).toEqual({ text: '일시정지', tone: 'neutral' })
  })

  it('tells that something is being sent', () => {
    expect(navNote(state({ batches: [of('a', 'scanning')] }))).toEqual({ text: '진행 중', tone: 'info' })
  })

  it('is nothing when all is finished', () => {
    expect(navNote(state({ batches: [of('a', 'done'), of('b', 'cancelled')] }))).toBeNull()
    expect(navNote(null)).toBeNull()
  })
})
