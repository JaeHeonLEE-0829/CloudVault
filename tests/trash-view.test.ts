import { describe, expect, it } from 'vitest'
import { formatCount, formatDateTime } from '../src/renderer/src/format'
import {
  RECENT_TITLE,
  TRASH_BACK,
  TRASH_BUTTON,
  TRASH_EMPTY,
  TRASH_NOTES,
  TRASH_NO_DROP,
  canRestore,
  crumbPath,
  entryDate,
  existsDialog,
  failedText,
  liveReturnPath,
  markerText,
  recentLine,
  recentNote,
  recentShown,
  resultText,
  runningText,
  trashLoadError
} from '../src/renderer/src/screens/trashView'
import type { TrashEntry } from '../src/shared/types'

const crumbs = [
  { id: 'R', name: '보관함', live: true },
  { id: 'A', name: '사진', live: true },
  { id: 'B', name: '옛 여행', live: false },
  { id: 'C', name: '안쪽', live: false }
]

describe('trash view', () => {
  it('knows where the crumbs lead, and where the ordinary view can go back to', () => {
    expect([crumbPath(crumbs), liveReturnPath(crumbs), crumbPath(crumbs.slice(0, 1)), liveReturnPath(crumbs.slice(0, 1))]).toEqual([
      '사진/옛 여행/안쪽',
      '사진',
      '',
      ''
    ])
  })

  it('offers a restore for every file and for a folder only when it is in the trash', () => {
    const e = (o: Partial<TrashEntry>): TrashEntry => ({ id: 'x', name: 'n', isDir: false, size: 1, modTime: '', live: false, ...o })
    expect([canRestore(e({})), canRestore(e({ isDir: true })), canRestore(e({ isDir: true, live: true }))]).toEqual([true, true, false])
  })

  it('dates every line but a live folder, so that two trashed folders of one name can be told apart', () => {
    const modTime = '2026-12-01T03:04:05Z'
    const e = (o: Partial<TrashEntry>): TrashEntry => ({ id: 'x', name: 'n', isDir: false, size: 1, modTime, live: false, ...o })
    expect([entryDate(e({})), entryDate(e({ isDir: true })), entryDate(e({ isDir: true, live: true }))]).toEqual([formatDateTime(modTime), formatDateTime(modTime), ''])
  })

  it('words a line of what the app deleted lately', () => {
    const at = new Date(2026, 11, 2, 16, 5).getTime()
    expect(recentLine({ id: 'i', path: '사진/여행/a.jpg', name: 'a.jpg', isDir: false, at })).toBe(`a.jpg — 사진/여행 — ${formatDateTime(at)}`)
    expect(recentLine({ path: 'top.txt', name: 'top.txt', isDir: false, at })).toBe(`top.txt — 보관함 맨 위 — ${formatDateTime(at)}`)
  })

  it('shows ten of them until more are asked for', () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ path: `f${i}`, name: `f${i}`, isDir: false, at: i }))
    expect([
      recentShown(items, false).shown.length,
      recentShown(items, false).more,
      recentShown(items, true).shown.length,
      recentShown(items.slice(0, 3), false).more
    ]).toEqual([10, 3, 13, 0])
  })

  it('says what is being restored', () => {
    expect(runningText({ id: 'i', name: 'a.txt', isDir: false })).toBe('‘a.txt’ 되살리는 중…')
    expect(runningText({ id: 'i', name: '폴더', isDir: true })).toBe('‘폴더’ 폴더 되살리는 중… 파일 0개')
    expect(runningText({ id: 'i', name: '폴더', isDir: true, done: 3, total: 12 })).toBe('‘폴더’ 폴더 되살리는 중… 파일 3개 / 총 12개')
    expect(runningText({ id: 'i', name: '폴더', isDir: true, done: 1234, total: 56789 })).toBe(
      `‘폴더’ 폴더 되살리는 중… 파일 ${formatCount(1234)}개 / 총 ${formatCount(56789)}개`
    )
  })

  it('never counts more restored files than the total it shows (D88)', () => {
    expect(runningText({ id: 'i', name: '폴더', isDir: true, done: 15, total: 12 })).toBe('‘폴더’ 폴더 되살리는 중… 파일 12개 / 총 12개')
    expect(runningText({ id: 'i', name: '폴더', isDir: true, done: 15 })).toBe('‘폴더’ 폴더 되살리는 중… 파일 15개')
  })

  it('reads a partial result that brought back all it knew of as done (D88)', () => {
    expect(resultText({ result: 'partial', path: '폴더', done: 12, total: 12 }, { name: '폴더', isDir: true })).toBe('‘폴더’ 폴더를 되살렸습니다 (파일 12개).')
    expect(resultText({ result: 'partial', path: '폴더', done: 14, total: 12 }, { name: '폴더', isDir: true })).toBe('‘폴더’ 폴더를 되살렸습니다 (파일 12개).')
    expect(resultText({ result: 'partial', path: '폴더', done: 11, total: 12 }, { name: '폴더', isDir: true })).toBe(
      '‘폴더’ 폴더를 일부만 되살렸습니다: 파일 12개 중 11개.'
    )
  })

  it('picks 을 or 를 by the name (D89)', () => {
    const file = (name: string): string => resultText({ result: 'restored', path: name, name }, { name, isDir: false })
    expect([file('메모'), file('사진'), file('a.txt'), file('표2')]).toEqual([
      '‘메모’를 되살렸습니다.',
      '‘사진’을 되살렸습니다.',
      '‘a.txt’을(를) 되살렸습니다.',
      '‘표2’를 되살렸습니다.'
    ])
    expect([failedText('메모', '사유'), failedText('사진', '사유')]).toEqual(['‘메모’를 되살리지 못했습니다: 사유', '‘사진’을 되살리지 못했습니다: 사유'])
  })

  it('names the drive the user has in the note about Explorer', () => {
    expect(recentNote('X:')).toBe('탐색기(X:)에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.')
    expect(recentNote('Y:')).toBe('탐색기(Y:)에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.')
  })

  it('says how a restore ended', () => {
    expect(resultText({ result: 'restored', path: '사진/a.txt', name: 'a.txt' }, { name: 'a.txt', isDir: false })).toBe('‘a.txt’을(를) 되살렸습니다.')
    expect(resultText({ result: 'restored', path: '사진/a (되살림).txt', name: 'a (되살림).txt' }, { name: 'a.txt', isDir: false })).toBe(
      '‘a (되살림).txt’ 이름으로 되살렸습니다.'
    )
    expect(resultText({ result: 'restored', path: '폴더', name: '폴더', files: 1234 }, { name: '폴더', isDir: true })).toBe(
      `‘폴더’ 폴더를 되살렸습니다 (파일 ${formatCount(1234)}개).`
    )
    expect(resultText({ result: 'partial', path: '폴더', done: 3, total: 12 }, { name: '폴더', isDir: true })).toBe(
      '‘폴더’ 폴더를 일부만 되살렸습니다: 파일 12개 중 3개.'
    )
    expect(failedText('a.txt', '휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).')).toBe(
      '‘a.txt’을(를) 되살리지 못했습니다: 휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).'
    )
  })

  it('asks before restoring beside a file of the same name', () => {
    expect(existsDialog('a.txt', 'a (되살림).txt')).toEqual({
      title: '‘a.txt’이 이미 있습니다.',
      body: '같은 이름의 파일이 그 자리에 있습니다. 덮어쓰지 않고 ‘a (되살림).txt’ 이름으로 되살릴 수 있습니다.'
    })
  })

  it('holds the fixed sentences of the trash view', () => {
    expect([
      TRASH_BUTTON,
      TRASH_BACK,
      TRASH_EMPTY,
      TRASH_NO_DROP,
      RECENT_TITLE,
      recentNote('X:'),
      markerText({ id: 'i', path: '폴더', name: '폴더', at: 1 }),
      trashLoadError('사유')
    ]).toEqual([
      '휴지통 보기',
      '보관함으로 돌아가기',
      '이 폴더에는 휴지통에 있는 파일이 없습니다.',
      '휴지통 보기에서는 올릴 수 없습니다. ‘보관함으로 돌아가기’를 누른 뒤 올려 주세요.',
      '최근에 앱에서 지운 것',
      '탐색기(X:)에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.',
      '‘폴더’ 폴더를 되살리다 멈췄습니다.',
      '휴지통을 읽지 못했습니다: 사유'
    ])
    expect(TRASH_NOTES).toHaveLength(2)
  })
})
