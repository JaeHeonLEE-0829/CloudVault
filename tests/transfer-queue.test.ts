// Transfer queue against a real `rclone rcd` with the fake cloud and vault of transfer-fixture.ts. The content
// check is the real cryptcheckChecker. What arrived is read back through rclone (the vault) or from the
// local folder (downloads).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import * as setup from '../src/main/setup'
import { TransferQueue, type TransferDeps } from '../src/main/transfer/queue'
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

/** An rc that records the ids of the copy jobs it starts. */
function jobRecordingRc(): { rc: RcCaller; jobs: number[] } {
  const jobs: number[] = []
  const rc = (async (p: string, params?: Record<string, unknown>) => {
    const r = await fx.daemon.rc(p, params)
    if (p === 'sync/copy' || p === 'operations/copyfile') jobs.push((r as { jobid: number }).jobid)
    return r
  }) as RcCaller
  return { rc, jobs }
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
    const { q, notified } = newQueue('q15', { rc: () => rc })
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

      const stopped = await Promise.race([
        first.q.stop().then(() => 'stopped'),
        new Promise((r) => setTimeout(() => r('still waiting'), 2000))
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
    // The bytes shown never run ahead of the files: at most the 4 files in flight (buildCopy's Transfers)
    // can have bytes counted before they are done.
    for (const [doneFiles, doneBytes] of midway) expect(doneBytes).toBeLessThanOrEqual((doneFiles + 4) * SIZE)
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
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'q30.json'), 'utf8')) as TransferState
    expect(saved.batches.map((y) => [y.id, y.policy])).toEqual([
      [bb.id, undefined],
      [ba.id, 'skip'],
      [bx.id, 'skip']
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
})
