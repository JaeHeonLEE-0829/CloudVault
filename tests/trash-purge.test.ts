// Deleting for good out of the Drive trash (v12.4). The fake rc is a small model of what the real Drive did in the
// experiment (raw/2026-12-05-v12.4/v12.4-report.md): a trashed-only view shows trashed files and every folder, a
// by-name call takes the first of equal names, rmdir answers ok without deleting a folder that still holds something.
import { expect, it, describe, vi } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import {
  ProtectedRemoteError,
  buildTrashPurgeDir,
  buildTrashPurgeFile,
  buildTrashPurgeInside,
  buildTrashPurgeRename,
  buildTrashPurgeRenamed,
  purgeTempName,
  trashPurgeDriveFs,
  trashPurgeFs
} from '../src/main/rclone/commands'
import { PURGE_ERROR, PURGE_REFUSAL, TrashPurger, purgeLogLine, purgePlan, purgeReason, purgeRefusal, type PurgerDeps } from '../src/main/vault/purge'
import { screenError } from '../src/main/vault/restore'
import { RESTORE_REFUSAL, type RestoreContext } from '../src/main/vault/trash'
import type { PurgeRequest, TrashEntry } from '../src/shared/types'

const SRC = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
const P = '1ParentParentParentParent001'
const A = '1FileAAAAAAAAAAAAAAAAAAAA001'
const B = '1FileBBBBBBBBBBBBBBBBBBBB002'
const D = '1DirDDDDDDDDDDDDDDDDDDDDD003'
const E = '1DirEEEEEEEEEEEEEEEEEEEEE004'
const IN = '1InsideInsideInsideInside005'
const o = { ...SRC, nonce: 'cv-1', protectedRemotes: ['mega'] }

describe('the builders of a delete for good', () => {
  const view = 'gcrypt,remote="gdrive,trashed_only,use_trash=false,description=cv-1,root_folder_id=1ParentParentParentParent001:":'
  const raw = 'gdrive,trashed_only,use_trash=false,description=cv-1,root_folder_id=1ParentParentParentParent001:'

  it('the strings are the ones the experiment proved', () => {
    expect(trashPurgeFs({ ...o, dirId: P })).toBe(view)
    expect(trashPurgeDriveFs({ ...o, dirId: P })).toBe(raw)
    expect(purgeTempName('cv-1')).toBe('cvpurge-cv-1')
    expect(buildTrashPurgeFile({ ...o, dirId: P, name: '사진 1.jpg' })).toEqual({ path: 'operations/deletefile', params: { fs: view, remote: '사진 1.jpg' } })
    expect(buildTrashPurgeRename({ ...o, dirId: P, fileId: A })).toEqual({
      path: 'backend/command',
      params: { command: 'moveid', fs: `gdrive,trashed_only,root_folder_id=${P}:`, arg: [A, `gdrive,trashed_only,root_folder_id=${P}:cvpurge-cv-1`] }
    })
    expect(buildTrashPurgeRenamed({ ...o, dirId: P })).toEqual({ path: 'operations/deletefile', params: { fs: raw, remote: 'cvpurge-cv-1' } })
    const inside = `gdrive,trashed_only,use_trash=false,description=cv-1,root_folder_id=${D}:`
    expect(buildTrashPurgeInside({ ...o, dirId: D })).toEqual([
      { path: 'operations/delete', params: { fs: inside, _async: true } },
      { path: 'operations/rmdirs', params: { fs: inside, remote: '', leaveRoot: true, _async: true } }
    ])
    expect(buildTrashPurgeDir({ ...o, dirId: P, name: '폴더' })).toEqual({ path: 'operations/rmdir', params: { fs: view, remote: '폴더' } })
  })

  it('never a purge, never without trashed_only, never into the trash', () => {
    const all = [
      buildTrashPurgeFile({ ...o, dirId: P, name: 'a' }),
      buildTrashPurgeRenamed({ ...o, dirId: P }),
      ...buildTrashPurgeInside({ ...o, dirId: D }),
      buildTrashPurgeDir({ ...o, dirId: P, name: 'a' })
    ]
    for (const c of all) {
      expect(c.path).not.toBe('operations/purge')
      expect(String(c.params.fs)).toContain('trashed_only,use_trash=false,')
      expect(String(c.params.fs)).toMatch(/root_folder_id=[A-Za-z0-9_-]+:/)
    }
  })

  it('refuses what is not an id, a name inside one folder, a nonce, or a writable remote', () => {
    const bad: (() => unknown)[] = [
      () => trashPurgeFs({ ...o, dirId: 'x:y' }),
      () => trashPurgeFs({ ...o, dirId: '' }),
      () => trashPurgeFs({ ...o, dirId: P, nonce: 'a,b' }),
      () => trashPurgeFs({ ...o, dirId: P, protectedRemotes: ['gdrive'] }),
      () => trashPurgeFs({ ...o, dirId: P, protectedRemotes: ['GCRYPT'] }),
      () => trashPurgeFs({ ...o, dirId: P, driveRemote: 'g"x' }),
      () => buildTrashPurgeFile({ ...o, dirId: P, name: 'a/b' }),
      () => buildTrashPurgeFile({ ...o, dirId: P, name: '' }),
      () => buildTrashPurgeFile({ ...o, dirId: P, name: '..' }),
      () => buildTrashPurgeDir({ ...o, dirId: P, name: 'a/b' }),
      () => buildTrashPurgeDir({ ...o, dirId: P, name: '.' }),
      () => buildTrashPurgeRename({ ...o, dirId: P, fileId: 'a b' }),
      () => buildTrashPurgeRename({ ...o, dirId: P, fileId: A, protectedRemotes: ['gdrive'] }),
      () => buildTrashPurgeRenamed({ ...o, dirId: '../x' }),
      () => buildTrashPurgeInside({ ...o, dirId: '' }),
      () => purgeTempName('a b')
    ]
    for (const b of bad) expect(b).toThrow(ProtectedRemoteError)
  })
})

const line = (id: string, name: string, x: Partial<TrashEntry> = {}): TrashEntry => ({ id, name, isDir: false, size: 10, modTime: '2026-12-01T00:00:00Z', live: false, ...x })

describe('purgePlan: the look right before a delete', () => {
  it('a file whose name is there once goes by name', () => {
    expect(purgePlan([line(A, 'a.txt'), line(B, 'b.txt')], { id: A, isDir: false })).toEqual({ ok: true, entry: line(A, 'a.txt'), how: 'name' })
  })
  it('a file whose name is there twice (or is a folder name too) goes by a rename by id', () => {
    expect(purgePlan([line(A, 'a.txt'), line(B, 'a.txt')], { id: A, isDir: false })).toMatchObject({ ok: true, how: 'rename' })
    expect(purgePlan([line(A, 'a'), line(D, 'a', { isDir: true, live: true })], { id: A, isDir: false })).toMatchObject({ ok: true, how: 'rename' })
  })
  it('a trashed folder whose name is there once is emptied and removed', () => {
    expect(purgePlan([line(D, '폴더', { isDir: true }), line(A, 'a.txt')], { id: D, isDir: true })).toMatchObject({ ok: true, how: 'folder' })
  })
  it('a folder whose name is there twice is not deleted: two in the trash, a live one beside it, or a file of that name', () => {
    const dup = { ok: false, reason: PURGE_ERROR.duplicate }
    expect(PURGE_ERROR.duplicate).toBe('같은 이름이 여럿이라 지금은 완전히 지울 수 없습니다. Google Drive 휴지통에서 지워 주세요.')
    expect(purgePlan([line(D, 'x', { isDir: true }), line(E, 'x', { isDir: true })], { id: D, isDir: true })).toEqual(dup)
    expect(purgePlan([line(D, 'x', { isDir: true }), line(E, 'x', { isDir: true, live: true })], { id: D, isDir: true })).toEqual(dup)
    expect(purgePlan([line(D, 'x', { isDir: true }), line(A, 'x')], { id: D, isDir: true })).toEqual(dup)
  })
  it('the three conditions: still in that folder’s trash, not live, the same kind', () => {
    expect(purgePlan([line(B, 'b.txt')], { id: A, isDir: false })).toEqual({ ok: false, reason: PURGE_ERROR.gone })
    expect(purgePlan([], { id: A, isDir: false })).toEqual({ ok: false, reason: PURGE_ERROR.gone })
    expect(purgePlan([line(D, 'x', { isDir: true, live: true })], { id: D, isDir: true })).toEqual({ ok: false, reason: PURGE_ERROR.live })
    expect(purgePlan([line(D, 'x', { isDir: true })], { id: D, isDir: false })).toEqual({ ok: false, reason: PURGE_ERROR.kind })
    expect(purgePlan([line(A, 'x')], { id: A, isDir: true })).toEqual({ ok: false, reason: PURGE_ERROR.kind })
  })
})

describe('purgeRefusal: the rules of a restore, in a delete’s words', () => {
  const ctx = (x: Partial<RestoreContext & { purging: boolean }> = {}): RestoreContext & { purging: boolean } => ({
    migrationBusy: false, verifyRunning: false, batches: [], pendingDeletes: [], restoring: false, purging: false, ...x
  })
  it('nothing in the way', () => expect(purgeRefusal('a/b.txt', ctx())).toBeNull())
  it('each rule of RESTORE_REFUSAL refuses, with its own sentence', () => {
    expect(purgeRefusal('', ctx())).toBe(PURGE_REFUSAL.badPath)
    expect(purgeRefusal('a', ctx({ migrationBusy: true }))).toBe(PURGE_REFUSAL.busy)
    expect(purgeRefusal('a', ctx({ verifyRunning: true }))).toBe(PURGE_REFUSAL.busy)
    expect(purgeRefusal('a', ctx({ transfersUnknown: true }))).toBe(PURGE_REFUSAL.transfersUnknown)
    expect(purgeRefusal('a/b', ctx({ pendingDeletes: [{ id: 'd1', path: 'a', name: 'a', isDir: true, at: 0, until: 1 } as never] }))).toBe(PURGE_REFUSAL.pendingDelete)
    expect(purgeRefusal('a', ctx({ restoring: true }))).toBe(PURGE_REFUSAL.restoring)
    expect(purgeRefusal('a', ctx({ purging: true }))).toBe(PURGE_REFUSAL.running)
    expect(PURGE_REFUSAL.running).toBe('다른 것을 지우는 중입니다. 끝난 뒤에 다시 눌러 주세요.')
  })
  it('every sentence of RESTORE_REFUSAL has one here, and none says 되살', () => {
    expect(Object.keys(PURGE_REFUSAL).sort()).toEqual([...Object.keys(RESTORE_REFUSAL).filter((k) => k !== 'running'), 'restoring', 'running'].sort())
    for (const k of ['badPath', 'busy', 'transfersUnknown', 'transfer', 'pendingDelete', 'running'] as const) expect(PURGE_REFUSAL[k]).not.toContain('되살')
  })
})

it('the log line holds counts and time only', () => {
  expect(purgeLogLine(3, 2, 1234)).toBe('휴지통 완전 삭제: 3개 요청, 2개 지움 (1234ms)')
})

it('purgeReason: a folder that is not empty yet gets its sentence, ids are hidden, a known cause keeps its sentence', () => {
  expect(purgeReason('directory not empty')).toBe(PURGE_ERROR.notEmpty)
  expect(purgeReason(`googleapi: Error 500 for ${A}`)).not.toContain(A)
  expect(purgeReason('')).toBe(PURGE_ERROR.noReason)
})

// ---- the purger against a small model of the trash ----

type Node = { id: string; parent: string; name: string; isDir: boolean; trashed: boolean; size: number }
type Call = [string, Record<string, any> | undefined]

function world(nodes: Node[], x: { rmdirLies?: boolean; statOther?: boolean; failDelete?: string } = {}) {
  const calls: Call[] = []
  const rootOf = (fs: unknown): string => /root_folder_id=([A-Za-z0-9_-]+):/.exec(String(fs))?.[1] ?? ''
  const isRaw = (fs: unknown): boolean => !String(fs).startsWith('gcrypt,')
  const under = (id: string): Node[] => nodes.filter((n) => n.parent === id).flatMap((n) => [n, ...under(n.id)])
  const drop = (n: Node): void => void nodes.splice(nodes.indexOf(n), 1)
  const rc = (async (path: string, p?: Record<string, any>) => {
    calls.push([path, p])
    const root = rootOf(p?.fs)
    const trashedOnly = String(p?.fs).includes('trashed_only')
    switch (path) {
      case 'operations/list': {
        const pool = p?.opt?.recurse ? under(root) : nodes.filter((n) => n.parent === root)
        const seen = pool.filter((n) => (n.isDir ? (trashedOnly ? true : !n.trashed) : trashedOnly ? n.trashed : !n.trashed))
        return { list: seen.filter((n) => !p?.opt?.dirsOnly || n.isDir).map((n) => ({ ID: n.id, Name: n.name, Path: n.name, IsDir: n.isDir, Size: n.isDir ? -1 : n.size, ModTime: '2026-12-01T00:00:00Z' })) }
      }
      case 'operations/stat': {
        const hit = nodes.filter((n) => n.parent === root && n.name === p?.remote && !n.isDir && n.trashed)
        const n = x.statOther ? hit[1] ?? nodes.find((m) => m.id !== hit[0]?.id) : hit[0]
        return { item: n ? { ID: n.id, Name: n.name, IsDir: n.isDir, Size: n.size } : null }
      }
      case 'operations/deletefile': {
        if (x.failDelete) throw new Error(x.failDelete)
        const n = nodes.find((m) => m.parent === root && m.name === p?.remote && !m.isDir && m.trashed)
        if (!n) throw new Error('object not found')
        drop(n)
        return {}
      }
      case 'backend/command': {
        const n = nodes.find((m) => m.id === p?.arg[0])
        if (!n) throw new Error("couldn't find id")
        n.name = String(p?.arg[1]).split(':').pop() as string
        return { result: null }
      }
      case 'operations/delete':
        for (const n of under(root).filter((m) => !m.isDir && m.trashed)) drop(n)
        return { jobid: 1 }
      case 'operations/rmdirs': {
        // As the real Drive did: rclone finds a folder by its name, so of two folders of one name a pass takes one.
        const dirs = under(root).filter((m) => m.isDir)
        const first = (n: Node): boolean => dirs.find((m) => m.parent === n.parent && m.name === n.name) === n
        for (const n of dirs.filter(first).reverse()) if (under(n.id).length === 0) drop(n)
        return { jobid: 2 }
      }
      case 'job/status':
        return { finished: true, success: true, error: '' }
      case 'operations/rmdir': {
        // As rclone: the first folder of that name; ok without deleting when it still holds something.
        const n = nodes.find((m) => m.parent === root && m.name === p?.remote && m.isDir)
        if (n && under(n.id).length === 0 && !x.rmdirLies) drop(n)
        return {}
      }
      default:
        throw new Error(`unexpected call ${path}`)
    }
    void isRaw
  }) as RcCaller
  return { rc, calls, nodes }
}

const destructive = (calls: Call[]): string[] => calls.map((c) => c[0]).filter((p) => !/^operations\/(list|stat)$|^job\/status$/.test(p))

function purger(w: ReturnType<typeof world>, x: Partial<PurgerDeps> = {}) {
  const removed: string[] = []
  const logged: string[] = []
  let n = 0
  const p = new TrashPurger({
    rc: () => w.rc,
    source: async () => SRC,
    protectedRemotes: async () => ['mega'],
    refusal: () => null,
    log: { remove: (id: string) => void removed.push(id) },
    appLog: (l) => void logged.push(l),
    nonce: () => `n${++n}`,
    now: () => 1000,
    pollMs: 1,
    ...x
  })
  return { p, removed, logged }
}

const f = (id: string, name: string, x: Partial<Node> = {}): Node => ({ id, parent: P, name, isDir: false, trashed: true, size: 10, ...x })
const req = (...items: PurgeRequest['items']): PurgeRequest => ({ parentId: P, dir: '사진', items })

describe('TrashPurger', () => {
  it('one file with a name of its own: looked at, asked by name, deleted, looked at again', async () => {
    const w = world([f(A, 'a.txt'), f(B, 'b.txt', { size: 7 }), f('1LiveLiveLiveLiveLiveLive0006', 'a.txt', { trashed: false })])
    const { p, removed, logged } = purger(w)
    const r = await p.purge(req({ id: A, isDir: false, name: 'a.txt' }))
    expect(r).toEqual({ requested: 1, done: 1, failed: 0, doneIds: [A], bytes: 10 })
    expect(w.nodes.map((n) => n.id)).toEqual([B, '1LiveLiveLiveLiveLiveLive0006'])
    const paths = w.calls.map((c) => c[0])
    expect(paths).toEqual(['operations/list', 'operations/list', 'operations/stat', 'operations/deletefile', 'operations/list', 'operations/list'])
    const del = w.calls[3][1]
    expect(del).toEqual({ fs: `gcrypt,remote="gdrive,trashed_only,use_trash=false,description=n1,root_folder_id=${P}:":`, remote: 'a.txt' })
    expect(w.calls[2][1]?.fs).toBe(del?.fs)
    expect(removed).toEqual([A])
    expect(logged).toEqual(['휴지통 완전 삭제: 1개 요청, 1개 지움 (0ms)'])
    expect(p.running()).toBeNull()
  })

  it('two trashed files of one name: only the chosen one goes (renamed by its id first)', async () => {
    const w = world([f(B, 'a.txt'), f(A, 'a.txt')])
    const { p } = purger(w)
    const r = await p.purge(req({ id: A, isDir: false, name: 'a.txt' }))
    expect(r.done).toBe(1)
    expect(w.nodes.map((n) => n.id)).toEqual([B])
    expect(destructive(w.calls)).toEqual(['backend/command', 'operations/deletefile'])
    const [rename, del] = w.calls.filter((c) => destructive([c]).length > 0)
    expect(rename[1]?.arg[0]).toBe(A)
    expect(del[1]).toEqual({ fs: `gdrive,trashed_only,use_trash=false,description=n1,root_folder_id=${P}:`, remote: 'cvpurge-n1' })
  })

  it('a trashed folder: its files, its folders, then itself — and nothing beside it', async () => {
    const w = world([
      f(D, '폴더', { isDir: true }),
      f(IN, 'x.bin', { parent: D }),
      f(E, 'sub', { parent: D, isDir: true }),
      f('1DeepDeepDeepDeepDeepDeep0007', 'y.bin', { parent: E }),
      f(A, 'a.txt')
    ])
    const { p } = purger(w)
    const r = await p.purge(req({ id: D, isDir: true, name: '폴더' }))
    expect(r).toEqual({ requested: 1, done: 1, failed: 0, doneIds: [D] })
    expect(w.nodes.map((n) => n.id)).toEqual([A])
    expect(destructive(w.calls)).toEqual(['operations/delete', 'operations/rmdirs', 'operations/rmdir'])
    const inside = `gdrive,trashed_only,use_trash=false,description=n1,root_folder_id=${D}:`
    expect(w.calls.find((c) => c[0] === 'operations/delete')?.[1]?.fs).toBe(inside)
    expect(w.calls.find((c) => c[0] === 'operations/rmdir')?.[1]).toEqual({ fs: `gcrypt,remote="gdrive,trashed_only,use_trash=false,description=n1,root_folder_id=${P}:":`, remote: '폴더' })
  })

  it('a trashed folder that holds folders of one name is emptied in passes, each by a string rclone has not seen', async () => {
    const w = world([
      f(D, '폴더', { isDir: true }),
      f(E, 'sub', { parent: D, isDir: true }),
      f('1SubTwoSubTwoSubTwoSubTwo009', 'sub', { parent: D, isDir: true }),
      f('1SubThreeSubThreeSubThree010', 'sub', { parent: D, isDir: true }),
      f(IN, 'x.bin', { parent: E }),
      f(A, 'a.txt')
    ])
    const r = await purger(w).p.purge(req({ id: D, isDir: true, name: '폴더' }))
    expect(r).toEqual({ requested: 1, done: 1, failed: 0, doneIds: [D] })
    expect(w.nodes.map((n) => n.id)).toEqual([A])
    expect(destructive(w.calls)).toEqual(['operations/delete', 'operations/rmdirs', 'operations/rmdirs', 'operations/rmdirs', 'operations/rmdir'])
    const passes = w.calls.filter((c) => c[0] === 'operations/rmdirs').map((c) => String(c[1]?.fs))
    expect(new Set(passes).size).toBe(3)
    for (const fs of passes) expect(fs).toMatch(new RegExp(`^gdrive,trashed_only,use_trash=false,description=n\\d+,root_folder_id=${D}:$`))
  })

  it('passes that take nothing more end: the folder stays and is not called deleted', async () => {
    const w = world([f(D, '폴더', { isDir: true }), f(E, 'sub', { parent: D, isDir: true }), f(IN, 'live.bin', { parent: E, trashed: false })])
    const r = await purger(w).p.purge(req({ id: D, isDir: true, name: '폴더' }))
    expect(r).toEqual({ requested: 1, done: 0, failed: 1, doneIds: [], reason: PURGE_ERROR.notVerified })
    expect(w.calls.filter((c) => c[0] === 'operations/rmdirs')).toHaveLength(2)
    expect(w.nodes).toHaveLength(3)
  })

  it('a folder rclone says ok about but that is still there is not called deleted', async () => {
    const w = world([f(D, '폴더', { isDir: true })], { rmdirLies: true })
    const { p, removed } = purger(w)
    const r = await p.purge(req({ id: D, isDir: true, name: '폴더' }))
    expect(r).toEqual({ requested: 1, done: 0, failed: 1, doneIds: [], reason: PURGE_ERROR.notVerified })
    expect(removed).toEqual([])
  })

  it('nothing destructive is sent for: a folder of a doubled name, a live folder, a line that is gone, another kind', async () => {
    const live = '1LiveDirLiveDirLiveDirLi0008'
    const cases: [Node[], PurgeRequest['items'][number], string][] = [
      [[f(D, 'x', { isDir: true }), f(E, 'x', { isDir: true })], { id: D, isDir: true, name: 'x' }, PURGE_ERROR.duplicate],
      [[f(D, 'x', { isDir: true }), f(live, 'x', { isDir: true, trashed: false })], { id: D, isDir: true, name: 'x' }, PURGE_ERROR.duplicate],
      [[f(live, 'x', { isDir: true, trashed: false })], { id: live, isDir: true, name: 'x' }, PURGE_ERROR.live],
      [[f(B, 'b.txt')], { id: A, isDir: false, name: 'a.txt' }, PURGE_ERROR.gone],
      [[f(D, 'x', { isDir: true })], { id: D, isDir: false, name: 'x' }, PURGE_ERROR.kind]
    ]
    for (const [nodes, item, reason] of cases) {
      const w = world(nodes)
      const before = JSON.stringify(w.nodes)
      const r = await purger(w).p.purge(req(item))
      expect(r).toEqual({ requested: 1, done: 0, failed: 1, doneIds: [], reason })
      expect(destructive(w.calls)).toEqual([])
      expect(JSON.stringify(w.nodes)).toBe(before)
    }
  })

  it('a by-name look that answers another id stops the delete', async () => {
    const w = world([f(A, 'a.txt'), f(B, 'b.txt')], { statOther: true })
    const r = await purger(w).p.purge(req({ id: A, isDir: false, name: 'a.txt' }))
    expect(r.reason).toBe(PURGE_ERROR.changed)
    expect(destructive(w.calls)).toEqual([])
  })

  it('several: the ones that can go go, the result names the first reason, the record loses only what went', async () => {
    const w = world([f(A, 'a.txt', { size: 3 }), f(B, 'b.txt', { size: 4 }), f(D, 'x', { isDir: true }), f(E, 'x', { isDir: true })])
    const seen: (number | undefined)[] = []
    const { p, removed, logged } = purger(w)
    p.on('update', (e) => seen.push(e.running?.done))
    const r = await p.purge(req({ id: A, isDir: false, name: 'a.txt' }, { id: D, isDir: true, name: 'x' }, { id: B, isDir: false, name: 'b.txt' }))
    expect(r).toEqual({ requested: 3, done: 2, failed: 1, doneIds: [A, B], bytes: 7, reason: PURGE_ERROR.duplicate })
    expect(removed).toEqual([A, B])
    expect(seen).toEqual([0, 1, 2, 3, undefined])
    expect(logged).toEqual(['휴지통 완전 삭제: 3개 요청, 2개 지움 (0ms)'])
    for (const l of logged) for (const name of ['a.txt', 'b.txt', '사진']) expect(l).not.toContain(name)
  })

  it('a refused path is skipped with the refusal; rclone’s own text never shows an id', async () => {
    const w = world([f(A, 'a.txt'), f(B, 'b.txt')], { failDelete: `googleapi: Error 500: ${A} backendError` })
    const refusal = vi.fn((path: string) => (path === '사진/a.txt' ? PURGE_REFUSAL.transfer : null))
    const r = await purger(w, { refusal }).p.purge(req({ id: A, isDir: false, name: 'a.txt' }, { id: B, isDir: false, name: 'b.txt' }))
    expect(refusal.mock.calls.map((c) => c[0])).toEqual(['사진/a.txt', '사진/b.txt'])
    expect(r.done).toBe(0)
    expect(r.reason).toBe(PURGE_REFUSAL.transfer)
    const again = await purger(world([f(B, 'b.txt')], { failDelete: `googleapi: Error 500: ${A} backendError` })).p.purge(req({ id: B, isDir: false, name: 'b.txt' }))
    expect(again.reason).not.toContain(A)
    expect(again.reason).toContain('googleapi')
  })

  it('one at a time, and a stop lets the item under way end and takes no further one', async () => {
    const w = world([f(A, 'a.txt'), f(B, 'b.txt')])
    let release = (): void => undefined
    const gate = new Promise<void>((r) => (release = r))
    const slow: RcCaller = (async (path: string, params?: Record<string, unknown>) => {
      if (path === 'operations/deletefile') await gate
      return w.rc(path, params)
    }) as RcCaller
    const { p } = purger(w, { rc: () => slow })
    const first = p.purge(req({ id: A, isDir: false, name: 'a.txt' }, { id: B, isDir: false, name: 'b.txt' }))
    await expect(p.purge(req({ id: B, isDir: false, name: 'b.txt' }))).rejects.toThrow(PURGE_REFUSAL.running)
    expect(p.running()).toEqual({ done: 0, total: 2 })
    const stopped = p.stop()
    release()
    const r = await first
    await stopped
    expect(r).toEqual({ requested: 2, done: 1, failed: 1, doneIds: [A], bytes: 10, reason: PURGE_ERROR.stopped })
    expect(w.nodes.map((n) => n.id)).toEqual([B])
    expect(p.running()).toBeNull()
  })

  it('a request that is not ids and names of one folder is refused before rclone is asked', async () => {
    const w = world([f(A, 'a.txt')])
    const { p } = purger(w)
    const bad: unknown[] = [
      null,
      { parentId: P, dir: '', items: [] },
      { parentId: 'x y', dir: '', items: [{ id: A, isDir: false, name: 'a' }] },
      { parentId: P, dir: '../x', items: [{ id: A, isDir: false, name: 'a' }] },
      { parentId: P, dir: '', items: [{ id: A, isDir: false, name: 'a/b' }] },
      { parentId: P, dir: '', items: [{ id: 'short', isDir: false, name: 'a' }] },
      { parentId: P, dir: '', items: [{ id: A, isDir: 'no', name: 'a' }] },
      { parentId: P, dir: '', items: [{ id: A, isDir: false, name: 'a' }, { id: A, isDir: false, name: 'a' }] },
      { parentId: P, dir: '', items: [{ id: P, isDir: true, name: 'a' }] }
    ]
    for (const b of bad) await expect(p.purge(b as PurgeRequest)).rejects.toThrow(PURGE_ERROR.badRequest)
    expect(w.calls).toEqual([])
  })

  it('every sentence of a delete for good passes screenError as it is', () => {
    for (const s of [...Object.values(PURGE_ERROR), ...Object.values(PURGE_REFUSAL)]) expect(screenError(new Error(s)).message).toBe(s)
  })
})
