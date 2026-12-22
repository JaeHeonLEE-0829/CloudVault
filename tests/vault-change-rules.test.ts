// The refusal rules and texts for rename / move / many-delete (pure).
import { describe, expect, it } from 'vitest'
import { DELETE_REFUSAL, overlaps, overlapsAny, pendingIndex, refusal, type DeleteContext } from '../src/main/vault/remove'
import { ALREADY_PENDING } from '../src/main/vault/pendingDeletes'
import { FOLDER_NAME_BAD, FOLDER_NAME_EMPTY, FOLDER_NAME_LONG, NAME_BAD, NAME_EMPTY, NAME_LONG, checkName } from '../src/main/vault/mkdir'
import {
  MOVE_TEXT,
  changeRefusal,
  keepBothName,
  manyDeleteProblems,
  moveClashes,
  moveProblems,
  numberedName,
  moveTargetRefusal,
  notDeletedText,
  notMovedText,
  placeRefusal,
  sameNameText,
  sameNameTaken,
  vaultItemsOf,
  type ChangeContext
} from '../src/main/vault/changeRules'
import type { TransferBatch } from '../src/shared/types'

const batch = (o: Partial<TransferBatch>): TransferBatch => ({ id: 'b', direction: 'up', sources: [], target: '', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...o })
/** The drive's part of the context: connected as X:, nothing queued, nothing being copied in, nothing left over. */
const xd = (o: Partial<DeleteContext['xdrive']> = {}): DeleteContext['xdrive'] => ({ mounted: true, letter: 'X:', queued: [], copying: [], leftover: 0, ...o })
const free: ChangeContext = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: xd(), pendingDeletes: [] }

describe('changeRefusal', () => {
  it('words each of delete\'s reasons for renaming and for moving', () => {
    const upload = batch({ direction: 'up', sources: ['C:\\pc\\a'], target: '', status: 'running' })
    const cases: [string, ChangeContext, string, string][] = [
      ['', free, '보관함 맨 위 전체는 바꿀 수 없습니다.', '보관함 맨 위 전체는 옮길 수 없습니다.'],
      ['../x', free, DELETE_REFUSAL.badPath, DELETE_REFUSAL.badPath],
      ['a', { ...free, migrationBusy: true }, '이전이나 검증이 도는 동안에는 바꿀 수 없습니다.', '이전이나 검증이 도는 동안에는 옮길 수 없습니다.'],
      ['a', { ...free, batches: [upload] }, '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 바꿔 주세요.', '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 옮겨 주세요.'],
      ['a', { ...free, restoring: 'a/b' }, '휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 바꿔 주세요.', '휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.'],
      // With the letter X: these are the sentences of v11, character for character.
      ['a', { ...free, xdrive: xd({ queued: ['a/x'] }) }, 'X: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 바꿔 주세요.', 'X: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 옮겨 주세요.'],
      ['a', { ...free, xdrive: xd({ mounted: false, leftover: 2 }) }, 'X: 드라이브에 아직 올라가지 않은 파일이 있습니다. X: 를 연결해 다 올린 뒤에 바꿔 주세요.', 'X: 드라이브에 아직 올라가지 않은 파일이 있습니다. X: 를 연결해 다 올린 뒤에 옮겨 주세요.'],
      // The configured letter goes into both.
      ['a', { ...free, xdrive: xd({ letter: 'Y:', queued: ['a/x'] }) }, 'Y: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 바꿔 주세요.', 'Y: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 옮겨 주세요.'],
      ['a', { ...free, xdrive: xd({ letter: 'Y:', mounted: false, leftover: 2 }) }, 'Y: 드라이브에 아직 올라가지 않은 파일이 있습니다. Y: 를 연결해 다 올린 뒤에 바꿔 주세요.', 'Y: 드라이브에 아직 올라가지 않은 파일이 있습니다. Y: 를 연결해 다 올린 뒤에 옮겨 주세요.']
    ]
    for (const [path, ctx, rename, move] of cases) {
      expect(changeRefusal(path, ctx, 'rename')).toBe(rename)
      expect(changeRefusal(path, ctx, 'move')).toBe(move)
    }
    expect(changeRefusal('a', free, 'rename')).toBeNull()
    // Delete itself is unchanged.
    expect(refusal('a', { ...free, migrationBusy: true })).toBe(DELETE_REFUSAL.busy)
  })

  it('refuses a rename, a move and a many-delete with the same sentence while the transfer list could not be read', () => {
    const unknown: ChangeContext = { ...free, transfersUnknown: true }
    const text = '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.'
    expect(changeRefusal('a', unknown, 'rename')).toBe(text)
    expect(changeRefusal('a', unknown, 'move')).toBe(text)
    expect(manyDeleteProblems([{ path: 'x/a' }, { path: 'x/b' }], unknown)).toEqual([
      { name: 'a', reason: text },
      { name: 'b', reason: text }
    ])
    expect(moveProblems({ items: [{ path: 'x/a', isDir: false }], target: 'y', targetEntries: [], ctx: unknown })).toEqual([{ name: 'a', reason: text }])
    // The busy rule still comes first, worded for the verb.
    expect(changeRefusal('a', { ...unknown, verifyRunning: true }, 'move')).toBe('이전이나 검증이 도는 동안에는 옮길 수 없습니다.')
  })

  it('refuses a rename and a move of what Explorer is still copying into the drive, with one sentence (spec 3.1 D49)', () => {
    const text = '탐색기가 X: 드라이브로 아직 복사하고 있는 파일이 있습니다. 복사가 끝난 뒤에 해 주세요.'
    const ctx: ChangeContext = { ...free, xdrive: xd({ copying: ['애니/새 폴더/영상01.mkv'] }) }
    // The file itself and every folder above it.
    for (const p of ['애니/새 폴더/영상01.mkv', '애니/새 폴더', '애니']) {
      expect(changeRefusal(p, ctx, 'rename')).toBe(text)
      expect(changeRefusal(p, ctx, 'move')).toBe(text)
    }
    expect(changeRefusal('애니/다른 폴더', ctx, 'rename')).toBeNull()
    expect(changeRefusal('문서', ctx, 'move')).toBeNull()
    // The configured letter.
    expect(changeRefusal('애니', { ...free, xdrive: xd({ letter: 'Y:', copying: ['애니/a'] }) }, 'move')).toBe(
      '탐색기가 Y: 드라이브로 아직 복사하고 있는 파일이 있습니다. 복사가 끝난 뒤에 해 주세요.'
    )
    // In delete's order: a queued upload on the same path is named first; nothing is copied into a drive that is away.
    expect(changeRefusal('애니', { ...free, xdrive: xd({ queued: ['애니/b'], copying: ['애니/a'] }) }, 'move')).toBe(
      'X: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 옮겨 주세요.'
    )
    expect(changeRefusal('애니', { ...free, xdrive: xd({ mounted: false, copying: ['애니/a'] }) }, 'move')).toBeNull()
    // Each item of a move and of a many-delete is checked the same way.
    expect(moveProblems({ items: [{ path: '애니/새 폴더', isDir: true }, { path: '애니/x', isDir: false }], target: 'y', targetEntries: [], ctx })).toEqual([
      { name: '새 폴더', reason: text }
    ])
    expect(manyDeleteProblems([{ path: '애니/새 폴더' }, { path: '애니/x' }], ctx)).toEqual([{ name: '새 폴더', reason: text }])
  })

  it("names delete's reason, not the pending delete, when both hold for one item (B14)", () => {
    const upload = batch({ direction: 'up', sources: ['C:\\pc\\a'], target: '', status: 'running' })
    const ctx: ChangeContext = { ...free, batches: [upload], pendingDeletes: [{ path: 'a' }] }
    expect(changeRefusal('a', ctx, 'rename')).toBe('전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 바꿔 주세요.')
    expect(changeRefusal('a', ctx, 'move')).toBe('전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 옮겨 주세요.')
    expect(manyDeleteProblems([{ path: 'a' }], ctx)).toEqual([{ name: 'a', reason: DELETE_REFUSAL.transfer }])
    // Without the transfer the pending delete is what is named.
    expect(changeRefusal('a', { ...ctx, batches: [] }, 'move')).toBe('삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    expect(manyDeleteProblems([{ path: 'a' }], { ...ctx, batches: [] })).toEqual([{ name: 'a', reason: ALREADY_PENDING }])
  })

  it('refuses a pending delete on the item, inside it or above it', () => {
    const ctx = { ...free, pendingDeletes: [{ path: '애니/영상' }] }
    for (const p of ['애니/영상', '애니/영상/01.mkv', '애니']) {
      expect(changeRefusal(p, ctx, 'rename')).toBe('삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 바꿔 주세요.')
      expect(changeRefusal(p, ctx, 'move')).toBe('삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    }
    expect(changeRefusal('애니/사진', ctx, 'move')).toBeNull()
  })
})

describe('placeRefusal', () => {
  it('refuses a folder that is or lies inside a pending delete or a restore, not one above it, never \'\'', () => {
    const ctx = { pendingDeletes: [{ path: 'a/b' }], restoring: 'c/d' }
    expect(placeRefusal('a/b', ctx, 'move')).toBe('옮길 곳이 삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    expect(placeRefusal('A/B/x', ctx, 'move')).toBe('옮길 곳이 삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    expect(placeRefusal('a/b/x', ctx, 'mkdir')).toBe('삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 만들어 주세요.')
    expect(placeRefusal('c/d', ctx, 'move')).toBe('옮길 곳이 휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    expect(placeRefusal('c/d/e', ctx, 'mkdir')).toBe('휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 만들어 주세요.')
    expect(placeRefusal('a', ctx, 'move')).toBeNull()
    expect(placeRefusal('c', ctx, 'mkdir')).toBeNull()
    expect(placeRefusal('a/bc', ctx, 'move')).toBeNull()
    expect(placeRefusal('', ctx, 'move')).toBeNull()
    expect(placeRefusal('', { pendingDeletes: [], restoring: null }, 'mkdir')).toBeNull()
  })
})

describe('checkName', () => {
  it('uses the folder texts for a folder and the 이름 texts for a file, and trims', () => {
    expect(checkName('  a.txt ', false)).toBe('a.txt')
    expect(checkName(' 새 ', true)).toBe('새')
    expect(() => checkName(' ', true)).toThrow(FOLDER_NAME_EMPTY)
    expect(() => checkName(' ', false)).toThrow(NAME_EMPTY)
    expect(() => checkName(5, false)).toThrow(NAME_EMPTY)
    expect(() => checkName('a/b', true)).toThrow(FOLDER_NAME_BAD)
    expect(() => checkName('a\\b', false)).toThrow(NAME_BAD)
    expect(() => checkName('..', false)).toThrow(NAME_BAD)
    expect(() => checkName('a'.repeat(201), true)).toThrow(FOLDER_NAME_LONG)
    expect(() => checkName('a'.repeat(201), false)).toThrow(NAME_LONG)
    expect(checkName('a'.repeat(200), false)).toHaveLength(200)
  })
})

describe('sameNameTaken', () => {
  it('pairs another case and NFD spelling, skips the item itself but not another entry differing from it only in case', () => {
    expect(sameNameTaken([{ name: 'x' }, { name: 'ABC.txt' }], 'abc.txt')).toBe('ABC.txt')
    expect(sameNameTaken([{ name: '한글'.normalize('NFD') }], '한글')).toBe('한글'.normalize('NFD'))
    expect(sameNameTaken([{ name: 'abc.txt' }], 'abc.txt', 'abc.txt')).toBeNull()
    expect(sameNameTaken([{ name: 'abc.txt' }], 'Abc.txt', 'abc.txt')).toBeNull()
    expect(sameNameTaken([{ name: 'abc.txt' }, { name: 'ABC.txt' }], 'Abc.txt', 'abc.txt')).toBe('ABC.txt')
    expect(sameNameTaken([{ name: 'a' }], 'b')).toBeNull()
    expect(sameNameText('a.txt')).toBe('같은 이름이 이미 있습니다: a.txt')
  })
})

describe('vaultItemsOf', () => {
  it('refuses a non-array, an empty list, the root, a bad path, items of two folders; drops duplicates', () => {
    const bad = DELETE_REFUSAL.badPath
    expect(() => vaultItemsOf('a')).toThrow(bad)
    expect(() => vaultItemsOf([])).toThrow(bad)
    expect(() => vaultItemsOf([{ path: '', isDir: true }])).toThrow(bad)
    expect(() => vaultItemsOf([{ path: '../x', isDir: false }])).toThrow(bad)
    expect(() => vaultItemsOf([{ path: 3 }])).toThrow(bad)
    expect(() => vaultItemsOf([null])).toThrow(bad)
    expect(() => vaultItemsOf([{ path: 'a/x' }, { path: 'b/y' }])).toThrow(bad)
    expect(() => vaultItemsOf([{ path: 'a' }, { path: 'b/y' }])).toThrow(bad)
    expect(vaultItemsOf([{ path: 'a/x', isDir: true }, { path: 'a/y' }, { path: 'a/x', isDir: true }, { path: 'a/z', isDir: 'yes' }])).toEqual([
      { path: 'a/x', isDir: true },
      { path: 'a/y', isDir: false },
      { path: 'a/z', isDir: false }
    ])
  })
})

describe('moveTargetRefusal', () => {
  it('samePlace for the items\' own folder (exact case), badPath, the place refusals', () => {
    expect(moveTargetRefusal(['a/x', 'a/y'], 'a', free)).toBe(MOVE_TEXT.samePlace)
    expect(moveTargetRefusal(['x'], '', free)).toBe(MOVE_TEXT.samePlace)
    expect(moveTargetRefusal(['a/x'], 'A', free)).toBeNull()
    expect(moveTargetRefusal(['a/x'], '../b', free)).toBe(DELETE_REFUSAL.badPath)
    expect(moveTargetRefusal(['a/x', 'b/y'], 'c', free)).toBe(DELETE_REFUSAL.badPath)
    expect(moveTargetRefusal([], 'c', free)).toBe(DELETE_REFUSAL.badPath)
    expect(moveTargetRefusal(['a/x'], 'c/d', { ...free, pendingDeletes: [{ path: 'c' }] })).toBe(
      '옮길 곳이 삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.'
    )
    expect(moveTargetRefusal(['a/x'], 'c/d', { ...free, restoring: 'c/d' })).toBe('옮길 곳이 휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.')
    expect(moveTargetRefusal(['a/x'], 'c', { ...free, pendingDeletes: [{ path: 'c/d' }] })).toBeNull()
  })
})

describe('moveProblems', () => {
  const run = (items: { path: string; isDir: boolean | null }[], target: string, targetEntries: { name: string }[] = [], ctx: ChangeContext = free) =>
    moveProblems({ items, target, targetEntries, ctx })

  it('a folder into itself or below it is refused, a file named like the target is not', () => {
    expect(run([{ path: 'a/b', isDir: true }], 'a/b')).toEqual([{ name: 'b', reason: MOVE_TEXT.selfInside }])
    expect(run([{ path: 'a/b', isDir: true }], 'a/b/c/d')).toEqual([{ name: 'b', reason: MOVE_TEXT.selfInside }])
    expect(run([{ path: 'a/b', isDir: false }], 'a/b')).toEqual([])
    expect(run([{ path: 'a/b', isDir: true }], 'a/bc')).toEqual([])
    // Exact pieces: another case is another folder here (the same-name rule catches real clashes).
    expect(run([{ path: 'a/b', isDir: true }], 'a/B')).toEqual([])
  })

  it('a same name at the target in another case, and two items whose names pair, are refused by the name already there', () => {
    expect(run([{ path: 'x/Abc.txt', isDir: false }], 'y', [{ name: 'ABC.txt' }])).toEqual([{ name: 'Abc.txt', reason: MOVE_TEXT.sameName('ABC.txt') }])
    expect(run([{ path: 'x/a.txt', isDir: false }], 'y', [{ name: 'b' }])).toEqual([])
    const two = run(
      [
        { path: 'x/abc', isDir: false },
        { path: 'x/ABC', isDir: true },
        { path: 'x/zzz', isDir: false }
      ],
      'y'
    )
    expect(two).toEqual([{ name: 'ABC', reason: MOVE_TEXT.sameName('abc') }])
    expect(MOVE_TEXT.sameName('q')).toBe('옮길 곳에 같은 이름이 있습니다: q')
  })

  it('a transfer, a restore or an X: upload overlapping one item refuses only that item; an item not found is itemGone', () => {
    const upload = batch({ direction: 'up', sources: ['C:\\pc\\a'], target: 'x', status: 'running' })
    expect(run([{ path: 'x/a', isDir: false }, { path: 'x/b', isDir: false }], 'y', [], { ...free, batches: [upload] })).toEqual([
      { name: 'a', reason: changeRefusal('x/a', { ...free, batches: [upload] }, 'move') }
    ])
    expect(run([{ path: 'x/a', isDir: true }, { path: 'x/b', isDir: false }], 'y', [], { ...free, restoring: 'x/a/q' })).toEqual([
      { name: 'a', reason: '휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.' }
    ])
    expect(run([{ path: 'x/a', isDir: false }, { path: 'x/b', isDir: false }], 'y', [], { ...free, xdrive: xd({ queued: ['x/b'] }) })).toEqual([
      { name: 'b', reason: 'X: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 옮겨 주세요.' }
    ])
    expect(run([{ path: 'x/gone', isDir: null }], 'y')).toEqual([{ name: 'gone', reason: MOVE_TEXT.itemGone }])
  })

  it("into the top of the vault ('') a folder is never 'into itself'; the top's names still clash (B15)", () => {
    expect(run([{ path: 'x/a', isDir: true }], '')).toEqual([])
    expect(run([{ path: 'x/y/a', isDir: true }, { path: 'x/y/b', isDir: false }], '')).toEqual([])
    expect(run([{ path: 'x/a', isDir: true }], '', [{ name: 'A' }])).toEqual([{ name: 'a', reason: MOVE_TEXT.sameName('A') }])
  })

  it('an item that is not found and lies under a pending delete is refused for the pending delete (B16)', () => {
    const ctx: ChangeContext = { ...free, pendingDeletes: [{ path: 'x/gone' }] }
    expect(run([{ path: 'x/gone', isDir: null }, { path: 'x/other', isDir: null }], 'y', [], ctx)).toEqual([
      { name: 'gone', reason: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.' },
      { name: 'other', reason: MOVE_TEXT.itemGone }
    ])
  })

  it("sameName 'allow' (v13.1): a name the target or an earlier item has is no reason; every other reason still is", () => {
    const items = [
      { path: 'x/a.txt', isDir: false },
      { path: 'x/A.TXT', isDir: false },
      { path: 'x/Top', isDir: true },
      { path: 'x/gone', isDir: null }
    ]
    expect(moveProblems({ items, target: 'x/Top/in', targetEntries: [{ name: 'a.txt' }], ctx: free, sameName: 'allow' })).toEqual([
      { name: 'Top', reason: MOVE_TEXT.selfInside },
      { name: 'gone', reason: MOVE_TEXT.itemGone }
    ])
  })
})

describe('moveClashes (v13.1)', () => {
  it('names each item that meets a target name or an earlier item (pairing rule), with both kinds; not-found items are left out', () => {
    const items = [
      { path: 's/a.txt', isDir: false },
      { path: 's/Photos', isDir: true },
      { path: 's/new', isDir: true },
      { path: 's/NEW', isDir: false },
      { path: 's/gone', isDir: null },
      { path: 's/Café', isDir: false }
    ]
    const target = [
      { name: 'A.txt', isDir: false },
      { name: 'photos', isDir: true },
      { name: 'gone', isDir: true },
      { name: 'Café', isDir: true }
    ]
    expect(moveClashes(items, target)).toEqual([
      { name: 'a.txt', isDir: false, takenIsDir: false },
      { name: 'Photos', isDir: true, takenIsDir: true },
      { name: 'NEW', isDir: false, takenIsDir: true },
      { name: 'Café', isDir: false, takenIsDir: true }
    ])
    expect(moveClashes([{ path: 'free.txt', isDir: false }], target)).toEqual([])
  })
})

describe('numberedName / keepBothName (v13.1)', () => {
  it("Explorer's naming: a file before its extension, a folder (dots and all) at the end, a leading dot starts no extension", () => {
    expect(numberedName('a.txt', false, 1)).toBe('a (1).txt')
    expect(numberedName('archive.tar.gz', false, 2)).toBe('archive.tar (2).gz')
    expect(numberedName('.env', false, 1)).toBe('.env (1)')
    expect(numberedName('noext', false, 3)).toBe('noext (3)')
    expect(numberedName('v1.2', true, 1)).toBe('v1.2 (1)')
    expect(numberedName('사진', true, 1)).toBe('사진 (1)')
  })

  it('the first free number, compared by the pairing rule', () => {
    const taken = (names: string[]) => (n: string) => names.some((t) => t.normalize('NFC').toLowerCase() === n.normalize('NFC').toLowerCase())
    expect(keepBothName('a.txt', false, taken(['a.txt']))).toBe('a (1).txt')
    expect(keepBothName('a.txt', false, taken(['a.txt', 'A (1).TXT', 'a (2).txt']))).toBe('a (3).txt')
    expect(keepBothName('Dir', true, taken(['dir', 'dir (2)']))).toBe('Dir (1)')
  })
})

describe('texts', () => {
  const p = (n: string, reason = 'r') => ({ name: n, reason })
  it('notMovedText: one item → its reason alone; many → the first and the count', () => {
    expect(notMovedText([p('a.txt', '사유')], 1)).toBe('사유')
    expect(notMovedText([p('a.txt', '사유')], 3)).toBe('옮기지 않았습니다. 옮길 수 없는 항목: a.txt — 사유')
    expect(notMovedText([p('a.txt', '사유'), p('b'), p('c')], 3)).toBe('옮기지 않았습니다. 옮길 수 없는 항목: a.txt — 사유 외 2개')
    expect(MOVE_TEXT.selfInside).toBe('자기 자신이나 그 안으로는 옮길 수 없습니다.')
    expect(MOVE_TEXT.samePlace).toBe('이미 그 폴더에 있습니다.')
    expect(MOVE_TEXT.noServerMove).toBe('이 보관함에서는 옮기기를 쓸 수 없습니다 (다시 올리게 되므로 하지 않습니다).')
    expect(MOVE_TEXT.targetGone).toBe('옮길 폴더를 찾지 못했습니다. 다시 골라 주세요.')
    expect(MOVE_TEXT.itemGone).toBe('보관함에서 찾지 못했습니다. 목록을 새로 고쳐 주세요.')
  })
  it('notDeletedText has the same frame', () => {
    expect(notDeletedText([p('a.txt', '사유')])).toBe('삭제하지 않았습니다. 지울 수 없는 항목: a.txt — 사유')
    expect(notDeletedText([p('a.txt', '사유'), p('b'), p('c')])).toBe('삭제하지 않았습니다. 지울 수 없는 항목: a.txt — 사유 외 2개')
  })
})

describe('manyDeleteProblems', () => {
  it('delete\'s refusal per item, then 이미 삭제 예정인 항목입니다. under a pending delete', () => {
    const ctx = { ...free, pendingDeletes: [{ path: 'a/p' }], restoring: 'a/r' }
    expect(manyDeleteProblems([{ path: 'a/ok' }, { path: 'a/p/x' }, { path: 'a/r' }, { path: '' }], ctx)).toEqual([
      { name: 'x', reason: ALREADY_PENDING },
      { name: 'r', reason: DELETE_REFUSAL.restoring },
      { name: '', reason: DELETE_REFUSAL.root }
    ])
    expect(ALREADY_PENDING).toBe('이미 삭제 예정인 항목입니다.')
    expect(manyDeleteProblems([{ path: 'a/ok' }], free)).toEqual([])
  })
})

describe('pendingIndex / overlapsAny', () => {
  // Small deterministic generator (no Math.random: a failing case must repeat).
  let seed = 12345
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % n
  }
  const names = ['a', 'A', 'b', '한글', '한글'.normalize('NFD'), 'é', 'é', 'É', 'x y', '']
  const randomPath = (): string => Array.from({ length: rnd(5) }, () => names[rnd(names.length)]).join('/')

  it('always answers like paths.some(overlaps) on random sets (case, NFD, ancestors, descendants, siblings, root, empty segments)', () => {
    for (let round = 0; round < 300; round++) {
      const paths = Array.from({ length: rnd(8) }, randomPath)
      const index = pendingIndex(paths)
      for (let k = 0; k < 40; k++) {
        const p = randomPath()
        expect(overlapsAny(index, p), `${JSON.stringify(paths)} vs ${JSON.stringify(p)}`).toBe(paths.some((q) => overlaps(q, p)))
      }
    }
  })

  it('keeps v9 M-2: a sibling that differs only in case is another path only where overlaps says so', () => {
    const index = pendingIndex(['a/b'])
    expect(overlapsAny(index, 'a/b')).toBe(true)
    expect(overlapsAny(index, 'a/b/c')).toBe(true)
    expect(overlapsAny(index, 'a')).toBe(true)
    expect(overlapsAny(index, 'a/bc')).toBe(false)
    expect(overlapsAny(index, 'a/c')).toBe(false)
    expect(overlapsAny(index, 'A/B')).toBe(overlaps('a/b', 'A/B'))
    expect(overlapsAny(pendingIndex([]), '')).toBe(false)
    expect(overlapsAny(pendingIndex(['']), 'x/y')).toBe(true)
    expect(overlapsAny(index, '')).toBe(true)
  })

  it('checks 2,000 against 2,000 quickly', () => {
    const pend = Array.from({ length: 2000 }, (_, i) => `애니/폴더 ${i}/하위/파일.txt`)
    const asked = Array.from({ length: 2000 }, (_, i) => `애니/폴더 ${i + 1000}/하위`)
    const t0 = Date.now()
    const index = pendingIndex(pend)
    let hits = 0
    for (const p of asked) if (overlapsAny(index, p)) hits++
    expect(Date.now() - t0).toBeLessThan(200)
    expect(hits).toBe(1000)
  })

  it('many items against long X: and transfer lists compare no pairs: each list is read once', () => {
    const paths = Array.from({ length: 3000 }, (_, i) => `올리는 중/파일 ${i}.jpg`)
    let reads = 0
    const counted = (): string[] =>
      Object.assign([...paths], {
        [Symbol.iterator](this: string[]) {
          reads++
          return Array.prototype.values.call(this) as ArrayIterator<string>
        }
      })
    const ctx: ChangeContext = { ...free, batches: [batch({ sources: ['C:\\pc\\b.txt'], target: '전송' })], xdrive: xd({ queued: counted(), copying: counted() }) }
    const items = Array.from({ length: 3000 }, (_, i) => ({ path: `앨범/${i}.jpg` }))
    expect(manyDeleteProblems([...items, { path: '전송/B.txt' }, { path: paths[7] }], ctx)).toEqual([
      { name: 'B.txt', reason: DELETE_REFUSAL.transfer },
      { name: '파일 7.jpg', reason: DELETE_REFUSAL.xdrive('X:') }
    ])
    expect(reads).toBe(2)
  })

  it('manyDeleteProblems and changeRefusal give the same answers through the index', () => {
    const ctx: ChangeContext = { ...free, pendingDeletes: [{ path: 'a/b' }, { path: 'Z' }] }
    const items = ['a', 'a/b/c', 'a/c', 'z/q', 'q'].map((path) => ({ path }))
    expect(manyDeleteProblems(items, ctx).map((p) => p.name)).toEqual(['a', 'c', 'q'])
    expect(changeRefusal('a/b/c', ctx, 'move')).not.toBeNull()
    expect(changeRefusal('a/c', ctx, 'move')).toBeNull()
  })
})
