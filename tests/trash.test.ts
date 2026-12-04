// Reading the Drive trash by folder id, and the pure helpers around a restore (fake rc: it records the calls and
// answers by path, as vault-remove.test.ts does).
import { describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import {
  RESTORE_REFUSAL,
  TRASH_ERROR,
  TRASH_UNAVAILABLE,
  liveItem,
  listTrash,
  openTrash,
  restoreName,
  restoreRefusal,
  trashEntries,
  trashSource,
  trashStatus,
  vaultRootId
} from '../src/main/vault/trash'
import type { TransferBatch } from '../src/shared/types'

type Call = [string, Record<string, unknown> | undefined]
type Answer = unknown | ((params: Record<string, unknown> | undefined) => unknown)

/** A fake rc: `answers` by path; an Error (or a function that throws) fails the call. */
function fakeRc(answers: Record<string, Answer>): { rc: RcCaller; calls: Call[] } {
  const calls: Call[] = []
  const rc = (async (path: string, params?: Record<string, unknown>) => {
    calls.push([path, params])
    if (!(path in answers)) throw new Error('unexpected ' + path)
    const a = answers[path]
    const v = typeof a === 'function' ? (a as (p: Record<string, unknown> | undefined) => unknown)(params) : a
    if (v instanceof Error) throw v
    return v
  }) as RcCaller
  return { rc, calls }
}
const rcWith = (answers: Record<string, unknown>): RcCaller => fakeRc(Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, () => v]))).rc

const uploadBatch = (o: Partial<TransferBatch>): TransferBatch => ({ id: 'b', direction: 'up', sources: [], target: '', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...o })

const dump = (o: Record<string, Record<string, string>> = {}) => ({ gcrypt: { type: 'crypt', remote: 'gdrive:vault' }, gdrive: { type: 'drive' }, mega: { type: 'mega' }, ...o })
const src = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }

it('finds what the vault wraps', async () => {
  expect(await trashSource(rcWith({ 'config/dump': dump() }), 'gcrypt')).toEqual({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' })
  expect((await trashSource(rcWith({ 'config/dump': dump({ gcrypt: { type: 'crypt', remote: 'gdrive:/a/b/' } }) }), 'gcrypt')).vaultFolder).toBe('a/b')
})

it('says why the trash view can not be used', async () => {
  const why = async (d: unknown) => await trashStatus(rcWith({ 'config/dump': d }), 'gcrypt')
  expect(await why(dump())).toEqual({ available: true })
  expect(await why(new Error('down'))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.config })
  for (const g of [undefined, { type: 'alias', remote: 'gdrive:vault' }, { type: 'crypt' }, { type: 'crypt', remote: 'gdrive:' }, { type: 'crypt', remote: 'C:vault' }, { type: 'crypt', remote: 'gdrive:a/../b' }, { type: 'crypt', remote: 'nosuch:vault' }]) {
    expect(await why({ ...dump(), gcrypt: g })).toEqual({ available: false, reason: TRASH_UNAVAILABLE.shape })
  }
  expect(await why(dump({ gdrive: { type: 'alias' } }))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.notDrive })
  for (const v of ['false', 'FALSE', '0', 'f']) expect(await why(dump({ gdrive: { type: 'drive', use_trash: v } }))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.noTrash })
  expect(await why(dump({ gdrive: { type: 'drive', use_trash: 'true' } }))).toEqual({ available: true })
})

it('builds the lines: live folders, trashed folders, then files, never merging equal names', () => {
  const listed = [
    { ID: 'f1', Name: 'dup.txt', IsDir: false, Size: 3, ModTime: '2026-12-02T07:13:59Z' },
    { ID: 'f2', Name: 'dup.txt', IsDir: false, Size: 20, ModTime: '2026-12-02T07:14:07Z' },
    { ID: 'd1', Name: '폴더', IsDir: true, Size: 0, ModTime: '2026-12-02T07:16:42Z' },
    { ID: 'd2', Name: '폴더', IsDir: true, Size: 0, ModTime: '2026-12-02T07:09:13Z' },
    { ID: 'd3', Name: '가', IsDir: true, Size: 0, ModTime: '' },
    { Name: 'no id', IsDir: false },
    { ID: 'x' }
  ]
  expect(trashEntries(listed, new Set(['d1'])).map((e) => [e.id, e.name, e.isDir, e.live])).toEqual([
    ['d1', '폴더', true, true],
    ['d3', '가', true, false],
    ['d2', '폴더', true, false],
    ['f2', 'dup.txt', false, false],
    ['f1', 'dup.txt', false, false]
  ])
})

describe('listTrash', () => {
  const ID = '1AbC_def-123'
  const trashedFs = `gcrypt,remote="gdrive,trashed_only,root_folder_id=${ID}:":`
  const liveFs = `gcrypt,remote="gdrive,root_folder_id=${ID}:":`
  const answers = (liveFails = false): Record<string, Answer> => ({
    'operations/list': (p) => {
      if (p?.fs === trashedFs) return { list: [{ ID: 'dirDIR01', Name: 'sub', IsDir: true, Size: -1, ModTime: '2026-12-02T00:00:00Z' }, { ID: 'file0001', Name: 'a.txt', IsDir: false, Size: 5, ModTime: '2026-12-01T00:00:00Z' }] }
      if (p?.fs === liveFs) {
        if (liveFails) return new Error('live listing failed')
        return { list: [{ ID: 'dirDIR01', Name: 'sub', IsDir: true }] }
      }
      return new Error('unexpected fs ' + String(p?.fs))
    }
  })

  it('reads the trash of one folder and the folders that are live in it, by id', async () => {
    const { rc, calls } = fakeRc(answers())
    const entries = await listTrash(rc, src, ID)
    expect(calls).toHaveLength(2)
    expect(calls).toEqual(
      expect.arrayContaining([
        ['operations/list', { fs: trashedFs, remote: '', opt: { noMimeType: true } }],
        ['operations/list', { fs: liveFs, remote: '', opt: { dirsOnly: true, noMimeType: true, noModTime: true } }]
      ])
    )
    // `sub` is also live, so it is a live folder; the file is in the trash.
    expect(entries.map((e) => [e.id, e.live, e.isDir, e.size])).toEqual([
      ['dirDIR01', true, true, 0],
      ['file0001', false, false, 5]
    ])
  })

  it('fails as a whole when either listing fails', async () => {
    await expect(listTrash(fakeRc(answers(true)).rc, src, ID)).rejects.toThrow('live listing failed')
    const trashFails = fakeRc({ 'operations/list': (p) => (p?.fs === trashedFs ? new Error('trash listing failed') : { list: [] }) }).rc
    await expect(listTrash(trashFails, src, ID)).rejects.toThrow('trash listing failed')
  })

  it('refuses an id that is not a Drive id before asking rclone anything', async () => {
    const { rc, calls } = fakeRc(answers())
    await expect(listTrash(rc, src, 'a"b')).rejects.toThrow()
    expect(calls).toEqual([])
  })
})

describe('vaultRootId and liveItem', () => {
  it('reads the id of the vault folder, and refuses anything that is not a folder with an id', async () => {
    const { rc, calls } = fakeRc({ 'operations/stat': { item: { ID: 'ROOTROOT', IsDir: true } } })
    expect(await vaultRootId(rc, src)).toBe('ROOTROOT')
    expect(calls).toEqual([['operations/stat', { fs: 'gdrive:', remote: 'vault' }]])
    for (const item of [null, { ID: 'ROOTROOT', IsDir: false }, { IsDir: true }, { ID: 5, IsDir: true }]) {
      await expect(vaultRootId(rcWith({ 'operations/stat': { item } }), src)).rejects.toThrow(TRASH_ERROR.noRoot)
    }
  })
  it('reads the id and size of a path in the vault now, or null', async () => {
    const { rc, calls } = fakeRc({ 'operations/stat': { item: { ID: 'ABCDEFGH', IsDir: false, Size: 12 } } })
    expect(await liveItem(rc, 'gcrypt', '사진/a.txt')).toEqual({ id: 'ABCDEFGH', isDir: false, size: 12 })
    expect(calls).toEqual([['operations/stat', { fs: 'gcrypt:', remote: '사진/a.txt' }]])
    expect(await liveItem(rcWith({ 'operations/stat': { item: { ID: 'ABCDEFGH', IsDir: true, Size: -1 } } }), 'gcrypt', 'd')).toEqual({ id: 'ABCDEFGH', isDir: true, size: 0 })
    expect(await liveItem(rcWith({ 'operations/stat': { item: null } }), 'gcrypt', 'x')).toBeNull()
    expect(await liveItem(rcWith({ 'operations/stat': { item: { IsDir: false } } }), 'gcrypt', 'x')).toBeNull()
  })
})

describe('openTrash', () => {
  // stat gdrive:vault -> ROOT, stat gcrypt:사진 -> P1, stat gcrypt:사진/여행 -> P2; every folder lists nothing
  const rc = fakeRc({
    'operations/stat': (p) => {
      const key = `${p?.fs}${p?.remote}`
      const ids: Record<string, { ID: string; IsDir: boolean }> = {
        'gdrive:vault': { ID: 'ROOTROOT', IsDir: true },
        'gcrypt:사진': { ID: 'P1P1P1P1', IsDir: true },
        'gcrypt:사진/여행': { ID: 'P2P2P2P2', IsDir: true },
        'gcrypt:사진/a.txt': { ID: 'FILEFILE', IsDir: false }
      }
      return { item: ids[key] ?? null }
    },
    'operations/list': { list: [] }
  }).rc

  it('opens the trash view of a folder that is in the vault, with the id of every folder on the way', async () => {
    expect((await openTrash(rc, src, '사진/여행')).crumbs).toEqual([
      { id: 'ROOTROOT', name: '보관함', live: true },
      { id: 'P1P1P1P1', name: '사진', live: true },
      { id: 'P2P2P2P2', name: '여행', live: true }
    ])
  })
  it('opens the vault top with the vault folder alone, and lists the last folder', async () => {
    const f = fakeRc({ 'operations/stat': { item: { ID: 'ROOTROOT', IsDir: true } }, 'operations/list': { list: [] } })
    const r = await openTrash(f.rc, src, '')
    expect(r).toEqual({ crumbs: [{ id: 'ROOTROOT', name: '보관함', live: true }], entries: [] })
    expect(f.calls.filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs)).toEqual(
      expect.arrayContaining(['gcrypt,remote="gdrive,trashed_only,root_folder_id=ROOTROOT:":', 'gcrypt,remote="gdrive,root_folder_id=ROOTROOT:":'])
    )
  })
  it('refuses a path that is gone, a file, a bad path and a vault folder it can not find', async () => {
    await expect(openTrash(rc, src, '없는 폴더')).rejects.toThrow(TRASH_ERROR.folderGone)
    await expect(openTrash(rc, src, '사진/a.txt')).rejects.toThrow(TRASH_ERROR.folderGone)
    await expect(openTrash(rc, src, 'a/../b')).rejects.toThrow(RESTORE_REFUSAL.badPath)
    await expect(openTrash(rcWith({ 'operations/stat': { item: null } }), src, '')).rejects.toThrow(TRASH_ERROR.noRoot)
  })
})

it('finds a free name for a file that is restored beside one of the same name', () => {
  expect(restoreName('메모.txt', ['메모.txt'])).toBe('메모 (되살림).txt')
  expect(restoreName('메모.txt', ['메모.txt', '메모 (되살림).TXT', '메모 (되살림 2).txt'])).toBe('메모 (되살림 3).txt')
  expect([restoreName('README', []), restoreName('.env', []), restoreName('a.tar.gz', [])]).toEqual(['README (되살림)', '.env (되살림)', 'a.tar (되살림).gz'])
})

it('says why nothing may be restored to a path now', () => {
  const ctx = { migrationBusy: false, verifyRunning: false, batches: [], pendingDeletes: [], restoring: false }
  expect(restoreRefusal('사진/a.txt', ctx)).toBeNull()
  expect([restoreRefusal('', ctx), restoreRefusal('a/../b', ctx)]).toEqual([RESTORE_REFUSAL.badPath, RESTORE_REFUSAL.badPath])
  expect(restoreRefusal('사진/a.txt', { ...ctx, verifyRunning: true })).toBe(RESTORE_REFUSAL.busy)
  expect(restoreRefusal('사진/a.txt', { ...ctx, migrationBusy: true })).toBe(RESTORE_REFUSAL.busy)
  expect(restoreRefusal('사진/a.txt', { ...ctx, batches: [uploadBatch({ status: 'running', target: '', sources: ['C:\\pc\\사진'] })] })).toBe(RESTORE_REFUSAL.transfer)
  expect(restoreRefusal('사진/a.txt', { ...ctx, batches: [uploadBatch({ status: 'done', target: '', sources: ['C:\\pc\\사진'] })] })).toBeNull()
  expect(restoreRefusal('사진/a.txt', { ...ctx, pendingDeletes: [{ id: '1', path: '사진', name: '사진', isDir: true, commitAt: 1 }] })).toBe(RESTORE_REFUSAL.pendingDelete)
  expect(restoreRefusal('사진/a.txt', { ...ctx, restoring: true })).toBe(RESTORE_REFUSAL.running)
  // While the transfer list could not be read a hidden batch may touch any path: refused right after the busy rule.
  expect(RESTORE_REFUSAL.transfersUnknown).toBe('전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.')
  expect(restoreRefusal('사진/a.txt', { ...ctx, transfersUnknown: true })).toBe(RESTORE_REFUSAL.transfersUnknown)
  expect(restoreRefusal('사진/a.txt', { ...ctx, transfersUnknown: true, restoring: true })).toBe(RESTORE_REFUSAL.transfersUnknown)
  expect(restoreRefusal('사진/a.txt', { ...ctx, transfersUnknown: true, verifyRunning: true })).toBe(RESTORE_REFUSAL.busy)
  expect(restoreRefusal('', { ...ctx, transfersUnknown: true })).toBe(RESTORE_REFUSAL.badPath)
})
