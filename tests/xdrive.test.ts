import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RcCaller } from '../src/main/rclone/client'
import { FAILING_TRIES, XDriveWatcher, isVaultUpload, phaseOf, toFiles, uploadedSince, type DoneEntry, type QueueItem, type StatsEntry, type XDriveNotice } from '../src/main/vault/xdrive'
import { afterAll, beforeAll, vi } from 'vitest'

const SRC = ':local{R5KD5}://?/C:/Users/x/AppData/Local/rclone/vfs/gcrypt'
const q = (o: Partial<QueueItem> & { name: string; id: number }): QueueItem => ({ size: 100, expiry: 2.8, tries: 0, delay: 5, uploading: false, ...o })

type World = { vfses: string[]; queue: QueueItem[]; cache: Record<string, unknown>; transferring: StatsEntry[]; transferred: DoneEntry[]; stat: Record<string, number | null>; fail: boolean; calls: string[] }
const world = (): World => ({ vfses: ['gcrypt:'], queue: [], cache: { bytesUsed: 0, erroredFiles: 0, outOfSpace: false }, transferring: [], transferred: [], stat: {}, fail: false, calls: [] })
const fakeRc = (w: World): RcCaller => (async (p: string, a: any = {}) => {
  w.calls.push(p)
  if (w.fail) throw new Error('connect ECONNREFUSED')
  if (p === 'vfs/list') return { vfses: w.vfses }
  if (p === 'vfs/queue') return { queue: w.queue }
  if (p === 'vfs/stats') return { diskCache: w.cache, fs: 'gcrypt:' }
  if (p === 'core/stats') return { transferring: w.transferring }
  if (p === 'core/transferred') return { transferred: w.transferred }
  if (p === 'operations/stat') return { item: w.stat[a.remote] == null ? null : { Size: w.stat[a.remote] } }
  throw new Error('unexpected ' + p)
}) as RcCaller

function watcher(w: World, clock = { t: 1_000_000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-xdrive-'))
  const notices: XDriveNotice[] = []
  const x = new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: path.join(dir, 'xdrive.json'), quietMs: 8000, notify: (n) => notices.push(n), now: () => clock.t })
  return { x, notices, clock, statePath: path.join(dir, 'xdrive.json') }
}

describe('phases and progress', () => {
  it('tells waiting, uploading and retrying apart', () => {
    expect(phaseOf(q({ name: 'a', id: 1 }))).toBe('waiting')
    expect(phaseOf(q({ name: 'a', id: 1, tries: 1, uploading: true, expiry: -3 }))).toBe('uploading')
    expect(phaseOf(q({ name: 'a', id: 1, tries: 2, expiry: 9.2 }))).toBe('retrying')
  })
  it('takes only the drive\'s own uploads from the stats', () => {
    expect(isVaultUpload({ group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC }, 'gcrypt')).toBe(true)
    expect(isVaultUpload({ group: 'transfer-ab12', dstFs: 'gcrypt:', srcFs: SRC }, 'gcrypt')).toBe(false)
    expect(isVaultUpload({ group: 'global_stats', dstFs: 'gcrypt:up', srcFs: 'C:/pc' }, 'gcrypt')).toBe(false)
    expect(isVaultUpload({ group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC.replace('gcrypt', 'other') }, 'gcrypt')).toBe(false)
  })
  it('lists uploading files first with their progress, then the next to start, and caps the list', () => {
    const queue = [q({ name: 'late', id: 3, expiry: 4.2 }), q({ name: 'soon', id: 2, expiry: 0.4 }), q({ name: 'd/now.bin', id: 1, tries: 1, uploading: true, expiry: -3, size: 1000 })]
    const r = toFiles(queue, [{ name: 'd/now.bin', percentage: 64, speed: 2000, eta: 1, group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC }], 'gcrypt')
    expect(r.files.map((f) => [f.path, f.phase, f.percent, f.startsInSec])).toEqual([['d/now.bin', 'uploading', 64, undefined], ['soon', 'waiting', undefined, 1], ['late', 'waiting', undefined, 5]])
    expect([r.waiting, r.uploading, r.more]).toEqual([2, 1, 0])
    const many = toFiles(Array.from({ length: 130 }, (_, i) => q({ name: 'f' + i, id: i })), [], 'gcrypt')
    expect([many.files.length, many.more, many.waiting]).toEqual([100, 30, 130])
  })
  it('counts a finished record only when it is newer than the first sighting', () => {
    const rec = (at: string, error = ''): DoneEntry => ({ name: 'a.bin', error, completed_at: at, group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC })
    const seen = Date.parse('2026-12-02T09:40:27+09:00')
    expect(uploadedSince('a.bin', seen, [rec('2026-12-02T09:40:40+09:00')], 'gcrypt')).toBe(true)
    expect(uploadedSince('a.bin', seen, [rec('2026-12-01T09:40:40+09:00')], 'gcrypt')).toBe(false)
    expect(uploadedSince('a.bin', seen, [rec('2026-12-02T09:40:40+09:00', 'boom')], 'gcrypt')).toBe(false)
  })
})

describe('XDriveWatcher', () => {
  it('reports a file that left the queue with a fresh clean record as uploaded', async () => {
    const w = world(); const { x, clock } = watcher(w)
    w.queue = [q({ name: '폴더/첫째.bin', id: 1, size: 12582912 })]
    await x.poll()
    expect([x.state.mounted, x.state.waiting, x.pending()]).toEqual([true, 1, 1])
    w.queue = []; clock.t += 13000
    w.transferred = [{ name: '폴더/첫째.bin', error: '', completed_at: new Date(clock.t - 1000).toISOString(), group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC }]
    await x.poll()
    expect(x.state.recent.map((r) => [r.path, r.size, r.result])).toEqual([['폴더/첫째.bin', 12582912, 'uploaded']])
    expect(w.calls).not.toContain('operations/stat')
  })
  it('asks the vault when there is no fresh record: same size there means uploaded, otherwise removed', async () => {
    const w = world(); const { x, clock } = watcher(w)
    w.queue = [q({ name: 'old-name.bin', id: 1, size: 50 }), q({ name: 'cancelled.mkv', id: 2, size: 70 })]
    await x.poll()
    w.transferred = [{ name: 'old-name.bin', error: '', completed_at: new Date(clock.t - 86_400_000).toISOString(), group: 'global_stats', dstFs: 'gcrypt:', srcFs: SRC }]
    w.stat = { 'old-name.bin': 50, 'cancelled.mkv': null }
    w.queue = []; clock.t += 3000
    await x.poll()
    expect(Object.fromEntries(x.state.recent.map((r) => [r.path, r.result]))).toEqual({ 'old-name.bin': 'uploaded', 'cancelled.mkv': 'removed' })
  })
  it('without the drive it asks rclone only for the list of drives, and survives rclone being away', async () => {
    const w = world(); w.vfses = []; const { x } = watcher(w)
    await x.poll()
    expect(x.state.mounted).toBe(false)
    expect(w.calls).toEqual(['vfs/list'])
    w.fail = true
    await expect(x.poll()).resolves.toBeUndefined()
  })
  it('says once that everything is up, after the queue has stayed empty for the quiet time', async () => {
    const w = world(); const { x, notices, clock } = watcher(w)
    w.queue = [q({ name: 'a', id: 1, size: 5 }), q({ name: 'b', id: 2, size: 6 })]
    await x.poll()
    w.queue = []; w.stat = { a: 5, b: 6 }; clock.t += 2000
    await x.poll()
    expect(notices).toEqual([])
    clock.t += 9000
    await x.poll(); await x.poll()
    expect(notices).toEqual([{ kind: 'all-uploaded', count: 2 }])
  })
  it('tells about a file that keeps failing once, and about the cache running out of space once', async () => {
    const w = world(); const { x, notices } = watcher(w)
    w.queue = [q({ name: 'stuck.bin', id: 7, tries: FAILING_TRIES, expiry: 40 })]
    w.cache = { bytesUsed: 9, erroredFiles: 1, outOfSpace: true }
    await x.poll(); await x.poll()
    expect(notices).toEqual([{ kind: 'failing', names: ['stuck.bin'], tries: FAILING_TRIES }, { kind: 'out-of-space' }])
    expect([x.state.errored, x.state.outOfSpace, x.state.files[0].phase]).toEqual([1, true, 'retrying'])
  })
  it('remembers on disk that files were left, and offers them as leftover when the drive is not connected', async () => {
    const w = world(); const a = watcher(w)
    w.queue = [q({ name: 'a', id: 1 })]
    await a.x.poll()
    expect(JSON.parse(fs.readFileSync(a.statePath, 'utf8')).pending).toBe(1)
    const w2 = world(); w2.vfses = []
    const b = new XDriveWatcher({ rc: () => fakeRc(w2), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: a.statePath })
    expect(b.leftover()).toBe(1)
    await b.poll()
    expect(b.state.leftover).toBe(1)
    w2.vfses = ['gcrypt:']
    await b.poll()
    expect([b.leftover(), b.state.leftover]).toEqual([0, undefined])
  })
  it('shows the files Explorer is still copying into the drive and counts them as activity', async () => {
    const w = world()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-xdrive-'))
    let writing = Array.from({ length: 23 }, (_, i) => ({ rel: `애니/영상${i}.mkv`, size: 1000 + i }))
    const x = new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: path.join(dir, 'xdrive.json'), copying: () => writing, copyingMs: 0 })
    await x.poll()
    expect([x.state.copying.length, x.state.copyingMore, x.state.copying[0]]).toEqual([20, 3, { path: '애니/영상0.mkv', size: 1000 }])
    expect([x.active(), x.pending()]).toEqual([true, 0])
    writing = []
    await x.poll()
    expect([x.state.copying, x.active()]).toEqual([[], false])
    w.vfses = []; writing = [{ rel: 'a', size: 1 }]
    await x.poll()
    expect(x.state.copying).toEqual([])
  })
  it('keeps the list of interrupted files until it is cleared', async () => {
    const w = world(); const { x, notices, statePath } = watcher(w)
    x.addInterrupted([{ path: '애니/영상09.mkv', size: 8388608, at: 5 }])
    expect(notices).toEqual([{ kind: 'interrupted', count: 1 }])
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).interrupted).toHaveLength(1)
    x.clearInterrupted()
    expect(x.state.interrupted).toEqual([])
  })
})

const tmpState = (): string => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-xdrive-')), 'xdrive.json')
const looks = (w: World): number => w.calls.filter((c) => c === 'vfs/list').length

// Every folder this file makes (the helpers above included) starts with this prefix, which no other test uses.
const TMP_PREFIX = 'cloudvault-xdrive-'
const ownTmp = (): string[] => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(TMP_PREFIX))
let tmpBefore = new Set<string>()
beforeAll(() => { tmpBefore = new Set(ownTmp()) })
afterAll(() => {
  for (const n of ownTmp()) if (!tmpBefore.has(n)) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true })
})

describe('XDriveWatcher edges', () => {
  it('writes how many are left when the drive goes away, by unmount or by rclone staying away', async () => {
    for (const leave of [(w: World) => { w.vfses = [] }, (w: World) => { w.fail = true }]) {
      const w = world(); const { x, statePath } = watcher(w)
      w.queue = [q({ name: 'a', id: 1 })]
      await x.poll()
      w.queue = [q({ name: 'a', id: 1 }), q({ name: 'b', id: 2 }), q({ name: 'c', id: 3 })]
      await x.poll()
      leave(w)
      await x.poll(); await x.poll(); await x.poll()
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).pending).toBe(3)
      expect([x.state.mounted, x.state.leftover]).toEqual([false, 3])
    }
  })
  it('tells about a failing file only once its third try has failed, not while that try runs', async () => {
    const w = world(); const { x, notices } = watcher(w)
    w.queue = [q({ name: 'stuck.bin', id: 7, tries: FAILING_TRIES, uploading: true, expiry: -2 })]
    await x.poll()
    expect(notices).toEqual([])
    w.queue = [q({ name: 'stuck.bin', id: 7, tries: FAILING_TRIES, expiry: 40 })]
    await x.poll(); await x.poll()
    expect(notices).toEqual([{ kind: 'failing', names: ['stuck.bin'], tries: FAILING_TRIES }])
  })
  it('keeps telling when one notice can not be shown, and addInterrupted() does not throw for it', async () => {
    const w = world(); const told: XDriveNotice[] = []
    const x = new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: tmpState(), notify: (n) => { told.push(n); throw new Error('toast failed') } })
    w.queue = [q({ name: 'stuck.bin', id: 7, tries: FAILING_TRIES, expiry: 40 })]
    w.cache = { bytesUsed: 9, erroredFiles: 1, outOfSpace: true }
    await x.poll()
    expect(told.map((n) => n.kind)).toEqual(['failing', 'out-of-space'])
    expect(() => x.addInterrupted([{ path: '애니/영상09.mkv', size: 8388608, at: 5 }])).not.toThrow()
    expect([told.at(-1), x.state.interrupted.length]).toEqual([{ kind: 'interrupted', count: 1 }, 1])
  })
  it('forgets the "all uploaded" it owed when the drive goes away', async () => {
    const w = world(); const { x, notices, clock } = watcher(w)
    w.queue = [q({ name: 'a', id: 1, size: 5 })]
    await x.poll()
    w.queue = []; w.stat = { a: 5 }; clock.t += 2000
    await x.poll()
    w.vfses = []; clock.t += 1000
    await x.poll()
    w.vfses = ['gcrypt:']; clock.t += 1000
    await x.poll()
    clock.t += 9000
    await x.poll(); await x.poll()
    expect(notices).toEqual([])
  })
  it('takes the drive for gone only after rclone has not answered three looks in a row', async () => {
    const w = world(); const { x } = watcher(w)
    w.queue = [q({ name: 'a', id: 1 })]
    await x.poll()
    w.fail = true
    await x.poll(); await x.poll()
    expect([x.state.mounted, x.state.waiting]).toEqual([true, 1])
    await x.poll()
    expect([x.state.mounted, x.state.waiting, x.state.leftover]).toEqual([false, 0, 1])
  })
  it('lets overlapping calls of poll() share one look', async () => {
    const w = world(); const { x } = watcher(w)
    w.queue = [q({ name: 'a', id: 1, size: 5 })]
    await x.poll()
    w.queue = []; w.stat = { a: 5 }
    await Promise.all([x.poll(), x.poll()])
    expect(x.state.recent).toHaveLength(1)
  })
  it('does not take a file that is queued again under a new id for one that left', async () => {
    const w = world(); const { x } = watcher(w)
    w.queue = [q({ name: 'a.bin', id: 1 })]
    await x.poll()
    w.queue = [q({ name: 'a.bin', id: 101 })]   // rclone started again: same file, new id
    await x.poll()
    expect(x.state.recent).toEqual([])
    expect(w.calls).not.toContain('operations/stat')
  })
  it('decides a file that left the queue at a later look when rclone could not answer for it', async () => {
    const w = world(); let statDown = true
    const flaky = (async (p: string, a?: any) => {
      if (p === 'operations/stat' && statDown) throw new Error('timeout')
      return fakeRc(w)(p, a)
    }) as RcCaller
    const x = new XDriveWatcher({ rc: () => flaky, vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: tmpState() })
    w.queue = [q({ name: 'a.bin', id: 1, size: 5 })]
    await x.poll()
    w.queue = []; w.stat = { 'a.bin': 5 }
    await x.poll()
    expect([x.state.recent, x.state.waiting]).toEqual([[], 0])
    statDown = false
    await x.poll()
    expect(x.state.recent.map((r) => [r.path, r.result])).toEqual([['a.bin', 'uploaded']])
  })
  it('asks for the files being copied at most every copyingMs, and keeps the last answer when asking fails', async () => {
    const w = world(); const clock = { t: 1_000_000 }
    let answer: () => { rel: string; size: number }[] = () => [{ rel: 'a', size: 1 }]
    const x = new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: tmpState(), now: () => clock.t, copying: () => answer() })
    await x.poll()
    answer = () => [{ rel: 'b', size: 2 }]
    clock.t += 1000
    await x.poll()
    expect(x.state.copying).toEqual([{ path: 'a', size: 1 }])
    clock.t += 1000
    await x.poll()
    expect(x.state.copying).toEqual([{ path: 'b', size: 2 }])
    answer = () => { throw new Error('busy') }
    clock.t += 2000
    await x.poll()
    expect(x.state.copying).toEqual([{ path: 'b', size: 2 }])
  })
  it('says everything is up only once nothing is being copied either, counting the quiet time from then', async () => {
    const w = world(); const clock = { t: 1_000_000 }; const notices: XDriveNotice[] = []
    let writing = [{ rel: 'big.mkv', size: 1 }]
    const x = new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: tmpState(), quietMs: 8000, notify: (n) => notices.push(n), now: () => clock.t, copying: () => writing, copyingMs: 0 })
    w.queue = [q({ name: 'small.txt', id: 1, size: 5 })]
    await x.poll()
    w.queue = []; w.stat = { 'small.txt': 5 }; clock.t += 2000
    await x.poll()
    expect(x.state.recent.map((r) => r.result)).toEqual(['uploaded'])
    for (let i = 0; i < 5; i++) { clock.t += 9000; await x.poll() }
    expect(notices).toEqual([])
    writing = []; clock.t += 9000
    await x.poll()
    clock.t += 7999
    await x.poll()
    expect(notices).toEqual([])
    clock.t += 1
    await x.poll(); await x.poll()
    expect(notices).toEqual([{ kind: 'all-uploaded', count: 1 }])
  })
  it('takes an unreadable state file for an empty one', () => {
    const statePath = tmpState()
    fs.writeFileSync(statePath, '\0\0\0')
    const x = new XDriveWatcher({ rc: () => fakeRc(world()), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath })
    expect([x.leftover(), x.state.interrupted, x.state.leftover]).toEqual([0, [], undefined])
  })
  it('writes how many are left when it stops', async () => {
    const w = world(); const { x, statePath } = watcher(w)
    w.queue = [q({ name: 'a', id: 1 })]
    await x.poll()
    w.queue = [q({ name: 'a', id: 1 }), q({ name: 'b', id: 2 }), q({ name: 'c', id: 3 })]
    await x.poll()
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).pending).toBe(1)
    x.stop()
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).pending).toBe(3)
  })
  it('looks every 2 s while there is work, every 5 s while there is none, and not at all after stop()', async () => {
    vi.useFakeTimers()
    try {
      const busy = world(); busy.queue = [q({ name: 'a', id: 1 })]
      const idle = world()
      const make = (w: World) => new XDriveWatcher({ rc: () => fakeRc(w), vaultRemote: 'gcrypt', mountPoint: () => 'X:', statePath: tmpState() })
      const a = make(busy); const b = make(idle)
      a.start(); b.start()
      await vi.advanceTimersByTimeAsync(0)
      expect([looks(busy), looks(idle)]).toEqual([1, 1])
      await vi.advanceTimersByTimeAsync(10_000)
      expect([looks(busy), looks(idle)]).toEqual([6, 3])
      a.stop(); b.stop()
      await vi.advanceTimersByTimeAsync(60_000)
      expect([looks(busy), looks(idle)]).toEqual([6, 3])
    } finally {
      vi.useRealTimers()
    }
  })
})
