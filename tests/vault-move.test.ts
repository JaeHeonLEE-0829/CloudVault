// Renaming and moving vault items against a real rclone (openVault): same file ids, nothing deleted, refusals before any move.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openVault, type VaultFixture } from './transfer-fixture'
import { moveVaultItems, movesInside, renameVaultItem, type MoveDeps } from '../src/main/vault/move'
import { MOVE_TEXT, type ChangeContext } from '../src/main/vault/changeRules'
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
type Call = { path: string; params: Record<string, any> }
/** A recording rc; `fake` may answer (or throw) for a path instead of rclone. */
function recorder(fake?: (path: string, params: Record<string, any>) => Promise<unknown> | undefined): { rc: RcCaller; calls: Call[] } {
  const calls: Call[] = []
  const rc: RcCaller = async (p, params = {}) => {
    calls.push({ path: p, params })
    const f = fake?.(p, params)
    if (f !== undefined) return f as any
    return v.daemon.rc(p, params)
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
    expect(r).toEqual({ moved: 1, total: 1 })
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
    expect(r).toEqual({ moved: 3, total: 3 })
    expect(await names(rc, d, 'm1/src')).toEqual([])
    expect(await names(rc, d, 'm1/dst')).toEqual(['Dir', 'a.txt', 'b.txt', 'z.txt'])
    expect(await names(rc, d, 'm1/dst/Dir')).toEqual(['c.txt'])
    expect(fileIds()).toEqual(before)
    expect(await deletes(d.group!)).toBe(0)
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
    const d = deps(rc)
    const r = await moveVaultItems({ ...d, paths: ['m5/src/a.txt', 'm5/src/b.txt', 'm5/src/c.txt'], target: 'm5/dst', ctx })
    expect(r.moved).toBe(1)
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
    expect(r).toEqual({ moved: 3, total: 3 })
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
    expect(await moveVaultItems({ ...deps(rc), paths: ['p2/src/a.txt'], target: 'p2/dst', ctx, onProgress })).toEqual({ moved: 1, total: 1 })
    expect(await moveVaultItems({ ...deps(rc), paths: ['p2/src/Dir'], target: 'p2/dst', ctx, onProgress })).toEqual({ moved: 1, total: 1 })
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
      ...deps(rc),
      paths: ['p3/src/a.txt', 'p3/src/b.txt', 'p3/src/c.txt'],
      target: 'p3/dst',
      ctx,
      onProgress: (done, total) => seen.push([done, total])
    })
    expect(r.moved).toBe(1)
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
    expect(r).toEqual({ moved: 2, total: 2 })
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
    expect(await moveVaultItems({ ...d, paths: ['d1/G', 'd1/f.txt'], target: 'd1/dest', ctx })).toEqual({ moved: 2, total: 2 })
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
      expect(r).toEqual({ moved: 0, total: 1, failed: { name: 'F', error: 'quota exceeded' } })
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
      expect(r).toEqual({ moved: 1, total: 2, failed: { name: 'G', error: 'quota exceeded' } })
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
