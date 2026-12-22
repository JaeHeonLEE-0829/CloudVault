// Fast path, end to end against a real `rclone rcd`. Local folders stand in for the clouds and a fake
// downloader plays MEGA's own client: it copies a file into the staging folder under a temporary name,
// renames it, and sets the original date last, exactly the order the real client uses.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { buildStageMove, ProtectedRemoteError } from '../src/main/rclone/commands'
import { fitsLocal, runFast, type Downloader, type FastOptions, type FastProgress } from '../src/main/migration/fast'
import { classifyError, isTransient, MigrationQueue, type FastRunner } from '../src/main/migration/queue'
import type { RcCaller } from '../src/main/rclone/client'
import { movedText, movedTotal } from '../src/renderer/src/screens/migrationView'

let tmp: string
let daemon: RcloneDaemon
let n = 0

const BIG = 200_000
const OLD = new Date('2021-03-04T05:06:07Z')

function walk(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name)
    return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).replace(/\\/g, '/')]
  })
}

/** What MEGA's client reports for a folder: every file with its exact size and original date. */
function entriesOf(dir: string): { path: string; size: number; modTime: number }[] {
  return walk(dir).map((rel) => {
    const st = statSync(path.join(dir, ...rel.split('/')))
    return { path: rel, size: st.size, modTime: st.mtimeMs }
  })
}

function put(dir: string, rel: string, size: number, fill: number): void {
  const p = path.join(dir, ...rel.split('/'))
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, Buffer.alloc(size, fill))
  utimesSync(p, OLD, OLD)
}

type World = { src: string; dst: string; stageRoot: string; stageDir: string; srcFs: string; dstFs: string }

/** A fresh pair of "clouds" with three big files and two small ones. */
async function world(): Promise<World> {
  const id = `w${++n}`
  const src = path.join(tmp, id, 'src')
  const dst = path.join(tmp, id, 'dst')
  const stageRoot = path.join(tmp, id, 'cloudvault-stage') // the app's own name for it
  mkdirSync(dst, { recursive: true })
  put(src, '영상/여행 (최종).bin', BIG + 1000, 1)
  put(src, '영상/b.bin', BIG + 2000, 2)
  put(src, 'c.bin', BIG + 3000, 3)
  put(src, '영상/small.txt', 500, 4)
  put(src, 'note.txt', 300, 5)
  await daemon.rc('config/create', { name: `${id}src`, type: 'alias', parameters: { remote: src } })
  await daemon.rc('config/create', { name: `${id}dst`, type: 'alias', parameters: { remote: dst } })
  return { src, dst, stageRoot, stageDir: path.join(stageRoot, 'item'), srcFs: `${id}src:`, dstFs: `${id}dst:` }
}

class FakeClient implements Downloader {
  started: string[] = []
  cancelled = 0
  cancelledTags: string[] = []
  /** What the real client's transfer list would say, by source path. */
  states = new Map<string, { tag: string; state: string }>()
  private tag = 1000
  private timers = new Set<NodeJS.Timeout>()
  constructor(
    private srcDir: string,
    private opts: { delayMs?: number; never?: RegExp; undated?: RegExp; failInClient?: RegExp } = {}
  ) {}

  async status(): Promise<Map<string, { tag: string; state: string }>> {
    return new Map(this.states)
  }

  async cancel(tag: string): Promise<void> {
    this.cancelledTags.push(tag)
    for (const [p, s] of this.states) if (s.tag === tag) this.states.set(p, { tag, state: 'CANCELLED' })
  }

  async start(remotePath: string, localDir: string, _shouldStop?: () => boolean): Promise<void> {
    this.started.push(remotePath)
    const tag = String(++this.tag)
    if (this.opts.failInClient?.test(remotePath)) {
      // Queued fine, then failed inside the client: the file never appears.
      this.states.set(remotePath, { tag, state: 'FAILED' })
      return
    }
    this.states.set(remotePath, { tag, state: 'ACTIVE' })
    if (this.opts.never?.test(remotePath)) return
    const from = path.join(this.srcDir, ...remotePath.split('/').filter(Boolean))
    const name = path.basename(from)
    const t = setTimeout(() => {
      this.timers.delete(t)
      const part = path.join(localDir, `.getxfer.${this.started.length}.mega`)
      copyFileSync(from, part)
      renameSync(part, path.join(localDir, name))
      // (copying on Windows carries the date along, so "not dated yet" has to be set explicitly)
      const st = statSync(from)
      const when = this.opts.undated?.test(remotePath) ? new Date() : st.mtime
      utimesSync(path.join(localDir, name), when, when)
      this.states.set(remotePath, { tag, state: 'COMPLETED' })
    }, this.opts.delayMs ?? 50)
    this.timers.add(t)
  }

  async cancelAll(): Promise<void> {
    this.cancelled++
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }
}

function options(w: World, client: Downloader, extra: Partial<FastOptions> = {}): FastOptions {
  return {
    rc: daemon.rc,
    downloader: client,
    listFs: w.srcFs,
    destFs: w.dstFs,
    remoteRoot: '',
    stageRoot: w.stageRoot,
    stageDir: w.stageDir,
    capBytes: 10 * BIG,
    protectedRemotes: [w.srcFs.replace(':', '')],
    shouldStop: () => false,
    minSize: BIG,
    pollMs: 50,
    stallMs: 1500,
    dateGraceMs: 400,
    freeBytes: () => 1e15,
    ...extra
  }
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'cloudvault-fast-'))
  const conf = path.join(tmp, 'rclone.conf')
  writeFileSync(conf, '')
  daemon = new RcloneDaemon({ configPath: conf })
  await daemon.start()
}, 60000)

afterAll(async () => {
  await daemon?.stop()
  rmSync(tmp, { recursive: true, force: true })
})

describe('fast path', () => {
  it('moves only the big files, keeps their dates, and leaves nothing on disk', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    let peak = 0
    const r = await runFast(options(w, client, { onProgress: (p: FastProgress) => (peak = Math.max(peak, p.stagedBytes)) }))
    expect(r).toMatchObject({ stopped: false, doneFiles: 3, left: 0 })
    expect(r.doneBytes).toBe(3 * BIG + 6000)
    expect(walk(w.dst).sort()).toEqual(['c.bin', '영상/b.bin', '영상/여행 (최종).bin'])
    expect(readFileSync(path.join(w.dst, '영상', '여행 (최종).bin')).equals(Buffer.alloc(BIG + 1000, 1))).toBe(true)
    expect(statSync(path.join(w.dst, 'c.bin')).mtimeMs).toBe(OLD.getTime())
    expect(existsSync(w.stageDir)).toBe(false)
    // The source is never altered, and the small files are not this path's business.
    expect(walk(w.src).length).toBe(5)
    expect(client.started.sort()).toEqual(['/c.bin', '/영상/b.bin', '/영상/여행 (최종).bin'])
    expect(peak).toBeGreaterThan(0)
  }, 60000)

  it('reads the source through the given lister (MEGA\'s own client) instead of an rclone remote', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    let calls = 0
    const r = await runFast(
      options(w, client, {
        listFs: 'nosuchremote:', // would throw if it were still used
        listSource: async () => {
          calls++
          return entriesOf(w.src)
        }
      })
    )
    expect(calls).toBe(1)
    expect(r).toMatchObject({ stopped: false, doneFiles: 3, left: 0 })
    expect(walk(w.dst).sort()).toEqual(['c.bin', '영상/b.bin', '영상/여행 (최종).bin'])
    expect(statSync(path.join(w.dst, '영상', 'b.bin')).mtimeMs).toBe(OLD.getTime())
  }, 60000)

  it('a downloader that does not answer can not hold up a pause', async () => {
    const w = await world()
    let starts = 0
    const hanging: Downloader = {
      start: async (_remote, _dir, shouldStop) => {
        starts++
        const end = Date.now() + 60000
        while (!shouldStop?.() && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
        throw new Error('MEGAcmd did not answer')
      },
      cancelAll: async () => undefined
    }
    let stop = false
    setTimeout(() => (stop = true), 300)
    const t0 = Date.now()
    const r = await runFast(options(w, hanging, { shouldStop: () => stop }))
    expect(r.stopped).toBe(true)
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(starts).toBe(1)
  }, 30000)

  it('a downloader that keeps failing to start makes the fast path give up after a few files, not after all of them', async () => {
    const w = await world()
    for (let i = 0; i < 9; i++) put(w.src, `more/${i}.bin`, BIG + 10 + i, 9)
    let starts = 0
    const broken: Downloader = {
      start: async () => {
        starts++
        throw new Error('Not logged in.')
      },
      cancelAll: async () => undefined
    }
    const r = await runFast(options(w, broken, { startRetryDelaysMs: [1, 1, 1, 1] }))
    expect(starts).toBe(5)
    expect(r.doneFiles).toBe(0)
    expect(r.left).toBe(12)
    expect(r.error).toMatch(/Not logged in/)
    expect(walk(w.dst)).toEqual([])
  }, 60000)

  it('a client that is briefly not ready (restarting, reloading the account) is waited for, not given up on', async () => {
    const w = await world()
    const inner = new FakeClient(w.src)
    let failures = 0
    const restarting: Downloader = {
      start: async (remote, dir, shouldStop) => {
        if (failures < 3) {
          failures++
          throw new Error('[err: Not logged in.]')
        }
        return inner.start(remote, dir, shouldStop)
      },
      cancelAll: () => inner.cancelAll()
    }
    const r = await runFast(options(w, restarting, { startRetryDelaysMs: [20, 20, 20, 20, 20] }))
    expect(failures).toBe(3)
    expect(r).toMatchObject({ doneFiles: 3, left: 0 })
    expect(r.error).toBeUndefined()
  }, 60000)

  it('staging left behind by other items is cleared when an item starts', async () => {
    const w = await world()
    const other = path.join(w.stageRoot, 'other-item')
    mkdirSync(other, { recursive: true })
    writeFileSync(path.join(other, 'left over.bin'), Buffer.alloc(1000))
    const client = new FakeClient(w.src)
    const r = await runFast(options(w, client))
    expect(r.doneFiles).toBe(3)
    expect(existsSync(other)).toBe(false)
  }, 60000)

  it('an unexpected failure inside the fast path stops its own uploads and downloads before it gives up', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    const stopped: number[] = []
    let moves = 0
    const rc: RcCaller = async (p, params) => {
      if (p === 'operations/movefile') {
        moves++
        return { jobid: 800000 + moves } as any // pretend the upload is running
      }
      if (p === 'job/status' && Number(params?.jobid) > 800000) {
        if (moves >= 1) throw new Error('read ECONNRESET')
      }
      if (p === 'job/stop' && Number(params?.jobid) > 800000) {
        stopped.push(Number(params?.jobid))
        return {} as any
      }
      return daemon.rc(p, params)
    }
    const cancelledBefore = client.cancelled
    await expect(runFast(options(w, client, { rc }))).rejects.toThrow(/ECONNRESET/)
    expect(moves).toBeGreaterThan(0)
    expect(stopped.length).toBe(moves)
    expect(client.cancelled).toBeGreaterThan(cancelledBefore + 1) // at the start, and again on the way out
  }, 60000)

  it('an upload turned away by the per-minute rate limit is tried again without counting as a failure', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    let throttled = 0
    const fakeJobs = new Set<number>()
    const rc: RcCaller = async (p, params) => {
      if (p === 'operations/movefile' && (params as any)?.dstRemote === 'c.bin' && throttled < 4) {
        throttled++
        const id = 700000 + n * 10 + throttled
        fakeJobs.add(id)
        return { jobid: id } as any
      }
      if (p === 'job/status' && fakeJobs.has(Number(params?.jobid))) {
        return { finished: true, success: false, error: 'googleapi: Error 403: User Rate Limit Exceeded, userRateLimitExceeded', duration: 1 } as any
      }
      return daemon.rc(p, params)
    }
    const r = await runFast(options(w, client, { rc, classify: classifyError, transient: isTransient, retryDelayMs: 10 }))
    expect(throttled).toBe(4)
    expect(r).toMatchObject({ doneFiles: 3, left: 0 })
    expect(walk(w.dst)).toContain('c.bin')
  }, 60000)

  it('a big-file folder that can not be used is ignored instead of stopping the fast path', async () => {
    const w = await world()
    const blocker = path.join(path.dirname(w.stageRoot), 'not-a-folder')
    writeFileSync(blocker, 'a file where the folder would have to be')
    const client = new FakeClient(w.src)
    const r = await runFast(
      options(w, client, { capBytes: BIG + 2500, reserveBytes: 1000, bigStage: { root: blocker, dir: path.join(blocker, 'item') } })
    )
    expect(r).toMatchObject({ doneFiles: 3, left: 0 })
    expect(walk(w.dst).sort()).toEqual(['c.bin', '영상/b.bin', '영상/여행 (최종).bin'])
  }, 60000)

  it('a download the client reports as failed is let go, so the rest of the folder is not held up behind it', async () => {
    const w = await world()
    // The smallest big file fails inside the client; with room for one file at a time it would block the others.
    const client = new FakeClient(w.src, { failInClient: /여행/ })
    const r = await runFast(options(w, client, { capBytes: BIG + 2500, statusEveryMs: 100, stallMs: 5000 }))
    expect(r).toMatchObject({ doneFiles: 2, left: 1 })
    expect(walk(w.dst).sort()).toEqual(['c.bin', '영상/b.bin'])
    expect(client.started.filter((p) => p.includes('여행')).length).toBe(2) // tried once more, then left
  }, 60000)

  it('a download that takes far longer than it could is cancelled in the client and left to the ordinary copy', async () => {
    const w = await world()
    const client = new FakeClient(w.src, { never: /b\.bin$/ })
    const r = await runFast(
      options(w, client, { statusEveryMs: 100, stallMs: 10000, downloadDeadlineMs: () => 400 })
    )
    expect(r).toMatchObject({ doneFiles: 2, left: 1 })
    const tag = client.states.get('/영상/b.bin')?.tag
    expect(tag).toBeDefined()
    expect(client.cancelledTags).toEqual([tag])
  }, 60000)

  it('a big file whose name holds fullwidth ：？ (common in Japanese titles) is uploaded under that exact name', async () => {
    const w = await world()
    put(w.src, '게임：부제/disc？.bin', BIG + 77, 8)
    const client = new FakeClient(w.src)
    const r = await runFast(options(w, client, { listFs: undefined, listSource: async () => entriesOf(w.src) }))
    expect(r).toMatchObject({ doneFiles: 4, left: 0 })
    const listed = await daemon.rc<{ list: { Path: string }[] }>('operations/list', {
      fs: w.dstFs,
      remote: '',
      opt: { recurse: true, filesOnly: true }
    })
    expect(listed.list.map((e) => e.Path).sort()).toEqual(['c.bin', '게임：부제/disc？.bin', '영상/b.bin', '영상/여행 (최종).bin'])
    expect(existsSync(w.stageDir)).toBe(false)
  }, 60000)

  it('keeps at least 4 GB free on the staging drive, leaving files to the ordinary copy otherwise', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    const r = await runFast(options(w, client, { freeBytes: () => 3.5 * 1024 ** 3 }))
    expect(r).toMatchObject({ doneFiles: 0, left: 3 })
    expect(client.started).toEqual([])
    expect(walk(w.dst)).toEqual([])
  }, 60000)

  it('never holds more than the cap', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    const cap = BIG + 2500 // room for one of the files at a time, two never
    let peak = 0
    const r = await runFast(options(w, client, { capBytes: cap, onProgress: (p: FastProgress) => (peak = Math.max(peak, p.stagedBytes)) }))
    expect(r.doneFiles).toBe(3)
    expect(peak).toBeLessThanOrEqual(BIG + 3000) // the one file larger than the cap travels alone
    expect(walk(w.dst).length).toBe(3)
  }, 60000)

  it('a file larger than the cap is staged alone only when the disk has room, otherwise it is left', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    const r = await runFast(options(w, client, { capBytes: BIG + 2500, freeBytes: () => BIG + 3000 + 5, reserveBytes: 1000 }))
    // c.bin (BIG+3000) exceeds the cap and the disk can not spare the reserve; the others fit... but the
    // disk guard for ordinary files wants 2 GB spare, which this pretend disk never has.
    expect(r.doneFiles).toBe(0)
    expect(r.left).toBe(3)
    expect(client.started).toEqual([])
    expect(walk(w.dst)).toEqual([])
  }, 60000)

  it('a file larger than the cap goes through the separate big-file folder when one is set', async () => {
    const w = await world()
    const bigRoot = path.join(path.dirname(w.stageRoot), 'bigstage')
    const bigDir = path.join(bigRoot, 'item')
    const where = new Map<string, string>()
    const inner = new FakeClient(w.src)
    const client: Downloader = {
      start: (remote, dir) => {
        where.set(remote, dir)
        return inner.start(remote, dir)
      },
      cancelAll: () => inner.cancelAll()
    }
    // The main drive is small (room for ordinary files only); the other drive has plenty.
    const r = await runFast(
      options(w, client, {
        capBytes: BIG + 2500,
        bigStage: { root: bigRoot, dir: bigDir },
        reserveBytes: 1000,
        freeBytes: (dir) => (dir.startsWith(bigRoot) ? 1e15 : 5e9)
      })
    )
    expect(r).toMatchObject({ doneFiles: 3, left: 0 })
    expect(where.get('/c.bin')).toBe(bigDir)
    expect(where.get('/영상/b.bin')).toBe(path.join(w.stageDir, '영상'))
    expect(readFileSync(path.join(w.dst, 'c.bin')).equals(Buffer.alloc(BIG + 3000, 3))).toBe(true)
    expect(statSync(path.join(w.dst, 'c.bin')).mtimeMs).toBe(OLD.getTime())
    expect(existsSync(bigDir)).toBe(false)
    expect(existsSync(w.stageDir)).toBe(false)
  }, 60000)

  it('skips files the vault already holds, whatever their date', async () => {
    const w = await world()
    put(w.dst, 'c.bin', BIG + 3000, 3)
    utimesSync(path.join(w.dst, 'c.bin'), new Date(), new Date())
    const client = new FakeClient(w.src)
    const r = await runFast(options(w, client))
    expect(r.doneFiles).toBe(2)
    expect(client.started).not.toContain('/c.bin')
  }, 60000)

  it('does not upload a file that reached full size but never got its date', async () => {
    const w = await world()
    const client = new FakeClient(w.src, { undated: /b\.bin$/ })
    const r = await runFast(options(w, client))
    expect(r.doneFiles).toBe(2)
    expect(r.left).toBe(1)
    expect(walk(w.dst)).not.toContain('영상/b.bin')
    expect(existsSync(w.stageDir)).toBe(false)
  }, 60000)

  it('gives up on a download that never arrives and leaves it for the ordinary copy', async () => {
    const w = await world()
    const client = new FakeClient(w.src, { never: /c\.bin$/ })
    const r = await runFast(options(w, client))
    expect(r.stopped).toBe(false)
    expect(r.doneFiles).toBe(2)
    expect(r.left).toBe(1)
    expect(client.cancelled).toBeGreaterThan(1)
  }, 60000)

  it('stops on request, and the next run uploads what was already downloaded without fetching it again', async () => {
    const w = await world()
    let stop = false
    // Downloads arrive, but uploads can not start: maxUploads 0 keeps finished files staged.
    const first = new FakeClient(w.src, { delayMs: 30 })
    setTimeout(() => (stop = true), 700)
    const r1 = await runFast(options(w, first, { shouldStop: () => stop, maxUploads: 0 }))
    expect(r1.stopped).toBe(true)
    expect(walk(w.dst)).toEqual([])
    expect(walk(w.stageDir).filter((f) => f.endsWith('.bin')).length).toBe(3)

    const second = new FakeClient(w.src)
    const r2 = await runFast(options(w, second))
    expect(r2.doneFiles).toBe(3)
    expect(second.started).toEqual([])
    expect(walk(w.dst).length).toBe(3)
    expect(existsSync(w.stageDir)).toBe(false)
  }, 60000)

  it('reports an upload failure the queue must react to, and keeps the file staged', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    // A plain file sits where the folder would have to be created: uploads into it can not succeed.
    writeFileSync(path.join(w.dst, '영상'), 'in the way')
    const r = await runFast(options(w, client, { classify: () => 'quota' }))
    expect(r.error).toBeTruthy()
    expect(r.stopped).toBe(false)
    expect(walk(w.dst).filter((f) => f.startsWith('영상/'))).toEqual([])
    expect(walk(w.stageDir).some((f) => f.startsWith('영상/') && f.endsWith('.bin'))).toBe(true)
  }, 60000)

  it('through the queue: big files by the fast path, the rest by the ordinary copy, item done', async () => {
    const w = await world()
    const client = new FakeClient(w.src)
    const q = new MigrationQueue({
      rc: () => daemon.rc,
      statePath: path.join(tmp, `q${n}.json`),
      sourceRemote: w.srcFs.replace(':', ''),
      destRemote: w.dstFs.replace(':', ''),
      protectedRemotes: () => [w.srcFs.replace(':', '')],
      pollMs: 50,
      retryDelayMs: 50,
      sizeOnly: true,
      // This test's "big" files are far below the app's 8 MiB. Without this the small-file copy that runs next
      // to the fast path would take them too, and whichever of the two lists the vault first would get them.
      fastMinSize: BIG,
      fast: async (item, ctl) => {
        const r = await runFast(
          options(w, client, {
            listFs: w.srcFs + item.src,
            destFs: w.dstFs + item.src,
            remoteRoot: item.src ? '/' + item.src : '',
            rootFilesOnly: item.rootFilesOnly,
            shouldStop: ctl.shouldStop,
            onProgress: ctl.onProgress
          })
        )
        return { stopped: r.stopped, error: r.error }
      }
    })
    const sawFast: boolean[] = []
    q.on('update', (s) => sawFast.push(!!s.fast))
    q.setItems([{ src: '영상' }, { src: '', rootFilesOnly: true }])
    q.start()
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('queue did not finish: ' + q.state.phase)), 50000)
      q.on('update', (s) => {
        if (s.phase === 'finished') {
          clearTimeout(t)
          resolve()
        }
      })
    })
    expect(q.state.items.map((i) => i.status)).toEqual(['done', 'done'])
    expect(walk(w.dst).sort()).toEqual(walk(w.src).sort())
    // The big ones went through the client (dates kept), not through the ordinary copy.
    expect(client.started.sort()).toEqual(['/c.bin', '/영상/b.bin', '/영상/여행 (최종).bin'])
    expect(sawFast).toContain(true)
    expect(q.state.fast).toBeUndefined()
    // A second pass finds nothing to do and does not call the client at all.
    client.started = []
    q.recheck()
    q.start()
    await new Promise<void>((resolve) => q.on('update', (s) => s.phase === 'finished' && resolve()))
    expect(client.started).toEqual([])
  }, 90000)
})

// Big files go through the fast path while the small ones go through the ordinary copy at the same time.
// Google limits both the bytes per day and the files per second; one lane alone leaves the other limit idle.
describe('two lanes', () => {
  const DAILY_LIMIT = 'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded'
  const SMALL = ['note.txt', '영상/small.txt']
  const BIGS = ['c.bin', '영상/b.bin', '영상/여행 (최종).bin']

  function queueFor(w: World, extra: Partial<ConstructorParameters<typeof MigrationQueue>[0]>): MigrationQueue {
    return new MigrationQueue({
      rc: () => daemon.rc,
      statePath: path.join(tmp, `lanes${++n}.json`),
      sourceRemote: w.srcFs.replace(':', ''),
      destRemote: w.dstFs.replace(':', ''),
      protectedRemotes: () => [w.srcFs.replace(':', '')],
      pollMs: 50,
      retryDelayMs: 50,
      quotaWaitMs: 60 * 60 * 1000,
      sizeOnly: true,
      fastMinSize: BIG,
      ...extra
    })
  }

  function runFastFor(w: World, client: Downloader): FastRunner {
    return async (item, ctl) => {
      const r = await runFast(
        options(w, client, {
          stallMs: 15000, // the slow fake client below must not be mistaken for a stuck one
          listFs: w.srcFs + item.src,
          destFs: w.dstFs + item.src,
          remoteRoot: item.src ? '/' + item.src : '',
          rootFilesOnly: item.rootFilesOnly,
          shouldStop: ctl.shouldStop,
          onProgress: ctl.onProgress
        })
      )
      return { stopped: r.stopped, error: r.error }
    }
  }

  function untilPhase(q: MigrationQueue, phases: string[], ms = 30000): Promise<void> {
    return new Promise((resolve, reject) => {
      if (phases.includes(q.state.phase)) return resolve()
      const t = setTimeout(() => reject(new Error('phase is still ' + q.state.phase)), ms)
      q.on('update', (s) => {
        if (phases.includes(s.phase)) {
          clearTimeout(t)
          resolve()
        }
      })
    })
  }

  async function until(cond: () => boolean, ms = 20000): Promise<void> {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error('condition not met in time')
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  const has = (w: World, rel: string): boolean => existsSync(path.join(w.dst, ...rel.split('/')))

  /**
   * Pretends the small-file copy (the one limited by MaxSize) is still running until released, and records
   * whether it was told to stop. `statusFails` makes watching it fail that many times (-1: always).
   */
  function slowSmallLane(o: { error?: string; statusFails?: number } = {}): {
    rc: () => RcCaller
    stopped: () => boolean
    release: () => void
    copies: Record<string, unknown>[]
  } {
    let smallJob = -1
    let stopped = false
    let released = false
    let fails = o.statusFails ?? 0
    const copies: Record<string, unknown>[] = []
    const rc: RcCaller = async (p, params) => {
      if (p === 'sync/copy') copies.push(params ?? {})
      if (p === 'sync/copy' && (params as any)?._filter?.MaxSize !== undefined) {
        smallJob = 900000 + n
        return { jobid: smallJob } as any
      }
      if (p === 'job/status' && params?.jobid === smallJob) {
        if (fails !== 0) {
          if (fails > 0) fails--
          throw new Error('read ECONNRESET')
        }
        if (o.error) return { finished: true, success: false, error: o.error, duration: 1 } as any
        if (released) return { finished: true, success: true, error: '', duration: 1 } as any
        return { finished: false, success: false, error: '', duration: 1 } as any
      }
      if (p === 'job/stop' && params?.jobid === smallJob) {
        stopped = true
        return {} as any
      }
      if (p === 'core/stats' && params?.group === `job/${smallJob}`) return { bytes: 0, errors: 0 } as any
      return daemon.rc(p, params)
    }
    return { rc: () => rc, stopped: () => stopped, release: () => (released = true), copies }
  }

  it('small files are copied while the big ones are still on their way', async () => {
    const w = await world()
    const client = new FakeClient(w.src, { delayMs: 2500 })
    const q = queueFor(w, { fast: runFastFor(w, client) })
    let bigAlreadyThere: boolean | undefined
    q.setItems([{ src: '' }])
    q.start()
    const watch = (async () => {
      await until(() => SMALL.every((f) => has(w, f)))
      bigAlreadyThere = BIGS.some((f) => has(w, f))
    })()
    await untilPhase(q, ['finished'])
    await watch
    expect(bigAlreadyThere).toBe(false)
    expect(q.state.items[0].status).toBe('done')
    expect(walk(w.dst).sort()).toEqual(walk(w.src).sort())
    expect(client.started.sort()).toEqual(['/c.bin', '/영상/b.bin', '/영상/여행 (최종).bin'])
  }, 60000)

  it('the copy running next to the fast path leaves big files to it, down to the exact size limit', async () => {
    const w = await world()
    put(w.src, 'edge/exact.bin', BIG, 6)
    put(w.src, 'edge/below.bin', BIG - 1, 7)
    let release!: () => void
    const released = new Promise<void>((r) => (release = r))
    const q = queueFor(w, {
      fast: async () => {
        await released
        return { stopped: false }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await until(() => [...SMALL, 'edge/below.bin'].every((f) => has(w, f)))
    await new Promise((r) => setTimeout(r, 1500))
    expect([...BIGS, 'edge/exact.bin'].filter((f) => has(w, f))).toEqual([])
    // Whatever the fast path did not store, the final ordinary copy does.
    release()
    await untilPhase(q, ['finished'])
    expect(q.state.items[0].status).toBe('done')
    expect(walk(w.dst).sort()).toEqual(walk(w.src).sort())
  }, 60000)

  it('pausing stops both lanes and nothing more is copied', async () => {
    const w = await world()
    const small = slowSmallLane()
    let fastSawStop = false
    const q = queueFor(w, {
      rc: small.rc,
      fast: async (_item, ctl) => {
        await until(() => ctl.shouldStop(), 20000)
        fastSawStop = true
        return { stopped: true }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await new Promise((r) => setTimeout(r, 500))
    await q.pause()
    expect(q.state.phase).toBe('paused')
    expect(q.state.items[0].status).toBe('pending')
    expect(fastSawStop).toBe(true)
    expect(small.stopped()).toBe(true)
    expect(walk(w.dst)).toEqual([])
  }, 60000)

  it('a daily-limit error from the fast path stops the small-file copy and the item waits', async () => {
    const w = await world()
    const small = slowSmallLane()
    const q = queueFor(w, { rc: small.rc, fast: async () => ({ stopped: false, error: DAILY_LIMIT }) })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['waiting-quota'])
    expect(small.stopped()).toBe(true)
    expect(q.state.waitReason).toBe(DAILY_LIMIT)
    expect(q.state.items[0].status).toBe('pending')
    expect(BIGS.filter((f) => has(w, f))).toEqual([])
    await q.pause()
  }, 60000)

  it('a passing hiccup while watching the small-file copy does not leave it behind', async () => {
    const w = await world()
    const small = slowSmallLane({ statusFails: 1 })
    const q = queueFor(w, { rc: small.rc, fast: async () => ({ stopped: false }) })
    q.setItems([{ src: '' }])
    q.start()
    await new Promise((r) => setTimeout(r, 1500))
    // Still waiting for the small-file copy: the final copy must not have started next to it.
    expect(q.state.phase).toBe('running')
    expect(BIGS.filter((f) => has(w, f))).toEqual([])
    expect(small.stopped()).toBe(false)
    small.release()
    await untilPhase(q, ['finished'])
    expect(q.state.items[0].status).toBe('done')
    expect(BIGS.every((f) => has(w, f))).toBe(true)
  }, 60000)

  it('a small-file copy that can not be watched at all is stopped, and the item is tried again later', async () => {
    const w = await world()
    const small = slowSmallLane({ statusFails: -1 })
    const q = queueFor(w, { rc: small.rc, fast: async () => ({ stopped: false }), maxAttempts: 1 })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['finished'])
    expect(small.stopped()).toBe(true)
    expect(q.state.items[0].status).toBe('error')
    expect(q.state.items[0].lastError).toMatch(/ECONNRESET/)
    expect(BIGS.filter((f) => has(w, f))).toEqual([])
  }, 60000)

  it('when one lane can no longer be followed, the others stop at once and the item is tried again', async () => {
    const w = await world()
    const small = slowSmallLane({ statusFails: -1 })
    let fastStoppedAfter = -1
    const q = queueFor(w, {
      rc: small.rc,
      maxAttempts: 1,
      fast: async (_item, ctl) => {
        const t0 = Date.now()
        await until(() => ctl.shouldStop(), 15000).catch(() => undefined)
        fastStoppedAfter = Date.now() - t0
        return { stopped: ctl.shouldStop() }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['finished'], 40000)
    expect(fastStoppedAfter).toBeGreaterThanOrEqual(0)
    expect(fastStoppedAfter).toBeLessThan(5000)
    expect(q.state.items[0].status).toBe('error')
    expect(BIGS.filter((f) => has(w, f))).toEqual([])
  }, 60000)

  it('when the fast path gives up, the big files are copied at once next to the small ones', async () => {
    const w = await world()
    put(w.src, 'edge/exact.bin', BIG, 6)
    put(w.src, 'edge/below.bin', BIG - 1, 7)
    const small = slowSmallLane()
    const q = queueFor(w, {
      rc: small.rc,
      fast: async () => ({ stopped: false, error: 'MEGA 공식 도구로 파일 목록을 읽지 못했습니다', left: 4 })
    })
    q.setItems([{ src: '' }])
    q.start()
    await until(() => [...BIGS, 'edge/exact.bin'].every((f) => has(w, f)), 15000)
    expect(q.state.phase).toBe('running') // the small-file copy is still going
    expect(small.stopped()).toBe(false)
    // Exactly the big ones: the small ones are still the small-file copy's job.
    expect([...SMALL, 'edge/below.bin'].filter((f) => has(w, f))).toEqual([])
    small.release()
    await untilPhase(q, ['finished'])
    expect(q.state.items[0].status).toBe('done')
    expect(walk(w.dst).sort()).toEqual(walk(w.src).sort())
  }, 60000)

  it('once the fast path is done, its last speed no longer counts in the progress shown', async () => {
    const w = await world()
    const small = slowSmallLane()
    const q = queueFor(w, {
      rc: small.rc,
      fast: async (_item, ctl) => {
        ctl.onProgress({
          totalFiles: 3,
          totalBytes: 3e9,
          doneFiles: 3,
          doneBytes: 3e9,
          downloading: 0,
          uploading: 0,
          stagedBytes: 0,
          capBytes: 1e10,
          left: 0,
          stats: { bytes: 3e9, totalBytes: 3e9, speed: 40e6, eta: 0, transfers: 3, totalTransfers: 3, errors: 0, transferring: [] }
        })
        return { stopped: false }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await new Promise((r) => setTimeout(r, 800))
    expect(q.state.phase).toBe('running')
    expect(q.state.fast).toBeUndefined()
    expect(q.state.stats?.speed).toBe(0)
    expect(q.state.stats?.bytes).toBe(3e9) // what it moved still counts
    small.release()
    await untilPhase(q, ['finished'])
  }, 60000)

  it('the copy that decides whether an item is done lists folder by folder', async () => {
    // Listing everything in one go would also show files sitting in a duplicate folder on Drive,
    // which nothing that opens folders by path can see.
    const w = await world()
    const small = slowSmallLane()
    small.release()
    const q = queueFor(w, { rc: small.rc, fast: async () => ({ stopped: false }) })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['finished'])
    const smallCopy = small.copies.find((c) => (c as any)._filter?.MaxSize !== undefined) as any
    const finalCopy = small.copies[small.copies.length - 1] as any
    expect(smallCopy._config.UseListR).toBe(true)
    expect(finalCopy._filter).toBeUndefined()
    expect(finalCopy._config.UseListR).toBeUndefined()
  }, 60000)

  it('a daily-limit error from the small-file copy stops the fast path and the item waits', async () => {
    const w = await world()
    const small = slowSmallLane({ error: DAILY_LIMIT })
    let fastSawStop = false
    const q = queueFor(w, {
      rc: small.rc,
      fast: async (_item, ctl) => {
        await until(() => ctl.shouldStop(), 10000).catch(() => undefined)
        fastSawStop = ctl.shouldStop()
        return { stopped: fastSawStop }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['waiting-quota'])
    expect(fastSawStop).toBe(true)
    expect(q.state.waitReason).toBe(DAILY_LIMIT)
    expect(BIGS.filter((f) => has(w, f))).toEqual([])
    await q.pause()
  }, 60000)

  it('with fast mode off the item is one ordinary copy and the fast path is never asked', async () => {
    const w = await world()
    let asked = false
    const q = queueFor(w, {
      fastEnabled: () => false,
      fast: async () => {
        asked = true
        return { stopped: false }
      }
    })
    q.setItems([{ src: '' }])
    q.start()
    await untilPhase(q, ['finished'])
    expect(asked).toBe(false)
    expect(q.state.items[0].status).toBe('done')
    expect(walk(w.dst).sort()).toEqual(walk(w.src).sort())
  }, 60000)
})

describe('staging rules', () => {
  it('only names Windows can hold are staged', () => {
    const dir = 'C:\\stage\\ab12cd34'
    expect(fitsLocal('영상/여행 (최종).mp4', dir)).toBe(true)
    expect(fitsLocal('a/b:c.txt', dir)).toBe(false)
    expect(fitsLocal('what?.txt', dir)).toBe(false)
    expect(fitsLocal('trailing./x.bin', dir)).toBe(false)
    expect(fitsLocal('folder /x.bin', dir)).toBe(false)
    expect(fitsLocal('NUL.txt', dir)).toBe(false)
    expect(fitsLocal('a/../b.bin', dir)).toBe(false)
    expect(fitsLocal('x'.repeat(230), dir)).toBe(false)
    // Fullwidth forms rclone uses as stand-ins are fine (they are mapped back when uploading)...
    expect(fitsLocal('タイトル：サブ/disc？.bin', dir)).toBe(true)
    // ...but rclone's quote mark, control pictures and a fullwidth slash have no safe local form.
    expect(fitsLocal('a‛b.bin', dir)).toBe(false)
    expect(fitsLocal('a␀b.bin', dir)).toBe(false)
    expect(fitsLocal('a／b.bin', dir)).toBe(false)
    expect(fitsLocal('ends with．/x.bin', dir)).toBe(false)
  })

  it('the only move the app can issue starts inside its staging folder and never targets a protected remote', () => {
    const base = { stageRoot: 'C:\\stage', srcDir: 'C:\\stage\\item', srcRemote: 'a/b.bin', dstFs: 'gcrypt:x', dstRemote: 'a/b.bin', protectedRemotes: ['mega'] }
    const ok = buildStageMove(base)
    expect(ok.path).toBe('operations/movefile')
    expect(ok.params.srcFs).toBe('C:\\stage\\item')
    expect(() => buildStageMove({ ...base, dstFs: 'mega:x' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcDir: 'mega:x' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcDir: 'gcrypt:x' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcDir: 'C:\\elsewhere' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcDir: 'C:\\stage-other\\item' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcRemote: '../outside.bin' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcRemote: 'C:\\Windows\\x' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, stageRoot: '' })).toThrow(ProtectedRemoteError)
    expect(() => buildStageMove({ ...base, srcDir: 'relative\\item' })).toThrow(ProtectedRemoteError)
  })
})

describe('what the queue does with an error', () => {
  const NO_HOST = 'Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'

  /** A queue whose copies end with the given errors in turn, then succeed. */
  function failing(errors: string[], extra: Partial<ConstructorParameters<typeof MigrationQueue>[0]> = {}): MigrationQueue {
    let jobid = 0
    const rc = (async (p: string) => {
      if (p === 'sync/copy') return { jobid: ++jobid }
      if (p !== 'job/status') return {}
      const error = errors[jobid - 1] ?? ''
      return { finished: true, success: error === '', error }
    }) as RcCaller
    return new MigrationQueue({
      rc: () => rc,
      statePath: path.join(tmp, `errors-${++n}.json`),
      sourceRemote: 'src',
      destRemote: 'dst',
      protectedRemotes: () => ['src'],
      pollMs: 1,
      retryDelayMs: 1,
      maxAttempts: 2,
      ...extra
    })
  }
  const ends = async (q: MigrationQueue): Promise<void> => {
    q.setItems([{ src: 'a' }])
    q.start()
    await expect.poll(() => q.state.phase, { timeout: 5000 }).not.toBe('running')
  }

  it('a token that could not be renewed without a network is not an expired sign-in', () => {
    expect(classifyError(`couldn't fetch token: ${NO_HOST}`)).toBe('other')
    expect(classifyError(`couldn't fetch token: invalid_grant: ${NO_HOST}`)).toBe('auth')
  })

  it('a lost connection does not use up the attempts of an item, another error does', async () => {
    const q = failing(Array(5).fill(`couldn't fetch token: ${NO_HOST}`))
    await ends(q)
    expect([q.state.phase, q.state.items[0].status, q.state.items[0].attempts]).toEqual(['finished', 'done', 0])
    const bad = failing(Array(5).fill('corrupted on transfer'))
    await ends(bad)
    expect([bad.state.items[0].status, bad.state.items[0].attempts]).toEqual(['error', 2])
  })

  it('keeps what earlier runs moved apart from this run, without the part of a file that is sent again', async () => {
    const runs = [
      { error: 'corrupted on transfer', stats: { bytes: 1500, transferring: [{ name: 'x', size: 1000, percentage: 50, speed: 1 }] } },
      { error: '', stats: { bytes: 2000 } },
      { error: '', stats: { bytes: 0 } }
    ]
    let jobid = 0
    const rc = (async (p: string) => {
      if (p === 'sync/copy') return { jobid: ++jobid }
      if (p === 'core/stats') return runs[jobid - 1].stats
      if (p === 'job/status') return { finished: true, success: runs[jobid - 1].error === '', error: runs[jobid - 1].error }
      return {}
    }) as RcCaller
    const q = failing([], { rc: () => rc })
    await ends(q)
    expect(q.state.items[0]).toMatchObject({ status: 'done', movedBefore: 1000, bytes: 2000 })
    expect(movedText(q.state.items[0], false)).toBe('옮긴 용량 누적 2.93 KB (마지막 회차 1.95 KB)')
    // Looking again finds nothing new: the total stays.
    q.recheck()
    q.start()
    await expect.poll(() => q.state.phase, { timeout: 5000 }).toBe('finished')
    expect(q.state.items[0]).toMatchObject({ movedBefore: 3000, bytes: 0 })
    expect(movedTotal(q.state.items)).toBe(3000)
    expect(movedText({ bytes: 500 }, true)).toBe('옮긴 용량 500 B')
    expect(movedText({}, true)).toBeNull()
  })

  it('a full drive stops the queue and says what to do', async () => {
    const q = failing(['googleapi: Error 403: storageQuotaExceeded'])
    await ends(q)
    expect([q.state.phase, q.state.items[0].status]).toEqual(['paused', 'error'])
    expect(q.state.items[0].lastError).toContain('저장 공간이 부족합니다')
  })

  it('a state file that can not be written does not end the queue half-way', async () => {
    const statePath = path.join(tmp, 'errors-locked.json')
    mkdirSync(statePath) // a folder in its place: every save fails
    const q = failing([], { statePath })
    await ends(q)
    expect([q.state.phase, q.state.items[0].status]).toEqual(['finished', 'done'])
  })
})
