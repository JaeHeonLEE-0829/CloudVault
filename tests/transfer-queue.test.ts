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
import type { TransferBatch, TransferState } from '../src/shared/types'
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

const settled = (q: TransferQueue, id: string, ms?: number): Promise<TransferBatch> =>
  waitFor(q, id, (b) => ['done', 'failed', 'cancelled', 'asking'].includes(b.status), ms)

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

type VaultEntry = { Path: string; IsDir: boolean; ModTime: string }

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

    // A new queue on the same state file = the app started again.
    const second = newQueue('q12')
    second.q.start()
    const end = await settled(second.q, b.id)

    expect(end.status).toBe('done')
    expect(end.plannedFiles).toBe(7)
    expect(end.doneFiles).toBe(end.plannedFiles)
    expect(end.skipped).toBe(0)
    expect(end.failed).toBe(0)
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
    const lists: { file: string; lines: string[] }[] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'sync/copy') {
        const file = (params!._filter as { FilesFromRaw: string[] }).FilesFromRaw[0]
        lists.push({ file, lines: fs.readFileSync(file, 'utf8').split('\n') })
      }
      return fx.daemon.rc(p, params)
    }) as RcCaller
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

  it('start clears what an earlier run left in tmpDir', async () => {
    const tmpDir = path.join(tmp, 'q17-tmp')
    put(path.join(tmpDir, 'cryptcheck-leftover.conf'), '[gcrypt]')
    put(path.join(tmpDir, 'transfer-old-0.txt'), 'a.txt')
    const { q } = newQueue('q17')

    q.start()

    expect(fs.readdirSync(tmpDir)).toEqual([])
  })
})
