import { describe, expect, it } from 'vitest'
import { formatBytes, formatEta, formatSpeed } from '../src/renderer/src/format'
import {
  AUTO_SHOW_LABEL,
  XDRIVE_COPYING,
  interruptedText,
  leftoverText,
  limitAlsoNote,
  showsXDrive,
  xdriveConnectLabel,
  xdriveFilePercent,
  xdriveFilePieces,
  xdriveFileStatus,
  xdriveHint,
  xdriveLoadFailed,
  xdriveRecentText,
  xdriveSummary,
  xdriveTitle,
  xdriveWarnings
} from '../src/renderer/src/screens/xdriveView'
import type { XDriveFile, XDriveState } from '../src/shared/types'

const state = (o: Partial<XDriveState> = {}): XDriveState => ({
  mounted: true,
  mountPoint: 'X:',
  waiting: 0,
  uploading: 0,
  errored: 0,
  files: [],
  more: 0,
  recent: [],
  cacheBytes: 0,
  outOfSpace: false,
  interrupted: [],
  copying: [],
  copyingMore: 0,
  ...o
})
const file = (o: Partial<XDriveFile>): XDriveFile => ({ id: 1, path: 'a.bin', size: 10, phase: 'waiting', tries: 0, ...o })

describe('showsXDrive', () => {
  it('shows the section when there is anything to show', () => {
    expect(showsXDrive(null)).toBe(false)
    expect(showsXDrive(state({ mounted: false }))).toBe(false)
    expect(showsXDrive(state())).toBe(true)
    expect(showsXDrive(state({ mounted: false, leftover: 2 }))).toBe(true)
    expect(showsXDrive(state({ mounted: false, interrupted: [{ path: 'a', size: 1, at: 1 }] }))).toBe(true)
    expect(showsXDrive(state({ mounted: false, recent: [{ path: 'a', size: 1, at: 1, result: 'uploaded' }] }))).toBe(true)
  })
})

describe('xdriveSummary', () => {
  it('sums up the queue and the cache', () => {
    expect(xdriveSummary(state({ uploading: 1, waiting: 3, cacheBytes: 28_700_000 }))).toBe(
      `올리는 중 1 · 대기 3 · 임시 보관 ${formatBytes(28_700_000)}`
    )
    expect(xdriveSummary(state({ copying: [{ path: 'a', size: 1 }], copyingMore: 1, uploading: 1 }))).toBe(
      `복사 중 2 · 올리는 중 1 · 대기 0 · 임시 보관 ${formatBytes(0)}`
    )
    expect(showsXDrive(state({ mounted: true, copying: [{ path: 'a', size: 1 }] }))).toBe(true)
  })
})

describe('xdriveFileStatus', () => {
  it('words each stage of a file', () => {
    expect(xdriveFileStatus(file({ phase: 'uploading', tries: 1 }))).toBe('올리는 중')
    expect(xdriveFileStatus(file({ startsInSec: 3 }))).toBe('대기 (3초 뒤 시작)')
    expect(xdriveFileStatus(file({}))).toBe('대기')
    expect(xdriveFileStatus(file({ phase: 'retrying', tries: 1, startsInSec: 10 }))).toBe('다시 시도 대기 (2번째, 10초 뒤)')
    expect(xdriveFileStatus(file({ phase: 'retrying', tries: 2 }))).toBe('다시 시도 대기 (3번째)')
  })
})

describe('xdriveWarnings', () => {
  it('warns about files that keep failing and about the cache being full', () => {
    expect(xdriveWarnings(state())).toEqual([])
    expect(xdriveWarnings(state({ errored: 2, outOfSpace: true }))).toEqual(['올리지 못한 파일 2개 (다시 시도 중)', '임시 보관 공간 부족'])
    expect(xdriveWarnings(state({ files: [file({ phase: 'retrying', tries: 1 })] }))).toEqual(['올리지 못한 파일 1개 (다시 시도 중)'])
  })
})

describe('interruptedText', () => {
  // Spec 5.2 shows each name with the local month-day and time its copy was cut: '애니/영상09.mkv (12-02 09:57)'.
  const at = new Date(2026, 11, 2, 9, 57).getTime()

  it('names the interrupted files, five at most', () => {
    expect(interruptedText([])).toBeNull()
    // It ends by saying that the files set aside keep using C: until the list is cleared.
    expect(interruptedText([{ path: '애니/영상09.mkv', size: 1, at }])).toBe(
      '복사가 끊겨 올리지 않은 파일 1개: 애니/영상09.mkv (12-02 09:57) — 탐색기에서 다시 넣어 주세요. 따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 디스크 공간을 차지합니다.'
    )
    const seven = Array.from({ length: 7 }, (_, i) => ({ path: `f${i}`, size: 1, at: at + i * 60_000 }))
    expect(interruptedText(seven)).toBe(
      '복사가 끊겨 올리지 않은 파일 7개: f0 (12-02 09:57), f1 (12-02 09:58), f2 (12-02 09:59), f3 (12-02 10:00), f4 (12-02 10:01) 외 2개 — 탐색기에서 다시 넣어 주세요. 따로 옮겨 둔 파일은 [목록 지우기] 를 누를 때까지 디스크 공간을 차지합니다.'
    )
  })
})

describe('xdriveLoadFailed', () => {
  it('says that the drive\'s state could not be read, with the drive letter and the reason', () => {
    expect(xdriveLoadFailed('X:', 'rclone 이 응답하지 않습니다')).toBe('X: 드라이브 상태를 읽지 못했습니다: rclone 이 응답하지 않습니다')
    expect(xdriveLoadFailed('Y:', '알 수 없는 오류가 발생했습니다.')).toBe('Y: 드라이브 상태를 읽지 못했습니다: 알 수 없는 오류가 발생했습니다.')
  })
})

describe('leftoverText and xdriveRecentText', () => {
  it('words what a previous run left and what happened to a finished file', () => {
    expect(leftoverText('X:', 3)).toBe('X: 가 연결되어 있지 않습니다. 지난번에 넣은 파일 3개가 아직 올라가지 않았습니다.')
    expect(leftoverText('Y:', 3)).toBe('Y: 가 연결되어 있지 않습니다. 지난번에 넣은 파일 3개가 아직 올라가지 않았습니다.')
    const at = new Date(2026, 11, 2, 9, 21).getTime()
    expect(xdriveRecentText({ path: 'a', size: 1, at, result: 'uploaded' })).toBe('올라감 09:21')
    expect(xdriveRecentText({ path: 'a', size: 1, at, result: 'removed' })).toBe('올리기 전에 지워짐 09:21')
  })
})

describe('fixed texts', () => {
  it('keeps the words of spec 5.2', () => {
    expect(xdriveHint('X:')).toBe(
      '탐색기로 X: 에 넣은 파일입니다. 같은 이름이 있으면 탐색기가 묻고, 바꾸면 통째로 다시 올립니다. ‘같으면 건너뛰기’와 내용 비교는 보관함 화면에 끌어다 놓을 때만 됩니다. X: 올리기는 일시정지할 수 없습니다 (속도 제한은 함께 걸립니다).'
    )
    expect(XDRIVE_COPYING).toBe('탐색기에서 복사 중')
    expect(AUTO_SHOW_LABEL).toBe('전송이 시작되면 전송 창 띄우기')
  })
})

// v12 (A46 + D50): the section's texts name the drive the user has. With X: they are the v11 texts, letter for letter.
describe('the drive letter in the section', () => {
  it('heads the section, labels the button and words the notes with X: as before', () => {
    expect([xdriveTitle('X:'), xdriveConnectLabel('X:'), limitAlsoNote('X:')]).toEqual([
      'X: 드라이브',
      'X: 연결',
      '이 제한은 X: 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다.'
    ])
  })

  it('follows another letter everywhere', () => {
    expect([xdriveTitle('Y:'), xdriveConnectLabel('Y:'), limitAlsoNote('Y:')]).toEqual([
      'Y: 드라이브',
      'Y: 연결',
      '이 제한은 Y: 드라이브·새 파일 다시 확인·검증에도 함께 걸립니다.'
    ])
    expect(xdriveHint('Y:')).toBe(
      '탐색기로 Y: 에 넣은 파일입니다. 같은 이름이 있으면 탐색기가 묻고, 바꾸면 통째로 다시 올립니다. ‘같으면 건너뛰기’와 내용 비교는 보관함 화면에 끌어다 놓을 때만 됩니다. Y: 올리기는 일시정지할 수 없습니다 (속도 제한은 함께 걸립니다).'
    )
    expect(xdriveHint('Y:')).not.toContain('X:')
  })
})

describe('v13.6 U3: the X: file in the same block', () => {
  it('an uploading file with a percentage: status in its tone, speed, time left, and a bar', () => {
    const f = file({ phase: 'uploading', percent: 41.7, speed: 2 * 1024 * 1024, etaSec: 90 })
    expect(xdriveFilePercent(f)).toBe(41.7)
    expect(xdriveFilePieces(f)).toEqual([
      { key: 'status', text: '올리는 중', tone: 'info' },
      { key: 'speed', text: formatSpeed(2 * 1024 * 1024) },
      { key: 'left', text: formatEta(90) }
    ])
  })

  it('without a percentage (rclone did not name the file) it is just the status and no bar', () => {
    const f = file({ phase: 'uploading', speed: 5, etaSec: 3 })
    expect(xdriveFilePercent(f)).toBeNull()
    expect(xdriveFilePieces(f)).toEqual([{ key: 'status', text: '올리는 중', tone: 'info' }])
  })

  it('a waiting or retrying file has the status of its stage and no bar; the percent is held in 0..100', () => {
    expect(xdriveFilePieces(file({ phase: 'waiting', startsInSec: 4 }))).toEqual([{ key: 'status', text: '대기 (4초 뒤 시작)', tone: 'neutral' }])
    expect(xdriveFilePieces(file({ phase: 'retrying', tries: 1 }))[0]).toEqual({ key: 'status', text: '다시 시도 대기 (2번째)', tone: 'warn' })
    expect(xdriveFilePercent(file({ phase: 'retrying', percent: 50 }))).toBeNull()
    expect(xdriveFilePercent(file({ phase: 'uploading', percent: 140 }))).toBe(100)
    expect(xdriveFilePercent(file({ phase: 'uploading', percent: -2 }))).toBe(0)
  })

  it('an unknown time left is "계산 중", a speed of 0 is left out', () => {
    expect(xdriveFilePieces(file({ phase: 'uploading', percent: 1, speed: 0, etaSec: null })).map((p) => p.text)).toEqual(['올리는 중', '계산 중'])
  })
})
