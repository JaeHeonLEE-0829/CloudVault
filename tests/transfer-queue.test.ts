// Transfer queue against a real `rclone rcd` with the fake cloud and vault of transfer-fixture.ts. The content
// check is the real cryptcheckChecker. What arrived is read back through rclone (the vault) or from the
// local folder (downloads).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { RcError, sleep, type RcCaller } from '../src/main/rclone/client'
import * as setup from '../src/main/setup'
import { applyBwLimit, effectiveLimits } from '../src/main/transfer/bwlimit'
import type { Reach } from '../src/main/transfer/offline'
import { STATE_UNREADABLE, TransferQueue, type TransferDeps } from '../src/main/transfer/queue'
import { cryptcheckChecker, type ContentChecker } from '../src/main/transfer/scan'
import type { ConflictPolicy, TransferBatch, TransferState } from '../src/shared/types'
import { FIXED, OLD, openVault, put, settings, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
let tmp: string
const queues: TransferQueue[] = []

beforeAll(async () => {
  fx = await openVault('cloudvault-queue-')
  tmp = fx.tmp
}, 60000)

afterEach(async () => {
  await Promise.all(queues.splice(0).map((q) => q.stop()))
  await fx.daemon.rc('core/bwlimit', { rate: 'off' })
})

afterAll(async () => {
  await fx?.close()
})

/**
 * Collects app.log lines for the tests about the queue's other lines (rclone restarts, the offline rest, the state
 * file). The line every batch ends with since v12.2 (E) is left out here: it has its own tests at the end of the file.
 */
const logInto =
  (logs: string[]) =>
  (line: string): void => {
    if (!line.startsWith('전송 묶음 끝')) logs.push(line)
  }

/** A queue on the state file and temporary folder named `name`. `notified` records every notify call. */
function newQueue(name: string, extra: Partial<TransferDeps> = {}): { q: TransferQueue; notified: TransferBatch[] } {
  const tmpDir = path.join(tmp, `${name}-tmp`)
  const notified: TransferBatch[] = []
  const q = new TransferQueue({
    rc: () => fx.daemon.rc,
    statePath: path.join(tmp, `${name}.json`),
    tmpDir,
    vaultRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(fx.daemon.rc, settings),
    check: cryptcheckChecker(fx.daemon.rc, tmpDir),
    pollMs: 100,
    notify: (b) => notified.push(structuredClone(b)),
    ...extra
  })
  queues.push(q)
  return { q, notified }
}

/** An rc that records the path of every call before passing it on. */
function recordingRc(): { rc: RcCaller; calls: string[] } {
  const calls: string[] = []
  const rc = ((p: string, params?: Record<string, unknown>) => {
    calls.push(p)
    return fx.daemon.rc(p, params)
  }) as RcCaller
  return { rc, calls }
}

const WRITES = ['sync/copy', 'operations/copyfile', 'operations/mkdir']

/** Google's daily upload limit, as rclone reports it. */
const DAILY_LIMIT = 'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded'

/** Resolves with a copy of the batch as soon as `ok` holds for it. */
function waitFor(q: TransferQueue, id: string, ok: (b: TransferBatch) => boolean, ms = 60000): Promise<TransferBatch> {
  return new Promise((resolve, reject) => {
    const check = (s: TransferState): void => {
      const b = s.batches.find((x) => x.id === id)
      if (!b || !ok(b)) return
      clearTimeout(timer)
      q.off('update', check)
      resolve(structuredClone(b))
    }
    const timer = setTimeout(() => {
      q.off('update', check)
      reject(new Error(`timeout; the batch is ${JSON.stringify(q.state.batches.find((x) => x.id === id))}`))
    }, ms)
    q.on('update', check)
    check(q.state)
  })
}

const FINAL = ['done', 'failed', 'cancelled', 'asking']

const settled = (q: TransferQueue, id: string, ms?: number): Promise<TransferBatch> =>
  waitFor(q, id, (b) => FINAL.includes(b.status), ms)

/** Waits until `ok` holds, looking every 20 ms (for when update events can not be relied on). */
async function until(ok: () => boolean, what: string, ms = 30000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** An rc that records, for every list copy, its list file and the paths in it at the time of the call. */
function listRecordingRc(): { rc: RcCaller; lists: { file: string; lines: string[] }[] } {
  const lists: { file: string; lines: string[] }[] = []
  const rc = ((p: string, params?: Record<string, unknown>) => {
    if (p === 'sync/copy') {
      const file = (params!._filter as { FilesFromRaw: string[] }).FilesFromRaw[0]
      lists.push({ file, lines: fs.readFileSync(file, 'utf8').split('\n') })
    }
    return fx.daemon.rc(p, params)
  }) as RcCaller
  return { rc, lists }
}

/**
 * An rc that records the ids of the copy jobs it starts and every job/stop it sends (with its time). While
 * `hold()` is in force its calls wait, and `release()` lets them go on to the daemon of that moment.
 */
function jobRecordingRc(): {
  rc: RcCaller
  jobs: number[]
  stops: { jobid: number; at: number }[]
  hold: () => void
  release: () => void
} {
  const jobs: number[] = []
  const stops: { jobid: number; at: number }[] = []
  let gate: Promise<void> | undefined
  let open = (): void => {}
  const rc = (async (p: string, params?: Record<string, unknown>) => {
    while (gate) await gate
    if (p === 'job/stop') stops.push({ jobid: params!.jobid as number, at: Date.now() })
    const r = await fx.daemon.rc(p, params)
    if (p === 'sync/copy' || p === 'operations/copyfile') jobs.push((r as { jobid: number }).jobid)
    return r
  }) as RcCaller
  const hold = (): void => {
    gate = new Promise((resolve) => (open = resolve))
  }
  const release = (): void => {
    gate = undefined
    open()
  }
  return { rc, jobs, stops, hold, release }
}

/**
 * An rc on which the first `times` (default 1) copy jobs that `picks` chooses never run: rclone answers as if each
 * had ended at once with `error`, and core/stats of its group carries `lastError` when that is given. Everything
 * else is real. `starts` holds the time of every copy job `picks` chose, faked or real.
 */
function failingJobRc(
  picks: (params: Record<string, unknown>) => boolean,
  fail: { error: string; lastError?: string; times?: number }
): { rc: RcCaller; starts: number[] } {
  const starts: number[] = []
  /** Faked job id -> its stats group. */
  const faked = new Map<number, string>()
  const lastErrors = new Map<string, string>()
  let nextId = 1_000_000_000
  const rc = (async (p: string, params: Record<string, unknown> = {}) => {
    if ((p === 'sync/copy' || p === 'operations/copyfile') && picks(params)) {
      starts.push(Date.now())
      if (faked.size < (fail.times ?? 1)) {
        const jobid = ++nextId
        const group = String(params._group)
        faked.set(jobid, group)
        if (fail.lastError) lastErrors.set(group, fail.lastError)
        return { jobid, executeId: 'faked' }
      }
    }
    const jobid = params.jobid as number
    if (p === 'job/status' && faked.has(jobid)) {
      const now = new Date().toISOString()
      return {
        id: jobid,
        executeId: 'faked',
        group: faked.get(jobid),
        finished: true,
        success: false,
        error: fail.error,
        duration: 0,
        startTime: now,
        endTime: now,
        output: null
      }
    }
    if (p === 'job/stop' && faked.has(jobid)) return {}
    const r = await fx.daemon.rc(p, params)
    const lastError = p === 'core/stats' ? lastErrors.get(String(params.group)) : undefined
    return lastError ? { ...r, errors: 1, lastError } : r
  }) as RcCaller
  return { rc, starts }
}

/**
 * An rc on which the first copy job that `picks` chooses never ends: rclone reports it running, also after
 * job/stop (a transfer stuck inside rclone). Everything else is real. `starts` holds the time of every copy job
 * `picks` chose; `stops` the time of every job/stop sent for the stuck one.
 */
function stuckJobRc(picks: (params: Record<string, unknown>) => boolean): { rc: RcCaller; starts: number[]; stops: number[] } {
  const starts: number[] = []
  const stops: number[] = []
  let stuck: { jobid: number; group: string; startTime: string } | undefined
  const rc = (async (p: string, params: Record<string, unknown> = {}) => {
    if ((p === 'sync/copy' || p === 'operations/copyfile') && picks(params)) {
      starts.push(Date.now())
      if (!stuck) {
        stuck = { jobid: 2_000_000_000, group: String(params._group), startTime: new Date().toISOString() }
        return { jobid: stuck.jobid, executeId: 'stuck' }
      }
    }
    if (stuck && params.jobid === stuck.jobid) {
      if (p === 'job/stop') {
        stops.push(Date.now())
        return {}
      }
      if (p === 'job/status') {
        return {
          id: stuck.jobid,
          executeId: 'stuck',
          group: stuck.group,
          finished: false,
          success: false,
          error: '',
          duration: 0,
          startTime: stuck.startTime,
          endTime: '0001-01-01T00:00:00Z',
          output: null
        }
      }
    }
    return fx.daemon.rc(p, params)
  }) as RcCaller
  return { rc, starts, stops }
}

/** The calls that ask which rclone answers (rcloneIdentity). */
const IDENTITY_CALLS = ['job/list', 'core/pid']

/** A refused connection, as an rclone that has gone away gives it. */
const refused = (): Error => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' })

/**
 * An rc on which rclone can go away. While `state.down`, every call is refused. `state.pid`, when set, is what
 * the rclone identity (job/list's executeId) and core/pid answer as another rclone process would; otherwise the
 * daemon answers. A call for which `cut` holds is
 * refused; `cut` may first restart the daemon or change the state. `calls` holds the path of every call, refused or not.
 */
function flakyRc(cut: (p: string, params: Record<string, unknown>) => boolean | Promise<boolean>): {
  rc: RcCaller
  calls: string[]
  state: { down: boolean; pid?: number }
} {
  const calls: string[] = []
  const state: { down: boolean; pid?: number } = { down: false }
  const rc = (async (p: string, params: Record<string, unknown> = {}) => {
    calls.push(p)
    if (state.down || (await cut(p, params))) throw refused()
    if (p === 'job/list' && state.pid !== undefined) return { executeId: `fake-${state.pid}`, jobids: [] }
    if (p === 'core/pid' && state.pid !== undefined) return { pid: state.pid }
    return fx.daemon.rc(p, params)
  }) as RcCaller
  return { rc, calls, state }
}

/**
 * An rc on which rclone is slow to say who it is: job/list and core/pid answer after `ms`. With `times`, only that many
 * of those calls are slow. `slowCalls` counts the slow ones started.
 */
function slowIdentityRc(ms: number, times = Infinity): { rc: RcCaller; slowCalls: () => number } {
  let slow = 0
  const rc = (async (p: string, params?: Record<string, unknown>) => {
    if (IDENTITY_CALLS.includes(p) && slow < times) {
      slow++
      await sleep(ms)
    }
    return fx.daemon.rc(p, params)
  }) as RcCaller
  return { rc, slowCalls: () => slow }
}

/**
 * A started queue `name` whose rclone goes away at the first listing of a folder and does not answer (`state.down`) until
 * the test lets it: the run is then in its wait for rclone. `wentAway()` is the number of calls made when it went away,
 * -1 before.
 */
function startedSlowly(
  name: string,
  extra: Partial<TransferDeps> = {}
): ReturnType<typeof flakyRc> & ReturnType<typeof newQueue> & { logs: string[]; wentAway: () => number } {
  let wentAway = -1
  const flaky = flakyRc((p) => {
    if (wentAway >= 0 || p !== 'operations/list') return false
    wentAway = flaky.calls.length
    flaky.state.down = true
    return true
  })
  const logs: string[] = []
  const queue = newQueue(name, { rc: () => flaky.rc, log: logInto(logs), ...extra })
  queue.q.start()
  return { ...flaky, ...queue, logs, wentAway: () => wentAway }
}

/**
 * Holds a file open without sharing, as another program can, until the returned function is called. Node can not
 * open a file that way: a PowerShell child process holds it (for writing too: a holder that only reads did not keep
 * Node or rclone from reading the file on this Windows).
 */
async function lockFile(file: string): Promise<() => Promise<void>> {
  const holder = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$f = [IO.File]::Open($env:LOCK_PATH, 'Open', 'ReadWrite', 'None'); [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); [void][Console]::In.ReadLine()"
    ],
    { env: { ...process.env, LOCK_PATH: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
  )
  const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
  await new Promise<void>((resolve, reject) => {
    let out = ''
    holder.stdout.on('data', (d: Buffer) => {
      out += String(d)
      if (out.includes('locked')) resolve()
    })
    void exited.then(() => reject(new Error(`the lock holder exited: ${out}`)))
  })
  return async () => {
    if (holder.exitCode === null) holder.kill()
    await exited
  }
}

/** A batch as the state file holds it, for tests that write the state file themselves. */
function savedBatch(id: string, status: TransferBatch['status']): TransferBatch {
  return {
    id,
    direction: 'up',
    sources: [path.join(tmp, id)],
    target: '',
    name: id,
    status,
    plannedFiles: 0,
    plannedBytes: 0,
    doneFiles: 0,
    doneBytes: 0,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 1
  }
}

/** Folders as 'rel/', files as 'rel size sha1' (sorted), under a local folder. */
function tree(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, base: string): void => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name)
      const rel = base ? `${base}/${name}` : name
      if (fs.statSync(p).isDirectory()) {
        out.push(`${rel}/`)
        walk(p, rel)
      } else {
        const data = fs.readFileSync(p)
        out.push(`${rel} ${data.length} ${createHash('sha1').update(data).digest('hex').slice(0, 12)}`)
      }
    }
  }
  walk(dir, '')
  return out.sort()
}

let readBack = 0

/** Decrypts a vault folder into a fresh local folder and returns its tree. */
async function fromVault(vaultDir: string): Promise<string[]> {
  const out = path.join(tmp, `from-vault-${++readBack}`)
  await fx.daemon.rc('sync/copy', { srcFs: `gcrypt:${vaultDir}`, dstFs: out, createEmptySrcDirs: true })
  return tree(out)
}

/** The text of one vault file. */
async function vaultText(vaultPath: string): Promise<string> {
  const out = path.join(tmp, `from-vault-${++readBack}`)
  const name = path.posix.basename(vaultPath)
  await fx.daemon.rc('operations/copyfile', { srcFs: 'gcrypt:', srcRemote: vaultPath, dstFs: out, dstRemote: name })
  return fs.readFileSync(path.join(out, name), 'utf8')
}

type VaultEntry = { Path: string; IsDir: boolean; ModTime: string; Size: number }

/** Entries under a vault folder as rclone lists them: folders as 'rel/', files as 'rel'. */
async function vaultEntries(vaultDir: string): Promise<string[]> {
  return (await vaultList(vaultDir)).map((e) => (e.IsDir ? `${e.Path}/` : e.Path)).sort()
}

async function vaultList(vaultDir: string): Promise<VaultEntry[]> {
  const r = await fx.daemon.rc<{ list: VaultEntry[] }>('operations/list', {
    fs: `gcrypt:${vaultDir}`,
    remote: '',
    opt: { recurse: true }
  })
  return r.list
}

const nfd = (s: string): string => s.normalize('NFD')
const nfc = (s: string): string => s.normalize('NFC')

const MiB = 1024 * 1024

describe('transfer queue', () => {
  it('uploads a dropped folder and counts what it sent', async () => {
    const root = path.join(tmp, 'pc1')
    const folder = path.join(root, '2024 여행')
    put(path.join(folder, 'a.txt'), 'alpha')
    put(path.join(folder, 'sub', 'b.bin'), Buffer.alloc(300_000, 7))
    put(path.join(folder, 'sub', 'deeper', 'c.txt'), 'gamma')
    fs.mkdirSync(path.join(folder, 'empty', 'inner'), { recursive: true })
    const { q, notified } = newQueue('q1')
    q.start()

    const batches = q.enqueueUpload([folder], 'up1')

    expect(batches).toHaveLength(1)
    expect(batches[0].name).toBe('2024 여행')
    expect(batches[0].direction).toBe('up')
    const end = await settled(q, batches[0].id)
    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(3)
    expect(end.doneFiles).toBe(end.plannedFiles)
    expect(end.plannedBytes).toBe(5 + 300_000 + 5)
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(end.skipped).toBe(0)
    expect(end.failed).toBe(0)
    expect(end.failedNames).toEqual([])
    expect(end.error).toBeUndefined()
    expect(end.finishedAt).toBeGreaterThan(0)
    // Same bytes, same names, and the empty folders too.
    expect(await fromVault('up1')).toEqual(tree(root))
    expect(await vaultEntries('up1')).toContain('2024 여행/empty/inner/')
    expect(notified.map((b) => [b.id, b.status])).toEqual([[end.id, 'done']])
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q1.json'), 'utf8')) as TransferState
    expect(saved.batches.map((b) => [b.id, b.status, b.doneFiles])).toEqual([[end.id, 'done', 3]])
  }, 60000)

  it('the same folder again is all skipped and no copy job is started', async () => {
    const folder = path.join(tmp, 'pc2', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    put(path.join(folder, 'sub', 'b.txt'), 'beta')
    fs.mkdirSync(path.join(folder, 'empty'), { recursive: true })
    const { rc, calls } = recordingRc()
    const { q } = newQueue('q2', { rc: () => rc })
    q.start()
    const first = await settled(q, q.enqueueUpload([folder], 'up2')[0].id)
    expect(first.status).toBe('done')
    expect(calls.filter((c) => c === 'sync/copy')).toHaveLength(1)
    calls.length = 0

    const again = await settled(q, q.enqueueUpload([folder], 'up2')[0].id)

    expect(again.status).toBe('done')
    expect(again.plannedFiles).toBe(2)
    expect(again.skipped).toBe(again.plannedFiles)
    expect(again.doneFiles).toBe(0)
    expect(again.failed).toBe(0)
    expect(again.plannedBytes).toBe(0)
    expect(calls.filter((c) => WRITES.includes(c))).toEqual([])
  }, 60000)

  it('200 loose files dropped at once are one batch named "<첫 이름> 외 199개"', async () => {
    const dir = path.join(tmp, 'pc3')
    const files = Array.from({ length: 200 }, (_, i) =>
      put(path.join(dir, `IMG_${String(i + 1).padStart(4, '0')}.jpg`), `photo ${i}`)
    )
    const { q } = newQueue('q3')
    q.start()

    const batches = q.enqueueUpload(files, 'up3')

    expect(batches).toHaveLength(1)
    expect(batches[0].name).toBe('IMG_0001.jpg 외 199개')
    const end = await settled(q, batches[0].id)
    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(200)
    expect(end.doneFiles).toBe(200)
    expect(await fromVault('up3')).toEqual(tree(dir))
  }, 90000)

  it('items from two parent folders in one drop all arrive', async () => {
    const root = path.join(tmp, 'pc4')
    const a = put(path.join(root, 'p1', 'a.txt'), 'a from p1')
    put(path.join(root, 'p1', 'folder', 'b.txt'), 'b from p1')
    const c = put(path.join(root, 'p2', 'c.txt'), 'c from p2')
    const { q } = newQueue('q4')
    q.start()

    const batches = q.enqueueUpload([a, c, path.join(root, 'p1', 'folder')], 'up4')

    expect(batches).toHaveLength(1)
    expect(batches[0].name).toBe('a.txt 외 2개')
    const end = await settled(q, batches[0].id)
    expect(end.status).toBe('done')
    expect(end.doneFiles).toBe(3)
    const p1 = tree(path.join(root, 'p1'))
    const p2 = tree(path.join(root, 'p2'))
    expect(await fromVault('up4')).toEqual([...p1, ...p2].sort())
  }, 60000)

  it('two dropped items with the same name become two batches, so neither is lost', async () => {
    const root = path.join(tmp, 'pc5')
    const one = put(path.join(root, 'one', 'same.txt'), 'first version')
    const other = put(path.join(root, 'one', 'other.txt'), 'other')
    // The same name by the pairing rule (letter case), from another folder.
    const two = put(path.join(root, 'two', 'SAME.txt'), 'the second, longer version')
    const { q, notified } = newQueue('q5')
    q.start()

    const batches = q.enqueueUpload([one, two, other], 'up5')

    expect(batches.map((b) => b.sources)).toEqual([[one, other], [two]])
    expect(batches.map((b) => b.name)).toEqual(['same.txt 외 1개', 'SAME.txt'])
    const first = await settled(q, batches[0].id)
    expect(first.status).toBe('done')
    expect(first.doneFiles).toBe(2)
    // The second one is not written over the first: it waits for the user's answer.
    const second = await settled(q, batches[1].id)
    expect(second.status).toBe('asking')
    expect(second.conflicts).toEqual(['SAME.txt'])
    expect(await fromVault('up5')).toEqual(tree(path.join(root, 'one')))
    expect(notified.map((b) => b.status)).toEqual(['done', 'asking'])
  }, 60000)

  it('names with [ ] { } # and a leading space arrive under exactly the same names', async () => {
    const root = path.join(tmp, 'pc6')
    const folder = path.join(root, '#{x} [y]')
    put(path.join(folder, '[a] {b} #c.txt'), 'brackets')
    put(path.join(folder, ' leading space.txt'), 'space')
    put(path.join(folder, ' sub [1]', '{z}.txt'), 'z')
    const loose = put(path.join(root, ' loose #1.txt'), 'loose')
    const { q } = newQueue('q6')
    q.start()

    const end = await settled(q, q.enqueueUpload([folder, loose], 'up6')[0].id)

    expect(end.status).toBe('done')
    expect(end.doneFiles).toBe(4)
    expect(await vaultEntries('up6')).toEqual(
      [
        ' loose #1.txt',
        '#{x} [y]/',
        '#{x} [y]/ leading space.txt',
        '#{x} [y]/ sub [1]/',
        '#{x} [y]/ sub [1]/{z}.txt',
        '#{x} [y]/[a] {b} #c.txt'
      ].sort()
    )
    expect(await fromVault('up6')).toEqual(tree(root))
  }, 60000)

  it("a local file whose name differs from the vault's only by Unicode normalization is not uploaded as a second copy", async () => {
    const folder = path.join(tmp, 'pc7', 'notes')
    put(path.join(folder, nfd('한글.txt')), 'hangul', OLD)
    put(path.join(folder, 'new.txt'), 'brand new')
    await fx.inVault(`up7/notes/${nfc('한글.txt')}`, 'hangul', FIXED)
    const { q } = newQueue('q7')
    q.start()

    const end = await settled(q, q.enqueueUpload([folder], 'up7')[0].id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(2)
    expect(end.skipped).toBe(1)
    expect(end.doneFiles).toBe(1)
    const files = (await vaultList('up7/notes')).filter((e) => !e.IsDir)
    expect(files.map((e) => e.Path).sort()).toEqual([nfc('한글.txt'), 'new.txt'].sort())
    // The vault's copy was left as it was.
    expect(Date.parse(files.find((e) => e.Path === nfc('한글.txt'))!.ModTime)).toBe(FIXED.getTime())
  }, 60000)

  it('a new file in a folder that the vault has under another letter case goes into that folder, and no second folder appears', async () => {
    const root = path.join(tmp, 'pc8')
    put(path.join(root, 'Mixed', 'new.txt'), 'new')
    put(path.join(root, 'Mixed', 'Sub', 'deep.txt'), 'deep')
    fs.mkdirSync(path.join(root, 'Mixed', 'Empty'), { recursive: true })
    await fx.inVault('up8/mixed/old.txt', 'old')
    const { q } = newQueue('q8')
    q.start()

    const end = await settled(q, q.enqueueUpload([path.join(root, 'Mixed')], 'up8')[0].id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(2)
    expect(end.doneFiles).toBe(2)
    expect(await vaultEntries('up8')).toEqual([
      'mixed/',
      'mixed/Empty/',
      'mixed/Sub/',
      'mixed/Sub/deep.txt',
      'mixed/new.txt',
      'mixed/old.txt'
    ])
  }, 60000)

  it('an NFD-named new file arrives under exactly its NFD name', async () => {
    // As a Mac writes names: decomposed. The vault keeps them as they are; only pairing compares them as NFC.
    const folder = path.join(tmp, 'pc26', nfd('과일'))
    put(path.join(folder, nfd('사과.txt')), 'apple')
    const loose = put(path.join(tmp, 'pc26', nfd('배.txt')), 'pear')
    const { q } = newQueue('q26')
    q.start()

    const end = await settled(q, q.enqueueUpload([folder, loose], 'up26')[0].id)

    expect(end.status).toBe('done')
    expect(end.doneFiles).toBe(2)
    const names = (await vaultList('up26')).map((e) => e.Path).sort()
    expect(names).toEqual([nfd('과일'), `${nfd('과일')}/${nfd('사과.txt')}`, nfd('배.txt')].sort())
    expect(names).not.toContain(nfc('배.txt'))
  }, 60000)

  it('a picked folder with one new file and one file in a subfolder the vault spells in another case creates no second spelling', async () => {
    const root = path.join(tmp, 'pc27')
    put(path.join(root, 'Top', 'new.txt'), 'new')
    put(path.join(root, 'Top', 'Sub', 'deep.txt'), 'deep')
    await fx.inVault('up27/Top/sub/x.txt', 'x')
    const { q } = newQueue('q27')
    q.start()

    const end = await settled(q, q.enqueueUpload([path.join(root, 'Top')], 'up27')[0].id)

    expect(end.status).toBe('done')
    expect(end.doneFiles).toBe(2)
    // `Top/new.txt` goes in a list copy that creates empty source folders; it must not bring `Top/Sub/` along.
    expect(await vaultEntries('up27')).toEqual(['Top/', 'Top/new.txt', 'Top/sub/', 'Top/sub/deep.txt', 'Top/sub/x.txt'])
  }, 60000)

  it('tells when a check is over and sending starts (v12.3): how many files go, not for a batch that asks first, and a failure there is not the batch’s', async () => {
    const dir = path.join(tmp, 'pc-checked')
    const a = put(path.join(dir, 'a.txt'), 'a')
    const b = put(path.join(dir, 'b.txt'), 'bb')
    const same = put(path.join(dir, 'same.txt'), 'same', FIXED)
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text', FIXED)
    await fx.inVault('up-checked/same.txt', 'same', FIXED)
    await fx.inVault('up-checked-ask/doc.txt', 'old text', FIXED)
    const told: { id: string; status: string; checkMs: number; toSend: number }[] = []
    const { q } = newQueue('q-checked', {
      checked: (batch, info) => {
        told.push({ id: batch.id, status: batch.status, ...info })
        throw new Error('no notification this time')
      }
    })
    q.start()

    // Two new files and one that is already there: two are sent.
    const sent = await settled(q, q.enqueueUpload([a, b, same], 'up-checked')[0].id)
    expect(sent.status).toBe('done')
    expect(sent.doneFiles).toBe(2)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ id: sent.id, status: 'scanning', toSend: 2 })
    expect(told[0].checkMs).toBeGreaterThan(0)

    // A batch that has to ask sends nothing yet: it is the question that is told.
    const asked = await settled(q, q.enqueueUpload([doc], 'up-checked-ask')[0].id)
    expect(asked.status).toBe('asking')
    expect(told).toHaveLength(1)

    // Everything already there: nothing to send is told as nothing to send (the caller says nothing then).
    const again = await settled(q, q.enqueueUpload([same], 'up-checked')[0].id)
    expect(again.status).toBe('done')
    expect(told).toHaveLength(2)
    expect(told[1]).toMatchObject({ id: again.id, toSend: 0 })
  }, 60000)

  it('a batch with conflicts stops at asking with the conflicting names and overwrites nothing', async () => {
    const dir = path.join(tmp, 'pc9')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text', FIXED)
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up9/doc.txt', 'old text', FIXED)
    const before = await fromVault('up9')
    const { rc, calls } = recordingRc()
    const { q, notified } = newQueue('q9', { rc: () => rc })
    q.start()

    const end = await settled(q, q.enqueueUpload([doc, fresh], 'up9')[0].id)

    expect(end.status).toBe('asking')
    expect(end.conflicts).toEqual(['doc.txt'])
    expect(end.plannedFiles).toBe(2)
    expect(end.plannedBytes).toBe(21 + 5)
    expect(end.skipped).toBe(0)
    expect(end.doneFiles).toBe(0)
    expect(end.finishedAt).toBeUndefined()
    expect(calls.filter((c) => WRITES.includes(c))).toEqual([])
    expect(await fromVault('up9')).toEqual(before)
    expect(notified.map((b) => [b.id, b.status])).toEqual([[end.id, 'asking']])
  }, 60000)

  it('a download lands in the chosen local folder with the same bytes', async () => {
    await fx.inVault('dl10/docs/a.txt', 'alpha')
    await fx.inVault('dl10/docs/sub/b.bin', Buffer.alloc(200_000, 9))
    await fx.inVault('dl10/photo.jpg', 'jpeg bytes')
    const out = path.join(tmp, 'pc10-out')
    const { q } = newQueue('q10')
    q.start()

    const batches = q.enqueueDownload(
      [
        { path: 'dl10/docs', isDir: true },
        { path: 'dl10/photo.jpg', isDir: false }
      ],
      out
    )

    expect(batches).toHaveLength(1)
    expect(batches[0].direction).toBe('down')
    expect(batches[0].name).toBe('docs 외 1개')
    const end = await settled(q, batches[0].id)
    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(3)
    expect(end.doneFiles).toBe(3)
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(tree(out)).toEqual(await fromVault('dl10'))
  }, 60000)

  it('downloads run while an upload is still running', async () => {
    const big = put(path.join(tmp, 'pc11', 'big.bin'), Buffer.alloc(3_000_000, 1))
    await fx.inVault('dl11/small.txt', 'small')
    const out = path.join(tmp, 'pc11-out')
    const { q } = newQueue('q11')
    q.start()
    // One value limits every transfer of the daemon, local ones included.
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [up] = q.enqueueUpload([big], 'up11')
    await waitFor(q, up.id, (b) => b.status === 'running')

    const [down] = q.enqueueDownload([{ path: 'dl11/small.txt', isDir: false }], out)

    expect((await settled(q, down.id, 30000)).status).toBe('done')
    expect(q.state.batches.find((b) => b.id === up.id)!.status).toBe('running')
    expect(fs.readFileSync(path.join(out, 'small.txt'), 'utf8')).toBe('small')
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    expect((await settled(q, up.id)).status).toBe('done')
  }, 90000)

  it('a batch interrupted while running is run again after a restart: no duplicates, and what was sent before counts as sent, not skipped', async () => {
    const root = path.join(tmp, 'pc12')
    const folder = path.join(root, 'album')
    for (let i = 1; i <= 6; i++) put(path.join(folder, `photo${i}.jpg`), `photo number ${i}`)
    put(path.join(folder, 'video.mp4'), Buffer.alloc(3_000_000, 2))
    const first = newQueue('q12')
    first.q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = first.q.enqueueUpload([folder], 'up12')
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneFiles > 0)

    await first.q.stop()

    // The app is closing: the batch is left as it was, and the big file did not arrive.
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q12.json'), 'utf8')) as TransferState
    expect(saved.batches.find((x) => x.id === b.id)!.status).toBe('running')
    expect(await vaultEntries('up12')).not.toContain('album/video.mp4')
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })

    const arrived = new Set(await vaultEntries('up12'))
    const left = tree(root)
      .filter((e) => !e.endsWith('/'))
      .map((e) => e.slice(0, e.indexOf(' ')))
      .filter((rel) => !arrived.has(rel))
    expect(left).toContain('album/video.mp4')

    // A new queue on the same state file = the app started again.
    const { rc, lists } = listRecordingRc()
    const second = newQueue('q12', { rc: () => rc })
    second.q.start()
    const end = await settled(second.q, b.id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(7)
    expect(end.doneFiles).toBe(end.plannedFiles)
    expect(end.skipped).toBe(0)
    expect(end.failed).toBe(0)
    // The second run sent only what had not arrived.
    expect(lists.flatMap((l) => l.lines).sort()).toEqual(left.sort())
    expect(await fromVault('up12')).toEqual(tree(root))
  }, 90000)

  it('a batch that fails keeps the names of the files that failed', async () => {
    const dir = path.join(tmp, 'pc13')
    const a = put(path.join(dir, 'a.txt'), 'a')
    const b = put(path.join(dir, 'b.txt'), 'b')
    const { q, notified } = newQueue('q13')
    q.start()

    const end = await settled(q, q.enqueueUpload([a, path.join(dir, 'gone.txt'), b], 'up13')[0].id)

    expect(end.status).toBe('failed')
    expect(end.plannedFiles).toBe(3)
    expect(end.doneFiles).toBe(2)
    expect(end.failed).toBe(1)
    expect(end.failedNames).toEqual(['gone.txt'])
    expect(end.error).toContain('gone.txt')
    expect(await vaultEntries('up13')).toEqual(['a.txt', 'b.txt'])
    expect(notified.map((x) => [x.id, x.status])).toEqual([[end.id, 'failed']])
  }, 60000)

  it('a file rclone can not write is counted as failed and named, and the other files arrive', async () => {
    await fx.inVault('dl14/docs/a.txt', 'alpha')
    await fx.inVault('dl14/ok.txt', 'fine')
    const out = path.join(tmp, 'pc14-out')
    // A file holds the name of the folder the download needs.
    put(path.join(out, 'docs'), 'a file, not a folder')
    const { q } = newQueue('q14')
    q.start()

    const end = await settled(
      q,
      q.enqueueDownload(
        [
          { path: 'dl14/docs', isDir: true },
          { path: 'dl14/ok.txt', isDir: false }
        ],
        out
      )[0].id
    )

    expect(end.status).toBe('failed')
    expect(end.plannedFiles).toBe(2)
    expect(end.doneFiles).toBe(1)
    expect(end.failed).toBe(1)
    expect(end.failedNames).toEqual(['docs/a.txt'])
    expect(end.error).toMatch(/docs/)
    expect(fs.readFileSync(path.join(out, 'ok.txt'), 'utf8')).toBe('fine')
    expect(fs.readFileSync(path.join(out, 'docs'), 'utf8')).toBe('a file, not a folder')
  }, 60000)

  it('a batch whose pre-check fails is failed with the error, and the lane goes on to the next batch', async () => {
    const dir = path.join(tmp, 'pc15')
    const broken = put(path.join(dir, 'broken.txt'), 'x')
    const fine = put(path.join(dir, 'fine.txt'), 'fine')
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'operations/stat' && params?.remote === 'broken.txt') return Promise.reject(new Error('rclone went away'))
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const logs: string[] = []
    const { q, notified } = newQueue('q15', { rc: () => rc, log: logInto(logs) })
    q.start()

    const [bad] = q.enqueueUpload([broken], 'up15')
    const [good] = q.enqueueUpload([fine], 'up15')

    const failed = await settled(q, bad.id)
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('rclone went away')
    expect(failed.failed).toBe(0)
    expect((await settled(q, good.id)).status).toBe('done')
    expect(await vaultEntries('up15')).toEqual(['fine.txt'])
    expect(notified.map((x) => x.status)).toEqual(['failed', 'done'])
    // The same rclone answered all along: it did not go away.
    expect(logs).toEqual([])
  }, 60000)

  it('the copy is given exactly the files the pre-check found new, as a list file in tmpDir that is removed afterwards', async () => {
    const root = path.join(tmp, 'pc16')
    const same = put(path.join(root, 'folder', 'same.txt'), 'already there')
    put(path.join(root, 'folder', 'new.txt'), 'new')
    put(path.join(root, 'folder', 'sub', 'new2.txt'), 'new two')
    await fx.toVault(same, 'up16/folder/same.txt')
    const { rc, lists } = listRecordingRc()
    const { q } = newQueue('q16', { rc: () => rc })
    q.start()

    const end = await settled(q, q.enqueueUpload([path.join(root, 'folder')], 'up16')[0].id)

    expect(end.status).toBe('done')
    expect(end.skipped).toBe(1)
    expect(end.doneFiles).toBe(2)
    expect(lists).toHaveLength(1)
    expect(lists[0].lines.sort()).toEqual(['folder/new.txt', 'folder/sub/new2.txt'])
    expect(path.dirname(lists[0].file)).toBe(path.join(tmp, 'q16-tmp'))
    expect(fs.existsSync(lists[0].file)).toBe(false)
  }, 60000)

  it('stop() returns promptly while a pre-check is still running, and the batch is run again after a restart', async () => {
    // One batch per lane, each with a same-size, other-date pair, so both pre-checks reach the content check.
    const folder = path.join(tmp, 'pc18', 'docs')
    put(path.join(folder, 'same.txt'), 'same content', OLD)
    put(path.join(folder, 'new.txt'), 'new')
    await fx.inVault('up18/docs/same.txt', 'same content', FIXED)
    const out = path.join(tmp, 'pc18-out')
    put(path.join(out, 'report.txt'), 'report body', OLD)
    await fx.inVault('dl18/report.txt', 'report body', FIXED)
    await fx.inVault('dl18/extra.txt', 'extra')
    // The check waits for the test. Then the upload's check fails, as when rclone goes away while the app
    // quits, and the download's check gives its real answer.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const checks: Promise<unknown>[] = []
    const real = cryptcheckChecker(fx.daemon.rc, path.join(tmp, 'q18-tmp'))
    const held: ContentChecker = (localRoot, vaultRoot, pairs, onProgress) => {
      const answer = gate.then(() => {
        if (vaultRoot.startsWith('gcrypt:up18')) throw new Error('rclone went away')
        return real(localRoot, vaultRoot, pairs, onProgress)
      })
      checks.push(answer.catch(() => undefined))
      return answer
    }
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    const { rc, calls } = recordingRc()
    const first = newQueue('q18', { check: held, rc: () => rc })
    try {
      first.q.start()
      const [up] = first.q.enqueueUpload([folder], 'up18')
      const [down] = first.q.enqueueDownload(
        [
          { path: 'dl18/report.txt', isDir: false },
          { path: 'dl18/extra.txt', isDir: false }
        ],
        out
      )
      await Promise.all([up, down].map((b) => waitFor(first.q, b.id, (x) => x.status === 'scanning')))
      while (checks.length < 2) await new Promise((r) => setTimeout(r, 20))

      // The held checks do not stop when asked: stop() gives a content check at most 3 seconds to stop its job.
      const stopped = await Promise.race([
        first.q.stop().then(() => 'stopped'),
        new Promise((r) => setTimeout(() => r('still waiting'), 5000))
      ])

      expect(stopped).toBe('stopped')
      const saved = fs.readFileSync(path.join(tmp, 'q18.json'), 'utf8')
      expect((JSON.parse(saved) as TransferState).batches.map((b) => b.status)).toEqual(['scanning', 'scanning'])
      const writesBefore = calls.filter((c) => WRITES.includes(c)).length

      // Let the abandoned checks end: nothing changes, nothing is raised, nothing is sent.
      release()
      await Promise.all(checks)
      await new Promise((r) => setTimeout(r, 300))
      expect(unhandled).toEqual([])
      expect(fs.readFileSync(path.join(tmp, 'q18.json'), 'utf8')).toBe(saved)
      expect(first.q.state.batches.map((b) => b.status)).toEqual(['scanning', 'scanning'])
      expect(calls.filter((c) => WRITES.includes(c))).toHaveLength(writesBefore)

      // The app starts again: both batches run from the start and finish.
      const second = newQueue('q18')
      second.q.start()
      const upEnd = await settled(second.q, up.id)
      const downEnd = await settled(second.q, down.id)
      expect([upEnd.status, upEnd.skipped, upEnd.doneFiles]).toEqual(['done', 1, 1])
      expect([downEnd.status, downEnd.skipped, downEnd.doneFiles]).toEqual(['done', 1, 1])
      expect(await vaultEntries('up18')).toEqual(['docs/', 'docs/new.txt', 'docs/same.txt'])
      expect(fs.readFileSync(path.join(out, 'extra.txt'), 'utf8')).toBe('extra')
    } finally {
      release()
      process.off('unhandledRejection', onUnhandled)
    }
  }, 60000)

  it('a file that appears on the receiving side after the pre-check is not overwritten; it is counted as failed and named', async () => {
    const dir = path.join(tmp, 'pc22')
    const late = put(path.join(dir, 'late.txt'), 'mine, sent late')
    const keep = put(path.join(dir, 'keep.txt'), 'keep')
    put(path.join(dir, 'Docs', 'late2.txt'), 'mine too')
    put(path.join(dir, 'Docs', 'ok.txt'), 'ok')
    // The vault spells the folder `docs`: the files in it are sent one by one, the others as a list.
    await fx.inVault('up22/docs/old.txt', 'old')
    let appeared = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'sync/copy' && !appeared) {
        // Someone stores files under the same names after the pre-check, before the copy.
        appeared = true
        await fx.inVault('up22/late.txt', 'someone else')
        await fx.inVault('up22/docs/late2.txt', 'someone else too')
      }
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const { q } = newQueue('q22', { rc: () => rc })
    q.start()

    const end = await settled(q, q.enqueueUpload([late, keep, path.join(dir, 'Docs')], 'up22')[0].id)

    expect(appeared).toBe(true)
    expect(await vaultText('up22/late.txt')).toBe('someone else')
    expect(await vaultText('up22/docs/late2.txt')).toBe('someone else too')
    expect(await vaultText('up22/keep.txt')).toBe('keep')
    expect(await vaultText('up22/docs/ok.txt')).toBe('ok')
    expect(end.status).toBe('failed')
    expect(end.plannedFiles).toBe(4)
    expect(end.doneFiles).toBe(2)
    expect(end.failed).toBe(2)
    expect([...end.failedNames].sort()).toEqual(['Docs/late2.txt', 'late.txt'])
    expect(end.error).toBe('2개 파일을 보내지 못했습니다.')
  }, 60000)

  it('one failed read of the final statistics does not turn a complete batch into a failed one', async () => {
    const dir = path.join(tmp, 'pc23')
    const files = [
      put(path.join(dir, 'a.txt'), 'a'),
      put(path.join(dir, 'b.txt'), 'b'),
      put(path.join(dir, 'c.bin'), Buffer.alloc(1_500_000, 5))
    ]
    let finished = false
    let failedRead = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/stats' && finished && !failedRead) {
        failedRead = true
        throw new Error('connection reset')
      }
      const r = await fx.daemon.rc(p, params)
      if (p === 'job/status' && (r as { finished: boolean }).finished) finished = true
      return r
    }) as RcCaller
    const { q } = newQueue('q23', { rc: () => rc })
    q.start()
    // Slow enough that the reads before the end see the big file still on its way.
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })

    const end = await settled(q, q.enqueueUpload(files, 'up23')[0].id)

    expect(failedRead).toBe(true)
    expect(end.status).toBe('done')
    expect(end.failed).toBe(0)
    expect(end.doneFiles).toBe(3)
    expect(end.error).toBeUndefined()
  }, 60000)

  it('a batch of tiny uploads is not shown as fully sent before its files are', async () => {
    // An encrypted file carries 32 bytes of header and 16 per 64 KiB block: for tiny files that is several
    // times the files' own size. Every file here has 8 bytes.
    const SIZE = 8
    const dir = path.join(tmp, 'pc25')
    const files = Array.from({ length: 200 }, (_, i) =>
      put(path.join(dir, `t${i}.txt`), `tiny ${String(i).padStart(3, '0')}`)
    )
    const { q } = newQueue('q25')
    const seen: [number, number][] = []
    q.on('update', (s: TransferState) => {
      const b = s.batches[0]
      if (b?.status === 'running') seen.push([b.doneFiles, b.doneBytes])
    })
    q.start()

    const end = await settled(q, q.enqueueUpload(files, 'up25')[0].id)

    expect(end.status).toBe('done')
    expect(end.plannedBytes).toBe(200 * SIZE)
    const midway = seen.filter(([doneFiles]) => doneFiles > 0 && doneFiles < end.plannedFiles)
    expect(midway.length).toBeGreaterThan(0)
    // The bytes shown never run ahead of the files: at most the 8 files in flight (the Transfers of a list copy of
    // small files since v12.2 F; 4 before) can have bytes counted before they are done.
    for (const [doneFiles, doneBytes] of midway) expect(doneBytes).toBeLessThanOrEqual((doneFiles + 8) * SIZE)
    expect(end.doneBytes).toBe(end.plannedBytes)
  }, 60000)

  it('a job that ends with errors but without an error text is reported in Korean', async () => {
    const file = put(path.join(tmp, 'pc24', 'a.txt'), 'a')
    let finished = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      const r = await fx.daemon.rc(p, params)
      if (p === 'job/status' && (r as { finished: boolean }).finished) finished = true
      // rclone counted an error but gave no text for it.
      if (p === 'core/stats' && finished) {
        const { lastError: _lastError, ...rest } = r as Record<string, unknown>
        return { ...rest, errors: 1 }
      }
      return r
    }) as RcCaller
    const { q } = newQueue('q24', { rc: () => rc })
    q.start()

    const end = await settled(q, q.enqueueUpload([file], 'up24')[0].id)

    expect(end.status).toBe('failed')
    expect(end.error).toBe('오류 1개')
  }, 60000)

  it('a failing state save or update listener neither leaves a copy job running unwatched nor stops the lane', async () => {
    const dir = path.join(tmp, 'pc21')
    const big = put(path.join(dir, 'big.bin'), Buffer.alloc(3_000_000, 3))
    const next = put(path.join(dir, 'next.txt'), 'next')
    const { rc, jobs } = jobRecordingRc()
    // The first notification fails too.
    let notifications = 0
    const notify = (): void => {
      if (++notifications === 1) throw new Error('notification failed')
    }
    const { q } = newQueue('q21', { rc: () => rc, notify })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [first] = q.enqueueUpload([big], 'up21')
    const [second] = q.enqueueUpload([next], 'up21')
    await waitFor(q, first.id, (b) => b.status === 'running' && b.doneBytes > 0)
    const batch = (id: string): TransferBatch => q.state.batches.find((b) => b.id === id)!

    // For a while every save fails (a folder sits where the state file's temporary copy goes), and a
    // listener throws as webContents.send does once the window is gone.
    const blocker = path.join(tmp, 'q21.json.tmp')
    fs.mkdirSync(blocker)
    let throwing = true
    q.on('update', () => {
      if (throwing) throw new Error('window is gone')
    })
    await new Promise((r) => setTimeout(r, 1000))
    fs.rmdirSync(blocker)
    throwing = false
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })

    // Whenever the first batch has ended, its job has ended too; and the lane goes on with the next batch.
    await until(() => FINAL.includes(batch(first.id).status), 'the first batch to end')
    const job = await fx.daemon.rc<{ finished: boolean }>('job/status', { jobid: jobs[0] })
    expect(job.finished).toBe(true)
    expect(batch(first.id).status).toBe('done')
    expect((await settled(q, second.id)).status).toBe('done')
    expect(await vaultEntries('up21')).toEqual(['big.bin', 'next.txt'])
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q21.json'), 'utf8')) as TransferState
    expect(saved.batches.map((b) => b.status)).toEqual(['done', 'done'])
  }, 60000)

  it('start() removes only its own leftover temporary files', async () => {
    const tmpDir = path.join(tmp, 'q17-tmp')
    const id = '0b6c2a1e-3f4d-4e5a-9b8c-7d6e5f4a3b2c'
    // What a crash can leave behind: list files and the content check's files.
    for (const own of [
      `transfer-${id}-0.txt`,
      `transfer-${id}-12.txt`,
      'cryptcheck-0123456789ab.conf',
      'cryptcheck-0123456789ab-files.txt',
      'cryptcheck-0123456789ab-result.txt'
    ]) {
      put(path.join(tmpDir, own), 'leftover')
    }
    // Anything else stays, and folders are not looked into.
    put(path.join(tmpDir, 'notes.txt'), 'not ours')
    put(path.join(tmpDir, 'keep', 'cryptcheck-0123456789ab.conf'), 'inside a folder')
    fs.mkdirSync(path.join(tmpDir, `transfer-${id}-1.txt`))
    const { q } = newQueue('q17')

    q.start()

    expect(fs.readdirSync(tmpDir).sort()).toEqual(['keep', 'notes.txt', `transfer-${id}-1.txt`])
    expect(fs.readdirSync(path.join(tmpDir, 'keep'))).toEqual(['cryptcheck-0123456789ab.conf'])
  })

  it('a batch waiting for an answer does not hold up the next batch of its lane', async () => {
    const dir = path.join(tmp, 'pc30')
    const x = put(path.join(dir, 'x.txt'), 'my x, longer than before')
    const a = put(path.join(dir, 'a.txt'), 'my a, longer than before')
    const b = put(path.join(dir, 'b.txt'), 'b is new')
    await fx.inVault('up30/x.txt', 'old x')
    await fx.inVault('up30/a.txt', 'old a')
    const { q, notified } = newQueue('q30')
    q.start()

    const [bx] = q.enqueueUpload([x], 'up30')
    const [ba] = q.enqueueUpload([a], 'up30')
    const [bb] = q.enqueueUpload([b], 'up30')

    // The third batch runs while the first two wait for their answers.
    expect((await settled(q, bb.id)).status).toBe('done')
    const batch = (id: string): TransferBatch => q.state.batches.find((y) => y.id === id)!
    expect([batch(bx.id).status, batch(ba.id).status]).toEqual(['asking', 'asking'])
    // Only a batch that asks takes an answer.
    q.answer(bb.id, 'replace')
    expect(batch(bb.id).status).toBe('done')
    expect(batch(bb.id).policy).toBeUndefined()

    // An answered batch goes before the waiting batches of its lane: the one answered last runs first.
    q.answer(bx.id, 'skip')
    q.answer(ba.id, 'skip')

    expect(q.state.batches.filter((y) => y.status === 'waiting').map((y) => y.id)).toEqual([ba.id, bx.id])
    expect(batch(ba.id).policy).toBe('skip')
    expect((await settled(q, bx.id)).status).toBe('done')
    expect((await settled(q, ba.id)).status).toBe('done')
    expect(notified.map((y) => [y.id, y.status])).toEqual([
      [bx.id, 'asking'],
      [ba.id, 'asking'],
      [bb.id, 'done'],
      [ba.id, 'done'],
      [bx.id, 'done']
    ])
    // bx was already first in its lane when answered, so it kept its place; only ba moved, ahead of it.
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q30.json'), 'utf8')) as TransferState
    expect(saved.batches.map((y) => [y.id, y.policy])).toEqual([
      [ba.id, 'skip'],
      [bx.id, 'skip'],
      [bb.id, undefined]
    ])
  }, 60000)

  it('replace overwrites the conflicting files and sends the new ones', async () => {
    const root = path.join(tmp, 'pc31')
    const doc = put(path.join(root, 'doc.txt'), 'my newer, longer text')
    const memo = put(path.join(root, 'memo.txt'), 'memo, as edited on the PC')
    const fresh = put(path.join(root, 'fresh.txt'), 'fresh')
    put(path.join(root, 'album', 'p1.jpg'), 'photo one, retouched')
    put(path.join(root, 'album', 'p2.jpg'), 'photo two')
    await fx.inVault('up31/doc.txt', 'old text')
    // The vault spells this one differently: it is replaced where it is, and no second spelling appears.
    await fx.inVault('up31/Memo.TXT', 'old memo')
    await fx.inVault('up31/album/p1.jpg', 'photo one')
    const { q, notified } = newQueue('q31')
    q.start()
    const [b] = q.enqueueUpload([doc, memo, fresh, path.join(root, 'album')], 'up31')
    const asked = await settled(q, b.id)
    expect(asked.status).toBe('asking')
    expect([...asked.conflicts!].sort()).toEqual(['album/p1.jpg', 'doc.txt', 'memo.txt'])

    q.answer(b.id, 'replace')
    const end = await settled(q, b.id)

    expect(end.status).toBe('done')
    expect(end.policy).toBe('replace')
    expect(end.plannedFiles).toBe(5)
    expect(end.doneFiles).toBe(5)
    expect(end.skipped).toBe(0)
    expect(end.failed).toBe(0)
    expect(end.failedNames).toEqual([])
    expect(end.error).toBeUndefined()
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(await vaultEntries('up31')).toEqual([
      'Memo.TXT',
      'album/',
      'album/p1.jpg',
      'album/p2.jpg',
      'doc.txt',
      'fresh.txt'
    ])
    expect(await vaultText('up31/doc.txt')).toBe('my newer, longer text')
    expect(await vaultText('up31/Memo.TXT')).toBe('memo, as edited on the PC')
    expect(await vaultText('up31/album/p1.jpg')).toBe('photo one, retouched')
    expect(await vaultText('up31/album/p2.jpg')).toBe('photo two')
    expect(await vaultText('up31/fresh.txt')).toBe('fresh')
    expect(notified.map((y) => y.status)).toEqual(['asking', 'done'])
  }, 60000)

  it('under replace a file that starts to conflict after the answer is not overwritten: the rest is sent and the batch asks again about that file', async () => {
    const dir = path.join(tmp, 'pc35')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const late = put(path.join(dir, 'late.txt'), 'mine, new when asked')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up35/doc.txt', 'old text')
    const { q, notified } = newQueue('q35')
    q.start()
    const [b] = q.enqueueUpload([doc, late, fresh], 'up35')
    expect((await settled(q, b.id)).conflicts).toEqual(['doc.txt'])
    // Before the answer is acted on, someone stores another file under the name of a new one.
    await fx.inVault('up35/late.txt', 'someone else')

    q.answer(b.id, 'replace')
    const again = await settled(q, b.id)

    expect(again.status).toBe('asking')
    expect(again.conflicts).toEqual(['late.txt'])
    expect(again.policy).toBeUndefined()
    expect(await vaultText('up35/doc.txt')).toBe('my newer, longer text')
    expect(await vaultText('up35/fresh.txt')).toBe('fresh')
    expect(await vaultText('up35/late.txt')).toBe('someone else')
    expect(notified.map((x) => x.status)).toEqual(['asking', 'asking'])

    // The new answer covers only that file; what was sent is not sent again.
    q.answer(b.id, 'keepBoth')
    const end = await settled(q, b.id)

    expect(end.status).toBe('done')
    expect(end.keepBothNames).toEqual({ 'late.txt': 'late (2).txt' })
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([3, 3, 0, 0])
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(await vaultText('up35/late.txt')).toBe('someone else')
    expect(await vaultText('up35/late (2).txt')).toBe('mine, new when asked')
    expect(await vaultEntries('up35')).toEqual(['doc.txt', 'fresh.txt', 'late (2).txt', 'late.txt'])
  }, 60000)

  it('skip leaves the conflicting files as they were and counts them as skipped', async () => {
    const dir = path.join(tmp, 'pc32')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    const same = put(path.join(dir, 'same.txt'), 'same', FIXED)
    await fx.inVault('up32/doc.txt', 'old text', FIXED)
    await fx.inVault('up32/same.txt', 'same', FIXED)
    const { q } = newQueue('q32')
    q.start()
    const [b] = q.enqueueUpload([doc, fresh, same], 'up32')
    const asked = await settled(q, b.id)
    expect([asked.status, asked.skipped, asked.plannedBytes]).toEqual(['asking', 1, 21 + 5])

    q.answer(b.id, 'skip')
    const end = await settled(q, b.id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(3)
    expect(end.skipped).toBe(2)
    expect(end.doneFiles).toBe(1)
    expect(end.failed).toBe(0)
    expect(end.failedNames).toEqual([])
    expect(end.plannedBytes).toBe(5)
    expect(end.doneBytes).toBe(5)
    expect(await vaultText('up32/doc.txt')).toBe('old text')
    const docEntry = (await vaultList('up32')).find((e) => e.Path === 'doc.txt')!
    expect(Date.parse(docEntry.ModTime)).toBe(FIXED.getTime())
    expect(await vaultText('up32/fresh.txt')).toBe('fresh')
  }, 60000)

  it('skip run again after a restart counts each skipped file once', async () => {
    const dir = path.join(tmp, 'pc38')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const small = put(path.join(dir, 'small.txt'), 'small')
    const big = put(path.join(dir, 'big.bin'), Buffer.alloc(1_500_000, 4))
    await fx.inVault('up38/doc.txt', 'old text')
    const first = newQueue('q38')
    first.q.start()
    const [b] = first.q.enqueueUpload([doc, small, big], 'up38')
    expect((await settled(first.q, b.id)).status).toBe('asking')
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    first.q.answer(b.id, 'skip')
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneFiles > 0)

    await first.q.stop()

    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    expect(await vaultEntries('up38')).toEqual(['doc.txt', 'small.txt'])
    const second = newQueue('q38')
    second.q.start()
    const end = await settled(second.q, b.id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(3)
    expect(end.skipped).toBe(1)
    expect(end.doneFiles).toBe(2)
    expect(end.failed).toBe(0)
    expect(end.plannedBytes).toBe(5 + 1_500_000)
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(await vaultText('up38/doc.txt')).toBe('old text')
    expect(await vaultEntries('up38')).toEqual(['big.bin', 'doc.txt', 'small.txt'])
  }, 60000)

  it('keepBoth sends the new file as "이름 (2).확장자" next to the old one; with (2) taken it uses (3)', async () => {
    const root = path.join(tmp, 'pc33')
    const report = put(path.join(root, 'report.txt'), 'my report, longer')
    const photo = put(path.join(root, 'photo.jpg'), 'my photo, longer')
    const notes = put(path.join(root, 'notes'), 'my notes, longer')
    const memo = put(path.join(root, 'memo.txt'), 'my memo, longer')
    put(path.join(root, 'docs', 'a.txt'), 'my a, longer')
    await fx.inVault('up33/report.txt', 'old report')
    await fx.inVault('up33/photo.jpg', 'old photo')
    // Taken by the pairing rule (letter case): the next free number is 3.
    await fx.inVault('up33/PHOTO (2).JPG', 'an older copy')
    await fx.inVault('up33/notes', 'old notes')
    // The vault spells this one differently: the new name follows the vault's spelling.
    await fx.inVault('up33/Memo.TXT', 'old memo')
    await fx.inVault('up33/docs/a.txt', 'old a')
    const { q } = newQueue('q33')
    q.start()
    const [b] = q.enqueueUpload([report, photo, notes, memo, path.join(root, 'docs')], 'up33')
    expect((await settled(q, b.id)).status).toBe('asking')

    q.answer(b.id, 'keepBoth')
    const end = await settled(q, b.id)

    expect(end.status).toBe('done')
    expect(end.keepBothNames).toEqual({
      'report.txt': 'report (2).txt',
      'photo.jpg': 'photo (3).jpg',
      notes: 'notes (2)',
      'memo.txt': 'Memo (2).TXT',
      'docs/a.txt': 'docs/a (2).txt'
    })
    expect(end.plannedFiles).toBe(5)
    expect(end.doneFiles).toBe(5)
    expect(end.skipped).toBe(0)
    expect(end.failed).toBe(0)
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(await vaultEntries('up33')).toEqual(
      [
        'Memo (2).TXT',
        'Memo.TXT',
        'PHOTO (2).JPG',
        'docs/',
        'docs/a (2).txt',
        'docs/a.txt',
        'notes',
        'notes (2)',
        'photo (3).jpg',
        'photo.jpg',
        'report (2).txt',
        'report.txt'
      ].sort()
    )
    // The old files are as they were; the new ones sit beside them.
    expect(await vaultText('up33/report.txt')).toBe('old report')
    expect(await vaultText('up33/report (2).txt')).toBe('my report, longer')
    expect(await vaultText('up33/PHOTO (2).JPG')).toBe('an older copy')
    expect(await vaultText('up33/photo (3).jpg')).toBe('my photo, longer')
    expect(await vaultText('up33/notes (2)')).toBe('my notes, longer')
    expect(await vaultText('up33/Memo.TXT')).toBe('old memo')
    expect(await vaultText('up33/Memo (2).TXT')).toBe('my memo, longer')
    expect(await vaultText('up33/docs/a.txt')).toBe('old a')
    expect(await vaultText('up33/docs/a (2).txt')).toBe('my a, longer')
  }, 60000)

  it('keepBoth run again after a restart reuses the recorded names and makes no (3)', async () => {
    const dir = path.join(tmp, 'pc34')
    const small = put(path.join(dir, 'small.txt'), 'my small, longer')
    const big = put(path.join(dir, 'big.bin'), Buffer.alloc(1_500_000, 6))
    await fx.inVault('up34/small.txt', 'old small')
    await fx.inVault('up34/big.bin', 'old big')
    const first = newQueue('q34')
    first.q.start()
    const [b] = first.q.enqueueUpload([small, big], 'up34')
    expect((await settled(first.q, b.id)).conflicts).toEqual(['small.txt', 'big.bin'])
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    first.q.answer(b.id, 'keepBoth')
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneFiles > 0)

    await first.q.stop()

    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    // The new names were written down before anything was sent; the small file arrived under its name.
    const names = { 'small.txt': 'small (2).txt', 'big.bin': 'big (2).bin' }
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q34.json'), 'utf8')) as TransferState
    expect(saved.batches.find((x) => x.id === b.id)!.keepBothNames).toEqual(names)
    expect(await vaultEntries('up34')).toEqual(['big.bin', 'small (2).txt', 'small.txt'])
    const second = newQueue('q34')
    second.q.start()
    const end = await settled(second.q, b.id)

    expect(end.status).toBe('done')
    expect(end.keepBothNames).toEqual(names)
    expect(end.plannedFiles).toBe(2)
    expect(end.doneFiles).toBe(2)
    expect(end.failed).toBe(0)
    expect(end.failedNames).toEqual([])
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(await vaultEntries('up34')).toEqual(['big (2).bin', 'big.bin', 'small (2).txt', 'small.txt'])
    expect(await vaultText('up34/small.txt')).toBe('old small')
    expect(await vaultText('up34/small (2).txt')).toBe('my small, longer')
  }, 60000)

  it('keepBoth does not count a recorded name as sent when another file sits under it', async () => {
    const dir = path.join(tmp, 'pc40')
    const small = put(path.join(dir, 'small.txt'), 'my small, longer')
    const big = put(path.join(dir, 'big.bin'), Buffer.alloc(1_500_000, 6))
    await fx.inVault('up40/small.txt', 'old small')
    await fx.inVault('up40/big.bin', 'old big')
    const first = newQueue('q40')
    first.q.start()
    const [b] = first.q.enqueueUpload([small, big], 'up40')
    expect((await settled(first.q, b.id)).status).toBe('asking')
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    first.q.answer(b.id, 'keepBoth')
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneFiles > 0)
    await first.q.stop()
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    // Before the batch runs again, someone else's file takes the name recorded for big.bin.
    await fx.inVault('up40/big (2).bin', 'someone else')

    const second = newQueue('q40')
    second.q.start()
    const end = await settled(second.q, b.id)

    expect(end.status).toBe('failed')
    expect(end.plannedFiles).toBe(2)
    expect(end.doneFiles).toBe(1)
    expect(end.failed).toBe(1)
    expect(end.failedNames).toEqual(['big.bin'])
    expect(end.keepBothNames).toEqual({ 'small.txt': 'small (2).txt', 'big.bin': 'big (2).bin' })
    expect(await vaultText('up40/big (2).bin')).toBe('someone else')
    expect(await vaultEntries('up40')).toEqual(['big (2).bin', 'big.bin', 'small (2).txt', 'small.txt'])
  }, 60000)

  it('two batches with the same target never choose the same new name', async () => {
    const root = path.join(tmp, 'pc41')
    const fromA = put(path.join(root, 'a', 'report.bin'), 'report from A, longer')
    const fromB = put(path.join(root, 'b', 'report.bin'), Buffer.alloc(1_500_000, 8))
    await fx.inVault('up41/report.bin', 'old report')
    const first = newQueue('q41')
    first.q.start()
    // Picks with the same name become two batches with the same target; both conflict with the vault's file.
    const [a, b] = first.q.enqueueUpload([fromA, fromB], 'up41')
    expect((await settled(first.q, a.id)).status).toBe('asking')
    expect((await settled(first.q, b.id)).status).toBe('asking')
    // B chooses its new name and starts sending, and the app closes before the copy is complete.
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    first.q.answer(b.id, 'keepBoth')
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)
    await first.q.stop()
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    expect(await vaultEntries('up41')).toEqual(['report.bin'])
    // B waits again, as start() makes it, and A is answered before the lane takes B: A goes first.
    const statePath = path.join(tmp, 'q41.json')
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as TransferState
    state.batches.find((x) => x.id === b.id)!.status = 'waiting'
    fs.writeFileSync(statePath, JSON.stringify(state))
    const second = newQueue('q41')
    second.q.answer(a.id, 'keepBoth')
    expect(second.q.state.batches.map((x) => x.id)).toEqual([a.id, b.id])

    second.q.start()
    const endA = await settled(second.q, a.id)
    const endB = await settled(second.q, b.id)

    expect(endB.keepBothNames).toEqual({ 'report.bin': 'report (2).bin' })
    expect(endA.keepBothNames).toEqual({ 'report.bin': 'report (3).bin' })
    expect([endA.status, endA.doneFiles, endA.failed]).toEqual(['done', 1, 0])
    expect([endB.status, endB.doneFiles, endB.failed]).toEqual(['done', 1, 0])
    expect(await vaultEntries('up41')).toEqual(['report (2).bin', 'report (3).bin', 'report.bin'])
    expect(await vaultText('up41/report.bin')).toBe('old report')
    expect(await vaultText('up41/report (3).bin')).toBe('report from A, longer')
    const sizes = Object.fromEntries((await vaultList('up41')).map((e) => [e.Path, e.Size]))
    expect(sizes['report (2).bin']).toBe(1_500_000)
  }, 60000)

  it('a file that shares its name with another file of the same batch: keepBoth puts it beside that file, replace writes it over that file', async () => {
    // The vault holds two letter-case spellings that are one name on the PC. Whichever the pre-check takes
    // first is new; the other conflicts with it, in a PC folder that does not exist yet.
    await fx.inVault('dl39/dup/Photo.JPG', 'one')
    await fx.inVault('dl39/dup/PHOTO.jpg', 'two, longer')
    const keepOut = path.join(tmp, 'pc39-keep')
    const replaceOut = path.join(tmp, 'pc39-replace')
    const { q } = newQueue('q39')
    q.start()
    const [keep] = q.enqueueDownload([{ path: 'dl39/dup', isDir: true }], keepOut)
    const [replace] = q.enqueueDownload([{ path: 'dl39/dup', isDir: true }], replaceOut)
    const asked = await settled(q, keep.id)
    expect(asked.conflicts).toHaveLength(1)
    const other = asked.conflicts![0]
    const first = other === 'dup/Photo.JPG' ? 'dup/PHOTO.jpg' : 'dup/Photo.JPG'
    const textOf = { 'dup/Photo.JPG': 'one', 'dup/PHOTO.jpg': 'two, longer' } as Record<string, string>
    expect((await settled(q, replace.id)).conflicts).toEqual([other])

    q.answer(keep.id, 'keepBoth')
    q.answer(replace.id, 'replace')
    const [kept, replaced] = await Promise.all([settled(q, keep.id), settled(q, replace.id)])

    const named = first.replace(/\.(\w+)$/, ' (2).$1')
    expect(kept.keepBothNames).toEqual({ [other]: named })
    expect([kept.status, kept.plannedFiles, kept.doneFiles, kept.failed]).toEqual(['done', 2, 2, 0])
    expect(fs.readdirSync(path.join(keepOut, 'dup')).sort()).toEqual([path.posix.basename(first), path.posix.basename(named)].sort())
    expect(fs.readFileSync(path.join(keepOut, first), 'utf8')).toBe(textOf[first])
    expect(fs.readFileSync(path.join(keepOut, named), 'utf8')).toBe(textOf[other])
    // The new file is in place before the other spelling is written over it.
    expect([replaced.status, replaced.plannedFiles, replaced.doneFiles, replaced.failed]).toEqual(['done', 2, 2, 0])
    expect(replaced.failedNames).toEqual([])
    expect(fs.readdirSync(path.join(replaceOut, 'dup'))).toEqual([path.posix.basename(first)])
    expect(fs.readFileSync(path.join(replaceOut, first), 'utf8')).toBe(textOf[other])
  }, 60000)

  it('under skip and keepBoth a conflict that appears after the answer follows the same choice', async () => {
    const outs = { skip: 'up43s', keepBoth: 'up43k' } as const
    const { q } = newQueue('q43')
    q.start()
    const ids = {} as Record<keyof typeof outs, string>
    for (const [policy, vaultDir] of Object.entries(outs) as [keyof typeof outs, string][]) {
      const dir = path.join(tmp, `pc43-${policy}`)
      const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
      const late = put(path.join(dir, 'late.txt'), 'mine, new when asked')
      await fx.inVault(`${vaultDir}/doc.txt`, 'old text')
      ids[policy] = q.enqueueUpload([doc, late], vaultDir)[0].id
      expect((await settled(q, ids[policy])).conflicts).toEqual(['doc.txt'])
      // After the question, someone stores another file under the name of the new one.
      await fx.inVault(`${vaultDir}/late.txt`, 'someone else')
    }

    q.answer(ids.skip, 'skip')
    q.answer(ids.keepBoth, 'keepBoth')
    const skipped = await settled(q, ids.skip)
    const kept = await settled(q, ids.keepBoth)

    expect([skipped.status, skipped.plannedFiles, skipped.doneFiles, skipped.skipped, skipped.failed]).toEqual(['done', 2, 0, 2, 0])
    expect(skipped.plannedBytes).toBe(0)
    expect(skipped.conflicts).toEqual(['doc.txt', 'late.txt'])
    expect(await vaultEntries('up43s')).toEqual(['doc.txt', 'late.txt'])
    expect(await vaultText('up43s/late.txt')).toBe('someone else')

    expect([kept.status, kept.plannedFiles, kept.doneFiles, kept.skipped, kept.failed]).toEqual(['done', 2, 2, 0, 0])
    expect(kept.keepBothNames).toEqual({ 'doc.txt': 'doc (2).txt', 'late.txt': 'late (2).txt' })
    expect(await vaultText('up43k/late.txt')).toBe('someone else')
    expect(await vaultText('up43k/late (2).txt')).toBe('mine, new when asked')
    expect(await vaultText('up43k/doc.txt')).toBe('old text')
    expect(await vaultText('up43k/doc (2).txt')).toBe('my newer, longer text')
  }, 60000)

  it('a new name never collides with a new file of the same batch', async () => {
    const dir = path.join(tmp, 'pc45')
    const a = put(path.join(dir, 'a.txt'), 'my a, longer')
    const a2 = put(path.join(dir, 'a (2).txt'), 'my own a (2)')
    await fx.inVault('up45/a.txt', 'old a')
    const { q } = newQueue('q45')
    q.start()
    const [b] = q.enqueueUpload([a, a2], 'up45')
    expect((await settled(q, b.id)).conflicts).toEqual(['a.txt'])

    q.answer(b.id, 'keepBoth')
    const end = await settled(q, b.id)

    expect(end.keepBothNames).toEqual({ 'a.txt': 'a (3).txt' })
    expect([end.status, end.doneFiles, end.failed]).toEqual(['done', 2, 0])
    expect(await vaultText('up45/a.txt')).toBe('old a')
    expect(await vaultText('up45/a (2).txt')).toBe('my own a (2)')
    expect(await vaultText('up45/a (3).txt')).toBe('my a, longer')
  }, 60000)

  it('replace interrupted while running is finished by a rerun without touching anything else', async () => {
    const dir = path.join(tmp, 'pc44')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const big = put(path.join(dir, 'big.bin'), Buffer.alloc(1_500_000, 9))
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up44/doc.txt', 'old text')
    await fx.inVault('up44/big.bin', 'old big')
    await fx.inVault('up44/other.txt', 'not part of the batch')
    const first = newQueue('q44')
    first.q.start()
    const [b] = first.q.enqueueUpload([doc, big, fresh], 'up44')
    expect((await settled(first.q, b.id)).conflicts).toEqual(['doc.txt', 'big.bin'])
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    first.q.answer(b.id, 'replace')
    // The new file and the small replacement are done; the big one is on its way.
    await waitFor(first.q, b.id, (x) => x.status === 'running' && x.doneFiles >= 2)
    await first.q.stop()
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    expect(await vaultText('up44/doc.txt')).toBe('my newer, longer text')
    const sizeOf = async (rel: string): Promise<number> =>
      (await vaultList('up44')).find((e) => e.Path === rel)!.Size
    expect(await sizeOf('big.bin')).toBe('old big'.length)

    const { rc, lists } = listRecordingRc()
    const second = newQueue('q44', { rc: () => rc })
    second.q.start()
    const end = await settled(second.q, b.id)

    expect([end.status, end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual(['done', 3, 3, 0, 0])
    expect(end.failedNames).toEqual([])
    expect(end.doneBytes).toBe(end.plannedBytes)
    // The rerun sent only the file still to be replaced.
    expect(lists.map((l) => l.lines)).toEqual([['big.bin']])
    expect(await sizeOf('big.bin')).toBe(1_500_000)
    expect(await vaultText('up44/other.txt')).toBe('not part of the batch')
    expect(await vaultEntries('up44')).toEqual(['big.bin', 'doc.txt', 'fresh.txt', 'other.txt'])
  }, 60000)

  it('answer ignores a policy it does not know', async () => {
    const dir = path.join(tmp, 'pc42')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up42/doc.txt', 'old text')
    const first = newQueue('q42')
    first.q.start()
    const [b] = first.q.enqueueUpload([doc, fresh], 'up42')
    expect((await settled(first.q, b.id)).status).toBe('asking')
    const statePath = path.join(tmp, 'q42.json')
    const saved = fs.readFileSync(statePath, 'utf8')
    let updates = 0
    first.q.on('update', () => updates++)

    // A value from outside (IPC) that is none of the three.
    first.q.answer(b.id, 'overwrite' as ConflictPolicy)

    const batch = first.q.state.batches.find((x) => x.id === b.id)!
    expect([batch.status, batch.policy, batch.conflicts]).toEqual(['asking', undefined, ['doc.txt']])
    expect(updates).toBe(0)
    expect(fs.readFileSync(statePath, 'utf8')).toBe(saved)
    await first.q.stop()

    // A batch that carries such a value anyway (a state file from elsewhere) is asked again: its conflicts
    // are neither overwritten nor counted as sent.
    const state = JSON.parse(saved) as TransferState
    Object.assign(state.batches.find((x) => x.id === b.id)!, { status: 'waiting', policy: 'overwrite' })
    fs.writeFileSync(statePath, JSON.stringify(state))
    const second = newQueue('q42')
    second.q.start()
    const end = await settled(second.q, b.id)

    expect([end.status, end.policy, end.conflicts]).toEqual(['asking', undefined, ['doc.txt']])
    expect(await vaultText('up42/doc.txt')).toBe('old text')
    expect(await vaultText('up42/fresh.txt')).toBe('fresh')
  }, 60000)

  it('asking survives a restart with its conflict list', async () => {
    const dir = path.join(tmp, 'pc36')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up36/doc.txt', 'old text')
    const first = newQueue('q36')
    first.q.start()
    const [b] = first.q.enqueueUpload([doc, fresh], 'up36')
    expect((await settled(first.q, b.id)).status).toBe('asking')
    await first.q.stop()

    const { rc, calls } = recordingRc()
    const second = newQueue('q36', { rc: () => rc })
    second.q.start()

    // Still asking with the same list, and not checked again while it waits.
    const waiting = second.q.state.batches.find((x) => x.id === b.id)!
    expect(waiting.status).toBe('asking')
    expect(waiting.conflicts).toEqual(['doc.txt'])
    expect(waiting.plannedFiles).toBe(2)
    await new Promise((r) => setTimeout(r, 300))
    expect(calls).toEqual([])
    second.q.answer(b.id, 'replace')
    const end = await settled(second.q, b.id)
    expect(end.status).toBe('done')
    expect(end.doneFiles).toBe(2)
    expect(await vaultText('up36/doc.txt')).toBe('my newer, longer text')
    expect(await vaultText('up36/fresh.txt')).toBe('fresh')
  }, 60000)

  it('a download conflict offers the same three choices on the PC side', async () => {
    await fx.inVault('dl37/report.txt', 'the vault version, longer')
    const outs: Record<ConflictPolicy, string> = {
      replace: path.join(tmp, 'pc37-replace'),
      skip: path.join(tmp, 'pc37-skip'),
      keepBoth: path.join(tmp, 'pc37-keep')
    }
    for (const out of Object.values(outs)) put(path.join(out, 'report.txt'), 'pc version')
    const { q } = newQueue('q37')
    q.start()
    const policies = Object.keys(outs) as ConflictPolicy[]
    const ids = policies.map((p) => q.enqueueDownload([{ path: 'dl37/report.txt', isDir: false }], outs[p])[0].id)
    for (const id of ids) expect((await settled(q, id)).conflicts).toEqual(['report.txt'])

    policies.forEach((p, i) => q.answer(ids[i], p))
    const [replaced, skipped, kept] = await Promise.all(ids.map((id) => settled(q, id)))

    const text = (out: string, name: string): string => fs.readFileSync(path.join(out, name), 'utf8')
    expect([replaced.status, replaced.doneFiles, replaced.skipped, replaced.failed]).toEqual(['done', 1, 0, 0])
    expect(fs.readdirSync(outs.replace)).toEqual(['report.txt'])
    expect(text(outs.replace, 'report.txt')).toBe('the vault version, longer')

    expect([skipped.status, skipped.doneFiles, skipped.skipped, skipped.failed]).toEqual(['done', 0, 1, 0])
    expect(skipped.plannedBytes).toBe(0)
    expect(fs.readdirSync(outs.skip)).toEqual(['report.txt'])
    expect(text(outs.skip, 'report.txt')).toBe('pc version')

    expect([kept.status, kept.doneFiles, kept.skipped, kept.failed]).toEqual(['done', 1, 0, 0])
    expect(kept.keepBothNames).toEqual({ 'report.txt': 'report (2).txt' })
    expect(fs.readdirSync(outs.keepBoth).sort()).toEqual(['report (2).txt', 'report.txt'])
    expect(text(outs.keepBoth, 'report.txt')).toBe('pc version')
    expect(text(outs.keepBoth, 'report (2).txt')).toBe('the vault version, longer')
  }, 60000)

  it('cancel removes a waiting batch; cancelling a running batch stops it, marks it cancelled and keeps the files already sent', async () => {
    const folder = path.join(tmp, 'pc50', 'album')
    for (let i = 1; i <= 3; i++) put(path.join(folder, `photo${i}.jpg`), `photo number ${i}`)
    put(path.join(folder, 'video.mp4'), Buffer.alloc(3_000_000, 2))
    const later = put(path.join(tmp, 'pc50', 'later.txt'), 'later')
    const { rc, jobs } = jobRecordingRc()
    const { q, notified } = newQueue('q50', { rc: () => rc })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [running] = q.enqueueUpload([folder], 'up50')
    const [waiting] = q.enqueueUpload([later], 'up50')
    await waitFor(q, running.id, (b) => b.status === 'running' && b.doneFiles === 3)

    q.cancel(waiting.id)

    expect(q.state.batches.map((b) => b.id)).toEqual([running.id])
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q50.json'), 'utf8')) as TransferState
    expect(saved.batches.map((b) => b.id)).toEqual([running.id])

    q.cancel(running.id)
    const end = await settled(q, running.id)

    expect(end.status).toBe('cancelled')
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([4, 3, 0, 0])
    expect(end.finishedAt).toBeGreaterThan(0)
    expect(jobs).toHaveLength(1)
    expect((await fx.daemon.rc<{ finished: boolean }>('job/status', { jobid: jobs[0] })).finished).toBe(true)
    // What was sent stays; the big file did not arrive, and the removed batch never ran.
    expect(await vaultEntries('up50')).toEqual(['album/', 'album/photo1.jpg', 'album/photo2.jpg', 'album/photo3.jpg'])
    expect(notified.map((b) => [b.id, b.status])).toEqual([[running.id, 'cancelled']])
  }, 60000)

  it('cancelling a batch during its content check stops the cryptcheck job', async () => {
    // Four 16 MiB files that the vault holds with the same content at another date: compared one at a time.
    const folder = path.join(tmp, 'pc73', 'videos')
    for (let i = 1; i <= 4; i++) {
      const file = put(path.join(folder, `clip${i}.bin`), Buffer.alloc(16 * MiB, i), FIXED)
      await fx.toVault(file, `up73/videos/clip${i}.bin`)
      fs.utimesSync(file, OLD, OLD)
    }
    const commandJobs: number[] = []
    const stops: number[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'job/stop') stops.push(params!.jobid as number)
      const r = await fx.daemon.rc(p, params)
      if (p === 'core/command') commandJobs.push((r as { jobid: number }).jobid)
      return r
    }) as RcCaller
    const { q } = newQueue('q73', { rc: () => rc, check: cryptcheckChecker(rc, path.join(tmp, 'q73-tmp'), { pollMs: 20 }) })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up73')
    await waitFor(q, b.id, (x) => x.status === 'scanning' && (x.checking?.done ?? 0) >= 1)

    q.cancel(b.id)

    expect((await settled(q, b.id)).status).toBe('cancelled')
    await until(() => stops.includes(commandJobs[0]), 'job/stop of the content check', 5000)
    // rclone ends the cryptcheck process shortly after job/stop.
    const status = (): Promise<{ finished: boolean }> => fx.daemon.rc('job/status', { jobid: commandJobs[0] })
    const end = Date.now() + 5000
    while (!(await status()).finished && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
    expect((await status()).finished).toBe(true)
  }, 60000)

  it('cancelling a batch that waits for an answer ends it as cancelled and sends nothing', async () => {
    const dir = path.join(tmp, 'pc51')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up51/doc.txt', 'old text')
    const { rc, calls } = recordingRc()
    const { q, notified } = newQueue('q51', { rc: () => rc })
    q.start()
    const [b] = q.enqueueUpload([doc, fresh], 'up51')
    expect((await settled(q, b.id)).status).toBe('asking')

    q.cancel(b.id)

    const end = q.state.batches.find((x) => x.id === b.id)!
    expect(end.status).toBe('cancelled')
    expect(end.finishedAt).toBeGreaterThan(0)
    expect(notified.map((x) => x.status)).toEqual(['asking', 'cancelled'])
    // An answer that comes too late changes nothing.
    q.answer(b.id, 'replace')
    await new Promise((r) => setTimeout(r, 300))
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('cancelled')
    expect(calls.filter((c) => WRITES.includes(c))).toEqual([])
    expect(await vaultEntries('up51')).toEqual(['doc.txt'])
    expect(await vaultText('up51/doc.txt')).toBe('old text')
  }, 60000)

  it('retry of a failed replace batch asks again before it overwrites anything; then only the missing files are sent', async () => {
    await fx.inVault('dl52/report.txt', 'the vault version, longer')
    await fx.inVault('dl52/ok.txt', 'fine')
    const out = path.join(tmp, 'pc52-out')
    const report = put(path.join(out, 'report.txt'), 'pc version')
    const { rc, lists } = listRecordingRc()
    const { q, notified } = newQueue('q52', { rc: () => rc })
    q.start()
    const [b] = q.enqueueDownload(
      [
        { path: 'dl52/report.txt', isDir: false },
        { path: 'dl52/ok.txt', isDir: false }
      ],
      out
    )
    expect((await settled(q, b.id)).conflicts).toEqual(['report.txt'])
    // The answer is to replace, but another program holds the PC's file open while that runs.
    const unlock = await lockFile(report)
    let failed: TransferBatch
    try {
      q.answer(b.id, 'replace')
      failed = await settled(q, b.id)
    } finally {
      await unlock()
    }
    expect([failed.status, failed.doneFiles, failed.failed, failed.failedNames]).toEqual(['failed', 1, 1, ['report.txt']])
    lists.length = 0

    q.retry(b.id)
    const asked = await settled(q, b.id)

    // The replace answer does not carry over: the PC's file may have changed since, so the user is asked again,
    // and nothing is overwritten (or sent) before they answer.
    expect([asked.status, asked.policy, asked.conflicts]).toEqual(['asking', undefined, ['report.txt']])
    expect(lists).toEqual([])
    expect(fs.readFileSync(report, 'utf8')).toBe('pc version')

    q.answer(b.id, 'replace')
    const end = await settled(q, b.id)

    // The file is replaced, and nothing else is sent.
    expect(end.status).toBe('done')
    expect(end.policy).toBe('replace')
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([2, 2, 0, 0])
    expect(end.failedNames).toEqual([])
    expect(end.error).toBeUndefined()
    expect(end.doneBytes).toBe(end.plannedBytes)
    expect(lists.map((l) => l.lines)).toEqual([['report.txt']])
    expect(fs.readFileSync(report, 'utf8')).toBe('the vault version, longer')
    expect(fs.readFileSync(path.join(out, 'ok.txt'), 'utf8')).toBe('fine')
    expect(notified.map((x) => x.status)).toEqual(['asking', 'failed', 'asking', 'done'])
  }, 60000)

  it('retry keeps the names keepBoth chose, so no third copy appears', async () => {
    const dir = path.join(tmp, 'pc65')
    const a = put(path.join(dir, 'a.txt'), 'my a, longer')
    const b = put(path.join(dir, 'b.txt'), 'my b, longer')
    await fx.inVault('up65/a.txt', 'old a')
    await fx.inVault('up65/b.txt', 'old b')
    const { q } = newQueue('q65')
    q.start()
    const [batch] = q.enqueueUpload([a, b], 'up65')
    expect((await settled(q, batch.id)).conflicts).toEqual(['a.txt', 'b.txt'])
    // b.txt can not be read while it is sent: only a.txt arrives beside the old one.
    const unlock = await lockFile(b)
    let failed: TransferBatch
    try {
      q.answer(batch.id, 'keepBoth')
      failed = await settled(q, batch.id)
    } finally {
      await unlock()
    }
    expect([failed.status, failed.doneFiles, failed.failedNames]).toEqual(['failed', 1, ['b.txt']])
    const names = { 'a.txt': 'a (2).txt', 'b.txt': 'b (2).txt' }
    expect(failed.keepBothNames).toEqual(names)

    q.retry(batch.id)
    const end = await settled(q, batch.id)

    expect([end.status, end.policy, end.doneFiles, end.failed]).toEqual(['done', 'keepBoth', 2, 0])
    expect(end.keepBothNames).toEqual(names)
    expect(await vaultEntries('up65')).toEqual(['a (2).txt', 'a.txt', 'b (2).txt', 'b.txt'])
    expect(await vaultText('up65/b (2).txt')).toBe('my b, longer')
    expect(await vaultText('up65/b.txt')).toBe('old b')
  }, 60000)

  it('retry keeps a skip answer: nothing is asked again and the skipped file stays skipped, counted once', async () => {
    const dir = path.join(tmp, 'pc70')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    await fx.inVault('up70/doc.txt', 'old text')
    const { q, notified } = newQueue('q70')
    q.start()
    const [b] = q.enqueueUpload([doc, fresh], 'up70')
    expect((await settled(q, b.id)).conflicts).toEqual(['doc.txt'])
    // fresh.txt can not be read while it is sent: the batch fails.
    const unlock = await lockFile(fresh)
    let failed: TransferBatch
    try {
      q.answer(b.id, 'skip')
      failed = await settled(q, b.id)
    } finally {
      await unlock()
    }
    expect([failed.status, failed.skipped, failed.failedNames]).toEqual(['failed', 1, ['fresh.txt']])

    q.retry(b.id)
    const end = await settled(q, b.id)

    expect([end.status, end.policy]).toEqual(['done', 'skip'])
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([2, 1, 1, 0])
    expect(notified.map((x) => x.status)).toEqual(['asking', 'failed', 'done'])
    expect(await vaultText('up70/doc.txt')).toBe('old text')
    expect(await vaultText('up70/fresh.txt')).toBe('fresh')
  }, 60000)

  it('retry starts from clean failure numbers', async () => {
    await fx.inVault('dl53/docs/a.txt', 'alpha')
    await fx.inVault('dl53/ok.txt', 'fine')
    const out = path.join(tmp, 'pc53-out')
    // A file holds the name of the folder the download needs.
    put(path.join(out, 'docs'), 'a file, not a folder')
    const { q } = newQueue('q53')
    q.start()
    const [b] = q.enqueueDownload(
      [
        { path: 'dl53/docs', isDir: true },
        { path: 'dl53/ok.txt', isDir: false }
      ],
      out
    )
    const failed = await settled(q, b.id)
    expect([failed.status, failed.failed, failed.failedNames]).toEqual(['failed', 1, ['docs/a.txt']])
    expect(failed.error).toBeTruthy()
    expect(failed.finishedAt).toBeGreaterThan(0)
    // Before it is tried again the folder is there, with another a.txt in it: the second run asks about that.
    fs.rmSync(path.join(out, 'docs'))
    put(path.join(out, 'docs', 'a.txt'), 'my own a, longer')
    const seen: [string, number, string[], string | undefined, number | undefined][] = []
    q.on('update', (s: TransferState) => {
      const x = s.batches.find((y) => y.id === b.id)!
      seen.push([x.status, x.failed, [...x.failedNames], x.error, x.finishedAt])
    })

    q.retry(b.id)
    const asked = await settled(q, b.id)

    expect(asked.status).toBe('asking')
    expect(asked.conflicts).toEqual(['docs/a.txt'])
    expect(new Set(seen.map((x) => x[0]))).toEqual(new Set(['waiting', 'scanning', 'asking']))
    for (const [, n, names, error, finishedAt] of seen) expect([n, names, error, finishedAt]).toEqual([0, [], undefined, undefined])
  }, 60000)

  it('moveToFront changes which waiting batch runs next, and the order survives a restart', async () => {
    const dir = path.join(tmp, 'pc54')
    const files = ['one', 'two', 'three'].map((n) => put(path.join(dir, `${n}.txt`), n))
    // Not started: the batches wait.
    const first = newQueue('q54')
    const [one, two, three] = files.map((f) => first.q.enqueueUpload([f], 'up54')[0])

    first.q.moveToFront(three.id)

    expect(first.q.state.batches.map((b) => b.id)).toEqual([three.id, one.id, two.id])
    // A new queue on the same state file = the app started again.
    const second = newQueue('q54')
    second.q.start()
    await settled(second.q, two.id)
    await until(() => second.notified.length === 3, 'all three batches to end')
    expect(second.notified.map((b) => [b.id, b.status])).toEqual([
      [three.id, 'done'],
      [one.id, 'done'],
      [two.id, 'done']
    ])
  }, 60000)

  it('clearFinished takes the finished batches off the list, in the state file too', async () => {
    const statePath = path.join(tmp, 'q55.json')
    const statuses: TransferBatch['status'][] = ['done', 'waiting', 'failed', 'asking', 'cancelled']
    const state: TransferState = {
      batches: statuses.map((s) => savedBatch(`b-${s}`, s)),
      paused: false,
      blocked: {},
      limits: {}
    }
    fs.writeFileSync(statePath, JSON.stringify(state))
    const { q } = newQueue('q55')

    q.clearFinished()

    expect(q.state.batches.map((b) => b.id)).toEqual(['b-waiting', 'b-asking'])
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8')) as TransferState
    expect(saved.batches.map((b) => b.id)).toEqual(['b-waiting', 'b-asking'])
  })

  it('pause stops both lanes and puts the running batch back to waiting; resume continues to completion', async () => {
    const big = put(path.join(tmp, 'pc56', 'big.bin'), Buffer.alloc(3_000_000, 5))
    await fx.inVault('dl56/large.bin', Buffer.alloc(3_000_000, 6))
    const out = path.join(tmp, 'pc56-out')
    const { rc, jobs } = jobRecordingRc()
    const { q, notified } = newQueue('q56', { rc: () => rc })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [up] = q.enqueueUpload([big], 'up56')
    const [down] = q.enqueueDownload([{ path: 'dl56/large.bin', isDir: false }], out)
    await Promise.all([up, down].map((b) => waitFor(q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)))

    q.pause()

    await Promise.all([up, down].map((b) => waitFor(q, b.id, (x) => x.status === 'waiting')))
    expect(jobs).toHaveLength(2)
    for (const jobid of jobs) expect((await fx.daemon.rc<{ finished: boolean }>('job/status', { jobid })).finished).toBe(true)
    // Nothing starts while the queue is paused.
    await new Promise((r) => setTimeout(r, 500))
    expect(q.state.batches.map((b) => b.status)).toEqual(['waiting', 'waiting'])
    expect(jobs).toHaveLength(2)
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q56.json'), 'utf8')) as TransferState
    expect(saved.paused).toBe(true)
    expect(saved.batches.map((b) => b.status)).toEqual(['waiting', 'waiting'])
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })

    q.resume()

    const [upEnd, downEnd] = await Promise.all([settled(q, up.id), settled(q, down.id)])
    expect([upEnd.status, upEnd.doneFiles, upEnd.failed]).toEqual(['done', 1, 0])
    expect([downEnd.status, downEnd.doneFiles, downEnd.failed]).toEqual(['done', 1, 0])
    expect(q.state.paused).toBe(false)
    expect(notified.map((b) => b.status)).toEqual(['done', 'done'])
    expect((await vaultList('up56')).map((e) => [e.Path, e.Size])).toEqual([['big.bin', 3_000_000]])
    expect(fs.statSync(path.join(out, 'large.bin')).size).toBe(3_000_000)
  }, 60000)

  it('a daily upload limit blocks only the upload lane and is tried again after quotaWaitMs; downloads keep going', async () => {
    const WAIT = 3000
    const file = put(path.join(tmp, 'pc57', 'photo.jpg'), 'photo')
    await fx.inVault('dl57/doc.txt', 'doc')
    const out = path.join(tmp, 'pc57-out')
    // The first two upload jobs meet Google's daily limit; after that it has passed.
    const { rc, starts } = failingJobRc((params) => String(params.dstFs).startsWith('gcrypt:'), {
      error: DAILY_LIMIT,
      times: 2
    })
    const { q, notified } = newQueue('q57', { rc: () => rc, quotaWaitMs: WAIT })
    q.start()
    const [up] = q.enqueueUpload([file], 'up57')
    await waitFor(q, up.id, (b) => b.status === 'waiting' && starts.length === 1, 20000)
    const retryAt = q.state.quotaRetryAt!
    expect(q.state.blocked).toEqual({ up: 'waiting-quota' })
    expect(retryAt - starts[0]).toBeGreaterThanOrEqual(WAIT)
    expect(retryAt - starts[0]).toBeLessThan(WAIT + 1000)

    const [down] = q.enqueueDownload([{ path: 'dl57/doc.txt', isDir: false }], out)

    expect((await settled(q, down.id)).status).toBe('done')
    expect(fs.readFileSync(path.join(out, 'doc.txt'), 'utf8')).toBe('doc')
    expect(q.state.batches.find((b) => b.id === up.id)!.status).toBe('waiting')
    expect(q.state.blocked.up).toBe('waiting-quota')
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q57.json'), 'utf8')) as TransferState
    expect([saved.blocked, saved.quotaRetryAt]).toEqual([{ up: 'waiting-quota' }, retryAt])
    // Once the wait is over the batch is tried again on its own; the limit is still there, so the lane waits again.
    await waitFor(q, up.id, (b) => b.status === 'waiting' && starts.length === 2)
    expect(starts[1]).toBeGreaterThanOrEqual(retryAt)
    expect(q.state.blocked).toEqual({ up: 'waiting-quota' })
    const retryAgainAt = q.state.quotaRetryAt!
    expect(retryAgainAt).toBeGreaterThanOrEqual(starts[1] + WAIT)

    // The next wait ends the same way, and by then the limit has passed.
    const end = await settled(q, up.id)

    expect(end.status).toBe('done')
    expect(starts).toHaveLength(3)
    expect(starts[2]).toBeGreaterThanOrEqual(retryAgainAt)
    expect([end.doneFiles, end.failed, end.error]).toEqual([1, 0, undefined])
    expect(q.state.blocked).toEqual({})
    expect(q.state.quotaRetryAt).toBeUndefined()
    expect(await vaultText('up57/photo.jpg')).toBe('photo')
    expect(notified.map((b) => [b.id, b.status])).toEqual([
      [down.id, 'done'],
      [up.id, 'done']
    ])
  }, 60000)

  it('resume lifts the daily-limit wait and tries again at once', async () => {
    const file = put(path.join(tmp, 'pc69', 'photo.jpg'), 'photo')
    const { rc, starts } = failingJobRc((params) => String(params.dstFs).startsWith('gcrypt:'), { error: DAILY_LIMIT })
    const { q } = newQueue('q69', { rc: () => rc, quotaWaitMs: 60 * 60 * 1000 })
    q.start()
    const [up] = q.enqueueUpload([file], 'up69')
    await waitFor(q, up.id, (b) => b.status === 'waiting' && starts.length === 1, 20000)
    expect(q.state.blocked).toEqual({ up: 'waiting-quota' })

    q.resume()

    const end = await settled(q, up.id, 20000)
    expect([end.status, end.doneFiles, end.failed]).toEqual(['done', 1, 0])
    expect(starts).toHaveLength(2)
    expect(q.state.blocked).toEqual({})
    expect(q.state.quotaRetryAt).toBeUndefined()
    expect(await vaultText('up69/photo.jpg')).toBe('photo')
  }, 60000)

  it('an expired Google sign-in blocks both lanes until loginRestored()', async () => {
    const EXPIRED =
      'couldn\'t list directory: couldn\'t fetch token: invalid_grant: maybe token expired? - try refreshing with "rclone config reconnect gdrive:"'
    await fx.inVault('dl58/large.bin', Buffer.alloc(3_000_000, 7))
    const file = put(path.join(tmp, 'pc58', 'photo.jpg'), 'photo')
    const out = path.join(tmp, 'pc58-out')
    // Google refuses the upload's first look at the vault.
    let refused = false
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (!refused && p === 'operations/stat' && params?.remote === 'up58') {
        refused = true
        return Promise.reject(new RcError(EXPIRED, 500, p))
      }
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const { q, notified } = newQueue('q58', { rc: () => rc })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [down] = q.enqueueDownload([{ path: 'dl58/large.bin', isDir: false }], out)
    await waitFor(q, down.id, (b) => b.status === 'running' && b.doneBytes > 0)

    const [up] = q.enqueueUpload([file], 'up58')

    // Both lanes stop: the running download waits again too.
    await waitFor(q, down.id, (b) => b.status === 'waiting', 20000)
    expect(refused).toBe(true)
    expect(q.state.blocked).toEqual({ up: 'needs-login', down: 'needs-login' })
    expect(q.state.batches.find((b) => b.id === up.id)!.status).toBe('waiting')
    await new Promise((r) => setTimeout(r, 500))
    expect(q.state.batches.map((b) => b.status)).toEqual(['waiting', 'waiting'])
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q58.json'), 'utf8')) as TransferState
    expect(saved.blocked).toEqual({ up: 'needs-login', down: 'needs-login' })
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })

    q.loginRestored()

    const [downEnd, upEnd] = await Promise.all([settled(q, down.id), settled(q, up.id)])
    expect([downEnd.status, downEnd.doneFiles, downEnd.failed]).toEqual(['done', 1, 0])
    expect([upEnd.status, upEnd.doneFiles, upEnd.failed]).toEqual(['done', 1, 0])
    expect(q.state.blocked).toEqual({})
    expect(notified.map((b) => b.status)).toEqual(['done', 'done'])
    expect(fs.statSync(path.join(out, 'large.bin')).size).toBe(3_000_000)
    expect(await vaultText('up58/photo.jpg')).toBe('photo')
  }, 60000)

  it('a full drive fails the batch with a message and does not block the lane', async () => {
    const FULL = "googleapi: Error 403: The user's Drive storage quota has been exceeded., storageQuotaExceeded"
    const dir = path.join(tmp, 'pc59')
    const a = put(path.join(dir, 'a.txt'), 'a')
    const b = put(path.join(dir, 'b.txt'), 'b')
    const c = put(path.join(dir, 'next', 'c.txt'), 'c')
    // The job's own error only says that it failed; what failed is in core/stats' lastError.
    const { rc } = failingJobRc((params) => String(params.dstFs).startsWith('gcrypt:'), {
      error: 'failed to copy 2 files',
      lastError: FULL
    })
    const { q, notified } = newQueue('q59', { rc: () => rc })
    q.start()

    const [full] = q.enqueueUpload([a, b], 'up59')
    const [next] = q.enqueueUpload([c], 'up59')

    const end = await settled(q, full.id)
    expect(end.status).toBe('failed')
    expect(end.error).toBe('Google Drive 저장 공간이 부족합니다.')
    expect([end.plannedFiles, end.doneFiles, end.failed]).toEqual([2, 0, 2])
    expect((await settled(q, next.id)).status).toBe('done')
    expect(q.state.blocked).toEqual({})
    expect(await vaultEntries('up59')).toEqual(['c.txt'])
    expect(notified.map((x) => [x.id, x.status])).toEqual([
      [full.id, 'failed'],
      [next.id, 'done']
    ])
  }, 60000)

  it('a locked local file fails alone and its name is in failedNames; the other files arrive', async () => {
    const folder = path.join(tmp, 'pc60', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const locked = put(path.join(folder, 'locked.txt'), 'held by another program')
    put(path.join(folder, 'sub', 'b.txt'), 'beta')
    const unlock = await lockFile(locked)
    let end: TransferBatch
    try {
      const { q } = newQueue('q60')
      q.start()
      end = await settled(q, q.enqueueUpload([folder], 'up60')[0].id)
    } finally {
      await unlock()
    }

    expect(end.status).toBe('failed')
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([3, 2, 0, 1])
    expect(end.failedNames).toEqual(['docs/locked.txt'])
    expect(await vaultEntries('up60')).toEqual(['docs/', 'docs/a.txt', 'docs/sub/', 'docs/sub/b.txt'])
    expect(await vaultText('up60/docs/sub/b.txt')).toBe('beta')
  }, 60000)

  it('a locked file in the local download folder fails alone and keeps its old content', async () => {
    await fx.inVault('dl61/docs/report.txt', 'the vault version, longer')
    await fx.inVault('dl61/docs/a.txt', 'alpha')
    await fx.inVault('dl61/docs/sub/b.txt', 'beta')
    const out = path.join(tmp, 'pc61-out')
    const report = put(path.join(out, 'docs', 'report.txt'), 'pc version')
    const { q } = newQueue('q61')
    q.start()
    const [b] = q.enqueueDownload([{ path: 'dl61/docs', isDir: true }], out)
    expect((await settled(q, b.id)).conflicts).toEqual(['docs/report.txt'])
    const unlock = await lockFile(report)
    let end: TransferBatch
    try {
      q.answer(b.id, 'replace')
      end = await settled(q, b.id)
    } finally {
      await unlock()
    }

    expect(end.status).toBe('failed')
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([3, 2, 0, 1])
    expect(end.failedNames).toEqual(['docs/report.txt'])
    expect(fs.readFileSync(report, 'utf8')).toBe('pc version')
    expect(tree(out)).toEqual(
      [
        'docs/',
        `docs/a.txt 5 ${createHash('sha1').update('alpha').digest('hex').slice(0, 12)}`,
        `docs/report.txt 10 ${createHash('sha1').update('pc version').digest('hex').slice(0, 12)}`,
        'docs/sub/',
        `docs/sub/b.txt 4 ${createHash('sha1').update('beta').digest('hex').slice(0, 12)}`
      ].sort()
    )
  }, 60000)

  it('a batch whose job can no longer be followed because rclone restarted is run again, not failed', async () => {
    const big = put(path.join(tmp, 'pc62', 'big.bin'), Buffer.alloc(3_000_000, 4))
    const { rc, jobs } = jobRecordingRc()
    const logs: string[] = []
    const { q, notified } = newQueue('q62', { rc: () => rc, log: logInto(logs) })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = q.enqueueUpload([big], 'up62')
    await waitFor(q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)

    // rclone goes away and comes back (as the app restarts it after a crash); its jobs went with it.
    await fx.daemon.restart()

    const end = await settled(q, b.id)
    expect([end.status, end.doneFiles, end.failed, end.error]).toEqual(['done', 1, 0, undefined])
    expect(jobs).toHaveLength(2)
    expect(notified.map((x) => x.status)).toEqual(['done'])
    expect((await vaultList('up62')).map((e) => [e.Path, e.Size])).toEqual([['big.bin', 3_000_000]])
    expect(logs).toEqual(['전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'])
  }, 60000)

  it('a job that does not stop when asked fails its batch, and no second job is started beside it', async () => {
    const file = put(path.join(tmp, 'pc68', 'photo.jpg'), 'photo')
    const { rc, starts, stops } = stuckJobRc((params) => String(params.dstFs).startsWith('gcrypt:'))
    const { q, notified } = newQueue('q68', { rc: () => rc })
    q.start()
    const [b] = q.enqueueUpload([file], 'up68')
    await waitFor(q, b.id, (x) => x.status === 'running' && starts.length === 1)

    q.pause()

    const end = await waitFor(q, b.id, (x) => x.status === 'waiting' || x.status === 'failed', 20000)
    expect(end.status).toBe('failed')
    expect(end.error).toBe('보내던 작업이 멈췄는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.')
    expect([end.doneFiles, end.failed]).toEqual([0, 1])
    expect(stops).toHaveLength(1)
    // [계속] does not start the batch again beside the job that may still be sending.
    q.resume()
    await new Promise((r) => setTimeout(r, 500))
    expect(starts).toHaveLength(1)
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('failed')
    expect(notified.map((x) => x.status)).toEqual(['failed'])
  }, 60000)

  it('after rclone restarts no job/stop is sent for the old job', async () => {
    const big = put(path.join(tmp, 'pc66', 'big.bin'), Buffer.alloc(3_000_000, 3))
    const { rc, stops } = jobRecordingRc()
    const { q } = newQueue('q66', { rc: () => rc })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = q.enqueueUpload([big], 'up66')
    await waitFor(q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)
    const restartedAt = Date.now()

    // The restarted rclone numbers its jobs from 1 again: the old number may name another job there.
    await fx.daemon.restart()

    const end = await settled(q, b.id)
    expect([end.status, end.doneFiles, end.failed]).toEqual(['done', 1, 0])
    expect(stops.filter((s) => s.at >= restartedAt)).toEqual([])
  }, 60000)

  it('a job of the same number on the restarted rclone is neither followed nor stopped', async () => {
    // A freshly started rclone hands out small job numbers, so the batch's job gets one.
    await fx.daemon.restart()
    const big = put(path.join(tmp, 'pc67', 'big.bin'), Buffer.alloc(3_000_000, 8))
    const decoySrc = path.join(tmp, 'pc67-decoy')
    put(path.join(decoySrc, 'decoy.bin'), Buffer.alloc(1_000_000, 9))
    const decoyOut = path.join(tmp, 'pc67-decoy-out')
    const { rc, jobs, stops, hold, release } = jobRecordingRc()
    const { q } = newQueue('q67', { rc: () => rc })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = q.enqueueUpload([big], 'up67')
    await waitFor(q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)
    const [old] = jobs

    // rclone restarts while the queue's calls wait, and on the new rclone another job gets the same number.
    hold()
    await fx.daemon.restart()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    for (;;) {
      const { jobid } = await fx.daemon.rc<{ jobid: number }>('rc/noop', { _async: true })
      if (jobid >= old - 1) break
    }
    const decoy = await fx.daemon.rc<{ jobid: number }>('sync/copy', { srcFs: decoySrc, dstFs: decoyOut, _async: true })
    expect(decoy.jobid).toBe(old)
    release()
    await new Promise((r) => setTimeout(r, 500))
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })

    const end = await settled(q, b.id)
    expect([end.status, end.doneFiles, end.failed, end.error]).toEqual(['done', 1, 0, undefined])
    expect(stops.map((s) => s.jobid)).not.toContain(old)
    // The other job ran to its end undisturbed.
    const status = (): Promise<{ finished: boolean; success: boolean }> => fx.daemon.rc('job/status', { jobid: decoy.jobid })
    let other = await status()
    for (let i = 0; !other.finished && i < 200; i++) {
      await new Promise((r) => setTimeout(r, 100))
      other = await status()
    }
    expect([other.finished, other.success]).toEqual([true, true])
    expect(fs.statSync(path.join(decoyOut, 'decoy.bin')).size).toBe(1_000_000)
    expect((await vaultList('up67')).map((e) => [e.Path, e.Size])).toEqual([['big.bin', 3_000_000]])
  }, 60000)

  it('a batch cut off in its pre-check by an rclone restart runs again by itself, not failed', async () => {
    const folder = path.join(tmp, 'pc74', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    put(path.join(folder, 'sub', 'b.txt'), 'beta')
    // The first listing of the folder meets rclone going away: Windows ends it, and the app starts another one.
    let restarted = false
    const { rc } = flakyRc(async (p, params) => {
      if (restarted || p !== 'operations/list' || params.remote !== 'docs') return false
      restarted = true
      await fx.daemon.restart()
      return true
    })
    // app.log can not be written to (the disk is full): that changes nothing for the batch.
    const logs: string[] = []
    const log = (line: string): void => {
      logInto(logs)(line)
      throw new Error('ENOSPC: no space left on device')
    }
    const { q, notified } = newQueue('q74', { rc: () => rc, log, rcloneWaitMs: 100 })
    q.start()

    const end = await settled(q, q.enqueueUpload([folder], 'up74')[0].id)

    expect(restarted).toBe(true)
    expect([end.status, end.error, end.failed]).toEqual(['done', undefined, 0])
    expect(notified.map((x) => x.status)).toEqual(['done'])
    expect(logs).toEqual(['전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'])
    expect(await vaultEntries('up74')).toEqual(['docs/', 'docs/a.txt', 'docs/sub/', 'docs/sub/b.txt'])
  }, 60000)

  it('while rclone does not answer, the run waits and nothing else starts in its lane; once another rclone answers, the batch runs again', async () => {
    const folder = path.join(tmp, 'pc75', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const next = put(path.join(tmp, 'pc75', 'next.txt'), 'next')
    const { pid } = await fx.daemon.rc<{ pid: number }>('core/pid')
    // rclone goes away at the first listing, and for now nothing answers.
    const { calls, state, logs, q, wentAway } = startedSlowly('q75', { rcloneWaitMs: 100 })
    const [first] = q.enqueueUpload([folder], 'up75')
    const [second] = q.enqueueUpload([next], 'up75')
    await until(() => wentAway() >= 0, 'rclone to go away')

    await sleep(600)

    // The run has not ended: its batch shows what it showed, its lane starts nothing else, and only rclone is asked for.
    expect(q.state.batches.map((b) => [b.id, b.status])).toEqual([
      [first.id, 'scanning'],
      [second.id, 'waiting']
    ])
    const asked = calls.slice(wentAway())
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked.filter((c) => !IDENTITY_CALLS.includes(c))).toEqual([])

    // Another rclone answers.
    state.pid = pid + 4
    state.down = false

    const statuses = [(await settled(q, first.id)).status, (await settled(q, second.id)).status]
    expect(statuses).toEqual(['done', 'done'])
    expect(logs).toHaveLength(1)
    expect(await vaultEntries('up75')).toEqual(['docs/', 'docs/a.txt', 'next.txt'])
  }, 60000)

  it('P2 S2: while the run waits for rclone the row says it prepares, whatever step the error came in', async () => {
    const folder = path.join(tmp, 'pc-s2', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const { state, q, wentAway } = startedSlowly('q-s2', { rcloneWaitMs: 100 })
    const [b] = q.enqueueUpload([folder], 'up-s2')
    await until(() => wentAway() >= 0, 'rclone to go away')
    await sleep(600)
    const waiting = q.state.batches.find((x) => x.id === b.id)!
    expect(waiting.stage?.kind).toBe('prepare')
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('scanning')
    state.down = false
    await settled(q, b.id)
    expect(q.state.batches.find((x) => x.id === b.id)!.stage).toBeUndefined()
  }, 60000)

  it('when the same rclone answers again, the batch fails with its error as before', async () => {
    const folder = path.join(tmp, 'pc76', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // From the first listing on rclone does not answer for a while.
    const { state, logs, q, notified, wentAway } = startedSlowly('q76', { rcloneWaitMs: 100 })
    const [b] = q.enqueueUpload([folder], 'up76')
    await until(() => wentAway() >= 0, 'rclone to go away')
    await sleep(600)
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('scanning')

    // The same rclone answers again: it did not go away, so the error is the batch's own.
    state.down = false

    const end = await settled(q, b.id)
    expect([end.status, end.error]).toEqual(['failed', 'connect ECONNREFUSED 127.0.0.1:9'])
    expect(notified.map((x) => x.status)).toEqual(['failed'])
    expect(logs).toEqual([])
  }, 60000)

  it('a batch cut off three times in a row by rclone restarts fails the third time, and [다시 시작] starts the count again', async () => {
    const folder = path.join(tmp, 'pc77', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // While `restarts` lasts, each listing of the folder fails because rclone restarts: another process answers after it.
    let restarts = 3
    const { rc, state } = flakyRc((p, params) => {
      if (!restarts || p !== 'operations/list' || params.remote !== 'docs') return false
      restarts--
      state.pid! += 1
      return true
    })
    state.pid = (await fx.daemon.rc<{ pid: number }>('core/pid')).pid
    const logs: string[] = []
    const { q, notified } = newQueue('q77', { rc: () => rc, log: logInto(logs), rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up77')

    const end = await settled(q, b.id)

    expect([end.status, end.error]).toEqual(['failed', 'rclone 이 거듭 다시 시작되어 멈췄습니다.'])
    expect(restarts).toBe(0)
    expect(notified.map((x) => x.status)).toEqual(['failed'])
    expect(logs).toEqual([
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)',
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (2번째)'
    ])

    // [다시 시작]: the count starts again, so one more restart only sends the batch round once more.
    restarts = 1
    q.retry(b.id)

    expect((await settled(q, b.id)).status).toBe('done')
    expect(logs.slice(2)).toEqual(['전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'])
    expect(await vaultEntries('up77')).toEqual(['docs/', 'docs/a.txt'])
  }, 60000)

  it('stop() during the wait for rclone returns at once and leaves the batch as it was', async () => {
    const folder = path.join(tmp, 'pc78', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone goes away at the first listing and does not come back. It is asked for every 2 seconds, as in the app:
    // longer than stop() may take.
    const { calls, logs, q, notified, wentAway } = startedSlowly('q78')
    const [b] = q.enqueueUpload([folder], 'up78')
    await until(
      () => wentAway() >= 0 && calls.slice(wentAway()).filter((c) => c === 'job/list').length > 2,
      'rclone to be asked for three times'
    )

    const stopped = await Promise.race([q.stop().then(() => 'stopped'), sleep(1000).then(() => 'still waiting')])

    expect(stopped).toBe('stopped')
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q78.json'), 'utf8')) as TransferState
    expect(saved.batches.map((x) => [x.id, x.status])).toEqual([[b.id, 'scanning']])
    expect(q.state.batches.map((x) => x.status)).toEqual(['scanning'])
    expect(notified).toEqual([])
    expect(logs).toEqual([])
  }, 60000)

  it('restarts are counted only in a row: a run that ends otherwise in between starts the count again', async () => {
    const folder = path.join(tmp, 'pc79', 'docs')
    put(path.join(folder, 'same.txt'), 'pc version')
    put(path.join(folder, 'new.txt'), 'new')
    await fx.inVault('up79/docs/same.txt', 'vault version!')
    // rclone restarts during the 1st, 3rd and 4th listing of the folder on the PC; the 2nd run asks about the conflict.
    let listings = 0
    const { rc, state } = flakyRc((p, params) => {
      if (p !== 'operations/list' || params.remote !== 'docs' || String(params.fs).startsWith('gcrypt')) return false
      if (![1, 3, 4].includes(++listings)) return false
      state.pid! += 1
      return true
    })
    state.pid = (await fx.daemon.rc<{ pid: number }>('core/pid')).pid
    const logs: string[] = []
    const { q } = newQueue('q79', { rc: () => rc, log: logInto(logs), rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up79')
    expect((await settled(q, b.id)).status).toBe('asking')

    q.answer(b.id, 'skip')

    const end = await settled(q, b.id)
    expect([end.status, end.error, listings]).toEqual(['done', undefined, 5])
    expect(logs).toEqual([
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)',
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)',
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (2번째)'
    ])
  }, 60000)

  it('a pause or cancel while the run waits for rclone takes effect once rclone answers', async () => {
    const folder = path.join(tmp, 'pc80', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone does not answer for a while from the first listing on.
    const { calls, state, q, notified, wentAway } = startedSlowly('q80', { rcloneWaitMs: 100 })
    const [b] = q.enqueueUpload([folder], 'up80')
    await until(() => wentAway() >= 0, 'rclone to go away')

    q.pause()
    q.cancel(b.id)
    await sleep(600)

    // The run still waits, asking at its pace, and its batch shows what it showed.
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('scanning')
    const asked = calls.slice(wentAway())
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked.length).toBeLessThanOrEqual(10)
    expect(notified).toEqual([])

    state.down = false

    expect((await settled(q, b.id)).status).toBe('cancelled')
    expect(notified.map((x) => x.status)).toEqual(['cancelled'])
  }, 60000)

  it('cancel during the start wait ends the batch within 300 ms even while rclone is slow to say who it is', async () => {
    const folder = path.join(tmp, 'pcA82', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const { rc, slowCalls } = slowIdentityRc(1000)
    const { q, notified } = newQueue('qA82', { rc: () => rc })
    q.start()
    const [b] = q.enqueueUpload([folder], 'upA82')
    await until(() => slowCalls() > 0, 'rclone to be asked who it is')

    const cancelledAt = Date.now()
    q.cancel(b.id)
    const end = await settled(q, b.id)

    expect(end.status).toBe('cancelled')
    expect(Date.now() - cancelledAt).toBeLessThan(300)
    expect(notified.map((x) => x.status)).toEqual(['cancelled'])
  }, 60000)

  it('stop() during the start wait returns at once and leaves the batch as it was', async () => {
    const folder = path.join(tmp, 'pcA83', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const { rc, slowCalls } = slowIdentityRc(1500)
    const { q, notified } = newQueue('qA83', { rc: () => rc })
    q.start()
    const [b] = q.enqueueUpload([folder], 'upA83')
    await until(() => slowCalls() > 0, 'rclone to be asked who it is')

    const stoppedAt = Date.now()
    await q.stop()

    expect(Date.now() - stoppedAt).toBeLessThan(300)
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'qA83.json'), 'utf8')) as TransferState
    expect(saved.batches.map((x) => [x.id, x.status])).toEqual([[b.id, 'scanning']])
    expect(q.state.batches.map((x) => x.status)).toEqual(['scanning'])
    expect(notified).toEqual([])
  }, 60000)

  it('a lane block (login) during the start wait sends the batch back to waiting', async () => {
    const EXPIRED =
      'token expired: invalid_grant: maybe token expired? - try refreshing with "rclone config reconnect gdrive:"'
    await fx.inVault('dlA84/aA84.txt', 'download body')
    const folder = path.join(tmp, 'pcA84', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    const out = path.join(tmp, 'pcA84-out')
    // The upload's first question about rclone takes long; the download's look at the vault meets the expired sign-in.
    const slow = slowIdentityRc(4000, 1)
    let refused = false
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (!refused && p === 'operations/stat' && params?.remote === 'aA84.txt') {
        refused = true
        return Promise.reject(new RcError(EXPIRED, 500, p))
      }
      return slow.rc(p, params)
    }) as RcCaller
    const { q } = newQueue('qA84', { rc: () => rc })
    q.start()
    const [up] = q.enqueueUpload([folder], 'upA84')
    await until(() => slow.slowCalls() > 0, 'rclone to be asked who it is')

    const [down] = q.enqueueDownload([{ path: 'dlA84/aA84.txt', isDir: false }], out)
    await until(() => q.state.blocked.up === 'needs-login', 'the lanes to be blocked')

    const blockedAt = Date.now()
    await waitFor(q, up.id, (b) => b.status === 'waiting', 3000)
    expect(Date.now() - blockedAt).toBeLessThan(300)

    q.loginRestored()

    expect([(await settled(q, up.id)).status, (await settled(q, down.id)).status]).toEqual(['done', 'done'])
    expect(await vaultEntries('upA84')).toEqual(['docs/', 'docs/a.txt'])
  }, 60000)

  it('rclone restarting during the content check runs the batch again', async () => {
    const folder = path.join(tmp, 'pcA85', 'docs')
    put(path.join(folder, 'same.txt'), 'same content', OLD)
    put(path.join(folder, 'new.txt'), 'new')
    await fx.inVault('upA85/docs/same.txt', 'same content', FIXED)
    // rclone restarts during the first status read of the content check: the job's number now belongs to another
    // process, and from then on the identity is the other process's.
    let restarted = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      const r = await fx.daemon.rc<Record<string, unknown>>(p, params)
      if (p === 'job/status' && !restarted) {
        restarted = true
        return { ...r, executeId: 'another' }
      }
      if (p === 'job/list' && restarted) return { ...r, executeId: 'after-restart' }
      return r
    }) as RcCaller
    const logs: string[] = []
    const check = cryptcheckChecker(rc, path.join(tmp, 'qA85-tmp'), { pollMs: 50 })
    const { q, notified } = newQueue('qA85', { rc: () => rc, check, log: logInto(logs), rcloneWaitMs: 100 })
    q.start()

    const end = await settled(q, q.enqueueUpload([folder], 'upA85')[0].id)

    expect(restarted).toBe(true)
    expect([end.status, end.error, end.failed]).toEqual(['done', undefined, 0])
    expect(notified.map((x) => x.status)).toEqual(['done'])
    expect(logs).toEqual(['전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'])
    expect(await vaultEntries('upA85')).toEqual(['docs/', 'docs/new.txt', 'docs/same.txt'])
  }, 60000)

  it('a batch failed by an exception of its run counts rclone restarts from 1 again after [다시 시작]', async () => {
    const folder = path.join(tmp, 'pc81', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone restarts during the first two listings of the folder: one before the failure, one after [다시 시작].
    let restarts = 2
    let breakNextRun = false
    const { rc, state } = flakyRc((p, params) => {
      if (!restarts || p !== 'operations/list' || params.remote !== 'docs') return false
      restarts--
      state.pid! += 1
      breakNextRun = restarts === 1
      return true
    })
    state.pid = (await fx.daemon.rc<{ pid: number }>('core/pid')).pid
    const logs: string[] = []
    const { q, notified } = newQueue('q81', { rc: () => rc, log: logInto(logs), rcloneWaitMs: 100 })
    // The first save of the run after the first restart reaches a listener that throws, as webContents.send does once
    // the window is gone: that run fails by the exception. That save is the first to show the batch checking again
    // after it went back to waiting.
    let requeued = false
    q.on('update', (s: TransferState) => {
      const status = s.batches[0]?.status
      if (breakNextRun && status === 'waiting') requeued = true
      if (!requeued || status !== 'scanning') return
      breakNextRun = requeued = false
      throw new Error('window is gone')
    })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up81')

    const failed = await settled(q, b.id)
    expect([failed.status, failed.error]).toEqual(['failed', 'window is gone'])
    expect(logs).toEqual(['전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'])

    q.retry(b.id)

    expect((await settled(q, b.id)).status).toBe('done')
    expect(logs).toEqual([
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)',
      '전송 묶음: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'
    ])
    expect(restarts).toBe(0)
    expect(notified.map((x) => x.status)).toEqual(['failed', 'done'])
  }, 60000)

  it('a run that starts while rclone does not answer waits for it before its pre-check, and sends nothing until then', async () => {
    const folder = path.join(tmp, 'pc82', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone does not answer when the batch arrives.
    const { rc, calls, state } = flakyRc(() => false)
    state.down = true
    const logs: string[] = []
    const { q } = newQueue('q82', { rc: () => rc, log: logInto(logs), rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up82')

    await sleep(600)

    // The run waits for its rclone: its batch shows it is being checked, and nothing but the identity has been asked.
    expect(q.state.batches.map((x) => [x.id, x.status])).toEqual([[b.id, 'scanning']])
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(calls.filter((c) => !IDENTITY_CALLS.includes(c))).toEqual([])

    state.down = false

    const end = await settled(q, b.id)
    expect([end.status, end.doneFiles, end.error]).toEqual(['done', 1, undefined])
    // A wait before anything started is no run cut off by rclone.
    expect(logs).toEqual([])
    expect(await vaultEntries('up82')).toEqual(['docs/', 'docs/a.txt'])
  }, 60000)

  it("a job whose stop is never confirmed fails its batch even when the run's first core/pid was refused", async () => {
    const file = put(path.join(tmp, 'pc83', 'photo.jpg'), 'photo')
    const stuck = stuckJobRc((params) => String(params.dstFs).startsWith('gcrypt:'))
    // rclone does not answer the run's first question for its identity (job/list); from then on the same rclone answers.
    let refusedPid = false
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'job/list' && !refusedPid) {
        refusedPid = true
        return Promise.reject(refused())
      }
      return stuck.rc(p, params)
    }) as RcCaller
    const { q, notified } = newQueue('q83', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([file], 'up83')
    await waitFor(q, b.id, (x) => x.status === 'running' && stuck.starts.length === 1)

    q.pause()

    const end = await waitFor(q, b.id, (x) => x.status === 'waiting' || x.status === 'failed', 20000)
    expect(refusedPid).toBe(true)
    expect(end.status).toBe('failed')
    expect(end.error).toBe('보내던 작업이 멈췄는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.')
    // [계속] does not start the batch again beside the job that may still be sending.
    q.resume()
    await sleep(500)
    expect(stuck.starts).toHaveLength(1)
    expect(notified.map((x) => x.status)).toEqual(['failed'])
  }, 60000)

  it('[취소] while a run waits for rclone at its start cancels the batch at once', async () => {
    const folder = path.join(tmp, 'pc84', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone does not answer when the batch arrives, and does not come back.
    const { rc, calls, state } = flakyRc(() => false)
    state.down = true
    const { q, notified } = newQueue('q84', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up84')
    await until(() => calls.length >= 2, 'the run to ask for rclone')

    q.cancel(b.id)

    // Nothing has been sent: no answer from rclone is needed.
    const end = await settled(q, b.id, 2000)
    expect(end.status).toBe('cancelled')
    expect(state.down).toBe(true)
    expect(calls.filter((c) => c.startsWith('operations/'))).toEqual([])
    expect(notified.map((x) => x.status)).toEqual(['cancelled'])
  }, 60000)

  it('[일시정지] while a run waits for rclone at its start puts the batch back to waiting at once; after [계속] it is sent', async () => {
    const folder = path.join(tmp, 'pc85', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone does not answer when the batch arrives.
    const { rc, calls, state } = flakyRc(() => false)
    state.down = true
    const { q } = newQueue('q85', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up85')
    await until(() => calls.length >= 2, 'the run to ask for rclone')

    q.pause()

    await waitFor(q, b.id, (x) => x.status === 'waiting', 2000)
    expect(calls.filter((c) => !IDENTITY_CALLS.includes(c))).toEqual([])

    // rclone answers again, and [계속].
    state.down = false
    q.resume()

    const end = await settled(q, b.id)
    expect([end.status, end.doneFiles]).toEqual(['done', 1])
    expect(await vaultEntries('up85')).toEqual(['docs/', 'docs/a.txt'])
  }, 60000)

  it('a run that has to end by the time rclone answers its first question starts no pre-check', async () => {
    const folder = path.join(tmp, 'pc86', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // The run's first identity question (job/list) is answered only once the test lets it.
    let answer!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    let asked = false
    const { rc, calls } = flakyRc(async (p) => {
      if (p === 'job/list' && !asked) {
        asked = true
        await answered
      }
      return false
    })
    const { q } = newQueue('q86', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up86')
    await until(() => asked, 'the run to ask for rclone')

    q.pause()
    answer()

    await waitFor(q, b.id, (x) => x.status === 'waiting', 2000)
    expect(calls.filter((c) => !IDENTITY_CALLS.includes(c))).toEqual([])
    q.resume()
    expect((await settled(q, b.id)).status).toBe('done')
  }, 60000)

  it('while a run waits for rclone after its error, its batch shows no speed, time left or files being sent', async () => {
    const big = put(path.join(tmp, 'pc87', 'big.bin'), Buffer.alloc(3_000_000, 9))
    const { rc, calls, state } = flakyRc(() => false)
    const { q } = newQueue('q87', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = q.enqueueUpload([big], 'up87')
    await waitFor(q, b.id, (x) => x.status === 'running' && x.speed > 0 && (x.current?.length ?? 0) > 0)

    // rclone stops answering while the file is on its way: the run ends with the error and waits for rclone.
    state.down = true

    const waiting = await waitFor(q, b.id, (x) => x.speed === 0 && x.current === undefined, 20000)
    expect([waiting.status, waiting.speed, waiting.eta, waiting.current, waiting.currentMore]).toEqual([
      'running',
      0,
      null,
      undefined,
      undefined
    ])
    const from = calls.length
    await sleep(300)
    expect(calls.slice(from).filter((c) => !IDENTITY_CALLS.includes(c))).toEqual([])

    // The same rclone answers again: the error stands.
    state.down = false
    expect((await settled(q, b.id)).status).toBe('failed')
  }, 60000)

  it('[취소] during the wait for rclone after a run\'s error stands when the app quits before rclone answers', async () => {
    const folder = path.join(tmp, 'pc88', 'docs')
    put(path.join(folder, 'a.txt'), 'alpha')
    // rclone goes away at the first listing and does not come back.
    let wentAway = false
    const { rc, state } = flakyRc((p) => {
      if (wentAway || p !== 'operations/list') return false
      wentAway = true
      state.down = true
      return true
    })
    const { q, notified } = newQueue('q88', { rc: () => rc, rcloneWaitMs: 100 })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up88')
    await until(() => wentAway, 'rclone to go away')
    await sleep(300)
    q.cancel(b.id)
    await sleep(300)
    expect(q.state.batches.find((x) => x.id === b.id)!.status).toBe('scanning')

    await q.stop()

    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q88.json'), 'utf8')) as TransferState
    expect(saved.batches.map((x) => [x.id, x.status])).toEqual([[b.id, 'cancelled']])
    expect(notified.map((x) => x.status)).toEqual(['cancelled'])
    // The next start keeps it.
    const again = newQueue('q88')
    again.q.start()
    expect(again.q.state.batches.map((x) => x.status)).toEqual(['cancelled'])
  }, 60000)

  it('stop() during a content check returns only once the check has stopped its cryptcheck job', async () => {
    // Four 16 MiB files that the vault holds with the same content at another date: compared one at a time.
    const folder = path.join(tmp, 'pc89', 'videos')
    for (let i = 1; i <= 4; i++) {
      const file = put(path.join(folder, `clip${i}.bin`), Buffer.alloc(16 * MiB, i), FIXED)
      await fx.toVault(file, `up89/videos/clip${i}.bin`)
      fs.utimesSync(file, OLD, OLD)
    }
    const commandJobs: number[] = []
    const stops: number[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'job/stop') stops.push(params!.jobid as number)
      const r = await fx.daemon.rc(p, params)
      if (p === 'core/command') commandJobs.push((r as { jobid: number }).jobid)
      return r
    }) as RcCaller
    const { q } = newQueue('q89', { rc: () => rc, check: cryptcheckChecker(rc, path.join(tmp, 'q89-tmp'), { pollMs: 20 }) })
    q.start()
    const [b] = q.enqueueUpload([folder], 'up89')
    await waitFor(q, b.id, (x) => x.status === 'scanning' && (x.checking?.done ?? 0) >= 1)

    await q.stop()

    // The cryptcheck is rclone's child, and the app stops rclone right after stop(): that would not end it.
    expect(stops).toEqual([commandJobs[0]])
    expect((await fx.daemon.rc<{ finished: boolean }>('job/status', { jobid: commandJobs[0] })).finished).toBe(true)
  }, 60000)

  it('setLimits applies the rate to rclone and keeps it in the state', async () => {
    const { q } = newQueue('q63')
    const statePath = path.join(tmp, 'q63.json')

    await q.setLimits({ uploadMBps: 3, downloadMBps: 7 })

    const set = await fx.daemon.rc<{ bytesPerSecondTx: number; bytesPerSecondRx: number }>('core/bwlimit')
    expect([set.bytesPerSecondTx, set.bytesPerSecondRx]).toEqual([3 * 1024 * 1024, 7 * 1024 * 1024])
    expect(q.state.limits).toEqual({ uploadMBps: 3, downloadMBps: 7 })
    expect((JSON.parse(fs.readFileSync(statePath, 'utf8')) as TransferState).limits).toEqual({ uploadMBps: 3, downloadMBps: 7 })

    // A value that limits nothing is no limit, and is not kept as one.
    await q.setLimits({ uploadMBps: 0, downloadMBps: Number.NaN })

    const off = await fx.daemon.rc<{ bytesPerSecondTx: number; bytesPerSecondRx: number }>('core/bwlimit')
    expect(off.bytesPerSecondTx).toBeLessThan(0)
    expect(off.bytesPerSecondRx).toBeLessThan(0)
    expect(q.state.limits).toEqual({})
    expect((JSON.parse(fs.readFileSync(statePath, 'utf8')) as TransferState).limits).toEqual({})
  })

  it('setLimits keeps the numbers while the limit is off and applies them again when on', async () => {
    const { q } = newQueue('q63b')
    const rate = async () => {
      const r = await fx.daemon.rc<{ bytesPerSecondTx: number; bytesPerSecondRx: number }>('core/bwlimit')
      return [r.bytesPerSecondTx, r.bytesPerSecondRx]
    }

    await q.setLimits({ uploadMBps: 5, on: false })
    expect((await rate()).every((v) => v < 0)).toBe(true)
    expect(q.state.limits).toEqual({ uploadMBps: 5 })
    expect(q.state.limitsOn).toBe(false)

    await q.setLimits({ on: true })
    const [tx, rx] = await rate()
    expect(tx).toBe(5 * 1024 * 1024)
    expect(rx).toBeLessThan(0)
    expect(q.state.limitsOn).toBe(true)
  })

  it('setLimits: null clears that direction, the other keeps its number, and { on } alone keeps both', async () => {
    const { q } = newQueue('q63d')

    await q.setLimits({ uploadMBps: 3, downloadMBps: 4 })
    expect(q.state.limits).toEqual({ uploadMBps: 3, downloadMBps: 4 })

    await q.setLimits({ uploadMBps: null, downloadMBps: 4 })
    expect(q.state.limits).toEqual({ downloadMBps: 4 })

    await q.setLimits({ uploadMBps: 3, downloadMBps: 4 })
    await q.setLimits({ on: false })
    expect(q.state.limits).toEqual({ uploadMBps: 3, downloadMBps: 4 })
    expect(q.state.limitsOn).toBe(false)
  })

  it('a state without limitsOn counts as on', async () => {
    const { q } = newQueue('q63c')
    await q.setLimits({ uploadMBps: 2 })
    expect(q.state.limitsOn).toBeUndefined()
    expect(effectiveLimits(q.state)).toEqual({ uploadMBps: 2 })
    expect(effectiveLimits({ ...q.state, limitsOn: false })).toEqual({})
  })

  it('a batch still tells the user it ended when saving its final state fails', async () => {
    const dir = path.join(tmp, 'pc64')
    const one = put(path.join(dir, 'one.txt'), 'one')
    const two = put(path.join(dir, 'two.txt'), 'two')
    const { q, notified } = newQueue('q64')
    const [first] = q.enqueueUpload([one], 'up64')
    const [second] = q.enqueueUpload([two], 'up64')
    const blocker = path.join(tmp, 'q64.json.tmp')
    q.on('update', (s: TransferState) => {
      const [a, b] = s.batches
      // The first batch's final state reaches a listener that throws, as webContents.send does once the window is gone.
      if (a.status === 'done' && b.status === 'waiting') throw new Error('window is gone')
      // From the moment the second batch sends, every save fails (a folder sits where the temporary copy goes).
      if (b.status === 'running' && !fs.existsSync(blocker)) fs.mkdirSync(blocker)
    })
    try {
      q.start()

      await until(() => notified.length === 2, 'both batches to tell they ended', 15000)
      await new Promise((r) => setTimeout(r, 300))

      expect(notified.map((b) => [b.id, b.status])).toEqual([
        [first.id, 'done'],
        [second.id, 'done']
      ])
      expect(fs.existsSync(blocker)).toBe(true)
    } finally {
      fs.rmSync(blocker, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
    expect(await vaultEntries('up64')).toEqual(['one.txt', 'two.txt'])
  }, 60000)

  it('a start() whose save fails still starts the lanes: a batch waiting afterwards is completed', async () => {
    const file = put(path.join(tmp, 'pc71', 'a.txt'), 'alpha')
    const { q } = newQueue('q71')
    // The one save in start() fails: a folder sits where the temporary copy goes (as when antivirus or the
    // indexer holds the file). The next save works again.
    const blocker = path.join(tmp, 'q71.json.tmp')
    fs.mkdirSync(blocker)
    try {
      expect(() => q.start()).not.toThrow()
    } finally {
      fs.rmdirSync(blocker)
    }

    const end = await settled(q, q.enqueueUpload([file], 'up71')[0].id, 20000)

    expect(end.status).toBe('done')
    expect(await vaultEntries('up71')).toEqual(['a.txt'])
  }, 60000)

  it('a list file that can not be removed after its copy does not fail a batch that sent everything', async () => {
    const dir = path.join(tmp, 'pc72')
    const files = [put(path.join(dir, 'a.txt'), 'alpha'), put(path.join(dir, 'b.txt'), 'beta')]
    // Once rclone has read the list, another program (antivirus, the indexer) holds the list file open.
    const lists: string[] = []
    const unlocks: (() => Promise<void>)[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      const r = await fx.daemon.rc(p, params)
      if (p === 'sync/copy') {
        const list = (params!._filter as { FilesFromRaw: string[] }).FilesFromRaw[0]
        lists.push(list)
        unlocks.push(await lockFile(list))
      }
      return r
    }) as RcCaller
    const { q } = newQueue('q72', { rc: () => rc })
    q.start()
    let end: TransferBatch
    try {
      end = await settled(q, q.enqueueUpload(files, 'up72')[0].id)
    } finally {
      for (const unlock of unlocks) await unlock()
    }

    expect([end.status, end.doneFiles, end.failed, end.error]).toEqual(['done', 2, 0, undefined])
    expect(await vaultEntries('up72')).toEqual(['a.txt', 'b.txt'])
    // The removal did fail: the list file is still there (the next start() removes it).
    expect(lists.map((f) => fs.existsSync(f))).toEqual([true])
  }, 60000)

  it('shows which files a running batch is sending now, and nothing once it has finished', async () => {
    const folder = path.join(tmp, 'pc-current', '묶음')
    for (const n of ['a.bin', 'b.bin', 'c.bin']) put(path.join(folder, n), Buffer.alloc(400_000, 7))
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const { q } = newQueue('qcur')
    q.start()
    const [b] = q.enqueueUpload([folder], 'cur1')
    const running = await waitFor(q, b.id, (x) => x.status === 'running' && (x.current?.length ?? 0) > 0)
    expect(running.current!.every((f) => /^[abc]\.bin$/.test(f.name) && f.percent >= 0 && f.percent <= 100)).toBe(true)
    expect(running.current!.length).toBeLessThanOrEqual(4)
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    const end = await settled(q, b.id)
    expect([end.status, end.current, end.currentMore]).toEqual(['done', undefined, undefined])
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'qcur.json'), 'utf8')) as TransferState
    expect(saved.batches.every((x) => !('current' in x) && !('currentMore' in x))).toBe(true)
  }, 60000)

  it('a second answer to a batch that no longer asks changes nothing', async () => {
    // Two windows can show the same question: the answer of the second one arrives after the first was applied.
    const folder = path.join(tmp, 'pc-twice', '답')
    put(path.join(folder, 'same.txt'), 'pc version')
    await fx.inVault('twice/답/same.txt', 'vault version!')
    const { q } = newQueue('qtwice')
    q.start()
    const [b] = q.enqueueUpload([folder], 'twice')
    await waitFor(q, b.id, (x) => x.status === 'asking')
    q.answer(b.id, 'skip')
    const end = await settled(q, b.id)
    expect(() => q.answer(b.id, 'replace')).not.toThrow()
    const after = q.state.batches.find((x) => x.id === b.id)!
    expect([after.status, after.policy, after.skipped]).toEqual([end.status, 'skip', end.skipped])
  }, 60000)

  it('asks for the strings of its vault folders once per batch, and uses the plain ones when it can not have them', async () => {
    // As the app does it: strings rclone has not seen before, new for every batch (spec 2.1).
    const named = (n: number, p: string): string => `gcrypt,remote="gdrive,description=qfresh-${n}:vault":${p}`
    const calls: [string, Record<string, any> | undefined][] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      calls.push([p, params])
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const copies = (from: number): [unknown, unknown][] => calls.slice(from).filter(([p]) => p === 'sync/copy').map(([, q]) => [q?.srcFs, q?.dstFs])
    let asked = 0
    const { q } = newQueue('qfresh', {
      rc: () => rc,
      folderFs: async () => {
        const n = ++asked
        return (p) => named(n, p)
      }
    })
    q.start()

    // An upload from two parent folders: two groups, one string for the batch.
    const one = put(path.join(tmp, 'pc-fresh', 'one', 'a.txt'), 'alpha')
    const two = put(path.join(tmp, 'pc-fresh', 'two', 'b.txt'), 'beta')
    const [first] = q.enqueueUpload([one, two], 'fresh1')
    expect((await settled(q, first.id)).status).toBe('done')
    expect(asked).toBe(1)
    expect(copies(0)).toEqual([
      [path.dirname(one), named(1, 'fresh1')],
      [path.dirname(two), named(1, 'fresh1')]
    ])
    expect(await vaultEntries('fresh1')).toEqual(['a.txt', 'b.txt'])

    // The next batch into the same folder: a string of its own, for the listing of the folder as for the copy.
    const three = put(path.join(tmp, 'pc-fresh', 'c.txt'), 'gamma')
    let from = calls.length
    const [second] = q.enqueueUpload([three], 'fresh1')
    expect((await settled(q, second.id)).status).toBe('done')
    expect(asked).toBe(2)
    expect(calls.slice(from).filter(([p]) => p === 'operations/list').map(([, q]) => q?.fs)).toEqual([named(2, 'fresh1')])
    expect(copies(from)).toEqual([[path.dirname(three), named(2, 'fresh1')]])

    // A download reads from its folder by the batch's string.
    const out = path.join(tmp, 'pc-fresh-out')
    from = calls.length
    const [third] = q.enqueueDownload([{ path: 'fresh1/a.txt', isDir: false }], out)
    expect((await settled(q, third.id)).status).toBe('done')
    expect(asked).toBe(3)
    expect(copies(from)).toEqual([[named(3, 'fresh1'), out]])
    expect(fs.readFileSync(path.join(out, 'a.txt'), 'utf8')).toBe('alpha')

    // Strings that can not be had: the batch runs with the plain ones.
    const failing = recordingRc()
    const { q: plain } = newQueue('qfresh-plain', {
      rc: () => (p, params) => {
        calls.push([p, params])
        return failing.rc(p, params)
      },
      folderFs: async () => {
        throw new Error('config/dump failed')
      }
    })
    plain.start()
    from = calls.length
    const [fourth] = plain.enqueueUpload([put(path.join(tmp, 'pc-fresh-plain', 'd.txt'), 'delta')], 'fresh2')
    const end = await settled(plain, fourth.id)
    expect([end.status, end.error]).toEqual(['done', undefined])
    expect(copies(from)).toEqual([[path.join(tmp, 'pc-fresh-plain'), 'gcrypt:fresh2']])
    expect(await vaultEntries('fresh2')).toEqual(['d.txt'])
  }, 60000)

  it('queues nothing when its state can not be saved, so that trying again queues the drop once', async () => {
    const dir = path.join(tmp, 'q-atomic')
    const { q, notified } = newQueue('q-atomic', { statePath: path.join(dir, 'state.json') })
    q.start()
    const [first] = q.enqueueUpload([put(path.join(tmp, 'pc-atomic', 'a.txt'), 'alpha')], 'atomic')
    expect((await settled(q, first.id)).status).toBe('done')
    const before = structuredClone(q.state.batches)
    const second = put(path.join(tmp, 'pc-atomic', 'b.txt'), 'beta')

    // The state's folder turns into a file: the save fails, as with a state file that can not be written.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    fs.writeFileSync(dir, '')
    try {
      expect(() => q.enqueueUpload([second], 'atomic')).toThrow()
      // Exactly what this call added is taken out again; the batch before it stays.
      expect(q.state.batches).toEqual(before)
    } finally {
      fs.rmSync(dir, { force: true, maxRetries: 5, retryDelay: 100 })
    }

    // Writable again: the next try queues it, once.
    const again = q.enqueueUpload([second], 'atomic')
    expect(again).toHaveLength(1)
    expect((await settled(q, again[0].id)).status).toBe('done')
    expect(q.state.batches.map((b) => b.id)).toEqual([first.id, again[0].id])
    expect(notified.map((b) => b.id)).toEqual([first.id, again[0].id])
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as TransferState
    expect(saved.batches.map((b) => b.id)).toEqual([first.id, again[0].id])
    expect(await vaultEntries('atomic')).toEqual(['a.txt', 'b.txt'])
  }, 60000)

  it('a start() whose save fails with a batch already waiting: the lanes still run, and the batch is not left unfinished (D36)', async () => {
    const file = put(path.join(tmp, 'pc-d36', 'a.txt'), 'alpha')
    const statePath = path.join(tmp, 'q-d36.json')
    const waiting: TransferBatch = { ...savedBatch('d36', 'waiting'), sources: [file], target: 'up-d36', name: 'a.txt' }
    fs.writeFileSync(statePath, JSON.stringify({ batches: [waiting], paused: false, limits: {}, blocked: {} }))
    const { q, notified } = newQueue('q-d36')
    // Every save fails while start() runs: a folder sits where the temporary copy goes. The batch that waited before
    // the start is taken up inside start(), so its first status change can not be saved either.
    const blocker = `${statePath}.tmp`
    fs.mkdirSync(blocker)
    try {
      expect(() => q.start()).not.toThrow()
    } finally {
      fs.rmdirSync(blocker)
    }

    // The run that could not save its start ends as a failure the user is told about, not as a batch stuck in
    // 'scanning'; nothing of it was sent.
    const first = await settled(q, 'd36', 20000)
    expect(first.status).toBe('failed')
    expect(first.error).toBeTruthy()
    expect(notified.map((b) => [b.id, b.status])).toEqual([['d36', 'failed']])
    await expect(vaultEntries('up-d36')).rejects.toThrow('directory not found')

    // The lanes run: [다시 시도] sends it, and a new batch is sent too.
    q.retry('d36')
    const end = await waitFor(q, 'd36', (b) => b.status === 'done' || (b.status === 'failed' && b.finishedAt !== first.finishedAt), 20000)
    expect([end.status, end.doneFiles, end.error]).toEqual(['done', 1, undefined])
    const [next] = q.enqueueUpload([put(path.join(tmp, 'pc-d36', 'b.txt'), 'beta')], 'up-d36')
    expect((await settled(q, next.id, 20000)).status).toBe('done')
    expect(await vaultEntries('up-d36')).toEqual(['a.txt', 'b.txt'])
  }, 60000)
})

// ---------------------------------------------------------------------------
// v12: a lost connection (spec 3.1 D7), [취소] shown at once (D30), the shown reason (D27 + D91), a state file that can
// not be read (D8)
// ---------------------------------------------------------------------------

/** Picks the copy jobs of uploads. */
const uploads = (params: Record<string, unknown>): boolean => String(params.dstFs).startsWith('gcrypt:')

/** What rclone says when the PC has no connection. */
const NO_HOST =
  'Post "https://www.googleapis.com/upload/drive/v3/files?alt=json&uploadType=resumable": dial tcp: lookup www.googleapis.com: no such host'
/** The same when it could not renew its token: it reads like an expired sign-in, but the network is what is missing. */
const TOKEN_NO_HOST =
  'couldn\'t list directory: couldn\'t fetch token: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'
const SIGN_IN_EXPIRED =
  'couldn\'t fetch token: invalid_grant: maybe token expired? - try refreshing with "rclone config reconnect gdrive:"'

const OFFLINE_BEGAN = '인터넷 연결이 끊김: 전송을 쉽니다'
const OFFLINE_OVER = '인터넷 연결이 돌아옴: 전송을 이어 갑니다'

/** A `reachable` that answers `answer.now`, which the test changes; `asked` holds the time of every question. */
function probe(first: Reach): { reachable: () => Promise<Reach>; asked: number[]; answer: { now: Reach } } {
  const asked: number[] = []
  const answer = { now: first }
  return {
    reachable: async () => {
      asked.push(Date.now())
      return answer.now
    },
    asked,
    answer
  }
}

const statusOf = (q: TransferQueue, id: string): TransferBatch['status'] | undefined => q.state.batches.find((b) => b.id === id)?.status

describe('transfer queue: a lost connection (D7)', () => {
  it('a network error with Google Drive out of reach puts the batch back to waiting and rests both lanes; once Drive answers, the batches run', async () => {
    const WAIT = 1500
    const file = put(path.join(tmp, 'pc-off1', 'photo.jpg'), 'photo')
    await fx.inVault('dl-off1/doc.txt', 'doc')
    const out = path.join(tmp, 'pc-off1-out')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const logs: string[] = []
    const { q, notified } = newQueue('q-off1', { rc: () => rc, reachable: p.reachable, offlineWaitMs: WAIT, log: logInto(logs) })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off1')
    // What the upload batch shows in every update that tells of a resting queue.
    const whileResting = new Set<string>()
    q.on('update', (s: TransferState) => {
      if (s.offline) whileResting.add(s.batches.find((b) => b.id === up.id)!.status)
    })

    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    // One question after the error; the batch waits again without a failure and nobody is told it ended.
    expect(p.asked).toHaveLength(1)
    expect(starts).toHaveLength(1)
    const resting = q.state.batches.find((b) => b.id === up.id)!
    expect([resting.status, resting.error, resting.failed]).toEqual(['waiting', undefined, 0])
    expect(notified).toEqual([])
    expect(q.state.blocked).toEqual({})
    const firstRetryAt = q.state.offline!.retryAt
    expect(firstRetryAt - p.asked[0]).toBeGreaterThanOrEqual(WAIT)
    expect(firstRetryAt - p.asked[0]).toBeLessThan(WAIT + 1000)

    // Nothing starts in the other lane either.
    const [down] = q.enqueueDownload([{ path: 'dl-off1/doc.txt', isDir: false }], out)
    await sleep(500)
    expect([statusOf(q, up.id), statusOf(q, down.id)]).toEqual(['waiting', 'waiting'])
    expect(starts).toHaveLength(1)
    // The rest lives in memory only: the saved file has the shape it always had.
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q-off1.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(saved).sort()).toEqual(['batches', 'blocked', 'limits', 'paused'])
    expect(JSON.stringify(saved)).not.toContain('offline')
    expect((saved.batches as TransferBatch[]).map((b) => b.status)).toEqual(['waiting', 'waiting'])

    // The rest's clock asks again; Drive is still out of reach, so no batch is run to find that out.
    await until(() => p.asked.length >= 2, 'the second question', 10000)
    expect(p.asked[1]).toBeGreaterThanOrEqual(firstRetryAt - 50)
    await until(() => (q.state.offline?.retryAt ?? 0) > firstRetryAt, 'the next time to ask')
    expect([statusOf(q, up.id), statusOf(q, down.id)]).toEqual(['waiting', 'waiting'])
    expect(starts).toHaveLength(1)
    expect([...whileResting]).toEqual(['waiting'])

    // Drive answers the next question: the rest is over and both batches run.
    p.answer.now = 'yes'
    const [upEnd, downEnd] = await Promise.all([settled(q, up.id), settled(q, down.id)])

    expect([upEnd.status, upEnd.doneFiles, upEnd.failed, upEnd.error]).toEqual(['done', 1, 0, undefined])
    expect(downEnd.status).toBe('done')
    expect(q.state.offline).toBeUndefined()
    expect(p.asked).toHaveLength(3)
    expect(starts).toHaveLength(2)
    expect(logs.filter((l) => l === OFFLINE_BEGAN || l === OFFLINE_OVER)).toEqual([OFFLINE_BEGAN, OFFLINE_OVER])
    expect(await vaultText('up-off1/photo.jpg')).toBe('photo')
    expect(fs.readFileSync(path.join(out, 'doc.txt'), 'utf8')).toBe('doc')
    expect(notified.map((b) => b.status)).toEqual(['done', 'done'])
  }, 60000)

  it('Review Focus 1: a token that could not be renewed for lack of a network rests the queue, not "login expired" — in the pre-check too', async () => {
    const file = put(path.join(tmp, 'pc-off2', 'a.txt'), 'alpha')
    // The upload's first look at the vault fails as rclone does while the PC is offline.
    let failed = 0
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (failed === 0 && p === 'operations/stat' && params?.remote === 'up-off2') {
        failed++
        return Promise.reject(new RcError(TOKEN_NO_HOST, 500, p))
      }
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const p = probe('no')
    const { q, notified } = newQueue('q-off2', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000 })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off2')

    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    expect(failed).toBe(1)
    expect(q.state.blocked).toEqual({})
    expect(statusOf(q, up.id)).toBe('waiting')
    expect(notified).toEqual([])

    // [지금 다시 확인] with Drive back: the batch runs at once, long before the rest's clock.
    p.answer.now = 'yes'
    q.retryOfflineNow()
    const end = await settled(q, up.id, 20000)
    expect([end.status, end.doneFiles]).toEqual(['done', 1])
    expect(p.asked).toHaveLength(2)
    expect(q.state.offline).toBeUndefined()
  }, 60000)

  it('a network error together with a sure sign of an expired sign-in blocks for the sign-in and does not rest', async () => {
    const file = put(path.join(tmp, 'pc-off3', 'a.txt'), 'alpha')
    const { rc } = failingJobRc(uploads, { error: `${SIGN_IN_EXPIRED}: dial tcp: i/o timeout` })
    const p = probe('no')
    const { q } = newQueue('q-off3', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000 })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off3')

    await until(() => q.state.blocked.up === 'needs-login', 'the sign-in block', 20000)

    expect(q.state.blocked).toEqual({ up: 'needs-login', down: 'needs-login' })
    expect(q.state.offline).toBeUndefined()
    // Google Drive was not even asked: the sign-in is what is missing.
    expect(p.asked).toEqual([])
    expect(statusOf(q, up.id)).toBe('waiting')
  }, 60000)

  it('Review Focus 2: Drive reachable but a batch fails with a network phrase — that batch fails as ever, and the lanes do not rest', async () => {
    const dir = path.join(tmp, 'pc-off4')
    const bad = put(path.join(dir, 'bad.txt'), 'bad')
    const good = put(path.join(dir, 'next', 'good.txt'), 'good')
    const PHRASE = 'failed to copy: Put "https://example.invalid/upload": dial tcp 203.0.113.7:443: i/o timeout'
    const { rc, starts } = failingJobRc(uploads, { error: PHRASE })
    const p = probe('yes')
    const logs: string[] = []
    const { q, notified } = newQueue('q-off4', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 500, log: logInto(logs) })
    const rested: boolean[] = []
    q.on('update', (s: TransferState) => rested.push(s.offline !== undefined))
    q.start()
    const [first] = q.enqueueUpload([bad], 'up-off4')
    const [second] = q.enqueueUpload([good], 'up-off4')

    const [firstEnd, secondEnd] = await Promise.all([settled(q, first.id, 20000), settled(q, second.id, 20000)])

    // Asked once, answered: the error is the batch's own.
    expect(p.asked).toHaveLength(1)
    expect([firstEnd.status, firstEnd.error]).toEqual(['failed', PHRASE])
    expect(secondEnd.status).toBe('done')
    expect(rested.includes(true)).toBe(false)
    expect(q.state.offline).toBeUndefined()
    expect(logs).not.toContain(OFFLINE_BEGAN)
    expect(notified.map((b) => [b.id, b.status])).toEqual([
      [first.id, 'failed'],
      [second.id, 'done']
    ])
    // [다시 시도] is there for it, as for any failed batch.
    q.retry(first.id)
    const again = await waitFor(q, first.id, (b) => b.status === 'done', 20000)
    expect(again.doneFiles).toBe(1)
    expect(starts).toHaveLength(3)
    expect(p.asked).toHaveLength(1)
  }, 60000)

  it('T1: one batch of two single-file jobs, the first ends with a network phrase and Drive is reachable — the second file is still sent, the batch fails with 1, Drive was asked once', async () => {
    const dir = path.join(tmp, 'pc-t1a')
    // The vault spells the subfolder in another case: both files go by a single-file copy each, under the vault's spelling.
    put(path.join(dir, 'Top', 'Sub', 'a-bad.txt'), 'bad')
    put(path.join(dir, 'Top', 'Sub', 'b-good.txt'), 'good')
    await fx.inVault('up-t1a/Top/sub/x.txt', 'x')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('yes')
    const { q } = newQueue('q-t1a', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000 })
    q.start()
    const batches = q.enqueueUpload([path.join(dir, 'Top')], 'up-t1a')
    expect(batches).toHaveLength(1)

    const end = await settled(q, batches[0].id, 20000)

    expect([end.status, end.failed]).toEqual(['failed', 1])
    expect(starts).toHaveLength(2)
    expect(await vaultText('up-t1a/Top/sub/b-good.txt')).toBe('good')
    expect(p.asked).toHaveLength(1)
    expect(q.state.offline).toBeUndefined()
  }, 60000)

  it('T1: the same batch with Drive out of reach — one question, the batch waits again, the rest begins and the second job was not started', async () => {
    const dir = path.join(tmp, 'pc-t1b')
    // The vault spells the subfolder in another case: both files go by a single-file copy each, under the vault's spelling.
    put(path.join(dir, 'Top', 'Sub', 'a-bad.txt'), 'bad')
    put(path.join(dir, 'Top', 'Sub', 'b-good.txt'), 'good')
    await fx.inVault('up-t1b/Top/sub/x.txt', 'x')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const { q, notified } = newQueue('q-t1b', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000 })
    q.start()
    const [up] = q.enqueueUpload([path.join(dir, 'Top')], 'up-t1b')

    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    expect(p.asked).toHaveLength(1)
    expect(starts).toHaveLength(1)
    expect(statusOf(q, up.id)).toBe('waiting')
    expect(notified).toEqual([])
  }, 60000)

  it('the question itself fails with an expired sign-in: both lanes wait for the sign-in, and nothing rests', async () => {
    const file = put(path.join(tmp, 'pc-off5', 'a.txt'), 'alpha')
    const { rc } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe({ other: SIGN_IN_EXPIRED })
    const { q } = newQueue('q-off5', { rc: () => rc, reachable: p.reachable })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off5')

    await until(() => q.state.blocked.up === 'needs-login', 'the sign-in block', 20000)

    expect(q.state.blocked).toEqual({ up: 'needs-login', down: 'needs-login' })
    expect(q.state.offline).toBeUndefined()
    expect(statusOf(q, up.id)).toBe('waiting')
    expect(p.asked).toHaveLength(1)
    q.loginRestored()
    expect((await settled(q, up.id, 20000)).status).toBe('done')
  }, 60000)

  it('a batch running in the other lane is not cut by the rest; when it gets through, the rest is over without another question', async () => {
    await fx.inVault('dl-off6/large.bin', Buffer.alloc(3_000_000, 7))
    const file = put(path.join(tmp, 'pc-off6', 'photo.jpg'), 'photo')
    const out = path.join(tmp, 'pc-off6-out')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const logs: string[] = []
    const { q } = newQueue('q-off6', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000, log: logInto(logs) })
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [down] = q.enqueueDownload([{ path: 'dl-off6/large.bin', isDir: false }], out)
    await waitFor(q, down.id, (b) => b.status === 'running' && b.doneBytes > 0)
    // Every status the download shows from here on.
    const downSeen = new Set<string>()
    q.on('update', (s: TransferState) => downSeen.add(s.batches.find((b) => b.id === down.id)!.status))

    const [up] = q.enqueueUpload([file], 'up-off6')
    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    expect(statusOf(q, up.id)).toBe('waiting')
    const bytes = q.state.batches.find((b) => b.id === down.id)!.doneBytes
    await waitFor(q, down.id, (b) => b.doneBytes > bytes, 20000)
    expect(statusOf(q, down.id)).toBe('running')
    expect(q.state.offline).toBeDefined()
    expect(statusOf(q, up.id)).toBe('waiting')

    // The download gets through: Google Drive is in reach, so the upload runs without waiting for the rest's clock.
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    const [downEnd, upEnd] = await Promise.all([settled(q, down.id), settled(q, up.id)])

    expect([downEnd.status, downEnd.doneFiles]).toEqual(['done', 1])
    expect([upEnd.status, upEnd.doneFiles]).toEqual(['done', 1])
    expect([...downSeen].sort()).toEqual(['done', 'running'])
    expect(q.state.offline).toBeUndefined()
    expect(p.asked).toHaveLength(1)
    expect(starts).toHaveLength(2)
    expect(logs.filter((l) => l === OFFLINE_BEGAN || l === OFFLINE_OVER)).toEqual([OFFLINE_BEGAN, OFFLINE_OVER])
  }, 60000)

  it('a pause wins over the rest: its clock stops, and [계속] simply runs the batches', async () => {
    const file = put(path.join(tmp, 'pc-off7', 'a.txt'), 'alpha')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const { q } = newQueue('q-off7', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 400 })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off7')
    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    q.pause()

    expect(q.state.offline).toBeUndefined()
    expect(q.state.paused).toBe(true)
    // The clock is off: no question is asked while paused.
    await sleep(900)
    expect(p.asked).toHaveLength(1)
    expect(statusOf(q, up.id)).toBe('waiting')
    // [지금 다시 확인] has nothing to ask either.
    q.retryOfflineNow()
    await sleep(100)
    expect(p.asked).toHaveLength(1)

    q.resume()

    const end = await settled(q, up.id, 20000)
    expect([end.status, end.doneFiles]).toEqual(['done', 1])
    expect(starts).toHaveLength(2)
    expect(p.asked).toHaveLength(1)
  }, 60000)

  it('[지금 다시 확인] asks at once: still out of reach moves the time on, in reach runs the batches', async () => {
    const WAIT = 60_000
    const file = put(path.join(tmp, 'pc-off8', 'a.txt'), 'alpha')
    const { rc, starts } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const { q } = newQueue('q-off8', { rc: () => rc, reachable: p.reachable, offlineWaitMs: WAIT })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off8')
    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)
    const firstRetryAt = q.state.offline!.retryAt
    await sleep(300)

    q.retryOfflineNow()

    await until(() => p.asked.length === 2, 'the question')
    await until(() => (q.state.offline?.retryAt ?? 0) > firstRetryAt, 'the new time')
    expect(q.state.offline!.retryAt - p.asked[1]).toBeGreaterThanOrEqual(WAIT)
    expect(statusOf(q, up.id)).toBe('waiting')
    expect(starts).toHaveLength(1)

    p.answer.now = 'yes'
    q.retryOfflineNow()

    const end = await settled(q, up.id, 20000)
    expect([end.status, end.doneFiles]).toEqual(['done', 1])
    expect(p.asked).toHaveLength(3)
    expect(q.state.offline).toBeUndefined()
  }, 60000)

  it('[취소] of a waiting batch while the queue rests takes it off the list, as ever', async () => {
    const file = put(path.join(tmp, 'pc-off9', 'a.txt'), 'alpha')
    const { rc } = failingJobRc(uploads, { error: NO_HOST })
    const p = probe('no')
    const { q } = newQueue('q-off9', { rc: () => rc, reachable: p.reachable, offlineWaitMs: 60_000 })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off9')
    await until(() => q.state.offline !== undefined, 'the rest to begin', 20000)

    q.cancel(up.id)

    expect(q.state.batches).toEqual([])
    expect(q.state.offline).toBeDefined()
    await expect(vaultEntries('up-off9')).rejects.toThrow('directory not found')
  }, 60000)

  it('without a way to ask Google Drive, a network error is the batch\'s own failure', async () => {
    const file = put(path.join(tmp, 'pc-off10', 'a.txt'), 'alpha')
    const { rc } = failingJobRc(uploads, { error: NO_HOST })
    const { q } = newQueue('q-off10', { rc: () => rc })
    q.start()
    const [up] = q.enqueueUpload([file], 'up-off10')

    const end = await settled(q, up.id, 20000)

    expect([end.status, end.error]).toEqual(['failed', NO_HOST])
    expect(q.state.offline).toBeUndefined()
  }, 60000)
})

describe('transfer queue: what a batch shows (D30, D27 + D91)', () => {
  it('[취소] on a running batch is shown at once as stopping, never saved, and ends as cancelled', async () => {
    const file = put(path.join(tmp, 'pc-d30', 'large.bin'), Buffer.alloc(3_000_000, 7))
    const statePath = path.join(tmp, 'q-d30.json')
    const { q } = newQueue('q-d30')
    q.start()
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })
    const [b] = q.enqueueUpload([file], 'up-d30')
    await waitFor(q, b.id, (x) => x.status === 'running' && x.doneBytes > 0)
    const shown: [string, true | undefined][] = []
    q.on('update', (s: TransferState) => {
      const x = s.batches.find((y) => y.id === b.id)!
      shown.push([x.status, x.stopping])
    })
    /** Whether any save since the press carried the mark. */
    let savedMark = false
    q.on('update', () => {
      if (fs.readFileSync(statePath, 'utf8').includes('stopping')) savedMark = true
    })

    q.cancel(b.id)

    // Told in the same turn: the job takes a while to stop.
    expect(shown[0]).toEqual(['running', true])
    expect(q.state.batches[0].stopping).toBe(true)

    const end = await waitFor(q, b.id, (x) => x.status === 'cancelled', 20000)
    expect(end.stopping).toBeUndefined()
    expect(shown[shown.length - 1]).toEqual(['cancelled', undefined])
    expect(shown.every(([status, mark]) => status === 'cancelled' || mark === true)).toBe(true)
    expect(savedMark).toBe(false)
    expect(fs.readFileSync(statePath, 'utf8')).not.toContain('stopping')
  }, 60000)

  it('the reason of a failed batch is shown without the long-path head and the app\'s own connection-string piece', async () => {
    const file = put(path.join(tmp, 'pc-d27', 'a.txt'), 'alpha')
    const RAW =
      'failed to open source object: open \\\\?\\C:\\pc\\a.txt: The process cannot access the file: gcrypt,remote="gdrive,description=cv-1a2b3c-9z:vault": not found'
    const { rc } = failingJobRc(uploads, { error: RAW })
    const { q } = newQueue('q-d27', { rc: () => rc })
    q.start()
    const [b] = q.enqueueUpload([file], 'up-d27')

    const end = await settled(q, b.id, 20000)

    expect(end.status).toBe('failed')
    expect(end.error).toBe(
      'failed to open source object: open C:\\pc\\a.txt: The process cannot access the file: gcrypt,remote="gdrive:vault": not found'
    )
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q-d27.json'), 'utf8')) as TransferState
    expect(saved.batches[0].error).toBe(end.error)
  }, 60000)
})

describe('transfer queue: a state file that can not be read (D8, Review Focus 3)', () => {
  /** A state file with one waiting upload of a real file, a paused flag off and a saved speed limit. */
  function savedState(name: string): { statePath: string; text: string; file: string } {
    const file = put(path.join(tmp, `pc-${name}`, 'a.txt'), 'alpha')
    const statePath = path.join(tmp, `${name}.json`)
    const waiting: TransferBatch = { ...savedBatch(`${name}-b`, 'waiting'), sources: [file], target: `up-${name}`, name: 'a.txt' }
    const text = JSON.stringify({ batches: [waiting], paused: false, limits: { uploadMBps: 5 }, blocked: {} })
    fs.writeFileSync(statePath, text)
    return { statePath, text, file }
  }

  const rate = async (): Promise<number> => (await fx.daemon.rc<{ bytesPerSecondTx: number }>('core/bwlimit')).bytesPerSecondTx

  it('EBUSY at every try: the queue starts unreadable, refuses every change with STATE_UNREADABLE and writes nothing to the file', async () => {
    const { statePath, text, file } = savedState('q-unread1')
    const logs: string[] = []
    let readable = 0
    const unlock = await lockFile(statePath)
    let q: TransferQueue
    try {
      // Read while another program holds it: the constructor's one read and start()'s five all fail.
      q = newQueue('q-unread1', { rereadMs: 60_000, log: logInto(logs), onReadable: () => readable++ }).q
      const began = Date.now()
      q.start()
      // Five tries, 200 ms apart.
      expect(Date.now() - began).toBeGreaterThanOrEqual(750)
    } finally {
      await unlock()
    }
    // The file can be read and written again, but the queue has not read it yet (its next read is far off): whatever
    // it wrote now would land in the file.
    expect(q.unreadable).toBe(true)
    expect(q.state.unreadable).toBe(true)
    expect(q.state.batches).toEqual([])
    expect(logs).toEqual(['전송 목록 파일을 읽지 못함: 전송을 받지 않고 다시 읽기를 기다립니다'])

    const id = 'q-unread1-b'
    expect(() => q.enqueueUpload([file], 'up-q-unread1')).toThrow(STATE_UNREADABLE)
    expect(() => q.enqueueDownload([{ path: 'x.txt', isDir: false }], path.join(tmp, 'q-unread1-out'))).toThrow(STATE_UNREADABLE)
    expect(() => q.pause()).toThrow(STATE_UNREADABLE)
    expect(() => q.resume()).toThrow(STATE_UNREADABLE)
    expect(() => q.clearFinished()).toThrow(STATE_UNREADABLE)
    expect(() => q.retry(id)).toThrow(STATE_UNREADABLE)
    expect(() => q.cancel(id)).toThrow(STATE_UNREADABLE)
    expect(() => q.answer(id, 'skip')).toThrow(STATE_UNREADABLE)
    expect(() => q.moveToFront(id)).toThrow(STATE_UNREADABLE)
    await expect(q.setLimits({ uploadMBps: 1 })).rejects.toThrow(STATE_UNREADABLE)
    await expect(q.setLimits({ on: false })).rejects.toThrow(STATE_UNREADABLE)
    // Not a change of the user's, but it would save: nothing either.
    expect(() => q.loginRestored()).not.toThrow()
    q.retryOfflineNow()
    await sleep(300)

    // Nothing was changed in memory alone, nothing reached rclone, and the file is byte for byte what it was.
    expect(q.state.batches).toEqual([])
    expect(q.state.paused).toBe(false)
    expect(q.state.limits).toEqual({})
    expect(await rate()).toBeLessThan(0)
    expect(fs.readFileSync(statePath, 'utf8')).toBe(text)
    expect(fs.existsSync(`${statePath}.tmp`)).toBe(false)
    expect(fs.existsSync(`${statePath}.bad`)).toBe(false)
    expect(readable).toBe(0)
    await expect(vaultEntries('up-q-unread1')).rejects.toThrow('directory not found')

    // Closing the app in this state leaves the file alone too.
    await q.stop()
    expect(fs.readFileSync(statePath, 'utf8')).toBe(text)
  }, 60000)

  it('a later read that works restores the batches, runs the waiting one and applies the saved speed limit', async () => {
    const { statePath } = savedState('q-unread2')
    const logs: string[] = []
    let readable = 0
    const unlock = await lockFile(statePath)
    let q: TransferQueue
    let limitApplied: Promise<unknown> | undefined
    const seen: [boolean, number][] = []
    try {
      q = newQueue('q-unread2', {
        rereadMs: 300,
        log: logInto(logs),
        // As the app does it: the saved limit is applied to rclone.
        onReadable: () => {
          readable++
          limitApplied = applyBwLimit(fx.daemon.rc, effectiveLimits(q.state))
        }
      }).q
      q.on('update', (s: TransferState) => seen.push([s.unreadable === true, s.batches.length]))
      q.start()
      expect(q.unreadable).toBe(true)
      // Read again every 300 ms, still held: it stays unreadable, and the limit is not applied.
      await sleep(1000)
      expect(q.unreadable).toBe(true)
      expect(readable).toBe(0)
      expect(await rate()).toBeLessThan(0)
      // The screens were told once, with an empty list.
      expect(seen).toEqual([[true, 0]])
    } finally {
      await unlock()
    }

    const end = await settled(q, 'q-unread2-b', 20000)

    expect([end.status, end.doneFiles]).toEqual(['done', 1])
    expect(q.unreadable).toBe(false)
    expect(q.state.unreadable).toBeUndefined()
    expect(q.state.limits).toEqual({ uploadMBps: 5 })
    expect(readable).toBe(1)
    await limitApplied
    expect(await rate()).toBe(5 * 1024 * 1024)
    expect(logs).toEqual([
      '전송 목록 파일을 읽지 못함: 전송을 받지 않고 다시 읽기를 기다립니다',
      '전송 목록 파일을 다시 읽음: 전송을 이어 갑니다'
    ])
    expect(await vaultText('up-q-unread2/a.txt')).toBe('alpha')
    // Changes are taken again, and saved.
    q.pause()
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>
    expect(saved.paused).toBe(true)
    expect('unreadable' in saved).toBe(false)
    expect((saved.batches as TransferBatch[]).map((b) => [b.id, b.status])).toEqual([['q-unread2-b', 'done']])
  }, 60000)

  it('T2: with the state unread, a failing re-read, a status change and a progress tick leave the file byte for byte as it was (the guard in changed() and progressed() on its own)', async () => {
    const { statePath, text } = savedState('q-unread4')
    const unlock = await lockFile(statePath)
    let q: TransferQueue
    // Held while the queue starts, and (below) while its re-read fails; far-off timer, so no read but ours happens.
    try {
      q = newQueue('q-unread4', { rereadMs: 60_000 }).q
      q.start()
      expect(q.unreadable).toBe(true)
      ;(q as unknown as { reread: () => void }).reread()
      expect(q.unreadable).toBe(true)
    } finally {
      await unlock()
    }
    // The file can be written now, and it is long past the time of the last save: only the guard is left to stop a write.
    const internals = q as unknown as { changed: () => void; progressed: () => void }
    expect(() => internals.changed()).not.toThrow()
    internals.progressed()
    expect(q.unreadable).toBe(true)
    expect(fs.readFileSync(statePath, 'utf8')).toBe(text)
    expect(fs.existsSync(`${statePath}.tmp`)).toBe(false)
    expect(fs.existsSync(`${statePath}.bad`)).toBe(false)
    await q.stop()
    expect(fs.readFileSync(statePath, 'utf8')).toBe(text)
  }, 60000)

  it('a state file that is simply not there is an empty list, not an unreadable one', async () => {
    const { q } = newQueue('q-unread3')
    q.start()
    expect(q.unreadable).toBe(false)
    expect(q.state.unreadable).toBeUndefined()
    expect(() => q.pause()).not.toThrow()
  })
})

describe('transfer queue: v12.2 (C reuse of content verdicts, E the end line, F transfers per job)', () => {
  /** A queue whose content check records the PC-side names of each call, and whose app.log lines are kept. */
  function watchedQueue(name: string, asked: string[][] = []): ReturnType<typeof newQueue> & { asked: string[][]; logs: string[] } {
    const logs: string[] = []
    const real = cryptcheckChecker(fx.daemon.rc, path.join(tmp, `${name}-tmp`))
    const check: ContentChecker = (localRoot, vaultRoot, pairs, onProgress, shouldStop) => {
      asked.push(pairs.map((p) => p.local).sort())
      return real(localRoot, vaultRoot, pairs, onProgress, shouldStop)
    }
    return { ...newQueue(name, { check, log: (l) => logs.push(l) }), asked, logs }
  }

  /**
   * A PC folder and its vault folder `up`: 'same.txt' has the vault's content under another time, 'edited.txt' other
   * content of the same length, 'doc.txt' another size, and 'fresh.txt' is new.
   */
  async function answeredFolder(pc: string, up: string): Promise<string[]> {
    const dir = path.join(tmp, pc)
    const sources = [
      put(path.join(dir, 'same.txt'), 'twin content', OLD),
      put(path.join(dir, 'edited.txt'), 'final draft!', OLD),
      put(path.join(dir, 'doc.txt'), 'my newer, longer text'),
      put(path.join(dir, 'fresh.txt'), 'fresh')
    ]
    await fx.inVault(`${up}/same.txt`, 'twin content', FIXED)
    await fx.inVault(`${up}/edited.txt`, 'first draft!', FIXED)
    await fx.inVault(`${up}/doc.txt`, 'old text')
    return sources
  }

  const END_LINE = /^전송 묶음 끝: (올리기|내려받기) (완료|실패|취소) 파일 \d+\/\d+개 · [\d.]+ (B|KB|MB|GB|TB|PB) · 확인 [\d.]+초 · 보내기 [\d.]+초 · 동시 \d+$/
  const endLines = (logs: string[]): string[] => logs.filter((l) => l.startsWith('전송 묶음 끝'))

  it('C: after the answer nothing is compared again and no comparison is counted; replace overwrites the answered names only', async () => {
    const sources = await answeredFolder('pc-c1', 'up-c1')
    const { q, asked, logs } = watchedQueue('q-c1')
    // Every 'checking' count the screens were shown, with the number of answers given by then.
    let answers = 0
    const counted: [number, number, number][] = []
    q.on('update', (s: TransferState) => {
      const c = s.batches[0]?.checking
      if (c) counted.push([answers, c.done, c.total])
    })
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-c1')
    const first = await settled(q, b.id)
    expect(first.status).toBe('asking')
    expect([...first.conflicts!].sort()).toEqual(['doc.txt', 'edited.txt'])
    expect(asked).toEqual([['edited.txt', 'same.txt']])
    expect(counted.at(-1)).toEqual([0, 2, 2])
    // A batch that asks has not ended: no line yet.
    expect(endLines(logs)).toEqual([])

    answers = 1
    q.answer(b.id, 'replace')
    const end = await settled(q, b.id)

    expect(end.status).toBe('done')
    // The second pre-check listed and stat-ed again (it found what to send) and compared nothing.
    expect(asked).toEqual([['edited.txt', 'same.txt']])
    expect(counted.filter(([n]) => n === 1)).toEqual([])
    expect([end.plannedFiles, end.doneFiles, end.skipped, end.failed]).toEqual([4, 3, 1, 0])
    expect(await vaultText('up-c1/edited.txt')).toBe('final draft!')
    expect(await vaultText('up-c1/doc.txt')).toBe('my newer, longer text')
    expect(await vaultText('up-c1/fresh.txt')).toBe('fresh')
    expect(await vaultText('up-c1/same.txt')).toBe('twin content')
    // E: one line for the batch, with the time of both pre-checks added up and 8 at once (small files).
    expect(endLines(logs)).toHaveLength(1)
    expect(endLines(logs)[0]).toMatch(END_LINE)
    expect(endLines(logs)[0]).toMatch(/^전송 묶음 끝: 올리기 완료 파일 3\/3개 · 38 B · .* · 동시 8$/)
    // No line of the batch's end names the batch, a file or a folder.
    for (const name of ['same', 'edited', 'doc', 'fresh', 'txt', 'pc-c1', 'up-c1']) expect(endLines(logs).join('\n')).not.toContain(name)
  }, 60000)

  it('C: a file that changed while the question waited is compared again, and replace does not touch it: it was not in the answer', async () => {
    const sources = await answeredFolder('pc-c2', 'up-c2')
    const { q, asked } = watchedQueue('q-c2')
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-c2')
    expect([...(await settled(q, b.id)).conflicts!].sort()).toEqual(['doc.txt', 'edited.txt'])
    // The file found the same gets other content of the same length while the question waits.
    put(sources[0], 'TWIN CONTENT', new Date('2022-03-04T05:06:07Z'))

    q.answer(b.id, 'replace')
    const again = await settled(q, b.id)

    // Only the changed pair was compared again.
    expect(asked).toEqual([['edited.txt', 'same.txt'], ['same.txt']])
    // The answered names were replaced; the new conflict is asked about, and the vault's file is as it was.
    expect(again.status).toBe('asking')
    expect(again.conflicts).toEqual(['same.txt'])
    expect(await vaultText('up-c2/same.txt')).toBe('twin content')
    expect(await vaultText('up-c2/edited.txt')).toBe('final draft!')
    expect(await vaultText('up-c2/doc.txt')).toBe('my newer, longer text')
  }, 60000)

  it('C: the verdicts are kept in memory only: after a restart of the app everything is compared again', async () => {
    const sources = await answeredFolder('pc-c3', 'up-c3')
    const asked: string[][] = []
    const before = watchedQueue('q-c3', asked)
    before.q.start()
    const [b] = before.q.enqueueUpload(sources, 'up-c3')
    expect((await settled(before.q, b.id)).status).toBe('asking')
    await before.q.stop()

    const after = watchedQueue('q-c3', asked)
    after.q.start()
    after.q.answer(b.id, 'replace')
    expect((await settled(after.q, b.id)).status).toBe('done')
    expect(asked).toEqual([['edited.txt', 'same.txt'], ['edited.txt', 'same.txt']])
  }, 60000)

  it('C: a batch that ended has no verdicts left: [다시 시도] compares again', async () => {
    const sources = await answeredFolder('pc-c4', 'up-c4')
    const { q, asked, logs } = watchedQueue('q-c4')
    q.start()
    const [b] = q.enqueueUpload([...sources, path.join(tmp, 'pc-c4', 'gone.txt')], 'up-c4')
    expect((await settled(q, b.id)).status).toBe('asking')
    q.answer(b.id, 'skip')
    // The picked item that is not there fails the batch.
    const failed = await settled(q, b.id)
    expect(failed.status).toBe('failed')
    expect(asked).toEqual([['edited.txt', 'same.txt']])
    expect(endLines(logs)).toHaveLength(1)
    expect(endLines(logs)[0]).toMatch(/^전송 묶음 끝: 올리기 실패 파일 1\/2개 · 5 B · /)

    q.retry(b.id)
    await settled(q, b.id)
    expect(asked).toEqual([['edited.txt', 'same.txt'], ['edited.txt', 'same.txt']])
    expect(endLines(logs)).toHaveLength(2)
  }, 60000)

  it('E: a batch cancelled while it asks ends with a line too; a waiting batch taken off the list has none', async () => {
    const sources = await answeredFolder('pc-e1', 'up-e1')
    const { q, logs } = watchedQueue('q-e1')
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-e1')
    expect((await settled(q, b.id)).status).toBe('asking')
    q.cancel(b.id)
    expect(endLines(logs)).toHaveLength(1)
    expect(endLines(logs)[0]).toMatch(END_LINE)
    expect(endLines(logs)[0]).toMatch(/^전송 묶음 끝: 올리기 취소 파일 0\/3개 · 0 B · .* · 보내기 0\.0초 · 동시 0$/)

    q.pause()
    const [waiting] = q.enqueueUpload([sources[3]], 'up-e1b')
    q.cancel(waiting.id)
    expect(endLines(logs)).toHaveLength(1)
  }, 60000)

  /** An rc that records what each copy job was started with: how many at once for a list copy, 'file' for a file copied alone. */
  function transfersRc(): { rc: RcCaller; jobs: (number | string | undefined)[] } {
    const jobs: (number | string | undefined)[] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      const config = params?._config as { Transfers?: number } | undefined
      if (p === 'sync/copy') jobs.push(config?.Transfers)
      if (p === 'operations/copyfile') jobs.push(config?.Transfers === undefined ? 'file' : `file ${config.Transfers}`)
      return fx.daemon.rc(p, params)
    }) as RcCaller
    return { rc, jobs }
  }

  it('F: a list copy of files under 16 MB on average sends 8 at once, one of larger files 4; each job is decided by its own files', async () => {
    const small = path.join(tmp, 'pc-f1', 'small')
    const large = path.join(tmp, 'pc-f1', 'large')
    const sources = [
      put(path.join(small, 'a.jpg'), 'a'),
      put(path.join(small, 'b.jpg'), 'bb'),
      put(path.join(large, 'film.mkv'), Buffer.alloc(16 * MiB, 3))
    ]
    const { rc, jobs } = transfersRc()
    const logs: string[] = []
    const { q } = newQueue('q-f1', { rc: () => rc, log: (l) => logs.push(l) })
    q.start()
    const end = await settled(q, q.enqueueUpload(sources, 'up-f1')[0].id)
    expect(end.status).toBe('done')
    // Two parent folders are two list copies: the pictures' and the film's.
    expect(jobs).toEqual([8, 4])
    expect(await vaultEntries('up-f1')).toEqual(['a.jpg', 'b.jpg', 'film.mkv'])
    // E: the line says the most the batch used.
    expect(endLines(logs)[0]).toMatch(/^전송 묶음 끝: 올리기 완료 파일 3\/3개 · 16\.0 MB · .* · 동시 8$/)
  }, 60000)

  it('F: a download is decided the same way, and a file copied alone is started as before', async () => {
    await fx.inVault('dl-f2/a.jpg', 'a')
    await fx.inVault('dl-f2/b.jpg', 'bb')
    const out = path.join(tmp, 'pc-f2-out')
    const { rc, jobs } = transfersRc()
    const logs: string[] = []
    const { q } = newQueue('q-f2', { rc: () => rc, log: (l) => logs.push(l) })
    q.start()
    const down = await settled(q, q.enqueueDownload([{ path: 'dl-f2/a.jpg', isDir: false }, { path: 'dl-f2/b.jpg', isDir: false }], out)[0].id)
    expect(down.status).toBe('done')
    expect(jobs).toEqual([8])
    expect(endLines(logs)[0]).toMatch(/^전송 묶음 끝: 내려받기 완료 파일 2\/2개 · 3 B · .* · 동시 8$/)

    // 'keepBoth' sends a conflicting file under another name: one file, copied alone, with no number of its own.
    jobs.length = 0
    const doc = put(path.join(tmp, 'pc-f2', 'doc.txt'), 'my newer, longer text')
    await fx.inVault('up-f2/doc.txt', 'old text')
    const [b] = q.enqueueUpload([doc], 'up-f2')
    expect((await settled(q, b.id)).status).toBe('asking')
    q.answer(b.id, 'keepBoth')
    expect((await settled(q, b.id)).status).toBe('done')
    expect(jobs).toEqual(['file'])
    expect(endLines(logs)[1]).toMatch(/^전송 묶음 끝: 올리기 완료 파일 1\/1개 · 21 B · .* · 동시 1$/)
  }, 60000)

  it('D: many tiny files and one large one under a speed limit: the time left is that of the bytes, not seconds while most of a minute is left', async () => {
    // The sandbox case in small: 100 files of 4 KiB are through in the first seconds, while one file of 6 MB goes on at
    // the limit for about 20 s. (The first v12.2 rule counted the finished files as work and showed next to nothing
    // for the large one's last ten seconds and more.)
    const dir = path.join(tmp, 'pc-d2')
    const sources = [
      ...Array.from({ length: 100 }, (_, i) => put(path.join(dir, `s${String(i).padStart(3, '0')}.jpg`), Buffer.alloc(4096, 1 + i))),
      put(path.join(dir, 'big.bin'), Buffer.alloc(6_000_000, 7))
    ]
    const { q } = newQueue('q-d2')
    const looks: { at: number; eta: number | null; doneFiles: number }[] = []
    q.on('update', (s: TransferState) => {
      const b = s.batches[0]
      if (b?.status === 'running') looks.push({ at: Date.now(), eta: b.eta, doneFiles: b.doneFiles })
    })
    q.start()
    // v13: the limit is the queue's own (설정 > 전송), so the time left knows it: no byte is counted faster.
    await q.setLimits({ uploadMBps: 0.3 })
    // (rclone holds a limit of one direction at its network calls only; the test's cloud is a folder, so the same
    // limit is set for both directions here.)
    await fx.daemon.rc('core/bwlimit', { rate: '300k' })

    const end = await settled(q, q.enqueueUpload(sources, 'up-d2')[0].id, 80000)
    const endedAt = Date.now()
    await q.setLimits({ uploadMBps: null })

    expect([end.status, end.doneFiles]).toEqual(['done', 101])
    // Every value shown while more than 8 s were really left: at least half of what was left (a shown value is up to
    // 5 s old, so it is rather more than less).
    const shown = looks.filter((l) => l.eta !== null && endedAt - l.at > 8000)
    expect(shown.length).toBeGreaterThan(0)
    for (const l of shown) expect((l.eta as number) * 1000).toBeGreaterThan((endedAt - l.at) / 2)
    // And there were such values after the small files were through, with only the large one still going.
    expect(shown.some((l) => l.doneFiles >= 100)).toBe(true)
  }, 120000)

  it('D: an upload\'s bytes and files are counted as before (what the percent and the count read)', async () => {
    const dir = path.join(tmp, 'pc-d1')
    const sources = [put(path.join(dir, 'a.jpg'), 'a'), put(path.join(dir, 'b.jpg'), 'bb'), put(path.join(dir, 'c.jpg'), 'ccc')]
    const { q } = newQueue('q-d1')
    q.start()
    const up = await settled(q, q.enqueueUpload(sources, 'up-d1')[0].id)
    // The percent and the count are the batch's bytes and files, as before.
    expect([up.status, up.plannedFiles, up.doneFiles, up.plannedBytes, up.doneBytes]).toEqual(['done', 3, 3, 6, 6])
  }, 60000)
})

describe('v13 B: the performance level, files that differ in the date only, kept verdicts and pace.json', () => {
  /** An rc that records how each list copy was started. */
  function copiesRc(): { rc: RcCaller; copies: Record<string, unknown>[] } {
    const copies: Record<string, unknown>[] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'sync/copy') copies.push((params?._config ?? {}) as Record<string, unknown>)
      return fx.daemon.rc(p, params)
    }) as RcCaller
    return { rc, copies }
  }

  it('B3: one folder of small and large files is two list copies - the small ones at the level’s number, those of 8 MiB and more 4 at once', async () => {
    const dir = path.join(tmp, 'pc-v13-split')
    const sources = [
      put(path.join(dir, 'a.jpg'), 'a'),
      put(path.join(dir, 'b.jpg'), 'bb'),
      put(path.join(dir, 'film.mkv'), Buffer.alloc(8 * MiB, 3)),
      put(path.join(dir, 'just-under.bin'), Buffer.alloc(8 * MiB - 1, 4))
    ]
    for (const [level, small] of [['normal', 8], ['fast', 16], ['max', 32]] as const) {
      const { rc, copies } = copiesRc()
      const logs: string[] = []
      const { q } = newQueue(`q-v13-split-${level}`, { rc: () => rc, perf: () => level, log: (l) => logs.push(l) })
      q.start()
      const end = await settled(q, q.enqueueUpload(sources, `up-v13-split-${level}`)[0].id)
      expect([end.status, end.doneFiles]).toEqual(['done', 4])
      expect(copies.map((c) => c.Transfers)).toEqual([small, 4])
      // Uploads are never split into streams.
      expect(copies.every((c) => c.MultiThreadStreams === undefined)).toBe(true)
      expect(await vaultEntries(`up-v13-split-${level}`)).toEqual(['a.jpg', 'b.jpg', 'film.mkv', 'just-under.bin'])
      expect(logs.filter((l) => l.startsWith('전송 묶음 끝'))[0]).toMatch(new RegExp(`· 동시 ${small}$`))
    }
  }, 120000)

  it('B3: downloads - 8 / 16 / 16 small files at once, and 4 streams from 64 MiB at 빠르게 and 최대 only', async () => {
    await fx.inVault('dl-v13/a.jpg', 'a')
    await fx.inVault('dl-v13/b.jpg', 'bb')
    for (const [level, small, streams] of [['normal', 8, undefined], ['fast', 16, 4], ['max', 16, 4]] as const) {
      const { rc, copies } = copiesRc()
      const { q } = newQueue(`q-v13-dl-${level}`, { rc: () => rc, perf: () => level })
      q.start()
      const out = path.join(tmp, `pc-v13-dl-${level}`)
      fs.mkdirSync(out, { recursive: true })
      const end = await settled(q, q.enqueueDownload([{ path: 'dl-v13', isDir: true }], out)[0].id)
      expect(end.status).toBe('done')
      expect(copies.map((c) => [c.Transfers, c.MultiThreadStreams, c.MultiThreadCutoff])).toEqual([[small, streams, streams ? 64 * MiB : undefined]])
      expect(fs.readdirSync(path.join(out, 'dl-v13')).sort()).toEqual(['a.jpg', 'b.jpg'])
    }
  }, 120000)

  /** `count` files in `dir` and in the vault folder with the same names and sizes and another date; those in `differ` have other content. */
  async function dated(dir: string, vaultDir: string, count: number, differ: number[] = []): Promise<string[]> {
    const sources: string[] = []
    for (let i = 0; i < count; i++) {
      sources.push(put(path.join(dir, `f${i}.txt`), `content ${i}`, OLD))
      await fx.inVault(`${vaultDir}/f${i}.txt`, differ.includes(i) ? `CONTENT ${i}` : `content ${i}`, FIXED)
    }
    return sources
  }

  const asks = (): 'compare' | 'same' | { ask: { count: number; seconds: number } } => ({ ask: { count: 3, seconds: 150 } })

  it('B3: the question - the batch asks before it compares; 같은 파일로 보고 건너뛰기 sends only the new file and changes nothing else', async () => {
    const dir = path.join(tmp, 'pc-v13-same')
    const sources = [...(await dated(dir, 'up-v13-same', 3, [1])), put(path.join(dir, 'new.txt'), 'new')]
    const noCheck: ContentChecker = async () => {
      throw new Error('the content check must not run')
    }
    const { q, notified } = newQueue('q-v13-same', { check: noCheck, dateOnly: asks })
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-v13-same')
    const asked = await settled(q, b.id)
    expect([asked.status, asked.dateOnly, asked.conflicts]).toEqual(['asking', { count: 3, seconds: 150 }, undefined])
    expect(notified.at(-1)?.status).toBe('asking')
    // Nothing was sent, and the answer to the other question does not fit this one.
    expect(await vaultEntries('up-v13-same')).toEqual(['f0.txt', 'f1.txt', 'f2.txt'])
    q.answer(b.id, 'replace')
    expect(q.state.batches[0].status).toBe('asking')
    // Kept over a restart of the app, as any question is.
    q.stop()
    const again = newQueue('q-v13-same', { check: noCheck, dateOnly: asks }).q
    expect(again.state.batches[0]).toMatchObject({ status: 'asking', dateOnly: { count: 3, seconds: 150 } })
    again.start()
    again.answerDates(b.id, 'same')
    const end = await settled(again, b.id)
    expect([end.status, end.doneFiles, end.skipped, end.failed, end.dateOnly]).toEqual(['done', 1, 3, 0, undefined])
    // v13.7 (review M2): the batch says which of its skipped files were taken for the same without a comparison.
    expect(end.assumedSame).toBe(3)
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'q-v13-same.json'), 'utf8')).batches[0].assumedSame).toBe(3)
    expect(await vaultEntries('up-v13-same')).toEqual(['f0.txt', 'f1.txt', 'f2.txt', 'new.txt'])
    // The file whose content differed was neither overwritten nor deleted, on either side.
    expect(await vaultText('up-v13-same/f1.txt')).toBe('CONTENT 1')
    expect(fs.readFileSync(path.join(dir, 'f1.txt'), 'utf8')).toBe('content 1')
  }, 60000)

  it('B3: 내용까지 비교 compares, and the file that differs then asks the usual question; a kept verdict spares the next batch the comparison', async () => {
    const dir = path.join(tmp, 'pc-v13-cmp')
    const sources = await dated(dir, 'up-v13-cmp', 3, [1])
    const kept = new Map<string, boolean>()
    const key = (v: { localPath: string; vaultPath: string }): string => `${v.localPath}|${v.vaultPath}`
    const compared = { get: (v: { localPath: string; vaultPath: string }) => kept.get(key(v)), set: (v: { localPath: string; vaultPath: string }, same: boolean) => void kept.set(key(v), same) }
    let checks = 0
    const real = cryptcheckChecker(fx.daemon.rc, path.join(tmp, 'q-v13-cmp-check'))
    const check: ContentChecker = (...a) => {
      checks++
      return real(...a)
    }
    const { q } = newQueue('q-v13-cmp', { check, dateOnly: asks, compared })
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-v13-cmp')
    expect((await settled(q, b.id)).dateOnly).toEqual({ count: 3, seconds: 150 })
    expect(checks).toBe(0)
    q.answerDates(b.id, 'compare')
    const conflict = await settled(q, b.id)
    expect([conflict.status, conflict.dateOnly, conflict.conflicts]).toEqual(['asking', undefined, ['f1.txt']])
    expect([checks, kept.size]).toEqual([1, 3])
    q.answer(b.id, 'skip')
    const end = await settled(q, b.id)
    expect([end.status, end.skipped]).toEqual(['done', 3])
    // Compared, and one skipped on the answer: nothing was taken for the same without a comparison (v13.7).
    expect([end.assumedSame, end.policy, end.conflicts]).toEqual([undefined, 'skip', ['f1.txt']])
    expect(await vaultText('up-v13-cmp/f1.txt')).toBe('CONTENT 1')

    // The same files again: nothing is left to compare, so nothing is asked about dates and the check does not run.
    const [c] = q.enqueueUpload(sources, 'up-v13-cmp')
    const second = await settled(q, c.id)
    expect([second.status, second.dateOnly, second.conflicts, checks]).toEqual(['asking', undefined, ['f1.txt'], 1])
    q.cancel(c.id)
  }, 60000)

  it('B3: without a setting (or one that fails) every such file is compared, as before', async () => {
    const dir = path.join(tmp, 'pc-v13-def')
    const sources = await dated(dir, 'up-v13-def', 2)
    const { q } = newQueue('q-v13-def', {
      dateOnly: () => {
        throw new Error('no setting')
      }
    })
    q.start()
    const end = await settled(q, q.enqueueUpload(sources, 'up-v13-def')[0].id)
    expect([end.status, end.skipped, end.doneFiles]).toEqual(['done', 2, 0])
  }, 60000)

  it('B1: a batch that was sent to its end leaves what it learned in pace.json - numbers only; one that sent too little leaves nothing', async () => {
    const pacePath = path.join(tmp, 'q-v13-pace', 'pace.json')
    const { q } = newQueue('q-v13-pace', { pacePath })
    q.start()
    const quick = await settled(q, q.enqueueUpload([put(path.join(tmp, 'pc-v13-pace', 'one.txt'), 'one')], 'up-v13-pace')[0].id)
    expect(quick.status).toBe('done')
    expect(fs.existsSync(pacePath)).toBe(false)

    // About 35 s of one large file on a slow line (not a limit of the app's: a limited line teaches nothing about the line).
    await fx.daemon.rc('core/bwlimit', { rate: '256k' })
    const big = put(path.join(tmp, 'pc-v13-pace', 'secret-name.bin'), Buffer.alloc(9 * MiB, 9))
    const end = await settled(q, q.enqueueUpload([big], 'up-v13-pace')[0].id, 90000)
    await fx.daemon.rc('core/bwlimit', { rate: 'off' })
    expect(end.status).toBe('done')
    const text = fs.readFileSync(pacePath, 'utf8')
    expect(text).not.toContain('secret')
    const pace = JSON.parse(text) as { version: number; up: { perByte?: number }; down: { perByte?: number } }
    expect(pace.version).toBe(1)
    // Seconds per byte of the line it saw (0.25 MiB/s), part of the way from the default of 9.15 MiB/s.
    expect(typeof pace.up.perByte).toBe('number')
    expect(pace.up.perByte).toBeGreaterThan(1 / (9.15 * MiB))
    expect(pace.up.perByte).toBeLessThan(1 / (0.2 * MiB))
    expect(pace.down.perByte).toBeUndefined()
  }, 120000)

  it('B1: the line of a batch that took a while says how far the time left was off at 25, 50 and 75 % - numbers only', async () => {
    const logs: string[] = []
    const { q } = newQueue('q-v13-marks', { log: (l) => logs.push(l) })
    q.start()
    await q.setLimits({ uploadMBps: 0.25 })
    // (As in D above: the test's cloud is a folder, which only a limit of both directions holds.)
    await fx.daemon.rc('core/bwlimit', { rate: '256k' })
    const big = put(path.join(tmp, 'pc-v13-marks', 'secret-name.bin'), Buffer.alloc(6_500_000, 5))
    const end = await settled(q, q.enqueueUpload([big], 'up-v13-marks')[0].id, 90000)
    await q.setLimits({ uploadMBps: null })
    expect(end.status).toBe('done')
    const line = logs.filter((l) => l.startsWith('전송 묶음 끝'))[0]
    expect(line).toMatch(/· 동시 \d+ · 남은 시간 오차 (25% [+-]\d+% · )?50% [+-]\d+% · 75% [+-]\d+%$/)
    expect(line).not.toContain('secret')
    // With the limit known, the time left at half and at three quarters was within 25 % of the real one.
    for (const m of line.matchAll(/(50|75)% ([+-]\d+)%/g)) expect(Math.abs(Number(m[2]))).toBeLessThanOrEqual(25)
  }, 120000)

  it('B1: the content check shows its own time left', async () => {
    const dir = path.join(tmp, 'pc-v13-check')
    const sources = await dated(dir, 'up-v13-check', 3)
    const etas: (number | null | undefined)[] = []
    const { q } = newQueue('q-v13-check', { checkRate: () => 19 })
    q.on('update', (s: TransferState) => {
      const b = s.batches[0]
      if (b?.status === 'scanning' && b.checking) etas.push(b.checking.eta)
    })
    q.start()
    const end = await settled(q, q.enqueueUpload(sources, 'up-v13-check')[0].id)
    expect([end.status, end.checking]).toEqual(['done', undefined])
    expect(etas.length).toBeGreaterThan(0)
    // A number at every read; 3 pairs at 19 a second are well under a second.
    expect(etas.every((e) => typeof e === 'number' && e >= 0 && e < 5)).toBe(true)
  }, 60000)
})
