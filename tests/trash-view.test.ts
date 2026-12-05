import { describe, expect, it } from 'vitest'
import { formatBytes, formatCount, formatDateTime } from '../src/renderer/src/format'
import {
  PURGE_BUTTON,
  canPurge,
  purgeDialog,
  purgeOrder,
  purgePicked,
  purgeRequest,
  purgeResult,
  purgingText,
  trashMenu,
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
    expect(TRASH_NOTES).toHaveLength(3)
    expect(TRASH_NOTES[2]).toBe('[완전히 삭제] 로 지운 것은 되살릴 수 없습니다.')
  })
})

describe('deleting for good (v12.4)', () => {
  const e = (id: string, name: string, x: Partial<TrashEntry> = {}): TrashEntry => ({ id, name, isDir: false, size: 1024, modTime: '', live: false, ...x })
  const list = [e('L', '살아 있는 폴더', { isDir: true, live: true }), e('D', '지운 폴더', { isDir: true }), e('A', 'a.txt'), e('B', 'b.txt', { size: 2048 })]

  it('what can be chosen: every file and every trashed folder, never a live folder', () => {
    expect(list.map(canPurge)).toEqual([false, true, true, true])
    expect(purgeOrder(list)).toEqual(['D', 'A', 'B'])
    expect(purgePicked(list, new Set(['L', 'A', 'B', 'gone'])).map((x) => x.id)).toEqual(['A', 'B'])
    expect(purgePicked(list, new Set(['L']))).toEqual([])
  })

  it('the button and the menu line', () => {
    expect(PURGE_BUTTON).toBe('완전히 삭제')
    expect(trashMenu(2, false)).toEqual([{ id: 'purge', label: '완전히 삭제', enabled: true }])
    expect(trashMenu(0, false)).toEqual([{ id: 'purge', label: '완전히 삭제', enabled: false }])
    expect(trashMenu(1, true)).toEqual([{ id: 'purge', label: '완전히 삭제', enabled: false }])
  })

  it('the question: one by its name, several by their count; folders say so, files alone say their size', () => {
    expect(purgeDialog([e('A', '사진.jpg')])).toEqual({ title: '완전히 삭제', body: '‘사진.jpg’을(를) 완전히 지웁니다. 되살릴 수 없습니다.', notes: [`크기: ${formatBytes(1024)}`] })
    expect(purgeDialog([e('A', '보고서')]).body).toBe('‘보고서’를 완전히 지웁니다. 되살릴 수 없습니다.')
    expect(purgeDialog([e('A', 'a.txt'), e('B', 'b.txt', { size: 2048 })])).toEqual({
      title: '완전히 삭제',
      body: '2개를 완전히 지웁니다. 되살릴 수 없습니다.',
      notes: [`크기 합: ${formatBytes(3072)}`]
    })
    expect(purgeDialog([e('D', '폴더', { isDir: true }), e('A', 'a.txt')])).toEqual({
      title: '완전히 삭제',
      body: '2개를 완전히 지웁니다. 되살릴 수 없습니다.',
      notes: ['폴더는 안에 든 것도 모두 지웁니다.']
    })
    expect(purgeDialog([e('D', '폴더', { isDir: true })]).notes).toEqual(['폴더는 안에 든 것도 모두 지웁니다.'])
    expect(purgeDialog(Array.from({ length: 1234 }, (_, i) => e(`i${i}`, `${i}`))).body).toBe(`${formatCount(1234)}개를 완전히 지웁니다. 되살릴 수 없습니다.`)
  })

  it('the progress line counts only when there are several', () => {
    expect(purgingText({ done: 0, total: 1 })).toBe('완전히 지우는 중…')
    expect(purgingText({ done: 2, total: 5 })).toBe('완전히 지우는 중… 2/5')
    expect(purgingText({ done: 9, total: 5 })).toBe('완전히 지우는 중… 5/5')
  })

  it('the result line: all, some, none', () => {
    expect(purgeResult({ requested: 3, done: 3, failed: 0, doneIds: [], bytes: 3072 })).toEqual({ tone: 'ok', text: `3개를 완전히 지웠습니다 · ${formatBytes(3072)}` })
    expect(purgeResult({ requested: 1, done: 1, failed: 0, doneIds: [] })).toEqual({ tone: 'ok', text: '1개를 완전히 지웠습니다' })
    expect(purgeResult({ requested: 3, done: 2, failed: 1, doneIds: [], bytes: 10, reason: '까닭' })).toEqual({ tone: 'warn', text: '2개를 완전히 지웠고 1개는 지우지 못했습니다: 까닭' })
    expect(purgeResult({ requested: 2, done: 0, failed: 2, doneIds: [], reason: '까닭' })).toEqual({ tone: 'error', text: '완전히 지우지 못했습니다: 까닭' })
    expect(purgeResult({ requested: 2, done: 1, failed: 1, doneIds: [] }).text).toBe('1개를 완전히 지웠고 1개는 지우지 못했습니다')
  })

  it('the request names the folder on display by its id and path, and the lines by id, kind and name only', () => {
    const crumbsHere = [{ id: 'ROOT', name: '보관함', live: true }, { id: 'P1', name: '사진', live: true }]
    expect(purgeRequest(crumbsHere, [e('A', 'a.txt'), e('D', '폴더', { isDir: true })])).toEqual({
      parentId: 'P1',
      dir: '사진',
      items: [{ id: 'A', isDir: false, name: 'a.txt' }, { id: 'D', isDir: true, name: '폴더' }]
    })
    expect(purgeRequest([], [e('A', 'a.txt')])).toBeNull()
    expect(purgeRequest(crumbsHere, [])).toBeNull()
  })
})
