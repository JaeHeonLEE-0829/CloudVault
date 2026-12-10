// Renaming and moving vault items against a real rclone (openVault): same file ids, nothing deleted, refusals before any move.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openVault, type VaultFixture } from './transfer-fixture'
import { moveClashes, moveVaultItems, movesInside, renameVaultItem, type MoveChange, type MoveDeps } from '../src/main/vault/move'
import { MOVE_TEXT, type ChangeContext } from '../src/main/vault/changeRules'
import { NAME_LONG } from '../src/main/vault/mkdir'
import { choiceLine } from '../src/renderer/src/screens/moveChoiceView'
import { listFs } from '../src/main/vault/mount'
import type { RcCaller } from '../src/main/rclone/client'
import type { TransferBatch } from '../src/shared/types'

let v: VaultFixture
beforeAll(async () => {
  v = await openVault('cloudvault-move-')
}, 60_000)
afterAll(async () => {
  await v?.close()
})

const ctx: ChangeContext = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: { mounted: true, letter: 'X:', queued: [], copying: [], leftover: 0 }, pendingDeletes: [] }
let n = 0
type Call = { path: string; params: Record<string, any>; result?: any }
/** A recording rc; `fake` may answer (or throw) for a path instead of rclone. Each call keeps its answer. */
function recorder(fake?: (path: string, params: Record<string, any>) => Promise<unknown> | undefined): { rc: RcCaller; calls: Call[] } {
  const calls: Call[] = []
  const rc: RcCaller = async (p, params = {}) => {
    const call: Call = { path: p, params }
    calls.push(call)
    const f = fake?.(p, params)
    call.result = await (f !== undefined ? f : v.daemon.rc(p, params))
    return call.result
  }
  return { rc, calls }
}
const deps = (rc: RcCaller, extra: Partial<MoveDeps> = {}): MoveDeps => ({
  rc,
  vaultRemote: 'gcrypt',
  fresh: { driveRemote: 'gdrive', vaultFolder: 'vault', nonce: `mv-${++n}` },
  protectedRemotes: [],
  group: `mvgroup-${n}`,
  ...extra
})
const topOf = (d: MoveDeps): string => `gcrypt,remote="gdrive,description=${d.fresh!.nonce}:vault":`
const names = async (rc: RcCaller, d: MoveDeps, p: string): Promise<string[]> => (await listFs(rc, topOf(d), p)).map((e) => e.name).sort()
/** Sorted file ids (inodes) of every file under the encrypted vault folder. */
function fileIds(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else out.push(String(fs.statSync(p, { bigint: true }).ino))
    }
  }
  walk(path.join(v.tmp, 'drive', 'vault'))
  return out.sort()
}
async function deletes(group: string): Promise<number> {
  try {
    return (await v.daemon.rc('core/stats', { group })).deletes ?? 0
  } catch {
    return 0
  }
}
/**
 * v13.6 M1: every file move has a stats group of its own, read once (core/stats) and then dropped: what those reads
 * said was deleted, in all. An overwrite would show here (rclone deletes the file it replaces).
 */
const fileDeletes = (calls: Call[]): number =>
  calls.filter((c) => c.path === 'core/stats' && String(c.params.group).startsWith('cv-mv-')).reduce((n, c) => n + (c.result?.deletes ?? 0), 0)
/** The entries of a list in a stable order: for steps that go at once (v13.6 M2), whose order is the order they ended in. */
const anyOrder = <T>(list: T[]): T[] => [...list].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
const idsOf = (before: string[]): string[] => before
const count = (calls: Call[], p: string): number => calls.filter((c) => c.path === p).length

describe('renameVaultItem', () => {
  it('renames a file inside the vault: the new name is listed, the encrypted file keeps its file id and nothing is deleted', async () => {
    await v.inVault('r1/old.txt', 'hello')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const r = await renameVaultItem({ ...d, path: 'r1/old.txt', isDir: false, newName: ' new.txt ', ctx })
    expect(r).toEqual({ path: 'r1/new.txt' })
    expect(await names(rc, d, 'r1')).toEqual(['new.txt'])
    expect(fileIds()).toEqual(idsOf(before))
    expect(await deletes(d.group!)).toBe(0)
    expect(fileDeletes(calls)).toBe(0)
    // v13.6 M1: the call's own group said it moved, and was dropped.
    expect(calls.find((c) => c.path === 'core/stats')?.result?.renames).toBe(1)
    expect(count(calls, 'core/stats-delete')).toBe(1)
    expect(count(calls, 'vfs/forget')).toBe(1)
    expect(count(calls, 'fscache/clear')).toBe(0)
  })

  it('renames a folder with everything in it: same file ids, nothing deleted, fscache/clear called', async () => {
    await v.inVault('r2/Album/a.txt', 'a')
    await v.inVault('r2/Album/sub/b.txt', 'bb')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const r = await renameVaultItem({ ...d, path: 'r2/Album', isDir: true, newName: 'Album2', ctx })
    expect(r).toEqual({ path: 'r2/Album2' })
    expect(await names(rc, d, 'r2')).toEqual(['Album2'])
    expect(await names(rc, d, 'r2/Album2')).toEqual(['a.txt', 'sub'])
    expect(await names(rc, d, 'r2/Album2/sub')).toEqual(['b.txt'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
    expect(count(calls, 'fscache/clear')).toBe(1)
    expect(count(calls, 'sync/move')).toBe(1)
  })

  it('a case-only folder rename (Photos -> photos) lists the folder under the new name with its files, same ids, nothing deleted', async () => {
    await v.inVault('r2c/Photos/a.jpg', 'a')
    await v.inVault('r2c/Photos/b.jpg', 'bb')
    const before = fileIds()
    const { rc } = recorder()
    const d = deps(rc)
    const r = await renameVaultItem({ ...d, path: 'r2c/Photos', isDir: true, newName: 'photos', ctx })
    expect(r).toEqual({ path: 'r2c/photos' })
    expect(await names(rc, d, 'r2c')).toEqual(['photos'])
    expect(await names(rc, d, 'r2c/photos')).toEqual(['a.jpg', 'b.jpg'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
  })

  it('a case-only rename works (abc.txt -> ABC.txt); a name another entry has in another case is refused (같은 이름이 이미 있습니다: Photos); the same name writes nothing', async () => {
    await v.inVault('r3/abc.txt', 'x')
    await v.inVault('r3/Photos/p.txt', 'p')
    await v.inVault('r3/other.txt', 'o')
    const { rc, calls } = recorder()
    const d = deps(rc)
    expect(await renameVaultItem({ ...d, path: 'r3/abc.txt', isDir: false, newName: 'ABC.txt', ctx })).toEqual({ path: 'r3/ABC.txt' })
    expect(await names(rc, d, 'r3')).toEqual(['ABC.txt', 'Photos', 'other.txt'])
    await expect(renameVaultItem({ ...d, path: 'r3/other.txt', isDir: false, newName: 'photos', ctx })).rejects.toThrow('같은 이름이 이미 있습니다: Photos')
    const n0 = calls.length
    expect(await renameVaultItem({ ...d, path: 'r3/other.txt', isDir: false, newName: 'other.txt', ctx })).toEqual({ path: 'r3/other.txt' })
    expect(calls.length).toBe(n0)
    expect(await names(rc, d, 'r3')).toEqual(['ABC.txt', 'Photos', 'other.txt'])
  })

  it("renames and moves names X: shows differently ('a:b.txt' -> 'c.txt', 'd?.txt' into another folder)", async () => {
    await v.inVault('r4/a:b.txt', 'x')
    await v.inVault('r4/d?.txt', 'y')
    await v.inVault('r4/dest/keep.txt', 'k')
    const before = fileIds()
    const { rc } = recorder()
    const d = deps(rc)
    expect(await renameVaultItem({ ...d, path: 'r4/a:b.txt', isDir: false, newName: 'c.txt', ctx })).toEqual({ path: 'r4/c.txt' })
    const r = await moveVaultItems({ ...d, paths: ['r4/d?.txt'], target: 'r4/dest', ctx })
    expect(r).toEqual({ moved: 1, total: 1, went: ['r4/d?.txt'] })
    expect(await names(rc, d, 'r4')).toEqual(['c.txt', 'dest'])
    expect(await names(rc, d, 'r4/dest')).toEqual(['d?.txt', 'keep.txt'])
    expect(fileIds()).toEqual(before)
  })

  it('refuses by changeRefusal first, then a bad name, and says a vanished item is gone', async () => {
    await v.inVault('r5/x.txt', 'x')
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(renameVaultItem({ ...d, path: 'r5/x.txt', isDir: false, newName: 'y.txt', ctx: { ...ctx, migrationBusy: true } })).rejects.toThrow('이전이나 검증이 도는 동안에는 바꿀 수 없습니다.')
    await expect(renameVaultItem({ ...d, path: 'r5/x.txt', isDir: false, newName: 'a/b', ctx })).rejects.toThrow('이름에 / 나 \\ 는 쓸 수 없고')
    await expect(renameVaultItem({ ...d, path: 'r5/nope.txt', isDir: false, newName: 'y.txt', ctx })).rejects.toThrow(MOVE_TEXT.itemGone)
    expect(count(calls, 'operations/movefile') + count(calls, 'sync/move')).toBe(0)
  })
})

describe('moveVaultItems', () => {
  it('moves two files and a folder into another folder: listed there, gone here, same file ids, nothing deleted, vfs/forget for both folders, fscache/clear once', async () => {
    await v.inVault('m1/src/a.txt', 'a')
    await v.inVault('m1/src/b.txt', 'bb')
    await v.inVault('m1/src/Dir/c.txt', 'ccc')
    await v.inVault('m1/dst/z.txt', 'z')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const r = await moveVaultItems({ ...d, paths: ['m1/src/a.txt', 'm1/src/b.txt', 'm1/src/Dir'], target: 'm1/dst', ctx })
    expect(r).toEqual({ moved: 3, total: 3, went: ['m1/src/a.txt', 'm1/src/b.txt', 'm1/src/Dir'] })
    expect(await names(rc, d, 'm1/src')).toEqual([])
    expect(await names(rc, d, 'm1/dst')).toEqual(['Dir', 'a.txt', 'b.txt', 'z.txt'])
    expect(await names(rc, d, 'm1/dst/Dir')).toEqual(['c.txt'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
    expect(fileDeletes(calls)).toBe(0)
    const forgets = calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir)
    expect(forgets).toContain('m1/src')
    expect(forgets).toContain('m1/dst')
    expect(count(calls, 'fscache/clear')).toBe(1)
  })

  it('nothing moves when one of three is refused (a transfer overlaps it); the text names it', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`m2/src/${f}`, f)
    await v.inVault('m2/dst/keep.txt', 'k')
    const before = fileIds()
    const upload = { id: 'b', direction: 'up', sources: ['C:\\pc\\b.txt'], target: 'm2/src', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0 } as TransferBatch
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: ['m2/src/a.txt', 'm2/src/b.txt', 'm2/src/c.txt'], target: 'm2/dst', ctx: { ...ctx, batches: [upload] } })).rejects.toThrow(
      '옮기지 않았습니다. 옮길 수 없는 항목: b.txt — 전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 옮겨 주세요.'
    )
    expect(await names(rc, d, 'm2/src')).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(await names(rc, d, 'm2/dst')).toEqual(['keep.txt'])
    expect(fileIds()).toEqual(before)
    expect(count(calls, 'operations/movefile') + count(calls, 'sync/move')).toBe(0)
  })

  it('refuses a folder into itself and a same name at the target in another case, moving nothing', async () => {
    await v.inVault('m3/Top/Inner/i.txt', 'i')
    await v.inVault('m3/s/Photo.txt', 'p')
    await v.inVault('m3/t/photo.TXT', 'q')
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: ['m3/Top'], target: 'm3/Top/Inner', ctx })).rejects.toThrow(MOVE_TEXT.selfInside)
    await expect(moveVaultItems({ ...d, paths: ['m3/s/Photo.txt'], target: 'm3/t', ctx })).rejects.toThrow(MOVE_TEXT.sameName('photo.TXT'))
    expect(await names(rc, d, 'm3/s')).toEqual(['Photo.txt'])
    expect(await names(rc, d, 'm3/t')).toEqual(['photo.TXT'])
    expect(count(calls, 'operations/movefile') + count(calls, 'sync/move')).toBe(0)
  })

  it('refuses when operations/fsinfo lacks DirMove or Move, calling no move', async () => {
    await v.inVault('m4/s/a.txt', 'a')
    await v.inVault('m4/t/k.txt', 'k')
    for (const lacking of ['DirMove', 'Move']) {
      const { rc, calls } = recorder((p) => (p === 'operations/fsinfo' ? Promise.resolve({ Features: { Move: lacking !== 'Move', DirMove: lacking !== 'DirMove' } }) : undefined))
      const d = deps(rc)
      expect(await movesInside(rc, topOf(d))).toBe(false)
      await expect(moveVaultItems({ ...d, paths: ['m4/s/a.txt'], target: 'm4/t', ctx })).rejects.toThrow(MOVE_TEXT.noServerMove)
      await expect(renameVaultItem({ ...d, path: 'm4/s/a.txt', isDir: false, newName: 'b.txt', ctx })).rejects.toThrow(MOVE_TEXT.noServerMove)
      expect(count(calls, 'operations/movefile') + count(calls, 'sync/move')).toBe(0)
    }
    const real = recorder()
    expect(await movesInside(real.rc, topOf(deps(real.rc)))).toBe(true)
  })

  it('stops at the first failure and says how many moved', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`m5/src/${f}`, f)
    await v.inVault('m5/dst/k.txt', 'k')
    let seen = 0
    const { rc } = recorder((p) => {
      if (p === 'operations/movefile' && ++seen === 2) return Promise.reject(new Error('boom from rclone'))
      return undefined
    })
    // One at a time (pool 1): the failure rules of several at once are in vault-move-pool.test.ts.
    const d = deps(rc, { pool: 1 })
    const r = await moveVaultItems({ ...d, paths: ['m5/src/a.txt', 'm5/src/b.txt', 'm5/src/c.txt'], target: 'm5/dst', ctx })
    expect(r.moved).toBe(1)
    expect(r.went).toEqual(['m5/src/a.txt'])
    expect(r.total).toBe(3)
    expect(r.failed?.name).toBe('b.txt')
    expect(r.failed?.error).toContain('boom from rclone')
    expect(await names(rc, d, 'm5/src')).toEqual(['b.txt', 'c.txt'])
    expect(await names(rc, d, 'm5/dst')).toEqual(['a.txt', 'k.txt'])
  })

  // B87: the move dialog counts the items as they go.
  it('reports each finished item of three: (1,3), (2,3), (3,3)', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`p1/src/${f}`, f)
    await v.inVault('p1/dst/k.txt', 'k')
    const { rc } = recorder()
    const seen: [number, number][] = []
    const r = await moveVaultItems({
      ...deps(rc),
      paths: ['p1/src/a.txt', 'p1/src/b.txt', 'p1/src/c.txt'],
      target: 'p1/dst',
      ctx,
      onProgress: (done, total) => seen.push([done, total])
    })
    expect(r).toEqual({ moved: 3, total: 3, went: ['p1/src/a.txt', 'p1/src/b.txt', 'p1/src/c.txt'] })
    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3]
    ])
  })

  it('reports nothing for one item (a file, and a folder that moves in one step)', async () => {
    await v.inVault('p2/src/a.txt', 'a')
    await v.inVault('p2/src/Dir/x.txt', 'x')
    await v.inVault('p2/src/Dir/y.txt', 'y')
    await v.inVault('p2/dst/k.txt', 'k')
    const { rc } = recorder()
    const seen: [number, number][] = []
    const onProgress = (done: number, total: number): void => void seen.push([done, total])
    expect(await moveVaultItems({ ...deps(rc), paths: ['p2/src/a.txt'], target: 'p2/dst', ctx, onProgress })).toEqual({ moved: 1, total: 1, went: ['p2/src/a.txt'] })
    expect(await moveVaultItems({ ...deps(rc), paths: ['p2/src/Dir'], target: 'p2/dst', ctx, onProgress })).toEqual({ moved: 1, total: 1, went: ['p2/src/Dir'] })
    expect(seen).toEqual([])
  })

  it('a failure at the second of three leaves (1,3) as the last report', async () => {
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await v.inVault(`p3/src/${f}`, f)
    await v.inVault('p3/dst/k.txt', 'k')
    let moves = 0
    const { rc } = recorder((p) => {
      if (p === 'operations/movefile' && ++moves === 2) return Promise.reject(new Error('boom from rclone'))
      return undefined
    })
    const seen: [number, number][] = []
    const r = await moveVaultItems({
      // One at a time (pool 1), as above.
      ...deps(rc, { pool: 1 }),
      paths: ['p3/src/a.txt', 'p3/src/b.txt', 'p3/src/c.txt'],
      target: 'p3/dst',
      ctx,
      onProgress: (done, total) => seen.push([done, total])
    })
    expect(r.moved).toBe(1)
    expect(r.went).toEqual(['p3/src/a.txt'])
    expect(r.failed?.name).toBe('b.txt')
    expect(seen).toEqual([[1, 3]])
  })

  it('a report that throws does not stop the move', async () => {
    for (const f of ['a.txt', 'b.txt']) await v.inVault(`p4/src/${f}`, f)
    await v.inVault('p4/dst/k.txt', 'k')
    const { rc } = recorder()
    const d = deps(rc)
    const r = await moveVaultItems({
      ...d,
      paths: ['p4/src/a.txt', 'p4/src/b.txt'],
      target: 'p4/dst',
      ctx,
      onProgress: () => {
        throw new Error('the window is gone')
      }
    })
    expect(r).toEqual({ moved: 2, total: 2, went: ['p4/src/a.txt', 'p4/src/b.txt'] })
    expect(await names(rc, d, 'p4/dst')).toEqual(['a.txt', 'b.txt', 'k.txt'])
  })

  it('refuses a target folder that is gone (targetGone) and an item that is gone (itemGone)', async () => {
    await v.inVault('m6/s/a.txt', 'a')
    await v.inVault('m6/t/k.txt', 'k')
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: ['m6/s/a.txt'], target: 'm6/missing', ctx })).rejects.toThrow(MOVE_TEXT.targetGone)
    await expect(moveVaultItems({ ...d, paths: ['m6/s/ghost.txt'], target: 'm6/t', ctx })).rejects.toThrow(MOVE_TEXT.itemGone)
    expect(count(calls, 'operations/movefile') + count(calls, 'sync/move')).toBe(0)
  })
})

describe('moving onto a same name (v13.1 B)', () => {
  const changesOf = (): { list: MoveChange[]; onChange: (c: MoveChange) => void } => {
    const list: MoveChange[] = []
    return { list, onChange: (c) => void list.push(c) }
  }
  /** Every call that writes to the vault. */
  const writes = (calls: Call[]): string[] =>
    calls.filter((c) => /^(sync\/|operations\/(movefile|copyfile|rmdir|purge|delete|deletefile|mkdir))/.test(c.path)).map((c) => c.path)
  const forgets = (calls: Call[]): string[] => calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir as string)

  it('moveClashes names each item whose name the target has (or an earlier picked item takes there) with both kinds; any other refusal is thrown', async () => {
    await v.inVault('c1/src/a.txt', 'a')
    await v.inVault('c1/src/Dir/x.txt', 'x')
    await v.inVault('c1/src/free.txt', 'f')
    await v.inVault('c1/src/B.txt', 'b')
    await v.inVault('c1/src/b.txt', 'b2')
    await v.inVault('c1/dst/A.TXT', 'q')
    await v.inVault('c1/dst/dir/y.txt', 'y')
    const { rc, calls } = recorder()
    const d = deps(rc)
    expect(await moveClashes({ ...d, paths: ['c1/src/a.txt', 'c1/src/Dir', 'c1/src/free.txt', 'c1/src/B.txt', 'c1/src/b.txt'], target: 'c1/dst', ctx })).toEqual([
      { name: 'a.txt', isDir: false, takenIsDir: false },
      { name: 'Dir', isDir: true, takenIsDir: true },
      { name: 'b.txt', isDir: false, takenIsDir: false }
    ])
    expect(await moveClashes({ ...d, paths: ['c1/src/free.txt'], target: 'c1/dst', ctx })).toEqual([])
    await expect(moveClashes({ ...d, paths: ['c1/src/a.txt'], target: 'c1/dst', ctx: { ...ctx, migrationBusy: true } })).rejects.toThrow('이전이나 검증이 도는 동안에는 옮길 수 없습니다.')
    await expect(moveClashes({ ...d, paths: ['c1/src/Dir'], target: 'c1/src/Dir', ctx })).rejects.toThrow(MOVE_TEXT.selfInside)
    expect(writes(calls)).toEqual([])
  })

  it('without a choice a clash is refused as before (a folder onto a folder too), nothing written', async () => {
    await v.inVault('n1/src/Dir/x.txt', 'x')
    await v.inVault('n1/dst/dir/y.txt', 'y')
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: ['n1/src/Dir'], target: 'n1/dst', ctx })).rejects.toThrow(MOVE_TEXT.sameName('dir'))
    expect(writes(calls)).toEqual([])
    expect(await names(rc, d, 'n1/src')).toEqual(['Dir'])
  })

  it('keep both: a file goes as "이름 (1).ext", a folder as "이름 (1)"; nothing replaced or deleted; each move told by its real path', async () => {
    await v.inVault('k1/src/a.txt', 'new a')
    await v.inVault('k1/src/Dir/x.txt', 'x')
    await v.inVault('k1/src/solo.txt', 's')
    await v.inVault('k1/dst/a.txt', 'old a')
    await v.inVault('k1/dst/Dir/y.txt', 'y')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['k1/src/a.txt', 'k1/src/Dir', 'k1/src/solo.txt'], target: 'k1/dst', ctx, choice: 'keepBoth', onChange })
    expect(r).toEqual({ moved: 3, total: 3, went: ['k1/src/a.txt', 'k1/src/Dir', 'k1/src/solo.txt'], done: { choice: 'keepBoth', items: 3, renamed: 2, merged: 0, kept: [] } })
    expect(await names(rc, d, 'k1/src')).toEqual([])
    expect(await names(rc, d, 'k1/dst')).toEqual(['Dir', 'Dir (1)', 'a (1).txt', 'a.txt', 'solo.txt'])
    expect(await names(rc, d, 'k1/dst/Dir')).toEqual(['y.txt'])
    expect(await names(rc, d, 'k1/dst/Dir (1)')).toEqual(['x.txt'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
    expect(fileDeletes(calls)).toBe(0)
    // v13.6 M2: the files first (together, so in the order they ended), then the folder.
    expect(list).toHaveLength(3)
    expect(anyOrder(list.slice(0, 2))).toEqual(
      anyOrder([
        { kind: 'move', from: 'k1/src/a.txt', to: 'k1/dst/a (1).txt', isDir: false },
        { kind: 'move', from: 'k1/src/solo.txt', to: 'k1/dst/solo.txt', isDir: false }
      ])
    )
    expect(list[2]).toEqual({ kind: 'move', from: 'k1/src/Dir', to: 'k1/dst/Dir (1)', isDir: true })
    expect(count(calls, 'operations/rmdir')).toBe(0)
    expect(forgets(calls)).toEqual(['k1/src', 'k1/dst'])
    // Review S3: after the folder step, and once more at the end.
    expect(count(calls, 'fscache/clear')).toBe(2)
  })

  it('numbering: the first free number against the target and the names this move used before, by the pairing rule', async () => {
    await v.inVault('k2/src/a.txt', '1')
    await v.inVault('k2/src/A.txt', '2')
    await v.inVault('k2/dst/a.txt', 'o')
    await v.inVault('k2/dst/a (1).TXT', 'o1')
    const before = fileIds()
    const { rc } = recorder()
    const d = deps(rc)
    const r = await moveVaultItems({ ...d, paths: ['k2/src/a.txt', 'k2/src/A.txt'], target: 'k2/dst', ctx, choice: 'keepBoth' })
    expect(r).toEqual({ moved: 2, total: 2, went: ['k2/src/a.txt', 'k2/src/A.txt'], done: { choice: 'keepBoth', items: 2, renamed: 2, merged: 0, kept: [] } })
    expect(await names(rc, d, 'k2/dst')).toEqual(['A (3).txt', 'a (1).TXT', 'a (2).txt', 'a.txt'])
    expect(fileIds()).toEqual(before)
  })

  it('merge: nested clashes merged level by level, a file onto a file or a folder kept both; the emptied folders go by rmdir only', async () => {
    await v.inVault('mg/src/Album/a.jpg', 'a2')
    await v.inVault('mg/src/Album/only.txt', 'o')
    await v.inVault('mg/src/Album/sub/s1.jpg', 's1')
    await v.inVault('mg/src/Album/sub/same.jpg', 'same2')
    await v.inVault('mg/src/Album/sub/deep/d.txt', 'd')
    await v.inVault('mg/dst/Album/a.jpg', 'a1')
    await v.inVault('mg/dst/Album/keep.txt', 'k')
    await v.inVault('mg/dst/Album/only.txt/z.txt', 'z')
    await v.inVault('mg/dst/Album/sub/same.jpg', 'same1')
    await v.inVault('mg/dst/Album/sub/deep/e.txt', 'e')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const seen: number[][] = []
    const onProgress = (done: number, total: number, moved?: number): void => void seen.push([done, total, moved ?? -1])
    const r = await moveVaultItems({ ...d, paths: ['mg/src/Album'], target: 'mg/dst', ctx, choice: 'merge', onChange, onProgress })
    // Review N4: one picked folder still tells each file that went, then the picked item.
    expect(seen).toEqual([[0, 1, 1], [0, 1, 2], [0, 1, 3], [0, 1, 4], [0, 1, 5], [1, 1, 5]])
    expect(r).toEqual({ moved: 1, total: 1, went: ['mg/src/Album'], done: { choice: 'merge', items: 5, renamed: 3, merged: 3, kept: [] } })
    expect(await names(rc, d, 'mg/src')).toEqual([])
    expect(await names(rc, d, 'mg/dst')).toEqual(['Album'])
    expect(await names(rc, d, 'mg/dst/Album')).toEqual(['a (1).jpg', 'a.jpg', 'keep.txt', 'only (1).txt', 'only.txt', 'sub'])
    expect(await names(rc, d, 'mg/dst/Album/only.txt')).toEqual(['z.txt'])
    expect(await names(rc, d, 'mg/dst/Album/sub')).toEqual(['deep', 's1.jpg', 'same (1).jpg', 'same.jpg'])
    expect(await names(rc, d, 'mg/dst/Album/sub/deep')).toEqual(['d.txt', 'e.txt'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
    expect(fileDeletes(calls)).toBe(0)
    // v13.6 M2: at each level the files first (together, so in the order they ended), then the folders one at a time.
    expect(list).toHaveLength(8)
    expect(anyOrder(list.slice(0, 2))).toEqual(
      anyOrder([
        { kind: 'move', from: 'mg/src/Album/a.jpg', to: 'mg/dst/Album/a (1).jpg', isDir: false },
        { kind: 'move', from: 'mg/src/Album/only.txt', to: 'mg/dst/Album/only (1).txt', isDir: false }
      ])
    )
    expect(anyOrder(list.slice(2, 4))).toEqual(
      anyOrder([
        { kind: 'move', from: 'mg/src/Album/sub/s1.jpg', to: 'mg/dst/Album/sub/s1.jpg', isDir: false },
        { kind: 'move', from: 'mg/src/Album/sub/same.jpg', to: 'mg/dst/Album/sub/same (1).jpg', isDir: false }
      ])
    )
    expect(list.slice(4)).toEqual([
      { kind: 'move', from: 'mg/src/Album/sub/deep/d.txt', to: 'mg/dst/Album/sub/deep/d.txt', isDir: false },
      { kind: 'remove', path: 'mg/src/Album/sub/deep', isDir: true },
      { kind: 'remove', path: 'mg/src/Album/sub', isDir: true },
      { kind: 'remove', path: 'mg/src/Album', isDir: true }
    ])
    expect(calls.filter((c) => c.path === 'operations/rmdir').map((c) => c.params.remote)).toEqual(['mg/src/Album/sub/deep', 'mg/src/Album/sub', 'mg/src/Album'])
    expect(count(calls, 'operations/purge') + count(calls, 'operations/delete') + count(calls, 'operations/deletefile')).toBe(0)
    expect(new Set(forgets(calls))).toEqual(new Set(['mg/src', 'mg/dst', 'mg/src/Album', 'mg/dst/Album', 'mg/src/Album/sub', 'mg/dst/Album/sub', 'mg/src/Album/sub/deep', 'mg/dst/Album/sub/deep']))
    // Review S3: after each of the three rmdirs, and once more at the end.
    expect(count(calls, 'fscache/clear')).toBe(4)
  })

  it('merge: a picked folder meets one an earlier picked item put there (photos goes first in name order, then Photos merges into it)', async () => {
    await v.inVault('e1/src/Photos/a.jpg', 'a')
    await v.inVault('e1/src/photos/a.jpg', 'a2')
    await v.inVault('e1/src/photos/b.jpg', 'b')
    await v.inVault('e1/dst/k.txt', 'k')
    const before = fileIds()
    const { rc } = recorder()
    const d = deps(rc)
    // v13.6 M2: the picked folders go in name order (lower case first), whatever order they were asked in.
    const r = await moveVaultItems({ ...d, paths: ['e1/src/Photos', 'e1/src/photos'], target: 'e1/dst', ctx, choice: 'merge' })
    expect(r).toEqual({ moved: 2, total: 2, went: ['e1/src/Photos', 'e1/src/photos'], done: { choice: 'merge', items: 2, renamed: 1, merged: 1, kept: [] } })
    expect(await names(rc, d, 'e1/src')).toEqual([])
    expect(await names(rc, d, 'e1/dst')).toEqual(['k.txt', 'photos'])
    expect(await names(rc, d, 'e1/dst/photos')).toEqual(['a (1).jpg', 'a.jpg', 'b.jpg'])
    expect(fileIds()).toEqual(before)
  })

  it('the double folder: Photos/Photos merged up into Photos (its own parent); without a choice it is refused as before', async () => {
    await v.inVault('df/Photos/Photos/a.jpg', 'a')
    await v.inVault('df/Photos/Photos/b.jpg', 'b')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: ['df/Photos/Photos'], target: 'df', ctx })).rejects.toThrow(MOVE_TEXT.sameName('Photos'))
    expect(writes(calls)).toEqual([])
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['df/Photos/Photos'], target: 'df', ctx, choice: 'merge', onChange })
    expect(r).toEqual({ moved: 1, total: 1, went: ['df/Photos/Photos'], done: { choice: 'merge', items: 2, renamed: 0, merged: 1, kept: [] } })
    expect(await names(rc, d, 'df')).toEqual(['Photos'])
    expect(await names(rc, d, 'df/Photos')).toEqual(['a.jpg', 'b.jpg'])
    expect(fileIds()).toEqual(before)
    expect(list).toHaveLength(3)
    expect(anyOrder(list.slice(0, 2))).toEqual(
      anyOrder([
        { kind: 'move', from: 'df/Photos/Photos/a.jpg', to: 'df/Photos/a.jpg', isDir: false },
        { kind: 'move', from: 'df/Photos/Photos/b.jpg', to: 'df/Photos/b.jpg', isDir: false }
      ])
    )
    expect(list[2]).toEqual({ kind: 'remove', path: 'df/Photos/Photos', isDir: true })
  })

  it('a triple folder: P/P merged into P keeps its child P as "P (1)" (never into itself); P/P/P merged into P/P empties it', async () => {
    await v.inVault('tf/P/P/P/x.txt', 'x')
    await v.inVault('tf/P/P/y.txt', 'y')
    await v.inVault('tf2/P/P/P/x.txt', 'x')
    const before = fileIds()
    const { rc } = recorder()
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['tf/P/P'], target: 'tf', ctx, choice: 'merge', onChange })
    expect(r).toEqual({ moved: 1, total: 1, went: ['tf/P/P'], done: { choice: 'merge', items: 2, renamed: 1, merged: 1, kept: [] } })
    expect(await names(rc, d, 'tf')).toEqual(['P'])
    expect(await names(rc, d, 'tf/P')).toEqual(['P (1)', 'y.txt'])
    expect(await names(rc, d, 'tf/P/P (1)')).toEqual(['x.txt'])
    // v13.6 M2: the file first, then the folder.
    expect(list).toEqual([
      { kind: 'move', from: 'tf/P/P/y.txt', to: 'tf/P/y.txt', isDir: false },
      { kind: 'move', from: 'tf/P/P/P', to: 'tf/P/P (1)', isDir: true },
      { kind: 'remove', path: 'tf/P/P', isDir: true }
    ])
    const r2 = await moveVaultItems({ ...d, paths: ['tf2/P/P/P'], target: 'tf2/P', ctx, choice: 'merge' })
    expect(r2).toEqual({ moved: 1, total: 1, went: ['tf2/P/P/P'], done: { choice: 'merge', items: 1, renamed: 0, merged: 1, kept: [] } })
    expect(await names(rc, d, 'tf2/P')).toEqual(['P'])
    expect(await names(rc, d, 'tf2/P/P')).toEqual(['x.txt'])
    expect(fileIds()).toEqual(before)
  })

  it('a failure half way stops: what went stays, the rest stays in the folder, which is kept (no rmdir); the result says where', async () => {
    await v.inVault('h1/src/Album/a.txt', 'a')
    await v.inVault('h1/src/Album/b.txt', 'b')
    await v.inVault('h1/src/Album/c.txt', 'c')
    await v.inVault('h1/src/z.txt', 'z')
    await v.inVault('h1/dst/Album/k.txt', 'k')
    const before = fileIds()
    // v13.6 M2: z.txt (a file) goes first; then Album's files two at a time (pool 2): a.txt and b.txt are under way
    // together, b.txt fails, a.txt ends, c.txt never starts.
    const { rc, calls } = recorder((p, params) =>
      p === 'operations/movefile' && params.srcRemote === 'h1/src/Album/b.txt' ? Promise.reject(new Error('boom from rclone')) : undefined
    )
    const d = deps(rc, { pool: 2 })
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['h1/src/Album', 'h1/src/z.txt'], target: 'h1/dst', ctx, choice: 'merge', onChange })
    expect(r).toEqual({ moved: 1, total: 2, failed: { name: 'Album/b.txt', error: 'boom from rclone' }, went: ['h1/src/z.txt'], done: { choice: 'merge', items: 2, renamed: 0, merged: 0, kept: [] } })
    expect(await names(rc, d, 'h1/dst/Album')).toEqual(['a.txt', 'k.txt'])
    expect(await names(rc, d, 'h1/dst')).toEqual(['Album', 'z.txt'])
    expect(await names(rc, d, 'h1/src')).toEqual(['Album'])
    expect(await names(rc, d, 'h1/src/Album')).toEqual(['b.txt', 'c.txt'])
    expect(fileIds()).toEqual(before)
    expect(count(calls, 'operations/rmdir')).toBe(0)
    expect(calls.filter((c) => c.path === 'operations/movefile').map((c) => c.params.srcRemote)).toEqual(['h1/src/z.txt', 'h1/src/Album/a.txt', 'h1/src/Album/b.txt'])
    expect(list).toEqual([
      { kind: 'move', from: 'h1/src/z.txt', to: 'h1/dst/z.txt', isDir: false },
      { kind: 'move', from: 'h1/src/Album/a.txt', to: 'h1/dst/Album/a.txt', isDir: false }
    ])
    expect(new Set(forgets(calls))).toEqual(new Set(['h1/src', 'h1/dst', 'h1/src/Album', 'h1/dst/Album']))
  })

  it('a pending delete inside the target refuses a merge into it before anything moves', async () => {
    await v.inVault('p1/src/Album/a.txt', 'a')
    await v.inVault('p1/src/Album/sub/s.txt', 's')
    await v.inVault('p1/dst/Album/sub/t.txt', 't')
    const before = fileIds()
    const { rc, calls } = recorder()
    const d = deps(rc)
    const pending: ChangeContext = { ...ctx, pendingDeletes: [{ path: 'p1/dst/Album/sub' }] }
    await expect(moveVaultItems({ ...d, paths: ['p1/src/Album'], target: 'p1/dst', ctx: pending, choice: 'merge' })).rejects.toThrow(
      '옮기지 않았습니다. 옮길 수 없는 항목: Album/sub — 옮길 곳이 삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 옮겨 주세요.'
    )
    expect(writes(calls)).toEqual([])
    expect(await names(rc, d, 'p1/src/Album')).toEqual(['a.txt', 'sub'])
    expect(fileIds()).toEqual(before)
  })

  it('a refusal that comes up during the move (an upload into the folder) stops it there; the folder is kept', async () => {
    await v.inVault('p2/src/Album/a.txt', 'a')
    await v.inVault('p2/src/Album/b.txt', 'b')
    await v.inVault('p2/dst/Album/k.txt', 'k')
    let movefiles = 0
    const { rc, calls } = recorder((p) => {
      if (p === 'operations/movefile') movefiles++
      return undefined
    })
    const d = deps(rc)
    const upload = { id: 'u', direction: 'up', sources: ['C:\\pc\\b.txt'], target: 'p2/src/Album', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0 } as TransferBatch
    const liveCtx = (): ChangeContext => (movefiles >= 1 ? { ...ctx, batches: [upload] } : ctx)
    const r = await moveVaultItems({ ...d, paths: ['p2/src/Album'], target: 'p2/dst', ctx, liveCtx, choice: 'merge' })
    expect(r.moved).toBe(0)
    expect(r.went).toEqual([])
    expect(r.failed).toEqual({ name: 'Album/b.txt', error: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 옮겨 주세요.' })
    expect(await names(rc, d, 'p2/src/Album')).toEqual(['b.txt'])
    expect(await names(rc, d, 'p2/dst/Album')).toEqual(['a.txt', 'k.txt'])
    expect(count(calls, 'operations/rmdir')).toBe(0)
  })

  it('a merged folder holding something its listing does not show (a file not of the vault) is kept: rmdir refuses, nothing is lost', async () => {
    await v.inVault('kp/src/Album/a.txt', 'a')
    await v.inVault('kp/dst/Album/k.txt', 'k')
    // The folder's name on the disk, as crypt writes it (the answer is one string per argument).
    const enc = await v.daemon.rc<{ result: string | string[] }>('backend/command', { command: 'encode', fs: 'gcrypt:', arg: ['kp/src/Album'] })
    const stray = path.join(v.tmp, 'drive', 'vault', ...[enc.result].flat()[0].split('/'), 'stray.bin')
    fs.writeFileSync(stray, 'not encrypted')
    const { rc, calls } = recorder()
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['kp/src/Album'], target: 'kp/dst', ctx, choice: 'merge', onChange })
    expect(r).toEqual({ moved: 1, total: 1, went: ['kp/src/Album'], done: { choice: 'merge', items: 1, renamed: 0, merged: 1, kept: ['kp/src/Album'] } })
    expect(count(calls, 'operations/rmdir')).toBe(1)
    expect(fs.readFileSync(stray, 'utf8')).toBe('not encrypted')
    expect(await names(rc, d, 'kp/src')).toEqual(['Album'])
    expect(await names(rc, d, 'kp/dst/Album')).toEqual(['a.txt', 'k.txt'])
    expect(list).toEqual([{ kind: 'move', from: 'kp/src/Album/a.txt', to: 'kp/dst/Album/a.txt', isDir: false }])
  })

  it('review S1 / v13.6 M1: a name that appears in the destination during a merge is never replaced: rclone leaves both, the file goes under the next number', async () => {
    await v.inVault('r1m/src/Album/a.txt', 'a')
    await v.inVault('r1m/src/Album/b.txt', 'b from src')
    await v.inVault('r1m/dst/Album/k.txt', 'k')
    const before = fileIds()
    let intruded = false
    const { rc, calls } = recorder((p, params) => {
      // Right as the merge moves b.txt into r1m/dst/Album, something else puts a b.txt there.
      if (p === 'operations/movefile' && params.dstRemote === 'r1m/dst/Album/b.txt' && !intruded) {
        intruded = true
        return v.inVault('r1m/dst/Album/b.txt', 'put there meanwhile').then(() => v.daemon.rc(p, params))
      }
      return undefined
    })
    const d = deps(rc)
    const r = await moveVaultItems({ ...d, paths: ['r1m/src/Album'], target: 'r1m/dst', ctx, choice: 'merge' })
    expect(intruded).toBe(true)
    expect(r).toEqual({ moved: 1, total: 1, went: ['r1m/src/Album'], done: { choice: 'merge', items: 2, renamed: 1, merged: 1, kept: [] } })
    expect(await names(rc, d, 'r1m/dst/Album')).toEqual(['a.txt', 'b (1).txt', 'b.txt', 'k.txt'])
    // Every file there was is still there, and the one put there meanwhile too: nothing was replaced.
    const after = fileIds()
    expect(after.length).toBe(before.length + 1)
    for (const id of before) expect(after).toContain(id)
    expect(await deletes(d.group!)).toBe(0)
    expect(fileDeletes(calls)).toBe(0)
    const moves = calls.filter((c) => c.path === 'operations/movefile')
    expect(moves.map((c) => c.params.dstRemote)).toEqual(['r1m/dst/Album/a.txt', 'r1m/dst/Album/b.txt', 'r1m/dst/Album/b (1).txt'])
    for (const m of moves) expect(m.params._config).toEqual({ IgnoreExisting: true })
    // The real rclone's own word: the move onto the taken name renamed nothing; the others did.
    const renamesOf = (group: string): unknown => calls.find((c) => c.path === 'core/stats' && c.params.group === group)?.result?.renames
    expect(moves.map((m) => renamesOf(m.params._group))).toEqual([1, 0, 1])
    // No lookup before a file move (M1); after the one that renamed nothing, one look at its source, files only
    // (review S-1): still there, so the name was taken. Every group was dropped.
    expect(calls.filter((c) => c.path === 'operations/stat').map((c) => [c.params.remote, c.params.opt])).toEqual([['r1m/src/Album/b.txt', { filesOnly: true }]])
    expect(count(calls, 'core/stats-delete')).toBe(3)
  })

  it('review S-1: a file that moved while its group’s stats were lost (rclone came back: renames 0) is told as moved, not sent again', async () => {
    await v.inVault('s1r/src/a.txt', 'a')
    await v.inVault('s1r/src/b.txt', 'b')
    await v.inVault('s1r/dst/k.txt', 'k')
    const before = fileIds()
    // Every core/stats answers as a new rclone would for a group it never saw.
    const { rc, calls } = recorder((p) => (p === 'core/stats' ? Promise.resolve({ renames: 0, deletes: 0 }) : undefined))
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['s1r/src/a.txt', 's1r/src/b.txt'], target: 's1r/dst', ctx, choice: 'keepBoth', onChange })
    expect(r).toEqual({ moved: 2, total: 2, went: ['s1r/src/a.txt', 's1r/src/b.txt'], done: { choice: 'keepBoth', items: 2, renamed: 0, merged: 0, kept: [] } })
    expect(list).toHaveLength(2)
    expect(count(calls, 'operations/movefile')).toBe(2)
    // The real rclone's look at each moved source (files only) found nothing there.
    expect(calls.filter((c) => c.path === 'operations/stat').map((c) => c.result?.item ?? null)).toEqual([null, null])
    expect(await names(rc, d, 's1r/dst')).toEqual(['a.txt', 'b.txt', 'k.txt'])
    expect(await names(rc, d, 's1r/src')).toEqual([])
    expect(fileIds()).toEqual(before)
  })

  it('review S2: two picked folders merging into one folder share its taken names, so a lagging listing frees nothing', async () => {
    await v.inVault('e2/src/Photos/a.jpg', 'a1')
    await v.inVault('e2/src/photos/a.jpg', 'a2')
    await v.inVault('e2/dst/Photos/k.txt', 'k')
    const before = fileIds()
    let movedIn = false
    const { rc, calls } = recorder((p, params) => {
      if (p === 'operations/movefile' && String(params.dstRemote).startsWith('e2/dst/Photos/')) movedIn = true
      // Once something went in, Drive's listing of the folder lags: it still shows only what was there.
      if (p === 'operations/list' && params.remote === 'e2/dst/Photos' && movedIn) {
        return Promise.resolve({ list: [{ Name: 'k.txt', Path: 'e2/dst/Photos/k.txt', IsDir: false, Size: 1, ModTime: '' }] })
      }
      return undefined
    })
    const d = deps(rc)
    const r = await moveVaultItems({ ...d, paths: ['e2/src/Photos', 'e2/src/photos'], target: 'e2/dst', ctx, choice: 'merge' })
    expect(r).toEqual({ moved: 2, total: 2, went: ['e2/src/Photos', 'e2/src/photos'], done: { choice: 'merge', items: 2, renamed: 1, merged: 2, kept: [] } })
    expect(movedIn).toBe(true)
    // The second a.jpg is numbered from the folder's one set of names: a.jpg was never tried again.
    expect(calls.filter((c) => c.path === 'operations/movefile').map((c) => c.params.dstRemote)).toEqual(['e2/dst/Photos/a.jpg', 'e2/dst/Photos/a (1).jpg'])
    expect(count(calls, 'operations/stat')).toBe(0)
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
    movedIn = false
    expect(await names(rc, d, 'e2/dst/Photos')).toEqual(['a (1).jpg', 'a.jpg', 'k.txt'])
    expect(await names(rc, d, 'e2/src')).toEqual([])
  })

  it('review N1: the double folder is removed even when its first listing after the merge still shows what left it', async () => {
    await v.inVault('dd/Photos/Photos/a.jpg', 'a')
    let moves = 0
    let stale = 0
    const { rc, calls } = recorder((p, params) => {
      if (p === 'operations/movefile') moves++
      // The first look at the emptied folder still shows a.jpg (Drive catching up).
      if (p === 'operations/list' && params.remote === 'dd/Photos/Photos' && moves > 0 && stale === 0) {
        stale++
        return Promise.resolve({ list: [{ Name: 'a.jpg', Path: 'dd/Photos/Photos/a.jpg', IsDir: false, Size: 1, ModTime: '' }] })
      }
      return undefined
    })
    const d = deps(rc)
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...d, paths: ['dd/Photos/Photos'], target: 'dd', ctx, choice: 'merge', onChange, relistMs: 5 })
    expect(stale).toBe(1)
    expect(r).toEqual({ moved: 1, total: 1, went: ['dd/Photos/Photos'], done: { choice: 'merge', items: 1, renamed: 0, merged: 1, kept: [] } })
    expect(count(calls, 'operations/rmdir')).toBe(1)
    expect(list.at(-1)).toEqual({ kind: 'remove', path: 'dd/Photos/Photos', isDir: true })
    expect(await names(rc, d, 'dd/Photos')).toEqual(['a.jpg'])
    expect(choiceLine(r, 'dd')).toBe('‘dd’ 폴더에 합침: 1개 옮김')
  })

  it('review N1: a folder that still shows something that did not leave it is kept without waiting', async () => {
    await v.inVault('dk/src/Album/a.txt', 'a')
    await v.inVault('dk/dst/Album/k.txt', 'k')
    let moves = 0
    const { rc, calls } = recorder((p, params) => {
      if (p === 'operations/movefile') moves++
      if (p === 'operations/list' && params.remote === 'dk/src/Album' && moves > 0) {
        return Promise.resolve({ list: [{ Name: 'new.txt', Path: 'dk/src/Album/new.txt', IsDir: false, Size: 1, ModTime: '' }] })
      }
      return undefined
    })
    const r = await moveVaultItems({ ...deps(rc), paths: ['dk/src/Album'], target: 'dk/dst', ctx, choice: 'merge', relistMs: 60_000 })
    expect(r.done?.kept).toEqual(['dk/src/Album'])
    expect(count(calls, 'operations/rmdir')).toBe(0)
  })

  it('a numbered name that a rename could not use is refused before anything moves', async () => {
    const long = `${'가'.repeat(196)}.txt`
    const { rc, calls } = recorder((p, params) => {
      if (p !== 'operations/list') return undefined
      const entry = { Name: long, Path: `${params.remote}/${long}`, IsDir: false, Size: 1, ModTime: '' }
      return params.remote === 'L/src' || params.remote === 'L/dst' ? Promise.resolve({ list: [entry] }) : undefined
    })
    const d = deps(rc)
    await expect(moveVaultItems({ ...d, paths: [`L/src/${long}`], target: 'L/dst', ctx, choice: 'keepBoth' })).rejects.toThrow(MOVE_TEXT.noNumber(NAME_LONG))
    expect(writes(calls)).toEqual([])
  })
})

describe('with drive set (Ruling 13)', () => {
  const driveFor = (): { drive: NonNullable<MoveDeps['drive']>; renames: [string, string][] } => {
    const renames: [string, string][] = []
    const scratch = path.join(v.tmp, `xdrive-${++n}`)
    const real = (x: string): string => path.join(scratch, x.slice(3).replace(/\\/g, '/'))
    return {
      renames,
      drive: {
        letter: 'X:',
        rename: async (from, to) => {
          renames.push([from, to])
          fs.mkdirSync(path.dirname(real(from)), { recursive: true })
          fs.mkdirSync(real(from), { recursive: true })
          fs.mkdirSync(path.dirname(real(to)), { recursive: true })
          fs.renameSync(real(from), real(to))
        }
      }
    }
  }

  it('a folder rename and a folder move go through drive.rename with the X: paths and start no sync/move; files still use operations/movefile', async () => {
    await v.inVault('d1/F/a.txt', 'a')
    await v.inVault('d1/G/b.txt', 'b')
    await v.inVault('d1/f.txt', 'f')
    await v.inVault('d1/dest/k.txt', 'k')
    const { rc, calls } = recorder()
    const { drive, renames } = driveFor()
    const d = deps(rc, { drive })
    expect(await renameVaultItem({ ...d, path: 'd1/F', isDir: true, newName: 'F2', ctx })).toEqual({ path: 'd1/F2' })
    expect(renames).toEqual([['X:\\d1\\F', 'X:\\d1\\F2']])
    expect(await moveVaultItems({ ...d, paths: ['d1/G', 'd1/f.txt'], target: 'd1/dest', ctx })).toEqual({ moved: 2, total: 2, went: ['d1/G', 'd1/f.txt'] })
    expect(renames[1]).toEqual(['X:\\d1\\G', 'X:\\d1\\dest\\G'])
    expect(renames.length).toBe(2)
    expect(count(calls, 'sync/move')).toBe(0)
    expect(count(calls, 'operations/movefile')).toBe(1)
    expect(count(calls, 'fscache/clear')).toBe(2)
    expect(await names(rc, d, 'd1/dest')).toEqual(['f.txt', 'k.txt'])
  })

  it('a drive.rename failure is worded as a failed rename', async () => {
    await v.inVault('d3/F/a.txt', 'a')
    const { rc } = recorder()
    const d = deps(rc, { drive: { letter: 'X:', rename: async () => Promise.reject(new Error('EPERM: busy')) } })
    await expect(renameVaultItem({ ...d, path: 'd3/F', isDir: true, newName: 'F2', ctx })).rejects.toThrow('이름을 바꾸지 못했습니다: EPERM: busy')
  })

  it('a folder rename that only changes letter case or Unicode form never calls drive.rename: sync/move + fscache/clear', async () => {
    await v.inVault('d4/Photos/a.txt', 'a')
    await v.inVault('d4/Café/b.txt', 'b')
    const before = fileIds()
    const { rc, calls } = recorder()
    const { drive, renames } = driveFor()
    const d = deps(rc, { drive })
    expect(await renameVaultItem({ ...d, path: 'd4/Photos', isDir: true, newName: 'photos', ctx })).toEqual({ path: 'd4/photos' })
    expect(await renameVaultItem({ ...d, path: 'd4/Café', isDir: true, newName: 'Café', ctx })).toEqual({ path: 'd4/Café' })
    expect(renames).toEqual([])
    expect(count(calls, 'sync/move')).toBe(2)
    expect(count(calls, 'fscache/clear')).toBe(2)
    expect((await names(rc, d, 'd4')).map((x) => x.normalize('NFC'))).toEqual(['Café', 'photos'])
    expect(fileIds()).toEqual(before)
  })

  it('a folder whose name holds a character Windows forbids goes through drive.rename too, by the names X: shows (v13 A1)', async () => {
    await v.inVault('d2/F/a.txt', 'a')
    await v.inVault('d2/a?b/c.txt', 'c')
    const { rc, calls } = recorder()
    const { drive, renames } = driveFor()
    const d = deps(rc, { drive })
    // What the drive shows for such a character: U+F000 + its code (measured in a sandbox mount).
    const x = (ch: string): string => String.fromCharCode(0xf000 + ch.charCodeAt(0))
    expect(await renameVaultItem({ ...d, path: 'd2/F', isDir: true, newName: 'a:b', ctx })).toEqual({ path: 'd2/a:b' })
    expect(await renameVaultItem({ ...d, path: 'd2/a?b', isDir: true, newName: 'd|e', ctx })).toEqual({ path: 'd2/d|e' })
    expect(renames).toEqual([
      ['X:\\d2\\F', `X:\\d2\\a${x(':')}b`],
      [`X:\\d2\\a${x('?')}b`, `X:\\d2\\d${x('|')}e`]
    ])
    expect(count(calls, 'sync/move')).toBe(0)
    expect(count(calls, 'fscache/clear')).toBe(2)
  })

  it('with drive set but a name the app does not follow onto X: (a device name), the folder goes by sync/move + fscache/clear', async () => {
    await v.inVault('d5/F/a.txt', 'a')
    const before = fileIds()
    const { rc, calls } = recorder()
    const { drive, renames } = driveFor()
    const d = deps(rc, { drive })
    expect(await renameVaultItem({ ...d, path: 'd5/F', isDir: true, newName: 'nul', ctx })).toEqual({ path: 'd5/nul' })
    expect(renames).toEqual([])
    expect(count(calls, 'sync/move')).toBe(1)
    expect(count(calls, 'fscache/clear')).toBe(1)
    expect(await names(rc, d, 'd5')).toEqual(['nul'])
    expect(fileIds()).toEqual(before)
  })
})

describe('reasons that reach the user', () => {
  it('an operations/fsinfo failure is framed: 이름을 바꾸지 못했습니다 for a rename, 옮기지 못했습니다 for a move; a refusal is not', async () => {
    await v.inVault('w3/a.txt', 'a')
    await v.inVault('w3/t/k.txt', 'k')
    const { rc } = recorder((p) => (p === 'operations/fsinfo' ? Promise.reject(new Error('could not fetch token: invalid_grant')) : undefined))
    const d = deps(rc)
    await expect(renameVaultItem({ ...d, path: 'w3/a.txt', isDir: false, newName: 'b.txt', ctx })).rejects.toThrow('이름을 바꾸지 못했습니다: could not fetch token: invalid_grant')
    await expect(moveVaultItems({ ...d, paths: ['w3/a.txt'], target: 'w3/t', ctx })).rejects.toThrow('옮기지 못했습니다: could not fetch token: invalid_grant')
    // A refusal is a sentence of its own.
    const plain = recorder()
    const e = await moveVaultItems({ ...deps(plain.rc), paths: ['w3/a.txt'], target: 'w3', ctx }).catch((x) => x as Error)
    expect((e as Error).message).toBe(MOVE_TEXT.samePlace)
    const lacking = recorder((p) => (p === 'operations/fsinfo' ? Promise.resolve({ Features: { Move: true, DirMove: false } }) : undefined))
    const f = await renameVaultItem({ ...deps(lacking.rc), path: 'w3/a.txt', isDir: false, newName: 'b.txt', ctx }).catch((x) => x as Error)
    expect((f as Error).message).toBe(MOVE_TEXT.noServerMove)
  })

  it('a rejected operations/fsinfo goes through withoutIds', async () => {
    await v.inVault('w1/a.txt', 'a')
    await v.inVault('w1/t/k.txt', 'k')
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123'
    const { rc } = recorder((p) => (p === 'operations/fsinfo' ? Promise.reject(new Error(`couldn't find root: file ${id} not found`)) : undefined))
    const d = deps(rc)
    for (const run of [
      () => renameVaultItem({ ...d, path: 'w1/a.txt', isDir: false, newName: 'b.txt', ctx }),
      () => moveVaultItems({ ...d, paths: ['w1/a.txt'], target: 'w1/t', ctx })
    ]) {
      const e = await run().catch((x) => x as Error)
      expect(e).toBeInstanceOf(Error)
      expect((e as Error).message).toContain('file … not found')
      expect((e as Error).message).not.toContain(id)
    }
  })

  // v12 (B22): what was sent to rclone may have gone half way; the remembered listings are dropped after a failure too.
  describe('tidying after a failure', () => {
    const forgets = (calls: Call[]): string[] => calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir as string)
    const failingDirMove = (p: string): Promise<unknown> | undefined =>
      p === 'sync/move' ? Promise.resolve({ jobid: 7 }) : p === 'job/status' ? Promise.resolve({ finished: true, success: false, error: 'quota exceeded' }) : undefined

    it('a folder rename that fails still forgets its folder and clears the Fs memory, and the reason is the rename\'s', async () => {
      await v.inVault('t1/F/a.txt', 'a')
      const { rc, calls } = recorder(failingDirMove)
      await expect(renameVaultItem({ ...deps(rc), path: 't1/F', isDir: true, newName: 'F2', ctx })).rejects.toThrow('이름을 바꾸지 못했습니다: quota exceeded')
      expect(forgets(calls)).toEqual(['t1'])
      expect(count(calls, 'fscache/clear')).toBe(1)
    })

    it('a file rename that fails forgets its folder and leaves the Fs memory alone', async () => {
      await v.inVault('t2/a.txt', 'a')
      const { rc, calls } = recorder((p) => (p === 'operations/movefile' ? Promise.reject(new Error('boom')) : undefined))
      await expect(renameVaultItem({ ...deps(rc), path: 't2/a.txt', isDir: false, newName: 'b.txt', ctx })).rejects.toThrow('이름을 바꾸지 못했습니다: boom')
      expect(forgets(calls)).toEqual(['t2'])
      expect(count(calls, 'fscache/clear')).toBe(0)
    })

    it('a move whose very first item fails forgets both folders (a folder: the Fs memory too)', async () => {
      await v.inVault('t3/src/F/a.txt', 'a')
      await v.inVault('t3/dst/k.txt', 'k')
      const { rc, calls } = recorder(failingDirMove)
      const r = await moveVaultItems({ ...deps(rc), paths: ['t3/src/F'], target: 't3/dst', ctx })
      expect(r).toEqual({ moved: 0, total: 1, failed: { name: 'F', error: 'quota exceeded' }, went: [] })
      expect(forgets(calls)).toEqual(['t3/src', 't3/dst'])
      expect(count(calls, 'fscache/clear')).toBe(1)
    })

    it('a move that fails at its second item, a folder, after one file went: both folders forgotten, the Fs memory cleared', async () => {
      await v.inVault('t4/src/a.txt', 'a')
      await v.inVault('t4/src/G/g.txt', 'g')
      await v.inVault('t4/dst/k.txt', 'k')
      const { rc, calls } = recorder(failingDirMove)
      const d = deps(rc)
      const r = await moveVaultItems({ ...d, paths: ['t4/src/a.txt', 't4/src/G'], target: 't4/dst', ctx })
      expect(r).toEqual({ moved: 1, total: 2, failed: { name: 'G', error: 'quota exceeded' }, went: ['t4/src/a.txt'] })
      expect(forgets(calls)).toEqual(['t4/src', 't4/dst'])
      expect(count(calls, 'fscache/clear')).toBe(1)
      expect(await names(rc, d, 't4/dst')).toEqual(['a.txt', 'k.txt'])
    })

    it('nothing is forgotten when nothing was sent (a refusal before any move)', async () => {
      await v.inVault('t5/src/a.txt', 'a')
      const { rc, calls } = recorder()
      await expect(moveVaultItems({ ...deps(rc), paths: ['t5/src/a.txt'], target: 't5/none', ctx })).rejects.toThrow(MOVE_TEXT.targetGone)
      expect(forgets(calls)).toEqual([])
      expect(count(calls, 'fscache/clear')).toBe(0)
    })
  })

  it('a folder move that fails without a reason says so in Korean', async () => {
    await v.inVault('w2/F/a.txt', 'a')
    const { rc } = recorder((p) => (p === 'sync/move' ? Promise.resolve({ jobid: 7 }) : p === 'job/status' ? Promise.resolve({ finished: true, success: false, error: '' }) : undefined))
    const d = deps(rc)
    await expect(renameVaultItem({ ...d, path: 'w2/F', isDir: true, newName: 'F2', ctx })).rejects.toThrow('이름을 바꾸지 못했습니다: rclone 이 사유를 알려 주지 않았습니다')
  })
})
