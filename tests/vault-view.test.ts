import { describe, expect, it } from 'vitest'
import { formatBytes, formatCount } from '../src/renderer/src/format'
import {
  MEGA_NOTE,
  NO_TRASH_NOTE,
  TRASH_NOTE,
  addedPending,
  changedFolders,
  isTextTarget,
  deleteDialog,
  deleteFailedText,
  deletedToastText,
  undoCountdown,
  undoneText,
  deleteNotes,
  manyDeleteDialog,
  needsConfirm,
  shouldReload,
  undoLine,
  undoTooLateText,
  undoableIds,
  withoutId,
  withoutPending
} from '../src/renderer/src/screens/vaultView'
import type { PendingDelete, TransferBatch, TransferState, XDriveState } from '../src/shared/types'

const pd = (o: Partial<PendingDelete> = {}): PendingDelete => ({
  id: '1',
  path: '애니/옛 폴더',
  name: '옛 폴더',
  isDir: true,
  commitAt: 110_000,
  ...o
})

const batch = (o: Partial<TransferBatch> = {}): TransferBatch => ({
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
  ...o
})

const emptyState = (): TransferState => ({ batches: [], paused: false, blocked: {}, limits: {} })

const xstate = (o: Partial<XDriveState> = {}): XDriveState => ({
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

describe('deleting', () => {
  it('confirms a folder always and a file only when there is no trash to fall back on', () => {
    expect([
      needsConfirm(true, null),
      needsConfirm(true, { trash: true }),
      needsConfirm(false, { trash: true }),
      needsConfirm(false, { trash: false }),
      needsConfirm(false, null)
    ]).toEqual([true, true, false, true, false])
  })

  it('words the question for a folder, before and after it has been counted', () => {
    // Where deleted things go is not known yet: no trash sentence that could then flip.
    expect(deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, null, false)).toEqual({
      title: '‘옛 폴더’ 폴더를 지울까요?',
      lines: ['이 폴더와 그 안의 모든 것이 지워집니다: 세는 중…']
    })
    expect(deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, { trash: true }, false).lines).toEqual([
      '이 폴더와 그 안의 모든 것이 지워집니다: 세는 중…',
      TRASH_NOTE
    ])
    expect(
      deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, { files: 1234, bytes: 5_000_000, trash: true }, true).lines
    ).toEqual([
      `이 폴더와 그 안의 모든 것이 지워집니다: 파일 ${formatCount(1234)}개, 크기 ${formatBytes(5_000_000)}.`,
      TRASH_NOTE,
      MEGA_NOTE
    ])
  })

  it('says so when a folder could not be counted, instead of counting on forever', () => {
    expect(deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, { trash: false }, false, false).lines).toEqual([
      '이 폴더와 그 안의 모든 것이 지워집니다 (파일이 많아 개수는 세지 못했습니다).',
      NO_TRASH_NOTE
    ])
    expect(deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, { trash: true }, false, true).lines[0]).toBe(
      '이 폴더와 그 안의 모든 것이 지워집니다: 세는 중…'
    )
    // A count that came is shown whatever `counting` says.
    expect(deleteDialog({ name: '옛 폴더', isDir: true, size: 0 }, { files: 2, bytes: 10, trash: true }, false, false).lines[0]).toBe(
      `이 폴더와 그 안의 모든 것이 지워집니다: 파일 ${formatCount(2)}개, 크기 ${formatBytes(10)}.`
    )
  })

  it('words the question for a file that would be gone for good', () => {
    expect(
      deleteDialog({ name: '메모.txt', isDir: false, size: 1016 }, { files: 1, bytes: 1016, trash: false }, false)
    ).toEqual({ title: '‘메모.txt’을(를) 지울까요?', lines: [`크기 ${formatBytes(1016)}.`, NO_TRASH_NOTE] })
  })

  // v12 (D89): 을/를 follows the last sound of the name, in every delete text.
  it('picks 을 or 를 by the name', () => {
    const title = (name: string): string => deleteDialog({ name, isDir: false, size: 1 }, null, false).title
    expect([title('메모'), title('사진'), title('표2'), title('표3')]).toEqual(['‘메모’를 지울까요?', '‘사진’을 지울까요?', '‘표2’를 지울까요?', '‘표3’을 지울까요?'])
    expect([deletedToastText(['메모']), deletedToastText(['사진'])]).toEqual(['‘메모’를 지웠습니다.', '‘사진’을 지웠습니다.'])
    expect([deleteFailedText({ name: '메모' }), deleteFailedText({ name: '사진', error: '사유' })]).toEqual([
      '‘메모’를 지우지 못했습니다.',
      '‘사진’을 지우지 못했습니다: 사유'
    ])
  })

  it('prints where deleted things go under the undo lines', () => {
    expect(deleteNotes(true, false)).toEqual([TRASH_NOTE])
    expect(deleteNotes(true, true)).toEqual([TRASH_NOTE, MEGA_NOTE])
    expect(deleteNotes(false, false)).toEqual([NO_TRASH_NOTE])
  })

  it('counts down the seconds a delete can still be undone', () => {
    expect(undoLine(pd(), 100_000)).toBe('‘옛 폴더’ 삭제 예정 — 10초 뒤에 지워집니다.')
    expect(undoLine(pd(), 106_400)).toBe('‘옛 폴더’ 삭제 예정 — 4초 뒤에 지워집니다.')
    expect(undoLine(pd(), 200_000)).toBe('‘옛 폴더’ 삭제 예정 — 0초 뒤에 지워집니다.')
  })

  it('says a delete is under way once it has been sent, and that an undo came too late', () => {
    expect(undoLine(pd({ sending: true }), 200_000)).toBe('‘옛 폴더’ 지우는 중…')
    expect(undoTooLateText('옛 폴더')).toBe('‘옛 폴더’ — 이미 지우기 시작해서 되돌릴 수 없습니다.')
  })

  it('words the undo toast', () => {
    expect(deletedToastText(['a.jpg'])).toBe('‘a.jpg’을(를) 지웠습니다.')
    expect(deletedToastText(['a', 'b', 'c'])).toBe('3개 항목을 지웠습니다.')
    expect(undoCountdown(9)).toBe('9초 안에 되돌릴 수 있습니다')
    expect(undoneText(3, 3)).toBe('되돌렸습니다.')
    expect(undoneText(3, 1)).toBe('3개 중 1개를 되돌렸습니다. 나머지는 이미 지워졌습니다.')
  })

  it('says nothing could be taken back when none could', () => {
    expect(undoneText(3, 0)).toBe('이미 지워져 되돌리지 못했습니다.')
    expect(undoneText(1, 0)).toBe('이미 지워져 되돌리지 못했습니다.')
    expect(undoneText(2, 1)).toBe('2개 중 1개를 되돌렸습니다. 나머지는 이미 지워졌습니다.')
  })

  it('drops one id from the latest delete when its own line took it back', () => {
    const last = { ids: ['a', 'b', 'c'], names: ['A', 'B', 'C'], result: null }
    expect(withoutId(last, 'b')).toEqual({ ids: ['a', 'c'], names: ['A', 'C'], result: null })
    expect(withoutId(last, 'z')).toBe(last)
    expect(withoutId(null, 'a')).toBeNull()
  })

  it('lists the undoable ids: waiting, not being sent, in the latest delete, no result yet', () => {
    const last = { ids: ['a', 'b', 'c'], names: ['A', 'B', 'C'], result: null }
    const list = [pd({ id: 'a' }), pd({ id: 'b', sending: true }), pd({ id: 'x' }), pd({ id: 'c' })]
    expect(undoableIds(list, last)).toEqual(['a', 'c'])
    expect(undoableIds(list, { ...last, result: '되돌렸습니다.' })).toEqual([])
    expect(undoableIds(list, null)).toEqual([])
  })

  it('finds what a delete call added, against the list from before the call', () => {
    const a = pd({ id: 'a' })
    const b = pd({ id: 'b' })
    const c = pd({ id: 'c' })
    expect(addedPending(['a'], [a, b, c])).toEqual([b, c])
    expect(addedPending([], [a])).toEqual([a])
    expect(addedPending(['a', 'b'], [a, b])).toEqual([])
    // An event that already carried the new ids does not change the answer: only the snapshot from before counts.
    expect(addedPending(new Set(['a']), [a, b])).toEqual([b])
  })

  it('knows a text box from the rest', () => {
    const el = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable })
    for (const t of ['INPUT', 'TEXTAREA', 'SELECT']) expect(isTextTarget(el(t))).toBe(true)
    expect(isTextTarget(el('div', true))).toBe(true)
    expect(isTextTarget({ tagName: 'SPAN', isContentEditable: false, parentElement: el('div', true) })).toBe(true)
    expect(isTextTarget(el('DIV'))).toBe(false)
    expect(isTextTarget(el('BUTTON'))).toBe(false)
    expect(isTextTarget(null)).toBe(false)
  })

  it('says why a delete did not happen', () => {
    expect(
      deleteFailedText({ name: 'a.txt', error: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 지워 주세요.' })
    ).toBe('‘a.txt’을(를) 지우지 못했습니다: 전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 지워 주세요.')
    expect(deleteFailedText({ name: 'a.txt' })).toBe('‘a.txt’을(를) 지우지 못했습니다.')
  })

  it('hides what is about to be deleted, and what lies inside it', () => {
    const entries = [{ path: '애니/옛 폴더' }, { path: '애니/옛 폴더/x.txt' }, { path: '애니/옛 폴더2' }, { path: '애니/a.txt' }]
    expect(withoutPending(entries, [pd()]).map((e) => e.path)).toEqual(['애니/옛 폴더2', '애니/a.txt'])
    expect(withoutPending(entries, [])).toEqual(entries)
  })
  it('treats a pending file as itself only, and many pending paths in one pass', () => {
    const entries = [{ path: 'a/f' }, { path: 'a/f/x' }, { path: 'a/g' }]
    expect(withoutPending(entries, [pd({ path: 'a/f', isDir: false })]).map((e) => e.path)).toEqual(['a/f/x', 'a/g'])
    const many = Array.from({ length: 2000 }, (_, i) => ({ path: `d/p${i}.jpg` }))
    expect(withoutPending(many, many.map((m) => pd({ path: m.path, isDir: false })))).toEqual([])
    expect(withoutPending([{ path: 'a' }], [pd({ path: '', isDir: true })])).toEqual([])
  })
})

describe('refreshing the folder on display', () => {
  it('finds the folders that changed between two states', () => {
    const b = (o: Partial<TransferBatch>) => batch({ direction: 'up', target: '사진', ...o })
    const prev = {
      transfers: {
        ...emptyState(),
        batches: [b({ id: '1', status: 'running' }), b({ id: '2', status: 'running', direction: 'down', target: 'D:\\받기' })]
      },
      xdrive: xstate({ recent: [] })
    }
    const next = {
      transfers: {
        ...emptyState(),
        batches: [b({ id: '1', status: 'done' }), b({ id: '2', status: 'done', direction: 'down', target: 'D:\\받기' })]
      },
      xdrive: xstate({
        recent: [
          { path: '애니/영상01.mkv', size: 1, at: 2, result: 'uploaded' },
          { path: 'top.txt', size: 1, at: 2, result: 'uploaded' },
          { path: '애니/x', size: 1, at: 2, result: 'removed' }
        ]
      })
    }
    expect(changedFolders(prev, next).sort()).toEqual(['', '사진', '애니'].sort())
    expect(changedFolders(next, next)).toEqual([])
  })

  it('does not take what had already finished before the first state arrived for a change', () => {
    const next = {
      transfers: { ...emptyState(), batches: [batch({ id: '1', target: '사진', status: 'failed' })] },
      xdrive: xstate({ recent: [{ path: '애니/영상01.mkv', size: 1, at: 2, result: 'uploaded' }] })
    }
    expect(changedFolders({ transfers: null, xdrive: null }, next)).toEqual([])
  })

  it('reloads the folder on display when it has a reason, but not twice within two seconds', () => {
    const base = { path: '애니', changed: [] as string[], becameActive: false, focusRegained: false, lastLoadedAt: 0, now: 60_000 }
    expect(shouldReload(base)).toBe(false)
    expect(shouldReload({ ...base, becameActive: true })).toBe(true)
    expect(shouldReload({ ...base, changed: ['애니'] })).toBe(true)
    expect(shouldReload({ ...base, changed: ['애니/영상'] })).toBe(true)
    expect(shouldReload({ ...base, changed: ['사진'] })).toBe(false)
    expect(shouldReload({ ...base, path: '', changed: ['사진'] })).toBe(true)
    expect(shouldReload({ ...base, path: '사진/여행', changed: ['사진'] })).toBe(true)
    expect(shouldReload({ ...base, path: '사진첩', changed: ['사진'] })).toBe(false)
    expect(shouldReload({ ...base, focusRegained: true })).toBe(true)
    expect(shouldReload({ ...base, focusRegained: true, lastLoadedAt: 45_000 })).toBe(false)
    expect(shouldReload({ ...base, becameActive: true, lastLoadedAt: 59_000 })).toBe(false)
  })
})

describe('manyDeleteDialog', () => {
  it('names the count and the small print', () => {
    expect(manyDeleteDialog(3, true, true)).toEqual({ title: '3개 항목을 삭제할까요?', lines: [TRASH_NOTE, MEGA_NOTE] })
    expect(manyDeleteDialog(1200, false, false)).toEqual({ title: '1,200개 항목을 삭제할까요?', lines: [NO_TRASH_NOTE] })
  })
})
