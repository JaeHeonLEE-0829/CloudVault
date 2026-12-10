import { describe, expect, it } from 'vitest'
import {
  RETRY_HINT,
  RETRY_OFFLINE_LABEL,
  actionAriaLabel,
  actionDisabled,
  barTone,
  batchActions,
  batchPercent,
  batchPieces,
  blockBar,
  bytesPieceText,
  fileRowTitle,
  heldByPause,
  PAUSED_TEXT,
  fileTable,
  filesPieceText,
  percentText,
  TABLE_ROWS,
  conflictPreview,
  conflictTexts,
  COUNTDOWN_MAX_MS,
  countedDown,
  currentCount,
  currentFileLines,
  currentFilesText,
  dateOnlyTexts,
  foldLabel,
  moreFilesText,
  failedNamesText,
  filesText,
  frontIds,
  laneNotices,
  limitText,
  navNote,
  newlyAsking,
  parseLimit,
  queueButtons,
  showsBar,
  showsProgress,
  statusText,
  statusTone,
  topNotices
} from '../src/renderer/src/screens/transferView'
import type { TransferBatch, TransferDirection, TransferState, TransferStatus } from '../src/shared/types'
import { formatSpeed } from '../src/renderer/src/format'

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

  it('counts files when there are no bytes to send (only zero-byte files)', () => {
    const empty = { plannedBytes: 0, doneBytes: 0, plannedFiles: 5, skipped: 1 }
    expect(batchPercent(batch({ ...empty, doneFiles: 0 }))).toBe(0)
    expect(batchPercent(batch({ ...empty, doneFiles: 1 }))).toBe(25)
    expect(batchPercent(batch({ ...empty, doneFiles: 3 }))).toBe(75)
    expect(batchPercent(batch({ ...empty, doneFiles: 4 }))).toBe(100)
    // More counted than planned never goes past 100.
    expect(batchPercent(batch({ ...empty, doneFiles: 9 }))).toBe(100)
  })

  it('Review Focus 4: a batch with real bytes whose last file is missing or zero-byte and unsent shows at most 99, never 100% 1/2개', () => {
    // All the bytes went, one of the two files did not: a picked item that is gone, or an empty file that failed.
    for (const status of ['failed', 'running', 'waiting', 'cancelled', 'asking', 'scanning', 'done'] as const) {
      const b = batch({ status, scannedAt: 1, plannedFiles: 2, plannedBytes: 1000, doneBytes: 1000, doneFiles: 1, failed: 1 })
      expect(batchPercent(b), status).toBe(99)
      expect(`${Math.floor(batchPercent(b))}% ${filesText(b)}`, status).toBe('99% 1/2개')
    }
    // The cap is 99, not a rounding: bytes below it are shown as they are.
    expect(batchPercent(batch({ plannedFiles: 2, plannedBytes: 1000, doneBytes: 400, doneFiles: 1 }))).toBe(40)
    expect(batchPercent(batch({ plannedFiles: 2, plannedBytes: 1000, doneBytes: 995, doneFiles: 1 }))).toBe(99)
    // Skipped files are not files to send: 3 picked, 1 skipped, 2 sent is complete.
    expect(batchPercent(batch({ plannedFiles: 3, skipped: 1, plannedBytes: 1000, doneBytes: 1000, doneFiles: 2 }))).toBe(100)
    // Zero bytes to send and a file left: the file count, capped the same way.
    expect(batchPercent(batch({ plannedFiles: 200, plannedBytes: 0, doneFiles: 199 }))).toBe(99)
  })

  it('a batch that sent every file shows its bytes as before', () => {
    expect(batchPercent(batch({ status: 'done', plannedFiles: 2, plannedBytes: 1000, doneBytes: 1000, doneFiles: 2 }))).toBe(100)
    expect(batchPercent(batch({ status: 'done', plannedFiles: 2, plannedBytes: 0, doneFiles: 2 }))).toBe(100)
  })
})

describe('showsBar', () => {
  it('draws the bar and the numbers once the pre-check has fixed them', () => {
    expect(showsBar(batch({ status: 'scanning' }))).toBe(false)
    expect(showsBar(batch({ status: 'running', scannedAt: 5, plannedFiles: 3 }))).toBe(true)
    expect(showsBar(batch({ status: 'done', scannedAt: 5, plannedFiles: 3, doneFiles: 2, skipped: 1 }))).toBe(true)
    expect(showsBar(batch({ status: 'failed', scannedAt: 5, plannedFiles: 3, failed: 3 }))).toBe(true)
  })

  it('draws neither for a finished batch whose files were all skipped (no 100% 0/0개)', () => {
    expect(showsBar(batch({ status: 'done', scannedAt: 5, plannedFiles: 5, skipped: 5 }))).toBe(false)
    // An empty finished batch keeps its row as before.
    expect(showsBar(batch({ status: 'done', scannedAt: 5, plannedFiles: 0 }))).toBe(true)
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
    expect(statusText(batch({ status: 'scanning', checking: { done: 3, total: 40 } }))).toBe('비교 중 3 / 40')
  })

  it('v13 B1: the content check shows its time left, counted down by the row', () => {
    const b = batch({ status: 'scanning', checking: { done: 1200, total: 3400, eta: 130 } })
    expect(statusText(b)).toBe('비교 중 1,200 / 3,400 · 약 2분 10초')
    expect(statusText(b, 45.4)).toBe('비교 중 1,200 / 3,400 · 약 45초')
    expect(statusText(b, null)).toBe('비교 중 1,200 / 3,400')
    // Nothing is left when all are compared.
    expect(statusText(batch({ status: 'scanning', checking: { done: 40, total: 40, eta: 0 } }))).toBe('비교 중 40 / 40')
  })

  it('v13 B3: a batch that asks about dates says so', () => {
    expect(statusText(batch({ status: 'asking', dateOnly: { count: 1234, seconds: 65 } }))).toBe('답 필요: 날짜만 다른 파일 1,234개')
  })

  it('says only that it checks before the content check starts', () => {
    expect(statusText(batch({ status: 'scanning' }))).toBe('확인 중…')
  })

  describe('v13.3 P2: the step the queue is in', () => {
    const at = 1_000_000
    const stage = (kind: 'prepare' | 'source' | 'target' | 'send' | 'folders', over: Record<string, number> = {}) => ({
      kind,
      since: at,
      ...over
    })
    const scan = (direction: 'up' | 'down', st: ReturnType<typeof stage> | undefined) =>
      batch({ status: 'scanning', direction, ...(st ? { stage: st } : {}) })

    it('says it prepares while it waits for rclone, with the seconds once they are worth saying', () => {
      expect(statusText(scan('up', stage('prepare')), undefined, at + 500)).toBe('준비 중…')
      expect(statusText(scan('down', stage('prepare')), undefined, at + 7000)).toBe('준비 중 · 7초')
    })

    it('names the sending side and counts what it found (upload: the PC, download: the vault)', () => {
      expect(statusText(scan('up', stage('source', { count: 1240 })), undefined, at + 1000)).toBe('PC 파일 세는 중 1,240개')
      expect(statusText(scan('down', stage('source', { count: 1240 })), undefined, at + 1000)).toBe('보관함 목록 읽는 중 1,240개')
    })

    it('keeps the seconds beside a count from 2 s on: a listing answers at its end, the count may stand still', () => {
      expect(statusText(scan('up', stage('target', { count: 11 })), undefined, at + 4000)).toBe('보관함 목록 읽는 중 11개 · 4초')
      expect(statusText(scan('down', stage('source', { count: 91811 })), undefined, at + 65_000)).toBe('보관함 목록 읽는 중 91,811개 · 1분 5초')
    })

    it('names the receiving side the other way round', () => {
      expect(statusText(scan('up', stage('target', { count: 3 })), undefined, at)).toBe('보관함 목록 읽는 중 3개')
      expect(statusText(scan('down', stage('target', { count: 3 })), undefined, at)).toBe('PC 목록 읽는 중 3개')
    })

    it('with nothing counted yet it shows the seconds the step has taken (a count of 0 is nothing)', () => {
      expect(statusText(scan('up', stage('source')), undefined, at + 1000)).toBe('PC 파일 세는 중…')
      expect(statusText(scan('up', stage('source')), undefined, at + 65_000)).toBe('PC 파일 세는 중 · 1분 5초')
      expect(statusText(scan('down', stage('target', { count: 0 })), undefined, at + 4000)).toBe('PC 목록 읽는 중 · 4초')
    })

    it('the comparison says 비교 중 and wins over a step left in the batch', () => {
      const b = batch({ status: 'scanning', stage: stage('source', { count: 5 }), checking: { done: 2, total: 9, eta: 30 } })
      expect(statusText(b)).toBe('비교 중 2 / 9 · 약 30초')
    })

    it('a scanning batch without a step (restored) says the plain 확인 중…', () => {
      expect(statusText(scan('up', undefined))).toBe('확인 중…')
      expect(statusText(scan('up', stage('send')))).toBe('확인 중…')
    })

    it('sending: encryption on the way up, decryption on the way down; no step: the plain 진행 중', () => {
      expect(statusText(batch({ status: 'running', direction: 'up', stage: stage('send') }))).toBe('암호화하며 올리는 중')
      expect(statusText(batch({ status: 'running', direction: 'down', stage: stage('send') }))).toBe('받으며 복호화하는 중')
      expect(statusText(batch({ status: 'running', direction: 'up' }))).toBe('진행 중')
    })

    it('the closing step counts the empty folders it makes', () => {
      expect(statusText(batch({ status: 'running', stage: stage('folders', { count: 2, total: 1200 }) }))).toBe('빈 폴더 만드는 중 2 / 1,200')
    })

    it('cancelling, waiting, asking, done, failed and cancelled keep their texts whatever step is left', () => {
      const st = stage('send')
      expect(statusText(batch({ status: 'running', stopping: true, stage: st }))).toBe('취소하는 중…')
      expect(statusText(batch({ status: 'scanning', stopping: true, stage: stage('source', { count: 4 }) }))).toBe('취소하는 중…')
      expect(statusText(batch({ status: 'waiting', stage: st }))).toBe('대기 중')
      expect(statusText(batch({ status: 'asking', conflicts: ['a'], stage: st }))).toBe('답 필요: 같은 이름 1개')
      expect(statusText(batch({ status: 'done', stage: st }))).toBe('완료')
      expect(statusText(batch({ status: 'failed', stage: st }))).toBe('실패')
      expect(statusText(batch({ status: 'cancelled', stage: st }))).toBe('취소됨')
    })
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

  it('tells a finished batch that only skipped files as skipped, with their count', () => {
    expect(statusText(batch({ status: 'done', plannedFiles: 5, skipped: 5 }))).toBe('5개 모두 이미 있어 건너뜀')
    expect(statusText(batch({ status: 'done', plannedFiles: 1, skipped: 1 }))).toBe('1개 모두 이미 있어 건너뜀')
    expect(statusText(batch({ status: 'done', plannedFiles: 12000, skipped: 12000 }))).toBe('12,000개 모두 이미 있어 건너뜀')
  })

  it('says the count once when the only reason is the app\'s own "n개 파일을 보내지 못했습니다."', () => {
    expect(statusText(batch({ status: 'failed', failed: 3, failedNames: ['a', 'b', 'c'], error: '3개 파일을 보내지 못했습니다.' }))).toBe(
      '실패: 3개 파일을 보내지 못했습니다.'
    )
    expect(statusText(batch({ status: 'failed', failed: 1, error: '1개 파일을 보내지 못했습니다.' }))).toBe('실패: 1개 파일을 보내지 못했습니다.')
    expect(statusText(batch({ status: 'failed', failed: 1500, error: '1500개 파일을 보내지 못했습니다.' }))).toBe(
      '실패: 1,500개 파일을 보내지 못했습니다.'
    )
    // Any other reason keeps the count before it, as before; so does that sentence inside a longer one.
    expect(statusText(batch({ status: 'failed', failed: 3, error: '보낼 항목을 찾을 수 없습니다: a' }))).toBe('실패 3개: 보낼 항목을 찾을 수 없습니다: a')
    expect(statusText(batch({ status: 'failed', failed: 3, error: 'x: 3개 파일을 보내지 못했습니다.' }))).toBe(
      '실패 3개: x: 3개 파일을 보내지 못했습니다.'
    )
  })

  it('says at once that a batch being checked or sent is being cancelled', () => {
    expect(statusText(batch({ status: 'running', stopping: true }))).toBe('취소하는 중…')
    expect(statusText(batch({ status: 'scanning', stopping: true, checking: { done: 1, total: 4 } }))).toBe('취소하는 중…')
    // Only while its job is still stopping: once it has ended, the status speaks.
    expect(statusText(batch({ status: 'cancelled', stopping: true }))).toBe('취소됨')
    expect(statusText(batch({ status: 'waiting', stopping: true }))).toBe('대기 중')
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

  it('keeps [취소] in its place but switched off while the batch is being cancelled', () => {
    const stopping = batch({ status: 'running', stopping: true })
    expect(batchActions(stopping)).toEqual(['cancel'])
    expect(actionDisabled(stopping, 'cancel', false)).toBe(true)
    expect(actionDisabled(batch({ status: 'scanning', stopping: true }), 'cancel', false)).toBe(true)
    expect(actionDisabled(batch({ status: 'running' }), 'cancel', false)).toBe(false)
    expect(actionDisabled(batch({ status: 'waiting' }), 'cancel', true)).toBe(false)
    // [맨 앞으로] has nothing to do for the batch that already runs next.
    expect(actionDisabled(batch({ status: 'waiting' }), 'moveToFront', true)).toBe(true)
    expect(actionDisabled(batch({ status: 'waiting' }), 'moveToFront', false)).toBe(false)
    expect(actionDisabled(batch({ status: 'failed' }), 'retry', false)).toBe(false)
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

describe('topNotices', () => {
  it('is nothing for a queue that runs, is paused or waits for a lane', () => {
    expect(topNotices(state())).toEqual([])
    expect(topNotices(state({ paused: true, blocked: { up: 'waiting-quota' } }))).toEqual([])
  })

  it('says that the transfers rest for a lost connection, when it is asked again, and offers to ask now', () => {
    const at = new Date(2026, 11, 4, 9, 5).getTime()
    expect(topNotices(state({ offline: { retryAt: at } }))).toEqual([
      { tone: 'warn', text: '인터넷 연결이 끊겨 전송을 쉬고 있습니다. 09:05에 다시 확인합니다.', action: 'retryOffline' }
    ])
    expect(topNotices(state({ offline: { retryAt: new Date(2026, 11, 4, 23, 59).getTime() } }))[0].text).toBe(
      '인터넷 연결이 끊겨 전송을 쉬고 있습니다. 23:59에 다시 확인합니다.'
    )
    expect(RETRY_OFFLINE_LABEL).toBe('지금 다시 확인')
  })

  it('says that the transfer list file could not be read', () => {
    expect(topNotices(state({ unreadable: true }))).toEqual([
      { tone: 'warn', text: '전송 목록 파일(transfers.json)을 읽지 못했습니다. 다른 프로그램이 쓰고 있을 수 있습니다. 앱을 다시 켜 주세요.' }
    ])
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

  it('offers nothing while the transfer list could not be read: every change would be refused', () => {
    expect(queueButtons(state({ unreadable: true }))).toEqual({ pause: false, resume: false, clear: false })
    expect(queueButtons(state({ unreadable: true, paused: true }))).toEqual({ pause: false, resume: false, clear: false })
  })

  it('a rest for a lost connection changes none of them: its notice has its own button', () => {
    expect(queueButtons(state({ offline: { retryAt: 1 } }))).toEqual({ pause: true, resume: false, clear: false })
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

  it('v13 B2: the folded line names the first 4 and counts the rest, also those the batch only counts', () => {
    const current = Array.from({ length: 32 }, (_, i) => ({ name: `f${i}.jpg`, percent: i }))
    expect(currentFilesText(batch({ status: 'running', current }))).toBe('지금 옮기는 파일: f0.jpg 0% · f1.jpg 1% · f2.jpg 2% · f3.jpg 3% · 외 28개')
    expect(currentFilesText(batch({ status: 'running', current, currentMore: 3 }))).toContain('외 31개')
    expect(currentFilesText(batch({ status: 'running', current: current.slice(0, 4) }))).not.toContain('외')
  })
})

describe('v13 B2: every file on its way', () => {
  it('one line per file: its name, percent, sent of size, and speed', () => {
    const b = batch({
      status: 'running',
      current: [
        { name: 'film.mkv', percent: 25, size: 4 * 1024 * 1024 * 1024, bytes: 1024 * 1024 * 1024, speed: 3 * 1024 * 1024 },
        { name: 'a.jpg', percent: 0, size: 2048, bytes: 0 },
        { name: 'no-size.bin', percent: 0 }
      ]
    })
    expect(currentFileLines(b)).toEqual([
      { key: '0:film.mkv', name: 'film.mkv', percent: 25, amount: '1.00 GB / 4.00 GB', speed: formatSpeed(3 * 1024 * 1024) },
      { key: '1:a.jpg', name: 'a.jpg', percent: 0, amount: '0 B / 2.00 KB', speed: formatSpeed(undefined) },
      { key: '2:no-size.bin', name: 'no-size.bin', percent: 0, amount: null, speed: formatSpeed(undefined) }
    ])
    expect(currentFileLines(batch({ status: 'running' }))).toEqual([])
  })

  it('numbers out of range are held in: never over the size, never under nothing; two files of one name have two keys', () => {
    const lines = currentFileLines({
      current: [
        { name: 'x', percent: 140, size: 100, bytes: 180 },
        { name: 'x', percent: -3, size: 100, bytes: -5 },
        { name: 'y', percent: Number.NaN, size: 0, bytes: 5 }
      ]
    })
    expect(lines.map((l) => [l.percent, l.amount])).toEqual([[100, '100 B / 100 B'], [0, '0 B / 100 B'], [0, null]])
    expect(new Set(lines.map((l) => l.key)).size).toBe(3)
  })

  it('the fold button says what it does and how many files there are; the unfolded list says how many more it can not show', () => {
    const b = batch({ status: 'running', current: Array.from({ length: 32 }, (_, i) => ({ name: `f${i}`, percent: 0 })), currentMore: 3 })
    expect(currentCount(b)).toBe(35)
    expect(foldLabel(false, 35)).toBe('파일별 진행 펼치기 (35개)')
    expect(foldLabel(true, 35)).toBe('파일별 진행 접기')
    expect(moreFilesText(b)).toBe('외 3개 전송 중')
    expect(moreFilesText(batch({ status: 'running' }))).toBeNull()
  })
})

describe('v13 B1: the time left between two reads', () => {
  it('counts down by the time since the read, never under nothing', () => {
    expect(countedDown(100, 0)).toBe(100)
    expect(countedDown(100, 1000)).toBe(99)
    expect(countedDown(2, 3000)).toBe(0)
    expect(countedDown(100, -50)).toBe(100)
  })

  it('stands still when no read came for 5 seconds: a transfer that stopped does not count itself down', () => {
    expect(COUNTDOWN_MAX_MS).toBe(5000)
    expect(countedDown(100, 5000)).toBe(95)
    expect(countedDown(100, 60_000)).toBe(95)
  })

  it('no value stays no value', () => {
    expect([countedDown(null, 1000), countedDown(undefined, 1000), countedDown(Number.NaN, 0), countedDown(-1, 0)]).toEqual([null, null, null, null])
  })
})

describe('v13 B3: the question about files that differ in the date only', () => {
  it('is in the words of the design, with the count and the minutes', () => {
    const t = dateOnlyTexts({ count: 3800, seconds: 200 })
    expect(t.body).toBe('이름과 크기가 같고 날짜만 다른 파일이 3,800개 있습니다. 내용까지 비교하면 약 3분 걸립니다.')
    expect([t.compare, t.same, t.remember]).toEqual(['내용까지 비교', '같은 파일로 보고 건너뛰기', '앞으로 묻지 않기'])
    expect(t.title).toBe('날짜만 다른 파일 3,800개')
    // Skipping changes nothing: the dialog says so.
    expect(t.note).toContain('바뀌거나 지워지지 않습니다')
  })

  it('never says 0 minutes', () => {
    expect(dateOnlyTexts({ count: 250, seconds: 13 }).body).toContain('약 1분 걸립니다')
    expect(dateOnlyTexts({ count: 250, seconds: Number.NaN }).body).toContain('약 1분 걸립니다')
  })
})

describe('newlyAsking (v12.3)', () => {
  it('names the first batch that asks now and did not before, and remembers who asks', () => {
    const first = newlyAsking(new Set(), [of('a', 'running'), of('b', 'asking'), of('c', 'asking')])
    expect(first.show).toBe('b')
    expect([...first.asking]).toEqual(['b', 'c'])
    // Nothing new: the list is not moved again.
    expect(newlyAsking(first.asking, [of('a', 'running'), of('b', 'asking'), of('c', 'asking')]).show).toBeNull()
    // One more asks.
    expect(newlyAsking(first.asking, [of('a', 'asking'), of('b', 'asking'), of('c', 'asking')]).show).toBe('a')
  })

  it('a batch that was answered and asks again counts as new', () => {
    const answered = newlyAsking(new Set(['b']), [of('b', 'running')])
    expect(answered.show).toBeNull()
    expect(answered.asking.size).toBe(0)
    expect(newlyAsking(answered.asking, [of('b', 'asking')]).show).toBe('b')
  })

  it('is nothing for a list in which nobody asks', () => {
    expect(newlyAsking(new Set(), [of('a', 'done')]).show).toBeNull()
    expect(newlyAsking(new Set(), []).show).toBeNull()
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

  it('tells that the transfers wait for the connection, in the colour of the daily limit', () => {
    const resting = { offline: { retryAt: 1 } }
    expect(navNote(state({ ...resting, batches: [of('a', 'waiting')] }))).toEqual({ text: '연결 대기', tone: 'warn' })
    // Before the daily limit and failed batches, after what needs the user.
    expect(navNote(state({ ...resting, blocked: { up: 'waiting-quota' }, batches: [of('a', 'failed'), of('b', 'running')] }))).toEqual({
      text: '연결 대기',
      tone: 'warn'
    })
    expect(navNote(state({ ...resting, batches: [of('a', 'asking')] }))?.text).toBe('답 필요')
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

describe('the folder button of a batch (v13)', async () => {
  const { openTargetLabel } = await import('../src/renderer/src/screens/transferView')
  it('an upload that runs or has ended opens where it went on the drive', () => {
    for (const status of ['running', 'done', 'failed'] as const) expect(openTargetLabel({ direction: 'up', status })).toBe('올린 곳 열기')
  })
  it('a download opens the folder on this PC', () => {
    for (const status of ['running', 'done', 'failed'] as const) expect(openTargetLabel({ direction: 'down', status })).toBe('받은 폴더 열기')
  })
  it('a batch that has not started, asks or was cancelled has no such button', () => {
    for (const status of ['waiting', 'scanning', 'asking', 'cancelled'] as const) {
      expect(openTargetLabel({ direction: 'up', status })).toBeNull()
      expect(openTargetLabel({ direction: 'down', status })).toBeNull()
    }
  })
})

describe('v13.6 U1: the block of a batch', () => {
  const running = (over: Partial<TransferBatch> = {}): TransferBatch =>
    batch({
      status: 'running',
      scannedAt: 5,
      plannedFiles: 196,
      skipped: 3,
      doneFiles: 120,
      plannedBytes: 3 * 1024 ** 3,
      doneBytes: 1024 ** 3,
      speed: 12 * 1024 * 1024,
      eta: 180,
      stage: { kind: 'send', since: 1 },
      ...over
    })

  it('a running batch: status, files, bytes, speed, time left, in that order', () => {
    const pieces = batchPieces(running(), { left: 180 })
    expect(pieces.map((p) => p.key)).toEqual(['status', 'files', 'bytes', 'speed', 'left'])
    expect(pieces.map((p) => p.text)).toEqual(['암호화하며 올리는 중', '120 / 193개', '1.00 GB / 3.00 GB', formatSpeed(12 * 1024 * 1024), '약 3분 0초'])
    expect(pieces[0]?.tone).toBe('info')
    expect(pieces.slice(1).every((p) => p.tone === undefined)).toBe(true)
  })

  it('leaves out what does not apply: no speed at 0, no bytes when none are planned, nothing but the status before the pre-check', () => {
    expect(batchPieces(running({ speed: 0 }), { left: null }).map((p) => p.key)).toEqual(['status', 'files', 'bytes', 'left'])
    expect(batchPieces(running({ plannedBytes: 0, doneBytes: 0 }), { left: 5 }).map((p) => p.key)).toEqual(['status', 'files', 'speed', 'left'])
    expect(batchPieces(batch({ status: 'waiting' })).map((p) => p.key)).toEqual(['status'])
    expect(batchPieces(batch({ status: 'scanning' })).map((p) => p.key)).toEqual(['status'])
  })

  it('the time left is the row\'s countdown when given, "계산 중" while unknown, the batch\'s own value else', () => {
    expect(batchPieces(running(), { left: null }).at(-1)?.text).toBe('계산 중')
    expect(batchPieces(running({ eta: 45 })).at(-1)?.text).toBe('약 45초')
  })

  it('a finished batch has no speed or time left; one that sent everything says the bytes once', () => {
    const done = running({ status: 'done', plannedFiles: 193, skipped: 0, doneFiles: 193, doneBytes: 3 * 1024 ** 3 })
    expect(batchPieces(done).map((p) => p.text)).toEqual(['완료', '193 / 193개', '3.00 GB'])
    expect(bytesPieceText(running({ status: 'done', doneBytes: 1024 ** 3 }))).toBe('1.00 GB / 3.00 GB')
    expect(batchPieces(running({ status: 'failed', failed: 2, error: '끊김' })).map((p) => p.key)).toEqual(['status', 'files', 'bytes'])
  })

  it('bytes are held between 0 and the plan', () => {
    expect(bytesPieceText(running({ doneBytes: 9 * 1024 ** 3 }))).toBe('3.00 GB / 3.00 GB')
    expect(bytesPieceText(running({ doneBytes: -4 }))).toBe('0 B / 3.00 GB')
    expect(bytesPieceText(batch({ plannedBytes: 0 }))).toBeNull()
  })

  it('the status piece of a batch that is being checked still counts the time of the comparison', () => {
    const b = batch({ status: 'scanning', checking: { done: 10, total: 100, eta: 60 } })
    expect(batchPieces(b, { checkLeft: 30 })[0]?.text).toBe('비교 중 10 / 100 · 약 30초')
    expect(batchPieces(b)[0]?.text).toBe('비교 중 10 / 100 · 약 1분 0초')
  })

  it('files text with spaces; percent; bar tone', () => {
    expect(filesPieceText(batch({ plannedFiles: 12000, doneFiles: 1500 }))).toBe('1,500 / 12,000개')
    expect(percentText(running())).toBe('33%')
    expect(barTone({ status: 'failed' })).toBe('danger')
    expect(barTone({ status: 'done' })).toBe('ok')
    expect(barTone({ status: 'running' })).toBe('info')
    expect(barTone({ status: 'waiting' })).toBe('neutral')
  })

  it('no bar for a batch being checked, even one that has numbers of an earlier run', () => {
    expect(blockBar(batch({ status: 'scanning', scannedAt: 5, plannedFiles: 4 }))).toBe(false)
    expect(blockBar(batch({ status: 'running', scannedAt: 5, plannedFiles: 4 }))).toBe(true)
    expect(blockBar(batch({ status: 'done', scannedAt: 5, plannedFiles: 5, skipped: 5 }))).toBe(false)
    expect(blockBar(batch({ status: 'waiting' }))).toBe(false)
  })
})

describe('v13.6 U2: the table of the files on their way', () => {
  const files = (n: number): NonNullable<TransferBatch['current']> => Array.from({ length: n }, (_, i) => ({ name: `f${i}.jpg`, percent: i }))

  it('up to 4 files: all rows, no link; only the files the batch counts are told', () => {
    expect(TABLE_ROWS).toBe(4)
    const t = fileTable({ current: files(4) }, false)
    expect(t.rows.map((r) => r.name)).toEqual(['f0.jpg', 'f1.jpg', 'f2.jpg', 'f3.jpg'])
    expect(t.link).toBeNull()
    expect(t.note).toBeNull()
    expect(t.scrolls).toBe(false)
    expect(fileTable({ current: files(2), currentMore: 3 }, false).note).toBe('외 3개 전송 중')
    expect(fileTable({}, false)).toEqual({ rows: [], scrolls: false, link: null, note: null })
  })

  it('more than 4 listed: 4 rows and a link that counts the rest, the files only counted included', () => {
    const t = fileTable({ current: files(10), currentMore: 3 }, false)
    expect(t.rows).toHaveLength(4)
    expect(t.link).toEqual({ mode: 'all', text: '외 9개 모두 보기' })
    expect(t.note).toBeNull()
    expect(t.scrolls).toBe(false)
  })

  it('unfolded: every file listed, scrolling, a way back; the files only counted stay in the plain note', () => {
    const t = fileTable({ current: files(10), currentMore: 3 }, true)
    expect(t.rows).toHaveLength(10)
    expect(t.scrolls).toBe(true)
    expect(t.link).toEqual({ mode: 'fold', text: '접기' })
    expect(t.note).toBe('외 3개 전송 중')
    expect(fileTable({ current: files(10) }, true).note).toBeNull()
  })

  it('"all" changes nothing while there is nothing to unfold; the rows keep their keys (place and name)', () => {
    expect(fileTable({ current: files(3) }, true).scrolls).toBe(false)
    expect(fileTable({ current: files(6) }, false).rows.map((r) => r.key)).toEqual(['0:f0.jpg', '1:f1.jpg', '2:f2.jpg', '3:f3.jpg'])
  })

  it('the row\'s tooltip has every number, also those the narrow window has no column for', () => {
    const [f] = currentFileLines({ current: [{ name: 'a.mp4', percent: 12.6, size: 2048, bytes: 1024, speed: 1024 }] })
    expect(fileRowTitle(f!)).toBe(`a.mp4 · 12% · 1.00 KB / 2.00 KB · ${formatSpeed(1024)}`)
    const [g] = currentFileLines({ current: [{ name: 'b', percent: 0 }] })
    expect(fileRowTitle(g!)).toBe('b · 0%')
  })
})

describe('v13.6 screen fixes 2: a paused queue and the hidden table', () => {
  const run = (over: Partial<TransferBatch> = {}): TransferBatch =>
    batch({ status: 'running', scannedAt: 5, plannedFiles: 10, doneFiles: 2, plannedBytes: 100, doneBytes: 20, speed: 5, eta: 30, stage: { kind: 'send', since: 1 }, ...over })

  it('every unfinished batch is held by the pause, but not one that asks, is being cancelled or has ended', () => {
    for (const status of ['waiting', 'scanning', 'running'] as const) expect(heldByPause({ status }, true)).toBe(true)
    for (const status of ['asking', 'done', 'failed', 'cancelled'] as const) expect(heldByPause({ status }, true)).toBe(false)
    expect(heldByPause({ status: 'running', stopping: true }, true)).toBe(false)
    expect(heldByPause({ status: 'running' }, false)).toBe(false)
    expect(heldByPause({ status: 'running' }, undefined)).toBe(false)
  })

  it('a running batch of a paused queue says 일시정지됨 in the neutral tone, with no speed or time left', () => {
    const p = batchPieces(run(), { paused: true, left: 30 })
    expect(p[0]).toEqual({ key: 'status', text: PAUSED_TEXT, tone: 'neutral' })
    expect(p.map((x) => x.key)).toEqual(['status', 'files', 'bytes'])
    expect(batchPieces(run(), { left: 30 })[0]?.text).toBe('암호화하며 올리는 중')
    expect(batchPieces(batch({ status: 'waiting' }), { paused: true })[0]?.text).toBe('일시정지됨')
    expect(batchPieces(of('x', 'asking'), { paused: true })[0]?.text).not.toBe('일시정지됨')
  })

  it('its bar is neutral while paused', () => {
    expect(barTone({ status: 'running' }, true)).toBe('neutral')
    expect(barTone({ status: 'running' }, false)).toBe('info')
    expect(barTone({ status: 'done' }, true)).toBe('ok')
  })

  it('with the table hidden the line counts the files on their way', () => {
    const keys = (n?: number): string[] => batchPieces(run(), { left: 30, hiddenFiles: n }).map((x) => x.text)
    expect(keys(5).at(-1)).toBe('지금 5개 전송 중')
    expect(keys(0).at(-1)).toBe('약 30초')
    expect(keys(undefined).at(-1)).toBe('약 30초')
  })
})

describe('v13.8 B: two ways to open where an upload went', () => {
  it('an upload that runs or has ended has the pair, in the app and in Explorer, with the drive named', async () => {
    const { openButtons, folderOpenButtons, openInExplorerLabel, jobOpensFolder } = await import('../src/renderer/src/screens/transferView')
    for (const status of ['running', 'done', 'failed'] as const) {
      expect(openButtons({ direction: 'up', status }, 'X:')).toEqual([
        { key: 'app', label: '앱에서 열기 (보관함 화면)' },
        { key: 'explorer', label: '탐색기에서 열기 (X: 드라이브)' }
      ])
    }
    expect(folderOpenButtons('Y:')[1]?.label).toBe('탐색기에서 열기 (Y: 드라이브)')
    expect(openInExplorerLabel(null)).toBe('탐색기에서 열기')
    for (const status of ['waiting', 'scanning', 'asking', 'cancelled'] as const) expect(openButtons({ direction: 'up', status }, 'X:')).toEqual([])
    // A download is unchanged: one button for the folder on this PC.
    expect(openButtons({ direction: 'down', status: 'done' }, 'X:')).toEqual([{ key: 'received', label: '받은 폴더 열기' }])
    expect(openButtons({ direction: 'down', status: 'waiting' }, 'X:')).toEqual([])
    // Ended jobs: a move's target, an extract job's folder once its files went up.
    expect(jobOpensFolder('move', 'running')).toBe(false)
    expect(jobOpensFolder('move', 'stopping')).toBe(false)
    for (const s of ['done', 'stopped', 'failed']) expect(jobOpensFolder('move', s)).toBe(true)
    for (const s of ['done', 'kept']) expect(jobOpensFolder('extract', s)).toBe(true)
    for (const s of ['waiting', 'running', 'asking', 'stopping', 'failed', 'stopped']) expect(jobOpensFolder('extract', s)).toBe(false)
  })
})
