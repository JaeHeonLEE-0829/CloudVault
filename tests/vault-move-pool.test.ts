// v13.6 M1-M3: the file move that can not replace anything (IgnoreExisting in a stats group of its own), the files of a
// level several at once, and the stop. Against an in-memory vault behind a fake rc, so what runs at once, in which order
// and what happens in between is up to the test. The same moves against a real rclone are in vault-move.test.ts.
import { describe, expect, it } from 'vitest'
import { moveVaultFile, moveVaultItems, NameTaken, renameVaultItem, type MoveChange, type MoveDeps } from '../src/main/vault/move'
import { MOVE_TEXT, sameNameText, type ChangeContext } from '../src/main/vault/changeRules'
import type { RcCaller } from '../src/main/rclone/client'

const ctx: ChangeContext = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: { mounted: false, letter: 'X:', queued: [], copying: [], leftover: 0 }, pendingDeletes: [] }
const TOP = 'gcrypt:'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const lastName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

type Call = { path: string; params: Record<string, any> }
type Hooks = {
  /** Called as a movefile begins (before it is decided): may wait, put something at the new path, or throw. */
  move?: (m: { from: string; to: string; n: number }) => Promise<void> | void
  /** Called as a folder move (sync/move) begins. */
  dirMove?: (m: { from: string; to: string; n: number }) => Promise<void> | void
  /** An answer of core/stats instead of the fake's own (may throw). */
  stats?: (group: string) => unknown
}

/**
 * An in-memory vault: path -> is it a folder. operations/movefile does what rclone v1.76 does (measured 12-10): onto a
 * file that is there it REPLACES it unless `_config.IgnoreExisting` (then both stay, no error, and the call's group says
 * renames 0); onto a folder it fails "is a directory not a file". A replace is never carried out here: it is recorded
 * and thrown loudly, so a test sees it. A folder move onto a name that is there is refused the same way.
 */
function fakeVault(paths: string[], hooks: Hooks = {}) {
  const items = new Map<string, boolean>()
  const add = (p: string, isDir: boolean): void => {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) items.set(parts.slice(0, i).join('/'), true)
    items.set(p, isDir)
  }
  // 'a/b/' is a folder, 'a/b.txt' a file.
  for (const p of paths) add(p.replace(/\/$/, ''), p.endsWith('/'))
  const calls: Call[] = []
  const stats = new Map<string, { renames: number; deletes: number }>()
  const overwrites: string[] = []
  /** What happened, in order: 'file+ x', 'file- x', 'dir+ x', 'dir- x'. */
  const events: string[] = []
  const state = { files: 0, dirs: 0, maxFiles: 0, besideDir: 0, moveCalls: 0, dirCalls: 0 }
  const childrenOf = (dir: string): string[] => [...items.keys()].filter((k) => parentOf(k) === dir)
  const inner = (fs: string): string => {
    if (!fs.startsWith(TOP)) throw new Error(`fake rc: not the vault: ${fs}`)
    return fs.slice(TOP.length)
  }
  const rc: RcCaller = async (path, params: Record<string, any> = {}) => {
    calls.push({ path, params })
    switch (path) {
      case 'operations/fsinfo':
        return { Features: { Move: true, DirMove: true } } as any
      case 'operations/list': {
        await sleep(0)
        const dir = String(params.remote)
        if (dir !== '' && items.get(dir) !== true) throw new Error('directory not found')
        return { list: childrenOf(dir).map((k) => ({ Name: lastName(k), Path: k, IsDir: items.get(k), Size: 1, ModTime: '' })) } as any
      }
      case 'operations/stat': {
        await sleep(0)
        const p = String(params.remote)
        // `filesOnly` (as rclone): a folder there answers "nothing".
        const seen = items.has(p) && !(params.opt?.filesOnly === true && items.get(p) === true)
        return { item: seen ? { Name: lastName(p), IsDir: items.get(p) } : null } as any
      }
      case 'operations/movefile': {
        const from = String(params.srcRemote)
        const to = String(params.dstRemote)
        const n = ++state.moveCalls
        state.files++
        state.maxFiles = Math.max(state.maxFiles, state.files)
        if (state.dirs > 0) state.besideDir++
        events.push(`file+ ${from}`)
        try {
          await hooks.move?.({ from, to, n })
          await sleep(0)
          const st = { renames: 0, deletes: 0 }
          if (typeof params._group === 'string') stats.set(params._group, st)
          if (!items.has(from)) throw new Error('object not found')
          const there = items.get(to)
          // rclone's fs.ErrorIsDir, as the rc answers it (the same words when the SOURCE is a folder).
          if (items.get(from) === true || there === true) throw new Error('is a directory not a file')
          if (there === false) {
            if (params._config?.IgnoreExisting === true) return {} as any
            overwrites.push(to)
            throw new Error(`fake rc: an overwrite of ${to} was asked for`)
          }
          items.delete(from)
          add(to, false)
          st.renames = 1
          return {} as any
        } finally {
          state.files--
          events.push(`file- ${from}`)
        }
      }
      case 'sync/move': {
        const from = inner(String(params.srcFs))
        const to = inner(String(params.dstFs))
        const n = ++state.dirCalls
        state.dirs++
        if (state.files > 0 || state.dirs > 1) state.besideDir++
        events.push(`dir+ ${from}`)
        try {
          await hooks.dirMove?.({ from, to, n })
          await sleep(0)
          if (items.has(to)) {
            overwrites.push(to)
            throw new Error(`fake rc: a folder move onto ${to} was asked for`)
          }
          for (const k of [...items.keys()].filter((k) => k === from || k.startsWith(`${from}/`))) {
            const isDir = items.get(k)!
            items.delete(k)
            add(to + k.slice(from.length), isDir)
          }
          return { jobid: n } as any
        } finally {
          state.dirs--
          events.push(`dir- ${from}`)
        }
      }
      case 'job/status':
        return { finished: true, success: true, error: '' } as any
      case 'operations/rmdir': {
        const p = String(params.remote)
        if (childrenOf(p).length > 0) throw new Error('directory not empty')
        items.delete(p)
        return {} as any
      }
      case 'core/stats': {
        const group = String(params.group)
        if (hooks.stats) return hooks.stats(group) as any
        return (stats.get(group) ?? { renames: 0, deletes: 0 }) as any
      }
      case 'core/stats-delete':
        stats.delete(String(params.group))
        return {} as any
      case 'vfs/forget':
      case 'fscache/clear':
        return {} as any
      default:
        throw new Error(`fake rc: ${path} is not known`)
    }
  }
  const has = (p: string): boolean => items.has(p)
  const names = (dir: string): string[] => childrenOf(dir).map(lastName).sort()
  return { rc, calls, items, add, has, names, overwrites, events, state, stats }
}

type Fake = ReturnType<typeof fakeVault>
const deps = (f: Fake, extra: Partial<MoveDeps> = {}): MoveDeps => ({ rc: f.rc, vaultRemote: 'gcrypt', fresh: null, protectedRemotes: [], ...extra })
const count = (calls: Call[], p: string): number => calls.filter((c) => c.path === p).length
const movedFrom = (calls: Call[]): string[] => calls.filter((c) => c.path === 'operations/movefile').map((c) => String(c.params.srcRemote))
const changesOf = (): { list: MoveChange[]; onChange: (c: MoveChange) => void } => {
  const list: MoveChange[] = []
  return { list, onChange: (c) => void list.push(c) }
}
const files = (dir: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${dir}/f${String(i + 1).padStart(2, '0')}.txt`)
/** Each file of a move takes a few milliseconds, differing from file to file. */
const slowly = (m: { n: number }): Promise<void> => sleep(2 + ((m.n * 7) % 5))

describe('M1: one file move (moveVaultFile)', () => {
  it('goes with IgnoreExisting in a stats group of its own, reads renames, and drops the group; each call has another group', async () => {
    const f = fakeVault(['a/x.txt', 'a/y.txt', 'b/'])
    await moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt')
    await moveVaultFile(deps(f), 'a/y.txt', 'b/y.txt')
    expect(f.names('b')).toEqual(['x.txt', 'y.txt'])
    const moves = f.calls.filter((c) => c.path === 'operations/movefile')
    for (const m of moves) {
      expect(m.params).toMatchObject({ srcFs: TOP, dstFs: TOP, _config: { IgnoreExisting: true } })
      expect(String(m.params._group)).toMatch(/^cv-mv-/)
    }
    expect(moves[0].params._group).not.toBe(moves[1].params._group)
    expect(f.calls.filter((c) => c.path === 'core/stats').map((c) => c.params)).toEqual(moves.map((m) => ({ group: m.params._group, short: true })))
    expect(f.calls.filter((c) => c.path === 'core/stats-delete').map((c) => c.params.group)).toEqual(moves.map((m) => m.params._group))
    expect(f.stats.size).toBe(0)
  })

  /** The source look-ups of review S-1: operations/stat of a file only (a lookup, no listing). */
  const sourceLooks = (calls: Call[]): unknown[] => calls.filter((c) => c.path === 'operations/stat').map((c) => c.params)

  it('renames 0 and the source still there: NameTaken (a file); nothing is replaced and the file stays where it was', async () => {
    const f = fakeVault(['a/x.txt', 'b/x.txt'])
    const e = await moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e).toBeInstanceOf(NameTaken)
    expect((e as NameTaken).isDir).toBe(false)
    expect((e as NameTaken).message).toBe(MOVE_TEXT.takenMeanwhile)
    expect(f.has('a/x.txt')).toBe(true)
    expect(f.overwrites).toEqual([])
    // One look at the source, files only, on this path only.
    expect(sourceLooks(f.calls)).toEqual([{ fs: TOP, remote: 'a/x.txt', opt: { filesOnly: true } }])
    expect(count(f.calls, 'core/stats-delete')).toBe(1)
  })

  it('a file that moved costs no look at the source', async () => {
    const f = fakeVault(['a/x.txt', 'b/'])
    await moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt')
    expect(sourceLooks(f.calls)).toEqual([])
  })

  it('renames absent (or not a number) with the source still there counts as taken too', async () => {
    for (const answer of [{}, null, { renames: '1' }]) {
      const f = fakeVault(['a/x.txt', 'b/x.txt'], { stats: () => answer })
      await expect(moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt')).rejects.toBeInstanceOf(NameTaken)
    }
  })

  it('review S-1: rclone came back between the two calls (renames 0 for a group it no longer knows) although the file went: it moved', async () => {
    // The fake moves the file, then "restarts": its stats forget the call's group, and core/stats makes a new one.
    const f = fakeVault(['a/x.txt', 'b/'], { stats: () => ({ renames: 0, deletes: 0 }) })
    await expect(moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt')).resolves.toBeUndefined()
    expect(f.names('b')).toEqual(['x.txt'])
    expect(sourceLooks(f.calls)).toEqual([{ fs: TOP, remote: 'a/x.txt', opt: { filesOnly: true } }])
    // In a move: counted and told, never sent again under another number.
    const g = fakeVault(['s/x.txt', 's/y.txt', 't/'], { stats: () => ({ renames: 0 }) })
    const changes: MoveChange[] = []
    const r = await moveVaultItems({ ...deps(g), paths: ['s/x.txt', 's/y.txt'], target: 't', ctx, choice: 'keepBoth', onChange: (c) => void changes.push(c) })
    expect(r).toEqual({ moved: 2, total: 2, went: ['s/x.txt', 's/y.txt'], done: { choice: 'keepBoth', items: 2, renamed: 0, merged: 0, kept: [] } })
    expect(count(g.calls, 'operations/movefile')).toBe(2)
    expect(changes).toHaveLength(2)
    const h = fakeVault(['s/x.txt', 't/'], { stats: () => ({ renames: 0 }) })
    expect(await moveVaultItems({ ...deps(h), paths: ['s/x.txt'], target: 't', ctx })).toEqual({ moved: 1, total: 1, went: ['s/x.txt'] })
  })

  it('rclone saying "is a directory not a file" with the source a file: a folder took the new path, NameTaken with isDir', async () => {
    const f = fakeVault(['a/x.txt', 'b/x.txt/'])
    const e = await moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e).toBeInstanceOf(NameTaken)
    expect((e as NameTaken).isDir).toBe(true)
    expect(count(f.calls, 'core/stats')).toBe(0)
    expect(sourceLooks(f.calls)).toEqual([{ fs: TOP, remote: 'a/x.txt', opt: { filesOnly: true } }])
    expect(count(f.calls, 'core/stats-delete')).toBe(1)
  })

  it('the same words about a source that is a folder, or inside another error, are not a name taken: the reason as it is', async () => {
    const f = fakeVault(['a/D/inner.txt', 'b/'])
    const e = await moveVaultFile(deps(f), 'a/D', 'b/D').catch((x) => x)
    expect(e).not.toBeInstanceOf(NameTaken)
    expect((e as Error).message).toBe('is a directory not a file')
    const g = fakeVault(['a/x.txt', 'b/'], {
      move: () => {
        throw new Error('open C:\\is a directory not a file\\x: access denied')
      }
    })
    const e2 = await moveVaultFile(deps(g), 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e2).not.toBeInstanceOf(NameTaken)
    expect(sourceLooks(g.calls)).toEqual([])
  })

  it('review S-1: core/stats failing after the file moved: it moved (counted and told); the group is still dropped', async () => {
    const failing = (): never => {
      throw new Error('rclone went away')
    }
    const f = fakeVault(['a/x.txt', 'b/'], { stats: failing })
    await expect(moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt')).resolves.toBeUndefined()
    expect(f.names('b')).toEqual(['x.txt'])
    expect(count(f.calls, 'core/stats-delete')).toBe(1)
    const g = fakeVault(['s/x.txt', 's/y.txt', 't/'], { stats: failing })
    const changes: MoveChange[] = []
    expect(await moveVaultItems({ ...deps(g), paths: ['s/x.txt', 's/y.txt'], target: 't', ctx, onChange: (c) => void changes.push(c) })).toEqual({
      moved: 2,
      total: 2,
      went: ['s/x.txt', 's/y.txt']
    })
    expect(changes).toHaveLength(2)
  })

  it('core/stats failing with the source still there: its own reason (not NameTaken); a failing drop of the group is ignored', async () => {
    const f = fakeVault(['a/x.txt', 'b/x.txt'], {
      stats: () => {
        throw new Error('rclone went away')
      }
    })
    const e = await moveVaultFile(deps(f), 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e).not.toBeInstanceOf(NameTaken)
    expect((e as Error).message).toBe('rclone went away')
    expect(f.has('a/x.txt')).toBe(true)
    expect(count(f.calls, 'core/stats-delete')).toBe(1)
    const g = fakeVault(['a/x.txt', 'b/'])
    const rc: RcCaller = (p, params) => (p === 'core/stats-delete' ? Promise.reject(new Error('gone')) : g.rc(p, params))
    await expect(moveVaultFile({ ...deps(g), rc }, 'a/x.txt', 'b/x.txt')).resolves.toBeUndefined()
  })

  it('the source look-up failing: as without it, and the reason says so', async () => {
    const noLook = (f: Fake): RcCaller => (p, params) => (p === 'operations/stat' ? Promise.reject(new Error('token expired')) : f.rc(p, params))
    // core/stats failing: its reason, with why the source was not looked at.
    const a = fakeVault(['a/x.txt', 'b/'], {
      stats: () => {
        throw new Error('rclone went away')
      }
    })
    await expect(moveVaultFile({ ...deps(a), rc: noLook(a) }, 'a/x.txt', 'b/x.txt')).rejects.toThrow('rclone went away (원본을 확인하지 못했습니다: token expired)')
    // renames 0: NameTaken, saying so; a plain move fails the file with that text.
    const b = fakeVault(['a/x.txt', 'b/x.txt'])
    const e = await moveVaultFile({ ...deps(b), rc: noLook(b) }, 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e).toBeInstanceOf(NameTaken)
    expect((e as Error).message).toBe(`${MOVE_TEXT.takenMeanwhile} (원본을 확인하지 못했습니다: token expired)`)
    // The name appears after the listing (else the plain move refuses it before anything goes).
    const d = fakeVault(['s/x.txt', 't/'], { move: ({ to }) => void d.add(to, false) })
    expect(await moveVaultItems({ ...deps(d), rc: noLook(d), paths: ['s/x.txt'], target: 't', ctx })).toEqual({
      moved: 0,
      total: 1,
      failed: { name: 'x.txt', error: `${MOVE_TEXT.takenMeanwhile} (원본을 확인하지 못했습니다: token expired)` },
      went: []
    })
    // "is a directory not a file": NameTaken with isDir, saying so.
    const g = fakeVault(['a/x.txt', 'b/x.txt/'])
    const e3 = await moveVaultFile({ ...deps(g), rc: noLook(g) }, 'a/x.txt', 'b/x.txt').catch((x) => x)
    expect(e3).toBeInstanceOf(NameTaken)
    expect((e3 as NameTaken).isDir).toBe(true)
  })

  it('any other movefile failure is its own reason', async () => {
    const f = fakeVault(['b/'])
    await expect(moveVaultFile(deps(f), 'a/gone.txt', 'b/gone.txt')).rejects.toThrow('object not found')
  })

  it('a rename onto a name that appeared after the listing is refused as a same name, nothing replaced', async () => {
    const f = fakeVault(['r/a.txt'], { move: ({ to }) => void f.add(to, false) })
    await expect(renameVaultItem({ ...deps(f), path: 'r/a.txt', isDir: false, newName: 'b.txt', ctx })).rejects.toThrow(sameNameText('b.txt'))
    expect(f.has('r/a.txt')).toBe(true)
    expect(f.overwrites).toEqual([])
  })
})

describe('M2: the files of a level several at once', () => {
  it('never more than `pool` movefile calls under way; the files first, in name order; the folders after, one at a time, never beside a file', async () => {
    const f = fakeVault([...files('s', 10), 's/D1/x.txt', 's/D2/y.txt', 't/'], { move: slowly, dirMove: () => sleep(3) })
    const picked = [...files('s', 10), 's/D2', 's/D1'].reverse()
    const r = await moveVaultItems({ ...deps(f, { pool: 3 }), paths: picked, target: 't', ctx })
    expect(r).toEqual({ moved: 12, total: 12, went: picked })
    expect(f.state.maxFiles).toBe(3)
    expect(f.state.besideDir).toBe(0)
    expect(movedFrom(f.calls)).toEqual(files('s', 10))
    // Every file ended before the first folder began; the folders in name order.
    const firstDir = f.events.indexOf('dir+ s/D1')
    expect(f.events.slice(0, firstDir).filter((e) => e.startsWith('file-'))).toHaveLength(10)
    expect(f.events.filter((e) => e.startsWith('dir+'))).toEqual(['dir+ s/D1', 'dir+ s/D2'])
    expect(f.names('t')).toEqual(['D1', 'D2', ...files('', 10).map(lastName)])
    expect(f.overwrites).toEqual([])
  })

  it('the pool is 4 when none is given, and a merge uses it for the files inside the merged folder', async () => {
    const plain = fakeVault([...files('s', 9), 't/'], { move: slowly })
    await moveVaultItems({ ...deps(plain), paths: files('s', 9), target: 't', ctx })
    expect(plain.state.maxFiles).toBe(4)
    const merge = fakeVault([...files('s/Album', 9), 's/Album/Sub/z.txt', 't/Album/k.txt'], { move: slowly, dirMove: () => sleep(3) })
    const r = await moveVaultItems({ ...deps(merge, { pool: 2 }), paths: ['s/Album'], target: 't', ctx, choice: 'merge' })
    expect(r).toEqual({ moved: 1, total: 1, went: ['s/Album'], done: { choice: 'merge', items: 10, renamed: 0, merged: 1, kept: [] } })
    expect(merge.state.maxFiles).toBe(2)
    expect(merge.state.besideDir).toBe(0)
    expect(merge.names('t/Album')).toEqual(['Sub', ...files('', 9).map(lastName), 'k.txt'].sort())
    expect(merge.has('s/Album')).toBe(false)
  })

  it('the new name is reserved before the move is sent: two files under way at once that would both get "이름 (1)" get (1) and (2)', async () => {
    let started = 0
    let release: () => void = () => undefined
    const both = new Promise<void>((r) => (release = r))
    const f = fakeVault(['s/a.txt', 's/A.txt', 't/a.txt'], {
      // Neither move is decided before both were sent.
      move: async () => {
        if (++started === 2) release()
        await both
      }
    })
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({ ...deps(f), paths: ['s/A.txt', 's/a.txt'], target: 't', ctx, choice: 'keepBoth', onChange })
    expect(started).toBe(2)
    expect(f.state.maxFiles).toBe(2)
    expect(r).toEqual({ moved: 2, total: 2, went: ['s/A.txt', 's/a.txt'], done: { choice: 'keepBoth', items: 2, renamed: 2, merged: 0, kept: [] } })
    expect(f.calls.filter((c) => c.path === 'operations/movefile').map((c) => c.params.dstRemote)).toEqual(['t/a (1).txt', 't/A (2).txt'])
    expect(f.names('t')).toEqual(['A (2).txt', 'a (1).txt', 'a.txt'])
    expect(new Set(list.map((c) => (c.kind === 'move' ? c.to : '')))).toEqual(new Set(['t/a (1).txt', 't/A (2).txt']))
    expect(f.overwrites).toEqual([])
  })

  it('the first failure: nothing new starts, what is under way is awaited, the counts are exact, onChange told for exactly what went', async () => {
    const f = fakeVault([...files('s', 8), 't/'], {
      move: async ({ from }) => {
        if (from === 's/f02.txt') {
          await sleep(1)
          throw new Error('boom from rclone')
        }
        await sleep(25)
      }
    })
    const { list, onChange } = changesOf()
    const seen: number[][] = []
    const r = await moveVaultItems({ ...deps(f, { pool: 3 }), paths: files('s', 8), target: 't', ctx, onChange, onProgress: (done, total) => void seen.push([done, total]) })
    // Review M-1: f03 (named after f02) went while f02 failed: `went` says so, not "the first `moved`".
    expect(r).toEqual({ moved: 2, total: 8, failed: { name: 'f02.txt', error: 'boom from rclone' }, went: ['s/f01.txt', 's/f03.txt'] })
    expect(movedFrom(f.calls)).toEqual(['s/f01.txt', 's/f02.txt', 's/f03.txt'])
    expect(f.names('t')).toEqual(['f01.txt', 'f03.txt'])
    expect(f.names('s')).toEqual(['f02.txt', 'f04.txt', 'f05.txt', 'f06.txt', 'f07.txt', 'f08.txt'])
    expect(new Set(list.map((c) => (c.kind === 'move' ? c.from : '')))).toEqual(new Set(['s/f01.txt', 's/f03.txt']))
    expect(seen).toEqual([
      [1, 8],
      [2, 8]
    ])
    // The tidying after a failure, as before.
    expect(f.calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir)).toEqual(['s', 't'])
  })

  it('the failure named is the one first in name order, not the one that failed first; a folder never starts after a failure', async () => {
    const f = fakeVault([...files('s', 4), 's/D/x.txt', 't/'], {
      move: async ({ from }) => {
        if (from === 's/f03.txt') throw new Error('third failed first')
        if (from === 's/f02.txt') {
          await sleep(20)
          throw new Error('second failed later')
        }
        await sleep(5)
      }
    })
    const r = await moveVaultItems({ ...deps(f), paths: [...files('s', 4), 's/D'], target: 't', ctx })
    expect(r).toEqual({ moved: 2, total: 5, failed: { name: 'f02.txt', error: 'second failed later' }, went: ['s/f01.txt', 's/f04.txt'] })
    expect(count(f.calls, 'sync/move')).toBe(0)
    expect(f.names('t')).toEqual(['f01.txt', 'f04.txt'])
  })

  it('inside a merge: the failure first in name order is named by its path below; the folder stays (no rmdir); the picked item is not counted', async () => {
    const f = fakeVault([...files('s/Album', 5), 't/Album/'], {
      move: async ({ from }) => {
        if (from === 's/Album/f04.txt') throw new Error('d failed first')
        if (from === 's/Album/f03.txt') {
          await sleep(15)
          throw new Error('c failed later')
        }
        await sleep(5)
      }
    })
    const r = await moveVaultItems({ ...deps(f), paths: ['s/Album'], target: 't', ctx, choice: 'merge' })
    expect(r).toEqual({ moved: 0, total: 1, failed: { name: 'Album/f03.txt', error: 'c failed later' }, went: [], done: { choice: 'merge', items: 2, renamed: 0, merged: 0, kept: [] } })
    expect(count(f.calls, 'operations/rmdir')).toBe(0)
    expect(f.names('s/Album')).toEqual(['f03.txt', 'f04.txt', 'f05.txt'])
  })

  it('onProgress: `done` counts what went in any order; `settled` is the run of asked paths from the first that all went', async () => {
    const f = fakeVault(['s/a.txt', 's/b.txt', 's/c.txt', 't/'], { move: ({ from }) => sleep(from === 's/a.txt' ? 25 : 1) })
    const seen: (number | undefined)[][] = []
    await moveVaultItems({ ...deps(f), paths: ['s/a.txt', 's/b.txt', 's/c.txt'], target: 't', ctx, onProgress: (done, _t, moved, settled) => void seen.push([done, moved, settled]) })
    expect(seen).toEqual([
      [1, undefined, 0],
      [2, undefined, 0],
      [3, undefined, 3]
    ])
    // A resume counts what is already gone as settled.
    const g = fakeVault(['s/b.txt', 's/c.txt', 't/'], { move: ({ from }) => sleep(from === 's/b.txt' ? 1 : 20) })
    const again: (number | undefined)[][] = []
    const r = await moveVaultItems({ ...deps(g), paths: ['s/a.txt', 's/b.txt', 's/c.txt'], target: 't', ctx, choice: 'keepBoth', resume: true, onProgress: (done, _t, moved, settled) => void again.push([done, moved, settled]) })
    // Review M-1: a resume names only what went in this run (a.txt was gone already).
    expect(r).toMatchObject({ moved: 2, total: 2, went: ['s/b.txt', 's/c.txt'] })
    expect(again).toEqual([
      [0, 1, 1],
      [1, 1, 2],
      [1, 2, 2],
      [2, 2, 3]
    ])
  })

  it('a file whose name was taken meanwhile goes under the next number (keep both, merge, onto a folder too); a plain move fails it with takenMeanwhile; nothing is replaced', async () => {
    // keep both: x.txt is put in the way just as it is sent.
    const kb = fakeVault(['s/x.txt', 's/y.txt', 't/'], { move: ({ to }) => void (to === 't/x.txt' && kb.add(to, false)) })
    const r1 = await moveVaultItems({ ...deps(kb), paths: ['s/x.txt', 's/y.txt'], target: 't', ctx, choice: 'keepBoth' })
    expect(r1).toEqual({ moved: 2, total: 2, went: ['s/x.txt', 's/y.txt'], done: { choice: 'keepBoth', items: 2, renamed: 1, merged: 0, kept: [] } })
    expect(kb.names('t')).toEqual(['x (1).txt', 'x.txt', 'y.txt'])
    expect(kb.overwrites).toEqual([])
    // merge: inside the merged folder, and a folder put in the way of a file.
    const mg = fakeVault(['s/Album/b.txt', 's/Album/c.txt', 't/Album/k.txt'], {
      move: ({ to }) => {
        if (to === 't/Album/b.txt') mg.add(to, false)
        if (to === 't/Album/c.txt') mg.add(to, true)
      }
    })
    const r2 = await moveVaultItems({ ...deps(mg), paths: ['s/Album'], target: 't', ctx, choice: 'merge' })
    expect(r2).toEqual({ moved: 1, total: 1, went: ['s/Album'], done: { choice: 'merge', items: 2, renamed: 2, merged: 1, kept: [] } })
    expect(mg.names('t/Album')).toEqual(['b (1).txt', 'b.txt', 'c (1).txt', 'c.txt', 'k.txt'])
    expect(mg.overwrites).toEqual([])
    // plain: that file fails, the other one under way went.
    const pl = fakeVault(['s/x.txt', 's/y.txt', 't/'], { move: ({ to }) => void (to === 't/x.txt' && pl.add(to, false)) })
    const r3 = await moveVaultItems({ ...deps(pl), paths: ['s/x.txt', 's/y.txt'], target: 't', ctx })
    expect(r3).toEqual({ moved: 1, total: 2, failed: { name: 'x.txt', error: MOVE_TEXT.takenMeanwhile }, went: ['s/y.txt'] })
    expect(pl.names('s')).toEqual(['x.txt'])
    expect(pl.names('t')).toEqual(['x.txt', 'y.txt'])
    expect(pl.overwrites).toEqual([])
  })

  it('a plain move looks a folder’s new path up right before it goes (never a file’s): one there now fails that folder with takenMeanwhile', async () => {
    const f = fakeVault(['s/a.txt', 's/D/x.txt', 's/E/y.txt', 't/'])
    // D appears in the target after the listing.
    const rc: RcCaller = (p, params) => {
      if (p === 'operations/movefile' && params?.srcRemote === 's/a.txt') f.add('t/D/other.txt', false)
      return f.rc(p, params)
    }
    const r = await moveVaultItems({ ...deps(f), rc, paths: ['s/E', 's/D', 's/a.txt'], target: 't', ctx })
    expect(r).toEqual({ moved: 1, total: 3, failed: { name: 'D', error: MOVE_TEXT.takenMeanwhile }, went: ['s/a.txt'] })
    expect(f.calls.filter((c) => c.path === 'operations/stat').map((c) => c.params.remote)).toEqual(['t/D'])
    expect(count(f.calls, 'sync/move')).toBe(0)
    expect(f.names('t/D')).toEqual(['other.txt'])
    expect(f.names('s/D')).toEqual(['x.txt'])
    expect(f.names('s/E')).toEqual(['y.txt'])
    expect(f.overwrites).toEqual([])
    // A look-up that fails is that folder's failure, with the reason.
    const g = fakeVault(['s/D/x.txt', 't/'])
    const rc2: RcCaller = (p, params) => (p === 'operations/stat' ? Promise.reject(new Error('token expired')) : g.rc(p, params))
    expect(await moveVaultItems({ ...deps(g), rc: rc2, paths: ['s/D'], target: 't', ctx })).toEqual({ moved: 0, total: 1, failed: { name: 'D', error: 'token expired' }, went: [] })
    expect(count(g.calls, 'sync/move') + count(g.calls, 'vfs/forget')).toBe(0)
  })

  it('review M-1: `went` names exactly the picked paths that went all the way, in the asked order, and `moved` is its length', async () => {
    // Plain: asked c, D, a, b; a fails while b and c (named after it) go; D, a folder, never starts.
    const f = fakeVault(['s/a.txt', 's/b.txt', 's/c.txt', 's/D/x.txt', 't/'], {
      move: async ({ from }) => {
        await sleep(from === 's/a.txt' ? 1 : 15)
        if (from === 's/a.txt') throw new Error('boom')
      }
    })
    const r = await moveVaultItems({ ...deps(f), paths: ['s/c.txt', 's/D', 's/a.txt', 's/b.txt'], target: 't', ctx })
    expect(r).toEqual({ moved: 2, total: 4, failed: { name: 'a.txt', error: 'boom' }, went: ['s/c.txt', 's/b.txt'] })
    // Merge: a picked folder is in `went` only once all of it went. Asked Album, z.txt: z.txt went (first, a file), Album
    // stopped part way (one of its files failed), so it is not in it, though some of its files moved.
    const g = fakeVault(['s/Album/a.txt', 's/Album/b.txt', 's/z.txt', 't/Album/k.txt'], {
      move: ({ from }) => {
        if (from === 's/Album/b.txt') throw new Error('boom')
      }
    })
    const r2 = await moveVaultItems({ ...deps(g, { pool: 1 }), paths: ['s/Album', 's/z.txt'], target: 't', ctx, choice: 'merge' })
    expect(r2).toEqual({
      moved: 1,
      total: 2,
      failed: { name: 'Album/b.txt', error: 'boom' },
      went: ['s/z.txt'],
      done: { choice: 'merge', items: 2, renamed: 0, merged: 0, kept: [] }
    })
    // ... and once it went to its end (merged and removed), it is.
    const h = fakeVault(['s/Album/a.txt', 's/z.txt', 't/Album/k.txt'])
    const r3 = await moveVaultItems({ ...deps(h), paths: ['s/z.txt', 's/Album'], target: 't', ctx, choice: 'merge' })
    expect(r3).toMatchObject({ moved: 2, total: 2, went: ['s/z.txt', 's/Album'] })
    for (const x of [r, r2, r3]) expect(x.moved).toBe(x.went!.length)
  })

  it('a stop asked during the dry walk is seen before anything is written', async () => {
    let lists = 0
    const f = fakeVault(['s/Album/a.txt', 's/Album/Sub/b.txt', 't/Album/Sub/'])
    // The dry walk reads the folders to merge; the stop is pressed while it does.
    const rc: RcCaller = (p, params) => {
      if (p === 'operations/list') lists++
      return f.rc(p, params)
    }
    const r = await moveVaultItems({ ...deps(f), rc, paths: ['s/Album'], target: 't', ctx, choice: 'merge', stop: () => lists >= 4 })
    expect(r).toEqual({ moved: 0, total: 1, stopped: true, went: [], done: { choice: 'merge', items: 0, renamed: 0, merged: 0, kept: [] } })
    expect(count(f.calls, 'operations/movefile') + count(f.calls, 'sync/move') + count(f.calls, 'operations/rmdir') + count(f.calls, 'vfs/forget')).toBe(0)
    expect(f.names('s/Album')).toEqual(['Sub', 'a.txt'])
  })

  it('a file found taken again and again is not placed again without end', async () => {
    // Every new name is found taken at the moment of the move.
    const f = fakeVault(['s/x.txt', 't/'], { move: ({ to }) => void f.add(to, false) })
    const r = await moveVaultItems({ ...deps(f), paths: ['s/x.txt'], target: 't', ctx, choice: 'keepBoth' })
    expect(r.failed).toEqual({ name: 'x.txt', error: MOVE_TEXT.takenMeanwhile })
    expect(count(f.calls, 'operations/movefile')).toBe(21)
    expect(f.has('s/x.txt')).toBe(true)
    expect(f.overwrites).toEqual([])
  })

  it('a folder is still looked up before it goes (operations/stat): one found there makes it merged or numbered, never moved onto', async () => {
    const f = fakeVault(['s/D/x.txt', 's/E/y.txt', 't/'], {
      dirMove: () => undefined,
      move: () => undefined
    })
    // D appears in the target after the listing, before the folder is sent.
    const rc: RcCaller = (p, params) => {
      if (p === 'operations/stat' && params?.remote === 't/D') f.add('t/D/z.txt', false)
      return f.rc(p, params)
    }
    const r = await moveVaultItems({ ...deps(f), rc, paths: ['s/D', 's/E'], target: 't', ctx, choice: 'merge' })
    expect(r).toEqual({ moved: 2, total: 2, went: ['s/D', 's/E'], done: { choice: 'merge', items: 2, renamed: 0, merged: 1, kept: [] } })
    expect(f.names('t/D')).toEqual(['x.txt', 'z.txt'])
    expect(f.names('t/E')).toEqual(['y.txt'])
    expect(f.overwrites).toEqual([])
  })
})

describe('M3: a stop', () => {
  it('before the first item: nothing is sent and nothing tidied; stopped, no failure', async () => {
    const f = fakeVault([...files('s', 3), 't/'])
    expect(await moveVaultItems({ ...deps(f), paths: files('s', 3), target: 't', ctx, stop: () => true })).toEqual({ moved: 0, total: 3, stopped: true, went: [] })
    expect(count(f.calls, 'operations/movefile')).toBe(0)
    expect(count(f.calls, 'vfs/forget')).toBe(0)
    const g = fakeVault(['s/A/x.txt', 't/A/'])
    expect(await moveVaultItems({ ...deps(g), paths: ['s/A'], target: 't', ctx, choice: 'merge', stop: () => true })).toEqual({
      moved: 0,
      total: 1,
      stopped: true,
      went: [],
      done: { choice: 'merge', items: 0, renamed: 0, merged: 0, kept: [] }
    })
    expect(count(g.calls, 'operations/movefile') + count(g.calls, 'operations/rmdir')).toBe(0)
  })

  it('in the middle of a pool: what is under way ends, nothing new starts, the tidying runs', async () => {
    let asked = false
    const f = fakeVault([...files('s', 8), 's/D/x.txt', 't/'], { move: slowly })
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({
      ...deps(f, { pool: 3 }),
      paths: [...files('s', 8), 's/D'],
      target: 't',
      ctx,
      onChange: (c) => {
        onChange(c)
        asked = true
      },
      stop: () => asked
    })
    expect(r).toEqual({ moved: 3, total: 9, stopped: true, went: ['s/f01.txt', 's/f02.txt', 's/f03.txt'] })
    expect(movedFrom(f.calls)).toEqual(['s/f01.txt', 's/f02.txt', 's/f03.txt'])
    expect(list).toHaveLength(3)
    expect(count(f.calls, 'sync/move')).toBe(0)
    expect(f.calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir)).toEqual(['s', 't'])
  })

  it('between folders: the folder under way ends, the next does not start; the Fs memory is still cleared', async () => {
    let dirs = 0
    const f = fakeVault(['s/D1/a.txt', 's/D2/b.txt', 's/D3/c.txt', 't/'], { dirMove: () => void dirs++ })
    const r = await moveVaultItems({ ...deps(f), paths: ['s/D1', 's/D2', 's/D3'], target: 't', ctx, stop: () => dirs >= 1 })
    expect(r).toEqual({ moved: 1, total: 3, stopped: true, went: ['s/D1'] })
    expect(f.names('t')).toEqual(['D1'])
    expect(count(f.calls, 'fscache/clear')).toBe(1)
    expect(count(f.calls, 'vfs/forget')).toBe(2)
  })

  it('inside a merge: the files under way end, the merged folder is left as it is (no rmdir, not counted), stopped', async () => {
    let went = 0
    const f = fakeVault([...files('s/Album', 6), 's/Album/Sub/z.txt', 't/Album/k.txt'], { move: slowly })
    const { list, onChange } = changesOf()
    const r = await moveVaultItems({
      ...deps(f, { pool: 2 }),
      paths: ['s/Album'],
      target: 't',
      ctx,
      choice: 'merge',
      onChange: (c) => {
        onChange(c)
        went++
      },
      stop: () => went >= 1
    })
    expect(r).toEqual({ moved: 0, total: 1, stopped: true, went: [], done: { choice: 'merge', items: 2, renamed: 0, merged: 0, kept: [] } })
    expect(list).toHaveLength(2)
    expect(count(f.calls, 'operations/rmdir')).toBe(0)
    expect(count(f.calls, 'sync/move')).toBe(0)
    expect(f.has('s/Album/Sub/z.txt')).toBe(true)
    // Every folder a write reached loses its remembered listing; the merge cleared the Fs memory.
    expect(new Set(f.calls.filter((c) => c.path === 'vfs/forget').map((c) => c.params.dir))).toEqual(new Set(['s', 't', 's/Album', 't/Album']))
    expect(count(f.calls, 'fscache/clear')).toBe(1)
  })

  it('between picked folders of a merge: the next is not started', async () => {
    let went = 0
    const f = fakeVault(['s/A/x.txt', 's/B/y.txt', 't/A/', 't/B/'])
    const r = await moveVaultItems({ ...deps(f), paths: ['s/A', 's/B'], target: 't', ctx, choice: 'merge', onChange: () => void went++, stop: () => went >= 2 })
    // A: its file went, then A was removed (two changes told); B never starts.
    expect(r).toEqual({ moved: 1, total: 2, stopped: true, went: ['s/A'], done: { choice: 'merge', items: 1, renamed: 0, merged: 1, kept: [] } })
    expect(f.has('s/A')).toBe(false)
    expect(f.names('s/B')).toEqual(['y.txt'])
  })

  it('a failure under way while a stop was asked is told as the failure; a stop that throws counts as no', async () => {
    let asked = false
    const f = fakeVault([...files('s', 5), 't/'], {
      move: async ({ from }) => {
        if (from === 's/f01.txt') {
          await sleep(15)
          throw new Error('boom')
        }
        await sleep(1)
        // The stop is asked once a file went.
        asked = true
      }
    })
    // f02 and f03 end first and see the stop (nothing new starts); then f01 fails.
    const r = await moveVaultItems({ ...deps(f, { pool: 3 }), paths: files('s', 5), target: 't', ctx, stop: () => asked })
    expect(r).toEqual({ moved: 2, total: 5, failed: { name: 'f01.txt', error: 'boom' }, went: ['s/f02.txt', 's/f03.txt'] })
    expect(movedFrom(f.calls)).toEqual(['s/f01.txt', 's/f02.txt', 's/f03.txt'])
    const g = fakeVault([...files('s', 2), 't/'])
    const r2 = await moveVaultItems({
      ...deps(g),
      paths: files('s', 2),
      target: 't',
      ctx,
      stop: () => {
        throw new Error('the window is gone')
      }
    })
    expect(r2).toEqual({ moved: 2, total: 2, went: files('s', 2) })
  })
})
