// What the 휴지통 screen shows (recycleBinView.ts): pure rules, no window.
import { describe, expect, it } from 'vitest'
import { withEul } from '../src/shared/josa'
import type { BinLine } from '../src/shared/recycleBin'
import {
  BIN_COLUMNS,
  BIN_DEFAULT_SORT,
  BIN_NOTE,
  binButtons,
  binCells,
  binDeleteDialog,
  binDeleteText,
  binEmptyDialog,
  binKeyAction,
  binLoadingText,
  binLocation,
  binRestoreText,
  binRunningText,
  binSorted
} from '../src/renderer/src/screens/recycleBinView'

const line = (over: Partial<BinLine> & { id: string }): BinLine => ({ name: `${over.id}.txt`, isDir: false, folder: '', deletedAt: null, size: 10, nested: 0, ...over })

describe('columns and cells', () => {
  it('the five columns, in this order', () => {
    expect(BIN_COLUMNS.map((c) => c.label)).toEqual(['이름', '원래 위치', '삭제한 날짜', '크기', '종류'])
  })

  it('a line as text: the top of the vault is 보관함, a folder has no size, an unknown date is said', () => {
    const at = new Date(2026, 11, 8, 14, 5).getTime()
    expect(binCells(line({ id: 'a', name: '여름.jpg', folder: '사진/2026', deletedAt: at, size: 70000 }))).toEqual({
      name: '여름.jpg',
      folder: '보관함/사진/2026',
      deletedAt: '2026-12-08 14:05',
      size: '68.4 KB',
      kind: '사진'
    })
    expect(binCells(line({ id: 'b', name: '여행', isDir: true, size: null }))).toEqual({ name: '여행', folder: '보관함', deletedAt: '알 수 없음', size: '', kind: '폴더' })
    expect(binCells(line({ id: 'c', size: null })).size).toBe('')
    expect(binLocation('')).toBe('보관함')
  })
})

describe('sorting', () => {
  const lines = [
    line({ id: 'old', deletedAt: 1000, size: 5, folder: '나' }),
    line({ id: 'none', deletedAt: null, size: null, folder: '가' }),
    line({ id: 'new', deletedAt: 3000, size: 50, folder: '' }),
    line({ id: 'mid', deletedAt: 2000, size: 20, folder: '가', isDir: true, name: 'mid' })
  ]
  const ids = (l: BinLine[]): string[] => l.map((x) => x.id)

  it('by default the newest delete first; what has no date comes last, either way', () => {
    expect(BIN_DEFAULT_SORT).toEqual({ column: 'deletedAt', dir: 'desc' })
    expect(ids(binSorted(lines, BIN_DEFAULT_SORT))).toEqual(['new', 'mid', 'old', 'none'])
    expect(ids(binSorted(lines, { column: 'deletedAt', dir: 'asc' }))).toEqual(['old', 'mid', 'new', 'none'])
  })

  it('by name, place, size and kind; the given list is left as it is', () => {
    expect(ids(binSorted(lines, { column: 'name', dir: 'asc' }))).toEqual(['mid', 'new', 'none', 'old'])
    expect(ids(binSorted(lines, { column: 'folder', dir: 'asc' }))).toEqual(['new', 'mid', 'none', 'old'])
    expect(ids(binSorted(lines, { column: 'size', dir: 'desc' }))).toEqual(['new', 'old', 'mid', 'none'])
    expect(ids(binSorted(lines, { column: 'kind', dir: 'asc' }))[0]).toBe('mid')
    expect(ids(lines)).toEqual(['old', 'none', 'new', 'mid'])
  })
})

describe('buttons', () => {
  it('복원 and 완전히 삭제 need a choice, 휴지통 비우기 needs lines, 새로 고침 needs quiet', () => {
    expect(binButtons({ lines: 0, selected: 0, loading: false, running: false })).toEqual({ restore: false, purge: false, empty: false, refresh: true })
    expect(binButtons({ lines: 3, selected: 0, loading: false, running: false })).toEqual({ restore: false, purge: false, empty: true, refresh: true })
    expect(binButtons({ lines: 3, selected: 2, loading: false, running: false })).toEqual({ restore: true, purge: true, empty: true, refresh: true })
    expect(binButtons({ lines: 3, selected: 2, loading: true, running: false })).toEqual({ restore: false, purge: false, empty: false, refresh: false })
    expect(binButtons({ lines: 3, selected: 2, loading: false, running: true })).toEqual({ restore: false, purge: false, empty: false, refresh: false })
  })

  it('the Delete key is 완전히 삭제 when something is chosen and nothing runs', () => {
    expect(binKeyAction('Delete', { lines: 3, selected: 1, loading: false, running: false })).toBe('purge')
    expect(binKeyAction('Delete', { lines: 3, selected: 0, loading: false, running: false })).toBeNull()
    expect(binKeyAction('Delete', { lines: 3, selected: 1, loading: false, running: true })).toBeNull()
    expect(binKeyAction('F5', { lines: 3, selected: 0, loading: false, running: false })).toBe('refresh')
    expect(binKeyAction('a', { lines: 3, selected: 1, loading: false, running: false })).toBeNull()
  })
})

describe('questions and texts', () => {
  it('the question before a delete for good names one item or counts several, and rests on 취소', () => {
    const one = binDeleteDialog([line({ id: 'a', name: '여름.jpg' })])
    expect(one).toMatchObject({ title: '완전히 삭제', body: `${withEul('여름.jpg')} 완전히 삭제합니다. 복원할 수 없습니다.`, confirm: '완전히 삭제', cancel: '취소', focus: 'cancel' })
    const many = binDeleteDialog([line({ id: 'a' }), line({ id: 'b', isDir: true }), line({ id: 'c' })])
    expect(many.body).toBe('3개를 완전히 삭제합니다. 복원할 수 없습니다.')
    expect(many.notes).toContain('폴더는 안에 든 것도 모두 삭제합니다.')
  })

  it('the question before emptying counts the lines', () => {
    expect(binEmptyDialog(1234)).toMatchObject({ title: '휴지통 비우기', body: '휴지통의 1,234개를 모두 완전히 삭제합니다. 복원할 수 없습니다.', confirm: '휴지통 비우기', cancel: '취소', focus: 'cancel' })
  })

  it('while it reads and while it runs', () => {
    expect(binLoadingText(0)).toBe('휴지통을 읽는 중…')
    expect(binLoadingText(1500)).toBe('휴지통을 읽는 중… 1,500개')
    expect(binRunningText({ kind: 'restore', done: 2, total: 5 })).toBe('복원하는 중… 2 / 5')
    expect(binRunningText({ kind: 'delete', done: 0, total: 1 })).toBe('완전히 삭제하는 중… 0 / 1')
    expect(binRunningText({ kind: 'empty', done: 10, total: 30 })).toBe('휴지통을 비우는 중… 10 / 30')
    expect(BIN_NOTE).toContain('30일')
  })

  it('what a restore came to', () => {
    const r = (over: object) => ({ id: 'a', name: '여름.jpg', path: '사진/여름.jpg', isDir: false, renamed: false, came: 0, left: 0, ...over })
    expect(binRestoreText({ requested: 1, restored: [r({})], failed: 0, stopped: 0 })).toEqual({ tone: 'ok', text: `${withEul('여름.jpg')} 복원했습니다.` })
    expect(binRestoreText({ requested: 1, restored: [r({ name: '여름 (복원).jpg', renamed: true })], failed: 0, stopped: 0 }).text).toBe('같은 이름이 있어 ‘여름 (복원).jpg’ 이름으로 복원했습니다.')
    expect(binRestoreText({ requested: 1, restored: [r({ isDir: true, name: '여행', left: 2 })], failed: 0, stopped: 0 }).text).toBe(`${withEul('여행')} 복원했습니다. 먼저 따로 지운 2개는 휴지통에 남아 있습니다.`)
    expect(binRestoreText({ requested: 3, restored: [r({}), r({})], failed: 1, stopped: 0, reason: '원래 폴더가 휴지통에 있습니다. 그 폴더를 먼저 복원해 주세요.' })).toEqual({
      tone: 'warn',
      text: '2개를 복원했습니다. 1개는 복원하지 못했습니다: 원래 폴더가 휴지통에 있습니다. 그 폴더를 먼저 복원해 주세요.'
    })
    expect(binRestoreText({ requested: 1, restored: [], failed: 1, stopped: 0, reason: '이유' })).toEqual({ tone: 'error', text: '복원하지 못했습니다: 이유' })
  })

  it('what a delete came to', () => {
    expect(binDeleteText({ requested: 2, doneIds: ['a', 'b'], goneIds: [], failed: 0, stopped: 0 })).toEqual({ tone: 'ok', text: '2개를 완전히 삭제했습니다.' })
    expect(binDeleteText({ requested: 3, doneIds: ['a'], goneIds: ['b'], failed: 1, stopped: 0, reason: '이유' })).toEqual({ tone: 'warn', text: '2개를 완전히 삭제했습니다. 1개는 삭제하지 못했습니다: 이유' })
    expect(binDeleteText({ requested: 5, doneIds: ['a'], goneIds: [], failed: 0, stopped: 4 })).toEqual({ tone: 'warn', text: '1개를 완전히 삭제했습니다. 멈춰서 4개는 그대로 있습니다.' })
    expect(binDeleteText({ requested: 1, doneIds: [], goneIds: [], failed: 1, stopped: 0, reason: '이유' })).toEqual({ tone: 'error', text: '삭제하지 못했습니다: 이유' })
  })
})
