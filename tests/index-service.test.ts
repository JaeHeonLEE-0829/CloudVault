import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import { INDEX_FILE, loadIndex, saveIndex } from '../src/main/search/indexFile'
import { DAILY_MS, FIRST_RETRY_MS, IndexService, REFRESH_DELAY_MS, vaultIdentity, type IndexDeps } from '../src/main/search/indexService'
import { NameIndex } from '../src/main/search/nameIndex'
import { RECENT_MS } from '../src/main/vault/recentChanges'
import type { DirEntry, IndexStatus } from '../src/shared/types'

type Item = { isDir: boolean; size?: number; modTime?: string }
type Deferred = { promise: Promise<void>; release: () => void }
const deferred = (): Deferred => {
  let release!: () => void
  const promise = new Promise<void>((r) => (release = r))
  return { promise, release }
}

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => (p.lastIndexOf('/') < 0 ? '' : p.slice(0, p.lastIndexOf('/')))

/** A fake rclone: a tree of paths, with recursive lists of a top folder that wait until the test lets them go. */
class FakeVault {
  tree: Record<string, Item> = {
    '사진': { isDir: true },
    '사진/2024': { isDir: true },
    '사진/2024/바다.jpg': { isDir: false, size: 10, modTime: '2024-01-01T00:00:00Z' },
    '문서': { isDir: true },
    '문서/보고서.txt': { isDir: false, size: 20 },
    'top.txt': { isDir: false, size: 5 }
  }
  calls: { path: string; params: any }[] = []
  holds = new Map<string, Deferred>()
  failFolder: { folder: string; message: string } | null = null
  private jobs = new Map<number, { done: boolean; stopped: boolean; error: string; list: any[] }>()
  private nextJob = 1
  remote = 'gdrive:vault'

  private item(p: string): any {
    const it = this.tree[p]
    return { Path: p, Name: lastPiece(p), Size: it.isDir ? -1 : (it.size ?? 0), ModTime: it.modTime ?? '', IsDir: it.isDir }
  }
  private children(dir: string): any[] {
    return Object.keys(this.tree).filter((p) => parentOf(p) === dir).map((p) => this.item(p))
  }
  private under(dir: string): any[] {
    return Object.keys(this.tree).filter((p) => p.startsWith(dir + '/')).map((p) => this.item(p))
  }

  rc: RcCaller = async (p: string, params: any = {}): Promise<any> => {
    this.calls.push({ path: p, params })
    if (p === 'config/dump') return { gcrypt: { type: 'crypt', remote: this.remote, password: 'SECRET' }, gdrive: { type: 'drive' } }
    if (p === 'operations/list') {
      const dir: string = params.remote
      const list = params.opt?.recurse ? this.under(dir) : this.children(dir)
      if (!params._async) return { list }
      const id = this.nextJob++
      const job = { done: false, stopped: false, error: '', list }
      this.jobs.set(id, job)
      const fail = this.failFolder?.folder === dir ? this.failFolder.message : ''
      const hold = this.holds.get(dir)
      void (hold ? hold.promise : Promise.resolve()).then(() => {
        job.error = fail
        job.done = true
      })
      return { jobid: id }
    }
    if (p === 'job/status') {
      const job = this.jobs.get(params.jobid)!
      if (!job.done) return { finished: false, success: false, error: '' }
      return { finished: true, success: job.error === '', error: job.error, output: { list: job.list } }
    }
    if (p === 'job/stop') {
      this.jobs.get(params.jobid)!.stopped = true
      return {}
    }
    throw new Error('unexpected rc ' + p)
  }
}

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmpDir = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-idxsvc-'))
  dirs.push(root)
  return path.join(root, 'index')
}

type Rig = { fake: FakeVault; svc: IndexService; dir: string; clock: { t: number }; deps: IndexDeps; updates: IndexStatus[]; idle: { v: boolean }; pending: { v: { path: string; isDir: boolean }[] } }
function rig(fake = new FakeVault(), dir = tmpDir()): Rig {
  const clock = { t: 1_000_000 }
  const idle = { v: true }
  const pending = { v: [] as { path: string; isDir: boolean }[] }
  const deps: IndexDeps & { pollMs?: number } = {
    rc: () => fake.rc,
    vaultRemote: () => 'gcrypt',
    dir,
    transfersIdle: () => idle.v,
    pending: () => pending.v,
    log: () => undefined,
    now: () => clock.t,
    pollMs: 5
  }
  const svc = new IndexService(deps)
  const updates: IndexStatus[] = []
  svc.on('update', (s: IndexStatus) => updates.push(s))
  return { fake, svc, dir, clock, deps, updates, idle, pending }
}

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}
const isState = (r: Rig, s: IndexStatus['state']) => (): boolean => r.svc.status().state === s

async function built(fake = new FakeVault()): Promise<Rig> {
  const r = rig(fake)
  await r.svc.start()
  await until(isState(r, 'ready'))
  return r
}

const entry = (p: string, isDir = false): DirEntry => ({ name: lastPiece(p), path: p, isDir, size: 1, modTime: '' })

describe('index service', () => {
  it('builds the whole vault and finds by name', async () => {
    const r = await built()
    const st = r.svc.status()
    expect(st).toEqual({ state: 'ready', count: 6, builtAt: r.clock.t })
    const res = r.svc.search('바다')
    expect(res.ready).toBe(true)
    expect(res.hits).toHaveLength(1)
    expect(res.hits[0].folder).toBe('사진/2024')
    expect(res.hits[0].path).toBe('사진/2024/바다.jpg')
    expect(res.hits[0].size).toBe(10)
    // The shape of the rc calls.
    const top = r.fake.calls.find((c) => c.path === 'operations/list' && !c.params._async)!
    expect(top.params).toEqual({ fs: 'gcrypt:', remote: '', opt: { noMimeType: true } })
    const sub = r.fake.calls.filter((c) => c.params._async)
    expect(sub.map((c) => c.params.remote).sort()).toEqual(['문서', '사진'])
    expect(sub[0].params).toMatchObject({ fs: 'gcrypt:', opt: { recurse: true, noMimeType: true }, _config: { UseListR: true } })
    // Saved on finishing.
    const got = await loadIndex(r.dir, 'gcrypt|gdrive:vault')
    expect(got?.index.size).toBe(6)
    // A folder's size is not the -1 rclone reports.
    expect(r.svc.search('사진').hits.find((h) => h.isDir)?.size).toBe(0)
  })

  it('counts up while building, folder by folder', async () => {
    const fake = new FakeVault()
    const hold = deferred()
    fake.holds.set('문서', hold)
    const r = rig(fake)
    await r.svc.start()
    await until(() => r.svc.status().state === 'building' && (r.svc.status() as any).count >= 4)
    const st = r.svc.status()
    expect(st).toEqual({ state: 'building', count: expect.any(Number), has: null })
    expect(r.svc.search('바다')).toEqual({ ready: false, total: 0, hits: [] })
    hold.release()
    await until(isState(r, 'ready'))
    expect(r.updates.some((u) => u.state === 'building')).toBe(true)
  })

  it('a change made while building is kept', async () => {
    const fake = new FakeVault()
    const hold = deferred()
    fake.holds.set('사진', hold)
    const r = rig(fake)
    await r.svc.start()
    await until(() => fake.calls.some((c) => c.params._async && c.params.remote === '사진'))
    r.svc.changed({ kind: 'add', entry: entry('새파일.txt') })
    r.svc.changed({ kind: 'add', entry: entry('사진/방금.jpg') })
    r.svc.changed({ kind: 'move', from: 'top.txt', to: '문서/top옮김.txt', isDir: false })
    hold.release()
    await until(isState(r, 'ready'))
    expect(r.svc.search('새파일').total).toBe(1)
    expect(r.svc.search('방금').hits[0]?.folder).toBe('사진')
    expect(r.svc.search('옮김').hits[0]?.folder).toBe('문서')
    expect(r.svc.search('top.txt').total).toBe(0)
    // And in the saved file.
    const got = await loadIndex(r.dir, 'gcrypt|gdrive:vault')
    expect(got!.index.search('새파일', () => false).total).toBe(1)
  })

  it('a top folder renamed or deleted elsewhere before its turn does not fail the build', async () => {
    const r = rig()
    r.fake.failFolder = { folder: '사진', message: 'directory not found' }
    await r.svc.start()
    await until(isState(r, 'ready'))
    expect(r.svc.search('보고서').total).toBe(1)
    expect(r.svc.search('사진').total).toBe(0)
    await r.svc.stop()
  })

  it('what is moved during a build out of a folder not read yet into one already read has its new place read again', async () => {
    const r = rig()
    // 문서 is read before the move and 사진 after it: neither list shows 2024.
    r.fake.tree = { '문서': { isDir: true }, '사진': { isDir: true }, '사진/2024': { isDir: true }, '사진/2024/바다.jpg': { isDir: false, size: 10 } }
    const hold0 = deferred()
    r.fake.holds.set('문서', hold0)
    void r.svc.start()
    await until(() => r.fake.calls.some((c) => c.params._async && c.params.remote === '문서'))
    delete r.fake.tree['사진/2024']
    delete r.fake.tree['사진/2024/바다.jpg']
    r.fake.tree['문서/2024'] = { isDir: true }
    r.fake.tree['문서/2024/바다.jpg'] = { isDir: false, size: 10 }
    r.svc.changed({ kind: 'move', from: '사진/2024', to: '문서/2024', isDir: true })
    const again = vi.spyOn(r.svc, 'refreshSubtree')
    hold0.release()
    await until(isState(r, 'ready'))
    expect(r.svc.search('2024').hits.map((h) => h.path)).toEqual(['문서/2024'])
    expect(again.mock.calls).toEqual([['문서/2024', true]])
    await r.svc.stop()
  })

  it('a delete made while building does not come back', async () => {
    const fake = new FakeVault()
    const hold = deferred()
    fake.holds.set('문서', hold)
    const r = rig(fake)
    await r.svc.start()
    await until(() => fake.calls.some((c) => c.params._async && c.params.remote === '문서'))
    // The list of 문서 was read (it holds the report) before the delete was sent.
    r.svc.changed({ kind: 'remove', path: '문서/보고서.txt', isDir: false })
    r.svc.changed({ kind: 'remove', path: '사진', isDir: true })
    hold.release()
    await until(isState(r, 'ready'))
    expect(r.svc.search('보고서').total).toBe(0)
    expect(r.svc.search('바다').total).toBe(0)
    expect(r.svc.status()).toMatchObject({ state: 'ready', count: 2 })
  })

  it('searches the old index while rebuilding', async () => {
    const r = await built()
    const hold = deferred()
    r.fake.holds.set('문서', hold)
    const st = r.svc.rebuild()
    expect(st).toEqual({ state: 'building', count: expect.any(Number), has: { count: 6, builtAt: r.clock.t } })
    // A second call leaves the running build as it is.
    r.svc.rebuild()
    const lists = (): number => r.fake.calls.filter((c) => c.params._async && c.params.remote === '문서').length
    await until(() => lists() >= 2)
    expect(lists()).toBe(2)
    const res = r.svc.search('바다')
    expect(res.ready).toBe(true)
    expect(res.hits).toHaveLength(1)
    // A change meanwhile reaches the old index at once.
    r.svc.changed({ kind: 'add', entry: entry('중간.txt') })
    expect(r.svc.search('중간').total).toBe(1)
    hold.release()
    await until(isState(r, 'ready'))
  })

  it("another vault's saved index is thrown away", async () => {
    const dir = tmpDir()
    const old = new NameIndex()
    old.put('옛날.txt', { name: '옛날.txt', isDir: false, size: 1, modTime: '' }, 0)
    await saveIndex(dir, { identity: 'gcrypt|gdrive:other', builtAt: 5 }, old)
    const r = rig(new FakeVault(), dir)
    await r.svc.start()
    // Nothing of the other vault is used meanwhile.
    expect(r.svc.search('옛날').ready).toBe(false)
    await until(isState(r, 'ready'))
    expect(r.svc.search('옛날').total).toBe(0)
    expect((await loadIndex(dir, 'gcrypt|gdrive:vault'))?.index.size).toBe(6)
    expect(r.updates.some((u) => u.state === 'failed')).toBe(false)
  })

  it('a broken file is rebuilt silently', async () => {
    const dir = tmpDir()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, INDEX_FILE), '{"version":1,"identity":"gcrypt|gdrive:vault","builtAt":1,"count":9}\n["",[["a",0,1,""]]]\n')
    const r = rig(new FakeVault(), dir)
    await r.svc.start()
    await until(isState(r, 'ready'))
    expect(r.svc.status()).toMatchObject({ count: 6 })
    expect(r.updates.some((u) => u.state === 'failed')).toBe(false)
  })

  it('a file that cannot be read at all (a real I/O error) is also rebuilt silently', async () => {
    const dir = tmpDir()
    // A folder where the file should be: reading it throws EISDIR, not a parse error.
    fs.mkdirSync(path.join(dir, INDEX_FILE), { recursive: true })
    const r = rig(new FakeVault(), dir)
    await r.svc.start()
    await until(isState(r, 'ready'))
    expect(r.updates.some((u) => u.state === 'failed')).toBe(false)
    expect((await loadIndex(dir, 'gcrypt|gdrive:vault'))?.index.size).toBe(6)
  })

  it('loads a saved index of this vault and uses it at once', async () => {
    const dir = tmpDir()
    const old = new NameIndex()
    old.put('저장.txt', { name: '저장.txt', isDir: false, size: 1, modTime: '' }, 0)
    await saveIndex(dir, { identity: 'gcrypt|gdrive:vault', builtAt: 777 }, old)
    const r = rig(new FakeVault(), dir)
    await r.svc.start()
    expect(r.svc.status()).toEqual({ state: 'ready', count: 1, builtAt: 777 })
    expect(r.svc.search('저장').total).toBe(1)
    expect(r.fake.calls.some((c) => c.path === 'operations/list')).toBe(false)
    // start() is idempotent.
    await r.svc.start()
    expect(r.fake.calls.filter((c) => c.path === 'config/dump')).toHaveLength(1)
    await r.svc.stop()
  })

  it('a failed build reports the reason and keeps the old index', async () => {
    const r = await built()
    r.fake.failFolder = { folder: '문서', message: `boom ${'x'.repeat(300)}\nsecond line` }
    r.svc.rebuild()
    await until(isState(r, 'failed'))
    const st = r.svc.status()
    expect(st.state).toBe('failed')
    if (st.state === 'failed') {
      expect(st.reason.startsWith('boom xxx')).toBe(true)
      expect(st.reason).not.toContain('second')
      expect(st.reason.length).toBeLessThanOrEqual(200)
      expect(st.has).toEqual({ count: 6, builtAt: r.clock.t })
    }
    expect(r.svc.search('바다').ready).toBe(true)
    expect(r.svc.search('바다').total).toBe(1)
  })

  it('a failed first build has no old index', async () => {
    const fake = new FakeVault()
    fake.failFolder = { folder: '사진', message: 'nope' }
    const r = rig(fake)
    await r.svc.start()
    await until(isState(r, 'failed'))
    expect(r.svc.status()).toEqual({ state: 'failed', reason: 'nope', has: null })
    expect(r.svc.search('바다').ready).toBe(false)
    expect(fs.existsSync(path.join(r.dir, INDEX_FILE))).toBe(false)
  })

  it('the daily rebuild waits until transfers are idle', async () => {
    const r = await built()
    const tops = (): number => r.fake.calls.filter((c) => c.path === 'operations/list' && !c.params._async && c.params.remote === '').length
    expect(tops()).toBe(1)
    r.clock.t += DAILY_MS - 1
    await r.svc.tick()
    expect(tops()).toBe(1)
    r.clock.t += 2
    r.idle.v = false
    await r.svc.tick()
    expect(tops()).toBe(1)
    expect(r.svc.status().state).toBe('ready')
    r.idle.v = true
    await r.svc.tick()
    expect(r.svc.status().state).toBe('building')
    await until(isState(r, 'ready'))
    expect(tops()).toBe(2)
    expect(r.svc.status()).toMatchObject({ builtAt: r.clock.t })
  })

  it('saves a changed index on the tick, and on stop', async () => {
    const r = await built()
    r.svc.changed({ kind: 'add', entry: entry('틱.txt') })
    expect((await loadIndex(r.dir, 'gcrypt|gdrive:vault'))!.index.size).toBe(6)
    await r.svc.tick()
    expect((await loadIndex(r.dir, 'gcrypt|gdrive:vault'))!.index.size).toBe(7)
    r.svc.changed({ kind: 'add', entry: entry('끝.txt') })
    await r.svc.stop()
    expect((await loadIndex(r.dir, 'gcrypt|gdrive:vault'))!.index.size).toBe(8)
  })

  it('fitFolder keeps what the app made in the last 2 minutes', async () => {
    const r = await built()
    r.clock.t += 1000
    r.svc.changed({ kind: 'add', entry: entry('사진/방금.jpg') })
    r.svc.changed({ kind: 'add', entry: entry('사진/새폴더', true) })
    r.svc.changed({ kind: 'move', from: 'top.txt', to: '사진/옮김.txt', isDir: false })
    // Something deeper under the new folder is protected too.
    r.svc.changed({ kind: 'add', entry: entry('사진/새폴더/안.txt') })
    r.clock.t += 1000
    const startedAt = r.clock.t
    r.clock.t += 1000
    // The listing of 사진 lacks them all, and lacks 2024 (which was there before the listing began).
    r.svc.fitFolder('사진', [{ ...entry('사진/들어옴.png') }], startedAt)
    expect(r.svc.search('방금').total).toBe(1)
    expect(r.svc.search('새폴더').total).toBe(1)
    expect(r.svc.search('옮김').total).toBe(1)
    expect(r.svc.search('들어옴').total).toBe(1)
    expect(r.svc.search('2024').total).toBe(0)
    // The sub-folder went with its content.
    expect(r.svc.search('바다').total).toBe(0)
    // After 2 minutes nothing is kept.
    r.clock.t += RECENT_MS + 1
    r.svc.fitFolder('사진', [], r.clock.t)
    expect(r.svc.search('방금').total).toBe(0)
    expect(r.svc.search('새폴더').total).toBe(0)
    expect(r.svc.search('안.txt').total).toBe(0)
    expect(r.svc.search('옮김').total).toBe(0)
  })

  it('fitFolder does nothing without an index', async () => {
    const r = rig()
    r.svc.fitFolder('사진', [entry('사진/x.png')], 0)
    expect(r.svc.search('x.png').ready).toBe(false)
    expect(r.svc.status()).toEqual({ state: 'none' })
  })

  it('search hides pending deletes', async () => {
    const r = await built()
    r.pending.v = [
      { path: '문서/보고서.txt', isDir: false },
      { path: '사진', isDir: true }
    ]
    expect(r.svc.search('보고서').total).toBe(0)
    expect(r.svc.search('바다').total).toBe(0)
    expect(r.svc.search('사진').total).toBe(0)
    expect(r.svc.search('top').total).toBe(1)
    r.pending.v = []
    expect(r.svc.search('바다').total).toBe(1)
  })

  it('stop during the first build saves nothing', async () => {
    const fake = new FakeVault()
    fake.holds.set('사진', deferred())
    const r = rig(fake)
    await r.svc.start()
    await until(() => fake.calls.some((c) => c.params._async && c.params.remote === '사진'))
    await r.svc.stop()
    expect(fs.existsSync(path.join(r.dir, INDEX_FILE))).toBe(false)
    expect(fs.existsSync(path.join(r.dir, INDEX_FILE + '.tmp'))).toBe(false)
    expect(r.updates.some((u) => u.state === 'failed')).toBe(false)
    // The job was stopped.
    expect(fake.calls.some((c) => c.path === 'job/stop')).toBe(true)
  })

  it('forget empties the index and deletes the file', async () => {
    const r = await built()
    await r.svc.forget()
    expect(r.svc.status()).toEqual({ state: 'none' })
    expect(r.svc.search('바다').ready).toBe(false)
    expect(fs.existsSync(path.join(r.dir, INDEX_FILE))).toBe(false)
    // Starting again builds a fresh one.
    await r.svc.start()
    await until(isState(r, 'ready'))
    await r.svc.stop()
  })

  it('refreshSubtree puts what is there a little later and removes nothing', async () => {
    const r = await built()
    r.fake.tree['사진/2024/새것.jpg'] = { isDir: false, size: 3 }
    r.fake.tree['사진/2024/새폴더'] = { isDir: true }
    r.fake.tree['사진/2024/새폴더/깊이.txt'] = { isDir: false, size: 3 }
    delete r.fake.tree['사진/2024/바다.jpg']
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    r.svc.refreshSubtree('사진/2024/새폴더', true)
    r.svc.refreshSubtree('사진/2024/새것.jpg', false)
    expect(r.svc.search('깊이').total).toBe(0)
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS - 1)
    expect(r.svc.search('깊이').total).toBe(0)
    await vi.advanceTimersByTimeAsync(2)
    vi.useRealTimers()
    await until(() => r.svc.search('깊이').total === 1 && r.svc.search('새것').total === 1)
    // A file gone from the listing stays until a listing of its folder says so.
    expect(r.svc.search('바다').total).toBe(1)
    // The folder of a file was listed without recursing.
    const lists = r.fake.calls.filter((c) => c.path === 'operations/list' && !c.params._async && c.params.remote === '사진/2024')
    expect(lists[0].params.opt.recurse).toBeFalsy()
    await r.svc.stop()
  })

  it('a restore within 2 minutes of a delete is still refreshed', async () => {
    const r = await built()
    r.clock.t += 1000
    // Deleted, then restored from the trash a little later; the folder holds more than the restore tells.
    r.svc.changed({ kind: 'remove', path: '사진', isDir: true })
    expect(r.svc.search('바다').total).toBe(0)
    r.clock.t += 1000
    r.svc.changed({ kind: 'add', entry: entry('사진', true) })
    // A file deleted and one of the same name uploaded.
    r.svc.changed({ kind: 'remove', path: '문서/보고서.txt', isDir: false })
    r.svc.changed({ kind: 'add', entry: entry('문서/보고서.txt') })
    // Renamed away and back.
    r.svc.changed({ kind: 'move', from: 'top.txt', to: 'top2.txt', isDir: false })
    r.svc.changed({ kind: 'move', from: 'top2.txt', to: 'top.txt', isDir: false })
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    r.svc.refreshSubtree('사진', true)
    r.svc.refreshSubtree('문서/보고서.txt', false)
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1)
    vi.useRealTimers()
    await until(() => r.svc.search('바다').total === 1)
    expect(r.svc.search('보고서').hits[0].size).toBe(20)
    await r.svc.stop()
  })

  it('a refresh does not put back what the app deleted since', async () => {
    const r = await built()
    r.clock.t += 1000
    r.svc.changed({ kind: 'remove', path: '사진', isDir: true })
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    r.svc.refreshSubtree('사진', true)
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1)
    vi.useRealTimers()
    await new Promise((res) => setTimeout(res, 50))
    expect(r.svc.search('바다').total).toBe(0)
  })

  it('300 file refreshes in one folder make one list; at most 2 refreshes run at once', async () => {
    const r = await built()
    for (let i = 0; i < 300; i++) r.fake.tree[`사진/2024/up${i}.jpg`] = { isDir: false, size: 3 }
    const lists = (): number =>
      r.fake.calls.filter((c) => c.path === 'operations/list' && !c.params._async && c.params.remote === '사진/2024').length
    const before = lists()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    for (let i = 0; i < 300; i++) r.svc.refreshSubtree(`사진/2024/up${i}.jpg`, false)
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1)
    vi.useRealTimers()
    await until(() => r.svc.search('up299').total === 1)
    expect(lists() - before).toBe(1)
    expect(r.svc.search('up0.jpg').total).toBe(1)
    // A folder request on the same key is recursive and replaces the file ones; the other folders wait their turn (max 2).
    let running = 0
    let peak = 0
    const inner = r.fake.rc
    const gate = deferred()
    const rc: RcCaller = async (p: string, params: any = {}): Promise<any> => {
      if (p === 'operations/list' && !params._async) {
        running++
        peak = Math.max(peak, running)
        await gate.promise
        running--
      }
      return inner(p, params)
    }
    const r2 = await built()
    ;(r2.deps as any).rc = () => rc
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    for (const f of ['사진', '문서', '사진/2024', 'a', 'b']) r2.svc.refreshSubtree(f, true)
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1)
    vi.useRealTimers()
    await new Promise((res) => setTimeout(res, 30))
    expect(peak).toBe(2)
    gate.release()
    await new Promise((res) => setTimeout(res, 30))
    await r.svc.stop()
    await r2.svc.stop()
  })

  it('a lagging listing does not bring a just-deleted item back (fitFolder)', async () => {
    const r = await built()
    r.clock.t += 1000
    r.svc.changed({ kind: 'remove', path: '사진/2024', isDir: true })
    expect(r.svc.search('바다').total).toBe(0)
    r.clock.t += 1000
    // The listing is older than the delete and still holds it (and what is below it).
    r.svc.fitFolder('사진', [entry('사진/2024', true)], r.clock.t - 500)
    r.svc.fitFolder('사진/2024', [entry('사진/2024/바다.jpg')], r.clock.t - 500)
    expect(r.svc.search('2024').total).toBe(0)
    expect(r.svc.search('바다').total).toBe(0)
    // After 2 minutes the stamp no longer speaks.
    r.clock.t += RECENT_MS + 1
    r.svc.fitFolder('사진', [entry('사진/2024', true)], r.clock.t)
    expect(r.svc.search('2024').total).toBe(1)
  })

  it('a failed first build is tried again 30 minutes after the failure, when transfers rest', async () => {
    const fake = new FakeVault()
    fake.failFolder = { folder: '사진', message: 'nope' }
    const r = rig(fake)
    await r.svc.start()
    await until(isState(r, 'failed'))
    const tops = (): number => fake.calls.filter((c) => c.path === 'operations/list' && !c.params._async && c.params.remote === '').length
    expect(tops()).toBe(1)
    r.clock.t += FIRST_RETRY_MS - 1
    await r.svc.tick()
    expect(tops()).toBe(1)
    r.clock.t += 2
    r.idle.v = false
    await r.svc.tick()
    expect(tops()).toBe(1)
    r.idle.v = true
    fake.failFolder = null
    await r.svc.tick()
    await until(isState(r, 'ready'))
    expect(tops()).toBe(2)
    await r.svc.stop()
  })

  it('changes made before the saved index loads are applied to it', async () => {
    const r1 = await built()
    await r1.svc.stop()
    const r2 = rig(new FakeVault(), r1.dir)
    const started = r2.svc.start()
    r2.svc.changed({ kind: 'add', entry: entry('틈새.txt') })
    await started
    expect(r2.svc.status().state).toBe('ready')
    expect(r2.svc.search('틈새').total).toBe(1)
    await r2.svc.stop()
  })

  it('changes made before the first build begins are replayed by it', async () => {
    const r = rig()
    const started = r.svc.start()
    r.svc.changed({ kind: 'add', entry: entry('먼저.txt') })
    await started
    await until(isState(r, 'ready'))
    expect(r.svc.search('먼저').total).toBe(1)
    await r.svc.stop()
  })

  it('no build starts while the saved index is still being read', async () => {
    const r1 = await built()
    await r1.svc.stop()
    const fake2 = new FakeVault()
    const r2 = rig(fake2, r1.dir)
    const started = r2.svc.start()
    // The daily check that falls into the reading starts nothing.
    await r2.svc.tick()
    await started
    expect(r2.svc.status().state).toBe('ready')
    expect(fake2.calls.filter((c) => c.path === 'operations/list')).toHaveLength(0)
    await r2.svc.stop()
  })

  // v12 (A43): [색인 새로 고침] pressed while the saved index is being read is remembered, not dropped.
  it('a rebuild asked for while the saved index is being read begins when the reading ends', async () => {
    const r1 = await built()
    await r1.svc.stop()
    const fake2 = new FakeVault()
    fake2.tree['새로 생긴.txt'] = { isDir: false, size: 1 }
    const r2 = rig(fake2, r1.dir)
    const started = r2.svc.start()
    // The settings line says at once that the index is being made; no list has been asked for yet.
    expect(r2.svc.rebuild()).toEqual({ state: 'building', count: 0, has: null })
    expect(r2.updates.at(-1)).toEqual({ state: 'building', count: 0, has: null })
    expect(fake2.calls.filter((c) => c.path === 'operations/list')).toHaveLength(0)
    // Pressing again changes nothing (one update, one build).
    const heard = r2.updates.length
    r2.svc.rebuild()
    expect(r2.updates).toHaveLength(heard)
    await started
    // The reading is over: the build runs on the loaded index (the old names stay searchable) and then replaces it.
    expect(r2.svc.status().state).toBe('building')
    expect(r2.svc.search('바다').total).toBe(1)
    await until(isState(r2, 'ready'))
    expect(r2.svc.search('새로 생긴').total).toBe(1)
    expect(fake2.calls.filter((c) => c.path === 'operations/list' && c.params.remote === '')).toHaveLength(1)
    await r2.svc.stop()
  })

  it('a rebuild asked for while the reading fails is forgotten: the failure shows and the button works again', async () => {
    const fake = new FakeVault()
    const r = rig(fake)
    const real = fake.rc
    let fail = true
    fake.rc = (async (p: string, params?: any) => {
      if (fail && p === 'config/dump') throw new Error('rclone 이 응답하지 않습니다')
      return real(p, params)
    }) as RcCaller
    const started = r.svc.start()
    expect(r.svc.rebuild().state).toBe('building')
    await started
    expect(r.svc.status()).toEqual({ state: 'failed', reason: 'rclone 이 응답하지 않습니다', has: null })
    fail = false
    expect(r.svc.rebuild().state).toBe('building')
    await until(isState(r, 'ready'))
    await r.svc.stop()
  })

  it('a large folder listing is put across several turns', async () => {
    const fake = new FakeVault()
    for (let i = 0; i < 12_000; i++) fake.tree[`문서/f${i}.txt`] = { isDir: false, size: 1 }
    let turns = 0
    const r = rig(fake)
    const svc = new IndexService({ ...r.deps, yieldTurn: () => { turns++; return new Promise((res) => setImmediate(res)) } } as IndexDeps)
    await svc.start()
    await until(() => svc.status().state === 'ready', 15_000)
    expect(turns).toBeGreaterThanOrEqual(2)
    expect(svc.status()).toMatchObject({ count: 12_000 + 6 })
    await svc.stop()
  })

  it('changes queued during a large ingest are replayed, and a stop between chunks writes nothing', async () => {
    const fake = new FakeVault()
    for (let i = 0; i < 12_000; i++) fake.tree[`문서/f${i}.txt`] = { isDir: false, size: 1 }
    const r = rig(fake)
    let svc!: IndexService
    let n = 0
    svc = new IndexService({
      ...r.deps,
      yieldTurn: () => {
        // Between chunks a change arrives: it is journalled and lands in the new index.
        if (++n === 1) svc.changed({ kind: 'add', entry: entry('틈새.txt') })
        return new Promise((res) => setImmediate(res))
      }
    } as IndexDeps)
    await svc.start()
    await until(() => svc.status().state === 'ready', 15_000)
    expect(svc.search('틈새').total).toBe(1)
    await svc.stop()

    // Stopping while the build yields ends it without writing a file.
    const dir2 = tmpDir()
    let svc2!: IndexService
    svc2 = new IndexService({
      ...r.deps,
      dir: dir2,
      yieldTurn: () => {
        void svc2.stop()
        return new Promise((res) => setImmediate(res))
      }
    } as IndexDeps)
    await svc2.start()
    await new Promise((res) => setTimeout(res, 500))
    expect(fs.existsSync(path.join(dir2, INDEX_FILE))).toBe(false)
    expect(svc2.status().state).not.toBe('ready')
  })

  it('vaultIdentity reads only the vault remote of the dump', async () => {
    const fake = new FakeVault()
    expect(await vaultIdentity(fake.rc, 'gcrypt')).toBe('gcrypt|gdrive:vault')
    await expect(vaultIdentity(fake.rc, 'nothere')).rejects.toThrow()
  })
})

describe('index service with a real rclone', () => {
  it('builds from a real vault and finds the folder of a name', async () => {
    const { openVault, settings } = await import('./transfer-fixture')
    const fx = await openVault('cvidx')
    try {
      await fx.inVault('사진/2024/바다.jpg', 'sea')
      await fx.inVault('문서/보고서.txt', 'report')
      const dir = tmpDir()
      const svc = new IndexService({
        rc: () => fx.daemon.rc,
        vaultRemote: () => settings.vaultRemote,
        dir,
        transfersIdle: () => true,
        pending: () => [],
        log: () => undefined
      })
      await svc.start()
      await until(() => svc.status().state === 'ready' || svc.status().state === 'failed', 30_000)
      expect(svc.status()).toMatchObject({ state: 'ready' })
      const res = svc.search('바다')
      expect(res.hits).toHaveLength(1)
      expect(res.hits[0].folder).toBe('사진/2024')
      expect(res.hits[0].isDir).toBe(false)
      expect(svc.search('보고서').hits[0].folder).toBe('문서')
      expect(svc.search('2024').hits[0]).toMatchObject({ isDir: true, folder: '사진' })
      await svc.stop()
    } finally {
      await fx.close()
    }
  }, 60_000)
})
