// Reading the Drive trash by folder id, and the pure helpers around a restore (fake rc: it records the calls and
// answers by path, as vault-remove.test.ts does).
import { describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import {
  RESTORE_REFUSAL,
  TRASH_ERROR,
  TRASH_UNAVAILABLE,
  liveItem,
  restoreRefusal,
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
