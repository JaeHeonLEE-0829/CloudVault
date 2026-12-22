// v13.7: the archive jobs (extractJobs.ts) with the shipped 7z.exe, a vault that is a folder of the OS temp folder, and a
// transfer queue the test moves by hand. Gates hold a step so that [멈추기] or the app's end can meet it there.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ExtractJobs, planJobs, type ExtractDeps, type FolderEntry, type SevenZipLike } from '../src/main/archive/extractJobs'
import { SevenZip, SEVEN_ZIP_SHA256, TOOL_CHANGED, type ExtractOutcome, type Handle } from '../src/main/archive/sevenZip'
import { collisionText, CUT_OFF, diskLowText, KEPT, keptSummary, roomText, SUMMARY, unsafeText } from '../src/main/archive/archiveRules'
import type { Procs, ProcInfo } from '../src/main/archive/procs'
import type { Volume } from '../src/main/archive/receive'
import { formBatches } from '../src/main/transfer/batches'
import type { ExtractJob, ExtractRequest, ExtractSaveNote, TransferBatch } from '../src/shared/types'
import { makeArchive, rar4, rar4Split, rawZip, run7z, TOOL_DIR } from './helpers/archives'

let root: string
let fx: string
const ENC_PW = '비밀 번호123'
const HDR_PW = '한글암호'

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'cv-extract-'))
  fx = path.join(root, 'fx')
  const src = path.join(fx, 'src')
  mkdirSync(path.join(src, 'top', 'sub'), { recursive: true })
  writeFileSync(path.join(src, 'top', 'a.txt'), 'hello')
  writeFileSync(path.join(src, 'top', 'sub', 'b.txt'), 'world')
  writeFileSync(path.join(src, 'top', '한글 이름.txt'), '안녕')
  mkdirSync(path.join(src, 'loose', 'd'), { recursive: true })
  writeFileSync(path.join(src, 'loose', 'one.txt'), '1')
  writeFileSync(path.join(src, 'loose', 'd', 'two.txt'), '2')
  await makeArchive(src, path.join(fx, 'plain.zip'), ['top'])
  await makeArchive(path.join(src, 'loose'), path.join(fx, 'loose.7z'), ['one.txt', 'd'])
  await makeArchive(src, path.join(fx, 'enc.7z'), ['top'], { password: ENC_PW })
  await makeArchive(src, path.join(fx, 'hdr.7z'), ['top'], { password: HDR_PW, headers: true })
  writeFileSync(path.join(src, 'r.bin'), Buffer.from(Array.from({ length: 250_000 }, (_, i) => (i * 7919 + (i >> 3)) % 251)))
  await makeArchive(src, path.join(fx, 'split.7z'), ['r.bin'], { volume: '100k', level: 0 })
  writeFileSync(path.join(fx, 'evil.zip'), rawZip([{ name: 'ok.txt', data: 'ok' }, { name: '..\\x.txt' }, { name: 'a/../../y.txt' }, { name: '/abs.txt' }, { name: 'C:\\z.txt' }]))
  writeFileSync(path.join(fx, 'empty.zip'), rawZip([]))
  // Review M1: a Linux-made zip with two names that differ in letter case only, and one that lists a path twice.
  writeFileSync(path.join(fx, 'case.zip'), rawZip([{ name: 'inc/xt_DSCP.h', data: 'upper' }, { name: 'inc/xt_dscp.h', data: 'lower!' }, { name: 'inc/ok.h', data: 'ok' }]))
  writeFileSync(path.join(fx, 'dup.zip'), rawZip([{ name: 'd/same.txt', data: 'first' }, { name: 'd/same.txt', data: 'second!' }]))
  // Review note 13: a zip whose `top/ln` is a Unix link out of the folder, then a file written "through" it.
  writeFileSync(path.join(fx, 'link.zip'), symlinkZip())
  writeFileSync(path.join(fx, 'linkonly.zip'), symlinkZip(false))
  // The same loose content under another archive name of the same base (review S2).
  await makeArchive(path.join(src, 'loose'), path.join(fx, 'loose.zip'), ['one.txt', 'd'])
  // Two top entries whose names differ only in their Unicode form: the queue makes two batches of them.
  mkdirSync(path.join(src, 'forms'))
  writeFileSync(path.join(src, 'forms', '한글.txt'.normalize('NFC')), 'nfc')
  writeFileSync(path.join(src, 'forms', '한글.txt'.normalize('NFD')), 'nfd')
  await makeArchive(path.join(src, 'forms'), path.join(fx, 'forms.7z'), ['한글.txt'.normalize('NFC'), '한글.txt'.normalize('NFD')])
  writeFileSync(path.join(fx, 'one.rar'), rar4([{ name: 'top\\a.txt', data: 'hello rar' }, { name: 'top\\b.txt', data: 'second' }]))
  const [o1, o2] = rar4Split('big.txt', RAR_TEXT, false)
  writeFileSync(path.join(fx, 'old.rar'), o1)
  writeFileSync(path.join(fx, 'old.r00'), o2)
  const [n1, n2] = rar4Split('big.txt', RAR_TEXT, true)
  writeFileSync(path.join(fx, 'new.part01.rar'), n1)
  writeFileSync(path.join(fx, 'new.part02.rar'), n2)
  // An old zip whose name `한글.txt` is in code page 949 (한 C7D1, 글 B1DB), without the UTF-8 flag.
  writeFileSync(path.join(fx, 'cp949.zip'), rawZip([{ name: Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x2e, 0x74, 0x78, 0x74]), data: 'k' }]))
}, 60_000)
const RAR_TEXT = '0123456789abcdefghij'.repeat(5)

afterAll(() => rmSync(root, { recursive: true, force: true }))

/**
 * A zip with a Unix symbolic link entry (`top/ln` → `../../escaped`) and an ordinary file; `through`: also a file
 * written "through" the link (`top/ln/x.txt`).
 */
function symlinkZip(through = true): Buffer {
  const entries = [
    { name: 'top/', mode: 0o040755, data: '' },
    { name: 'top/ln', mode: 0o120777, data: '../../escaped' },
    ...(through ? [{ name: 'top/ln/x.txt', mode: 0o100644, data: 'through the link' }] : []),
    { name: 'top/ok.txt', mode: 0o100644, data: 'ok' }
  ]
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const data = Buffer.from(e.data)
    const crc = crc32(data) >>> 0
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0)
    l.writeUInt16LE(20, 4)
    l.writeUInt16LE(0x5a21, 12)
    l.writeUInt32LE(crc, 14)
    l.writeUInt32LE(data.length, 18)
    l.writeUInt32LE(data.length, 22)
    l.writeUInt16LE(name.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE((3 << 8) | 30, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x5a21, 14)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(data.length, 24)
    c.writeUInt16LE(name.length, 28)
    c.writeUInt32LE(e.mode * 0x10000, 38)
    c.writeUInt32LE(offset, 42)
    locals.push(l, name, data)
    centrals.push(c, name)
    offset += 30 + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const until = async (ok: () => boolean, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

class Gate {
  reached: Promise<void>
  opened: Promise<void>
  private hitR!: () => void
  private openR!: () => void
  constructor() {
    this.reached = new Promise((r) => (this.hitR = r))
    this.opened = new Promise((r) => (this.openR = r))
  }
  hit(): void {
    this.hitR()
  }
  open(): void {
    this.openR()
  }
}
type Gates = Partial<Record<'receive' | 'list' | 'test' | 'extract', Gate>>

/**
 * The real wrapper, with a gate before each kind of run: the run starts only once the test opens it (a gated run tells
 * a made-up process id first, as a started 7-Zip does). `after.extract` may change what an extraction left and said.
 */
function gated(real: SevenZip, gates: Gates, calls: string[], after: { extract?: (out: string, r: ExtractOutcome) => ExtractOutcome } = {}): SevenZipLike {
  const wrap = <T>(name: 'list' | 'test' | 'extract', make: () => Handle<T>, stopped: T, onSpawn?: (pid: number) => void): Handle<T> => {
    calls.push(name)
    const g = gates[name]
    if (!g) return make()
    let inner: Handle<T> | null = null
    let stop = false
    const result = (async (): Promise<T> => {
      onSpawn?.(4242)
      g.hit()
      await g.opened
      if (stop) return stopped
      inner = make()
      return inner.result
    })()
    return {
      result,
      stop: async () => {
        stop = true
        g.open()
        await inner?.stop()
      }
    }
  }
  return {
    verify: () => real.verify(),
    list: (a, o) => wrap('list', () => real.list(a, o), { kind: 'stopped' }, o.onSpawn),
    test: (a, o) => wrap('test', () => real.test(a, o), { kind: 'stopped' }, o.onSpawn),
    extract: (a, out, o) =>
      wrap(
        'extract',
        () => {
          const h = real.extract(a, out, o)
          return after.extract ? { result: h.result.then((r) => after.extract!(out, r)), stop: h.stop } : h
        },
        { kind: 'stopped' },
        o.onSpawn
      )
  }
}

let n = 0
/** Files under the picked paths, as a pre-check counts them. */
function filesUnder(paths: readonly string[]): number {
  let count = 0
  for (const p of paths) {
    const st = lstatSync(p)
    if (st.isDirectory()) count += filesUnder(readdirSync(p).map((x) => path.join(p, x)))
    else count++
  }
  return count
}

/**
 * The transfer queue as the jobs see it; every change tells the jobs at once (as the queue's 'update' does). Batches
 * are formed as the queue forms them (formBatches: names that pair go apart), each with the files under its sources as
 * planned. A batch set 'done' without its numbers gets them as the queue would: sent = planned - skipped - failed.
 */
class FakeQueue {
  batches = new Map<string, TransferBatch>()
  enqueued: { id: string; paths: string[]; folder: string }[] = []
  cancels: string[] = []
  unread = false
  onChange: () => void = () => undefined
  /** `split`: one batch per picked item (to have several batches of one job without names that pair). */
  constructor(private readonly split = false) {}
  enqueueUpload(paths: string[], folder: string): string[] {
    const made = this.split
      ? paths.flatMap((p) => formBatches('up', [p], folder, (x) => path.basename(x), Date.now(), () => `b${++n}`))
      : formBatches('up', paths, folder, (p) => path.basename(p), Date.now(), () => `b${++n}`)
    for (const b of made) {
      b.plannedFiles = filesUnder(b.sources)
      this.batches.set(b.id, b)
      this.enqueued.push({ id: b.id, paths: b.sources, folder })
    }
    this.onChange()
    return made.map((b) => b.id)
  }
  batch(id: string): TransferBatch | undefined {
    return this.batches.get(id)
  }
  /** As index.ts: unfinished batches and failed ones (review pass 2, N5: [다시 시도] would still put their items there). */
  uploadsInto(folder: string): string[] {
    return [...this.batches.values()]
      .filter((b) => b.target === folder && ['waiting', 'scanning', 'asking', 'running', 'failed'].includes(b.status))
      .flatMap((b) => b.sources.map((s) => path.basename(s)))
  }
  cancel(id: string): void {
    this.cancels.push(id)
    const b = this.batches.get(id)
    if (!b) return
    if (b.status === 'waiting') this.batches.delete(id)
    else if (b.status === 'asking') b.status = 'cancelled'
    else if (b.status === 'running' || b.status === 'scanning') b.stopping = true
    this.onChange()
  }
  set(id: string, patch: Partial<TransferBatch>): void {
    const b = this.batches.get(id) as TransferBatch
    Object.assign(b, patch)
    if (patch.status === 'done' && patch.doneFiles === undefined) b.doneFiles = Math.max(0, b.plannedFiles - b.skipped - b.failed)
    this.onChange()
  }
}

type Pw = { id: string; password: string }

function harness(
  o: {
    gates?: Gates
    free?: number | (() => number)
    margin?: number
    hashes?: Record<string, string>
    saved?: Pw[]
    canSave?: boolean
    saveNote?: ExtractSaveNote
    profile?: string
    vault?: string
    queue?: FakeQueue
    after?: { extract?: (out: string, r: ExtractOutcome) => ExtractOutcome }
    procs?: Procs
    receiveError?: Error
    noUploadsInto?: boolean
  } = {}
) {
  const profile = o.profile ?? mkdtempSync(path.join(root, 'p-'))
  const vault = o.vault ?? mkdtempSync(path.join(root, 'v-'))
  mkdirSync(path.join(vault, 'docs'), { recursive: true })
  const queue = o.queue ?? new FakeQueue()
  const gates = o.gates ?? {}
  const calls: string[] = []
  const trash: string[][] = []
  const received: Volume[][] = []
  const logs: string[] = []
  const asked: string[] = []
  const used: string[] = []
  const added: { label: string; password: string }[] = []
  const emptied: string[] = []
  const saved = o.saved ?? []
  const deps: ExtractDeps = {
    profile,
    settleMs: 0,
    diskPollMs: 20,
    sevenZip: gated(new SevenZip({ dir: TOOL_DIR, ...(o.hashes ? { hashes: o.hashes } : {}) }), gates, calls, o.after),
    passwords: {
      canSave: () => o.canSave ?? true,
      count: () => saved.length,
      candidates: () => saved,
      used: (id) => void used.push(id),
      trySave: (label, password) => {
        added.push({ label, password })
        return o.saveNote ?? 'saved'
      }
    },
    ...(o.procs ? { procs: o.procs, toolExe: path.join(TOOL_DIR, '7z.exe') } : {}),
    vault: {
      list: async (folder) =>
        readdirSync(path.join(vault, folder)).map((name): FolderEntry => {
          const st = statSync(path.join(vault, folder, name))
          return { name, isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modTime: st.mtime.toISOString() }
        }),
      receive: async (r) => {
        received.push(r.volumes)
        if (o.receiveError) throw o.receiveError
        if (gates.receive) {
          gates.receive.hit()
          await gates.receive.opened
        }
        let got = 0
        for (const v of r.volumes) {
          if (r.stopped()) return 'stopped'
          copyFileSync(path.join(vault, v.path), path.join(r.dir, v.local))
          got += v.size
          r.onBytes(got, 1000)
        }
        return r.stopped() ? 'stopped' : 'done'
      },
      trash: async (paths) => {
        trash.push(paths)
        return null
      },
      // As rclone's rmdir: only a folder that holds nothing goes.
      removeEmptyFolder: async (p) => {
        emptied.push(p)
        const dir = path.join(vault, p)
        if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir)
      }
    },
    queue: {
      enqueueUpload: (p, f) => queue.enqueueUpload(p, f),
      batch: (id) => queue.batch(id),
      cancel: (id) => queue.cancel(id),
      unreadable: () => queue.unread,
      ...(o.noUploadsInto ? {} : { uploadsInto: (f: string) => queue.uploadsInto(f) })
    },
    disk: { free: () => (typeof o.free === 'function' ? o.free() : (o.free ?? 1e15)), drive: () => 'C:', margin: o.margin ?? 0 },
    log: (l) => void logs.push(l),
    asked: (j) => void asked.push(j.id)
  }
  const jobs = new ExtractJobs(deps)
  queue.onChange = () => jobs.queueChanged()
  const put = (name: string, folder = 'docs'): string => {
    copyFileSync(path.join(fx, name), path.join(vault, folder, name))
    return `${folder}/${name}`
  }
  /** Job ids in the order the test queued them (or found them at a restart). */
  const order: string[] = []
  const go = async (names: string[], req: Partial<ExtractRequest> = {}): Promise<ExtractJob[]> => {
    const plan = planJobs(names.map((x) => `docs/${x}`), await deps.vault.list('docs'))
    if ('refusal' in plan) throw new Error(plan.refusal)
    const before = new Set(jobs.list().map((j) => j.id))
    const list = jobs.add(plan.planned, { afterwards: req.afterwards ?? 'keep', wrap: req.wrap ?? 'archive', wrapName: req.wrapName, codepage: req.codepage ?? 'auto' })
    for (const j of [...list].sort((a, b) => a.createdAt - b.createdAt)) if (!before.has(j.id) && !order.includes(j.id)) order.push(j.id)
    return list
  }
  const ids = (): string[] => {
    for (const j of [...jobs.list()].sort((a, b) => a.createdAt - b.createdAt)) if (!order.includes(j.id)) order.push(j.id)
    return order
  }
  const job = (i = 0): ExtractJob => jobs.list().find((j) => j.id === ids()[i]) as ExtractJob
  const tmpOf = (i = 0): string => path.join(profile, 'extract-tmp', ids()[i])
  return { jobs, deps, queue, profile, vault, calls, trash, received, logs, asked, used, added, emptied, put, go, job, tmpOf, ids }
}

type H = ReturnType<typeof harness>
const uploading = (h: H, i = 0) => until(() => h.job(i)?.phase === 'upload' && h.job(i)?.status === 'running')
const ended = (h: H, i = 0) => until(() => ['done', 'kept', 'failed', 'stopped'].includes(h.job(i)?.status as string))
const lastBatch = (h: H) => h.queue.enqueued[h.queue.enqueued.length - 1]
const archiveUntouched = (h: H, rel: string, before: { size: number; mtimeMs: number }) => {
  const st = statSync(path.join(h.vault, rel))
  expect([st.size, st.mtimeMs]).toEqual([before.size, before.mtimeMs])
}
const statOf = (h: H, rel: string) => {
  const st = statSync(path.join(h.vault, rel))
  return { size: st.size, mtimeMs: st.mtimeMs }
}

describe('shapes and names', () => {
  it('one top folder goes up as it is; all done → the archive to the trash, the temp folder gone', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await uploading(h)
    const b = lastBatch(h)
    expect(b.folder).toBe('docs')
    expect(b.paths).toEqual([path.join(h.tmpOf(), 'o', 'top')])
    expect(readFileSync(path.join(b.paths[0], '한글 이름.txt'), 'utf8')).toBe('안녕')
    expect(h.job().upload).toEqual({ shape: 'folder', name: 'top', renamed: false })
    expect(h.job().files).toBe(3)
    expect(h.received[0]).toEqual([{ path: 'docs/plain.zip', local: 'a.zip', size: statSync(path.join(h.vault, 'docs/plain.zip')).size }])
    h.queue.set(b.id, { status: 'running' })
    expect(h.job().status).toBe('running')
    h.queue.set(b.id, { status: 'done', doneFiles: 3, plannedFiles: 3 })
    await ended(h)
    expect(h.job().status).toBe('done')
    expect(h.job().summary).toBe('풀었습니다 · 파일 3개 · 압축 파일은 휴지통으로 보내도록 예약했습니다 (되돌리거나 그 전에 앱을 끄면 남습니다)')
    expect(h.job().trashed).toBe(true)
    expect(h.trash).toEqual([['docs/plain.zip']])
    expect(existsSync(h.tmpOf())).toBe(false)
  })

  it('kept when 남겨 두기: no trash call', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await uploading(h)
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)
    expect(h.job().summary).toBe('풀었습니다 · 파일 3개')
    expect(h.trash).toEqual([])
  })

  it('a top folder whose name the vault folder has gets the next free 이름 (n)', async () => {
    const h = harness()
    await h.jobs.start()
    mkdirSync(path.join(h.vault, 'docs', 'top'))
    mkdirSync(path.join(h.vault, 'docs', 'TOP (1)'))
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await uploading(h)
    expect(h.job().upload).toEqual({ shape: 'folder', name: 'top (2)', renamed: true })
    expect(lastBatch(h).paths).toEqual([path.join(h.tmpOf(), 'o', 'top (2)')])
    expect(existsSync(path.join(lastBatch(h).paths[0], 'sub', 'b.txt'))).toBe(true)
  })

  it('a loose top level is wrapped in a folder named after the archive (taken → (1)), or by the typed name', async () => {
    const h = harness()
    await h.jobs.start()
    mkdirSync(path.join(h.vault, 'docs', 'loose'))
    h.put('loose.7z')
    await h.go(['loose.7z'])
    await uploading(h)
    expect(h.job().upload).toEqual({ shape: 'wrapped', name: 'loose (1)', renamed: true })
    const p = lastBatch(h).paths
    expect(p).toEqual([path.join(h.tmpOf(), 'w', 'loose (1)')])
    expect(readdirSync(p[0]).sort()).toEqual(['d', 'one.txt'])
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)

    await h.go(['loose.7z'], { wrap: 'typed', wrapName: '내 폴더?' })
    await uploading(h, 1)
    expect(h.job(1).upload).toEqual({ shape: 'wrapped', name: '내 폴더?', renamed: false })
    // A name Windows does not allow is written as rclone writes it, so it arrives in the vault as typed.
    expect(lastBatch(h).paths).toEqual([path.join(h.tmpOf(1), 'w', `내 폴더${String.fromCharCode(0xff1f)}`)])
  })

  it('그대로 풀기: the top entries go straight into the folder', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('loose.7z')
    await h.go(['loose.7z'], { wrap: 'none' })
    await uploading(h)
    expect(h.job().upload).toEqual({ shape: 'loose', name: 'd', renamed: false })
    expect(lastBatch(h).paths).toEqual([path.join(h.tmpOf(), 'o', 'd'), path.join(h.tmpOf(), 'o', 'one.txt')])
  })

  it('a split set: every volume received under its temp name, extracted from the first', async () => {
    const h = harness()
    await h.jobs.start()
    const parts = readdirSync(fx).filter((x) => x.startsWith('split.7z.'))
    for (const p of parts) h.put(p)
    await h.go(['split.7z.001'])
    await uploading(h)
    expect(h.received[0].map((v) => v.local)).toEqual(parts.map((p) => p.replace('split', 'a')))
    expect(h.job().volumes).toBe(parts.length)
    // One file at the top: wrapped in a folder named after the set.
    expect(h.job().upload).toEqual({ shape: 'wrapped', name: 'split', renamed: false })
    expect(statSync(path.join(lastBatch(h).paths[0], 'r.bin')).size).toBe(250_000)
  })

  it('rar: a single archive, and both numberings of a set (x.rar + x.r00, x.part01.rar + x.part02.rar)', async () => {
    const h = harness()
    await h.jobs.start()
    for (const f of ['one.rar', 'old.rar', 'old.r00', 'new.part01.rar', 'new.part02.rar']) h.put(f)
    await h.go(['one.rar'], { afterwards: 'trash' })
    await uploading(h)
    expect(h.job().upload).toEqual({ shape: 'folder', name: 'top', renamed: false })
    expect(readFileSync(path.join(lastBatch(h).paths[0], 'a.txt'), 'utf8')).toBe('hello rar')
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)
    for (const [i, first, locals] of [
      [1, 'old.rar', ['a.rar', 'a.r00']],
      [2, 'new.part01.rar', ['a.part01.rar', 'a.part02.rar']]
    ] as const) {
      await h.go([first], { afterwards: 'trash' })
      await uploading(h, i)
      expect(h.received[i].map((v) => v.local)).toEqual(locals)
      expect(h.job(i).upload).toEqual({ shape: 'wrapped', name: first.startsWith('old') ? 'old' : 'new', renamed: false })
      expect(readFileSync(path.join(lastBatch(h).paths[0], 'big.txt'), 'utf8')).toBe(RAR_TEXT)
      h.queue.set(lastBatch(h).id, { status: 'done' })
      await ended(h, i)
    }
    // Every volume of a set goes to the trash with it.
    expect(h.trash).toEqual([['docs/one.rar'], ['docs/old.rar', 'docs/old.r00'], ['docs/new.part01.rar', 'docs/new.part02.rar']])
  })

  it('파일 이름 글자: the code page goes to 7-Zip for a zip (and is left out for a 7z, which would refuse it)', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('cp949.zip')
    h.put('loose.7z')
    await h.go(['cp949.zip'], { codepage: 'ko', wrap: 'none' })
    await uploading(h)
    expect(lastBatch(h).paths).toEqual([path.join(h.tmpOf(), 'o', '한글.txt')])
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)
    await h.go(['loose.7z'], { codepage: 'ja' })
    await uploading(h, 1)
    expect(h.job(1).upload?.shape).toBe('wrapped')
  })

  it('an empty archive: nothing goes up, the archive stays', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('empty.zip')
    await h.go(['empty.zip'], { afterwards: 'trash' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'done', summary: SUMMARY.empty })
    expect(h.queue.enqueued).toEqual([])
    expect(h.trash).toEqual([])
    expect(existsSync(h.tmpOf())).toBe(false)
  })

  it('planJobs refuses a missing volume and an archive that is not there', () => {
    const e = (name: string): FolderEntry => ({ name, isDir: false, size: 1, modTime: 't' })
    expect(planJobs(['d/x.7z.001'], [e('x.7z.001'), e('x.7z.003')])).toEqual({ refusal: '분할 압축의 일부가 없습니다: x.7z.002' })
    expect(planJobs(['d/y.zip'], [e('x.zip')])).toEqual({ refusal: '보관함에서 찾지 못했습니다: y.zip' })
  })
})

describe('refusals before anything is extracted', () => {
  it('the crafted traversal zip fails at the listing; 7-Zip never extracts it', async () => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('evil.zip')
    const before = statOf(h, rel)
    await h.go(['evil.zip'], { afterwards: 'trash' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', phase: 'check', summary: unsafeText(4) })
    expect(h.calls).toEqual(['list'])
    expect(existsSync(h.tmpOf())).toBe(false)
    archiveUntouched(h, rel, before)
  })

  it('too little room for the archive: refused before the download, with the room in the sentence', async () => {
    const GB = 1024 ** 3
    const h = harness({ free: 1.5 * GB, margin: 2 * GB })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await ended(h)
    expect(h.job().status).toBe('failed')
    expect(h.job().summary).toMatch(/^C: 드라이브에 빈 공간이 부족해 받지 않았습니다 \(필요 2\.0GB, 남은 공간 1\.5GB\)\.$/)
    expect(h.received).toEqual([])
  })

  it('a tampered tool refuses the job before anything is downloaded', async () => {
    const h = harness({ hashes: { '7z.exe': 'f'.repeat(64), '7z.dll': SEVEN_ZIP_SHA256['7z.dll'] } })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: TOOL_CHANGED })
    expect(h.received).toEqual([])
    expect(h.calls).toEqual([])
  })

  it('one archive at a time: a second request for the same archive is refused', async () => {
    const gates: Gates = { receive: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await expect(h.go(['plain.zip'])).rejects.toThrow('이미 풀고 있는 압축 파일입니다: plain.zip')
    gates.receive!.open()
    await uploading(h)
  })
})

describe('passwords', () => {
  it('a saved password that fits is used without asking (most recent first); nothing of it is logged', async () => {
    const h = harness({ saved: [{ id: 'w', password: 'wrong one' }, { id: 'r', password: ENC_PW }] })
    await h.jobs.start()
    h.put('enc.7z')
    await h.go(['enc.7z'])
    await uploading(h)
    expect(h.used).toEqual(['r'])
    expect(h.asked).toEqual([])
    expect(h.job().encrypted).toBe(true)
    expect(h.logs).toContain('저장된 암호 2개 중 맞는 것 있음')
    expect(h.logs.join('\n')).not.toContain(ENC_PW)
    expect(readFileSync(path.join(lastBatch(h).paths[0], 'a.txt'), 'utf8')).toBe('hello')
  })

  it('none fits: the job asks; wrong → wrong (asks again); right → goes on, saved when asked', async () => {
    const h = harness({ saved: [{ id: 'w', password: 'nope' }] })
    await h.jobs.start()
    h.put('enc.7z')
    await h.go(['enc.7z'])
    await until(() => h.job().status === 'asking')
    expect(h.job()).toMatchObject({ phase: 'password', ask: { wrong: false, canSave: true } })
    expect(h.asked).toHaveLength(1)
    expect(h.logs).toContain('저장된 암호 1개 중 맞는 것 없음')
    expect(await h.jobs.answer({ id: h.job().id, password: '비밀번호123' })).toEqual({ ok: false, reason: 'wrong' })
    expect(h.job()).toMatchObject({ status: 'asking', ask: { wrong: true } })
    expect(h.job().ask?.checking).toBeUndefined()
    expect(await h.jobs.answer({ id: 'zzzzzz', password: ENC_PW })).toEqual({ ok: false, reason: 'gone' })
    expect(await h.jobs.answer({ id: h.job().id, password: ENC_PW, save: true, label: '' })).toEqual({ ok: true, saveNote: 'saved' })
    expect(h.added).toEqual([{ label: 'enc', password: ENC_PW }])
    await uploading(h)
    expect(h.job().ask).toBeUndefined()
    expect(h.job().saveNote).toBe('saved')
    // Nothing the screens get, nor the jobs file, holds the password.
    expect(JSON.stringify(h.jobs.list())).not.toContain(ENC_PW)
    expect(readFileSync(path.join(h.profile, 'extract-jobs.json'), 'utf8')).not.toContain(ENC_PW)
  })

  it('encrypted names: asked before the listing; a Korean password; the Korean names arrive', async () => {
    const h = harness({ canSave: false })
    await h.jobs.start()
    h.put('hdr.7z')
    await h.go(['hdr.7z'])
    await until(() => h.job().status === 'asking')
    expect(h.job()).toMatchObject({ phase: 'password', ask: { wrong: false, canSave: false } })
    expect(h.job().files).toBeUndefined()
    expect(await h.jobs.answer({ id: h.job().id, password: '한국암호' })).toEqual({ ok: false, reason: 'wrong' })
    expect(await h.jobs.answer({ id: h.job().id, password: HDR_PW })).toEqual({ ok: true })
    await uploading(h)
    expect(h.job().files).toBe(3)
    expect(readFileSync(path.join(lastBatch(h).paths[0], '한글 이름.txt'), 'utf8')).toBe('안녕')
  })

  it('[이 압축은 건너뛰기]: stopped, temp gone, the archive untouched', async () => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('enc.7z')
    const before = statOf(h, rel)
    await h.go(['enc.7z'], { afterwards: 'trash' })
    await until(() => h.job().status === 'asking')
    expect(await h.jobs.answer({ id: h.job().id, skip: true })).toEqual({ ok: true, skipped: true })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'stopped', summary: SUMMARY.skipped })
    expect(existsSync(h.tmpOf())).toBe(false)
    expect(h.trash).toEqual([])
    archiveUntouched(h, rel, before)
  })
})

describe('[멈추기] in each step: no temp folder left, the archive never touched', () => {
  const stopAt = async (step: 'receive' | 'list' | 'extract' | 'asking') => {
    const gates: Gates = step === 'asking' ? {} : { [step]: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    const rel = h.put(step === 'asking' ? 'enc.7z' : 'plain.zip')
    const before = statOf(h, rel)
    await h.go([path.basename(rel)], { afterwards: 'trash' })
    if (step === 'asking') await until(() => h.job().status === 'asking')
    else await gates[step]!.reached
    expect(existsSync(h.tmpOf())).toBe(true)
    expect(h.jobs.stop(h.job().id)).toBe(true)
    expect(h.job().status).toBe('stopping')
    // A step that was held goes on only to find it was stopped.
    gates[step as 'receive']?.open()
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'stopped', summary: SUMMARY.stopped })
    expect(existsSync(h.tmpOf())).toBe(false)
    expect(h.trash).toEqual([])
    expect(h.queue.enqueued).toEqual([])
    archiveUntouched(h, rel, before)
  }
  it('받는 중', () => stopAt('receive'))
  it('확인 중', () => stopAt('list'))
  it('암호 (asking)', () => stopAt('asking'))
  it('푸는 중', () => stopAt('extract'))

  it('기다리는 중: a queued job ends at once; the running one is not touched', async () => {
    const gates: Gates = { receive: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put('plain.zip')
    h.put('loose.7z')
    await h.go(['plain.zip', 'loose.7z'])
    await gates.receive!.reached
    expect(h.jobs.list().map((j) => j.status)).toEqual(['running', 'waiting'])
    expect(h.jobs.stop(h.ids()[1])).toBe(true)
    expect(h.job(1)).toMatchObject({ status: 'stopped', summary: SUMMARY.stopped })
    gates.receive!.open()
    await uploading(h)
    expect(h.received).toHaveLength(1)
  })

  it('올리는 중: the batches not done are cancelled; once none runs the temp folder goes; what arrived stays', async () => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('plain.zip')
    const before = statOf(h, rel)
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await uploading(h)
    const b = lastBatch(h)
    h.queue.set(b.id, { status: 'running', doneFiles: 1 })
    h.jobs.stop(h.job().id)
    expect(h.queue.cancels).toEqual([b.id])
    expect(h.job().status).toBe('stopping')
    // Still sending: the temp folder must stay until the batch's job has stopped.
    expect(existsSync(h.tmpOf())).toBe(true)
    h.queue.set(b.id, { status: 'cancelled', stopping: undefined })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'stopped', summary: SUMMARY.stoppedArrived })
    expect(existsSync(h.tmpOf())).toBe(false)
    expect(h.trash).toEqual([])
    archiveUntouched(h, rel, before)
  })

  it('an unknown or ended job is not stopped', async () => {
    const h = harness()
    await h.jobs.start()
    expect(h.jobs.stop('nope00')).toBe(false)
  })
})

describe('the trash only when every batch is done', () => {
  const upTo = async (afterwards: 'trash' | 'keep' = 'trash') => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('plain.zip')
    const before = statOf(h, rel)
    await h.go(['plain.zip'], { afterwards })
    await uploading(h)
    return { h, rel, before, b: lastBatch(h) }
  }

  it('a failed batch: the archive stays; the temp folder waits for [다시 시도], and goes once the batch leaves', async () => {
    const { h, rel, before, b } = await upTo()
    h.queue.set(b.id, { status: 'failed', failed: 1 })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: SUMMARY.upload.failed })
    expect(h.trash).toEqual([])
    expect(existsSync(h.tmpOf())).toBe(true)
    // Tried again and done: the files are there now, the archive still stays.
    h.queue.set(b.id, { status: 'waiting', failed: 0 })
    expect(existsSync(h.tmpOf())).toBe(true)
    h.queue.set(b.id, { status: 'done' })
    await until(() => !existsSync(h.tmpOf()))
    expect(h.job().status).toBe('failed')
    // Nothing is left to try again: the row no longer offers it.
    await until(() => h.job().summary === SUMMARY.upload.retried)
    expect(h.trash).toEqual([])
    archiveUntouched(h, rel, before)
  })

  it('a failed batch cleared from the list takes the temp folder with it (also after the job was cleared)', async () => {
    const { h, b } = await upTo()
    h.queue.set(b.id, { status: 'failed', failed: 1 })
    await ended(h)
    const tmp = h.tmpOf()
    h.jobs.clearFinished()
    expect(h.jobs.list()).toEqual([])
    expect(existsSync(tmp)).toBe(true)
    h.queue.batches.delete(b.id)
    h.queue.onChange()
    await until(() => !existsSync(tmp))
    // Written once the folder is gone.
    await until(() => JSON.parse(readFileSync(path.join(h.profile, 'extract-jobs.json'), 'utf8')).jobs.length === 0)
  })

  it('a cancelled batch: the archive stays, the temp folder goes', async () => {
    const { h, b } = await upTo()
    h.queue.set(b.id, { status: 'cancelled' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: SUMMARY.upload.cancelled })
    expect(h.trash).toEqual([])
    expect(existsSync(h.tmpOf())).toBe(false)
  })

  it('a waiting batch cancelled (it leaves the list): the archive stays', async () => {
    const { h, b } = await upTo()
    h.queue.cancel(b.id)
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: SUMMARY.upload.gone })
    expect(h.trash).toEqual([])
  })

  it('files skipped on the user’s answer `skip`: kept, the archive stays; skipped as identical is fine', async () => {
    const one = await upTo()
    one.h.queue.set(one.b.id, { status: 'done', policy: 'skip', conflicts: ['a.txt'], skipped: 1 })
    await ended(one.h)
    expect(one.h.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files: 3, why: KEPT.skipped }) })
    expect(one.h.trash).toEqual([])

    const two = await upTo()
    two.h.queue.set(two.b.id, { status: 'done', skipped: 3, policy: 'skip', conflicts: [] })
    await ended(two.h)
    expect(two.h.job().status).toBe('done')
    expect(two.h.trash).toEqual([['docs/plain.zip']])
  })

  it('review M2: files taken for the same without a comparison (date only differs, answer or setting `same`): kept', async () => {
    const { h, b } = await upTo()
    h.queue.set(b.id, { status: 'done', skipped: 2, assumedSame: 2 })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files: 3, why: KEPT.assumed }) })
    expect(h.trash).toEqual([])
  })

  it('review M2: files that were neither sent nor skipped as identical: kept', async () => {
    const { h, b } = await upTo()
    h.queue.set(b.id, { status: 'done', doneFiles: 2 })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files: 3, why: KEPT.unsent }) })
    expect(h.trash).toEqual([])
  })

  it('review pass 2 (N1): NFC/NFD twins are refused at the listing (what the real queue makes of them: archive-queue-twins.test.ts)', async () => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('forms.7z')
    const before = statOf(h, rel)
    await h.go(['forms.7z'], { afterwards: 'trash', wrap: 'none' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', phase: 'check', summary: collisionText(1) })
    expect(h.calls).toEqual(['list'])
    expect(h.queue.enqueued).toEqual([])
    expect(existsSync(h.tmpOf())).toBe(false)
    archiveUntouched(h, rel, before)
  })

  it('several batches: every one must be done before the archive goes', async () => {
    const h = harness({ queue: new FakeQueue(true) })
    await h.jobs.start()
    h.put('loose.7z')
    await h.go(['loose.7z'], { afterwards: 'trash', wrap: 'none' })
    await uploading(h)
    const ids = h.job().batches ?? []
    expect(ids).toHaveLength(2)
    h.queue.set(ids[0], { status: 'done' })
    expect(h.job().status).toBe('running')
    h.queue.set(ids[1], { status: 'done' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'done', trashed: true })
    expect(h.trash).toEqual([['docs/loose.7z']])
  })

  it('the archive changed meanwhile: kept, not trashed, and the row says so', async () => {
    const { h, rel, b } = await upTo()
    utimesSync(path.join(h.vault, rel), new Date(2020, 1, 1), new Date(2020, 1, 1))
    h.queue.set(b.id, { status: 'done' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files: 3, why: KEPT.changed }) })
    expect(h.trash).toEqual([])
  })

  it('review note 12: [멈추기] while a batch of the job had failed says it can not be tried again', async () => {
    const h = harness({ queue: new FakeQueue(true) })
    await h.jobs.start()
    h.put('loose.7z')
    await h.go(['loose.7z'], { wrap: 'none' })
    await uploading(h)
    const [b1, b2] = h.job().batches ?? []
    h.queue.set(b1, { status: 'failed', failed: 1 })
    h.queue.set(b2, { status: 'running' })
    h.jobs.stop(h.job().id)
    h.queue.set(b2, { status: 'cancelled' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'stopped', summary: SUMMARY.stopped + SUMMARY.stoppedDeadBatch })
    // The failed batch stays as it was in the list (what it sent stays sent).
    expect(h.queue.batch(b1)?.status).toBe('failed')
    expect(existsSync(h.tmpOf())).toBe(false)
  })

  it('while transfers.json can not be read, missing batches are not taken for cancelled ones', async () => {
    const { h, b } = await upTo()
    h.queue.unread = true
    h.queue.batches.delete(b.id)
    h.queue.onChange()
    await new Promise((r) => setTimeout(r, 50))
    expect(h.job().status).toBe('running')
    expect(existsSync(h.tmpOf())).toBe(true)
  })
})

describe('after a restart', () => {
  const cutAt = async (step: 'receive' | 'list' | 'extract' | 'asking' | 'waiting') => {
    const gates: Gates = step === 'asking' || step === 'waiting' ? { ...(step === 'waiting' ? { receive: new Gate() } : {}) } : { [step]: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put(step === 'asking' ? 'enc.7z' : 'plain.zip')
    h.put('loose.7z')
    await h.go(step === 'waiting' ? ['plain.zip', 'loose.7z'] : [step === 'asking' ? 'enc.7z' : 'plain.zip'])
    if (step === 'asking') await until(() => h.job().status === 'asking')
    else await (gates[step === 'waiting' ? 'receive' : step] as Gate).reached
    const tmp = h.tmpOf()
    const ids = h.ids()
    // The app ends: the job is cut where it is (the file still says so).
    await h.jobs.shutdown()
    gates.receive?.open()
    gates.list?.open()
    gates.extract?.open()
    expect(existsSync(tmp)).toBe(true)
    const again = harness({ profile: h.profile, vault: h.vault })
    await again.jobs.start()
    for (const id of ids) {
      const j = again.jobs.list().find((x) => x.id === id)
      expect(j).toMatchObject({ status: 'failed', summary: SUMMARY.interrupted })
    }
    expect(existsSync(tmp)).toBe(false)
    expect(again.received).toEqual([])
  }
  it('cut while 받는 중 → interrupted, temp gone', () => cutAt('receive'))
  it('cut while 확인 중 → interrupted', () => cutAt('list'))
  it('cut while asking → interrupted', () => cutAt('asking'))
  it('cut while 푸는 중 → interrupted', () => cutAt('extract'))
  it('a job that was waiting → interrupted too (nothing starts by itself)', () => cutAt('waiting'))

  it('cut while 올리는 중 → it follows its restored batches and finishes (trash included)', async () => {
    const queue = new FakeQueue()
    const h = harness({ queue })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await uploading(h)
    const b = lastBatch(h)
    const tmp = h.tmpOf()
    await h.jobs.shutdown()
    // A temp folder no job names goes at the next start; this job's stays.
    mkdirSync(path.join(h.profile, 'extract-tmp', 'zz9zz9', 'o'), { recursive: true })
    const again = harness({ profile: h.profile, vault: h.vault, queue })
    await again.jobs.start()
    expect(again.job()).toMatchObject({ status: 'running', phase: 'upload', resumed: true, batches: [b.id] })
    expect(existsSync(tmp)).toBe(true)
    expect(existsSync(path.join(h.profile, 'extract-tmp', 'zz9zz9'))).toBe(false)
    queue.set(b.id, { status: 'done' })
    await ended(again)
    expect(again.job()).toMatchObject({ status: 'done', trashed: true })
    expect(again.trash).toEqual([['docs/plain.zip']])
    expect(existsSync(tmp)).toBe(false)
  })

  it('an ended job whose temp folder is kept for a failed batch keeps it across the restart', async () => {
    const queue = new FakeQueue()
    const h = harness({ queue })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await uploading(h)
    const b = lastBatch(h)
    queue.set(b.id, { status: 'failed', failed: 1 })
    await ended(h)
    const tmp = h.tmpOf()
    await h.jobs.shutdown()
    const again = harness({ profile: h.profile, vault: h.vault, queue })
    await again.jobs.start()
    expect(existsSync(tmp)).toBe(true)
    queue.set(b.id, { status: 'done' })
    await until(() => !existsSync(tmp))
  })
})

it('the list: active first in order, ended newest first; clearFinished drops the ended', async () => {
  const gates: Gates = { receive: new Gate() }
  const h = harness({ gates })
  await h.jobs.start()
  h.put('plain.zip')
  h.put('loose.7z')
  await h.go(['plain.zip', 'loose.7z'])
  await gates.receive!.reached
  h.jobs.stop(h.ids()[1])
  expect(h.jobs.list().map((j) => [j.name, j.status])).toEqual([
    ['plain.zip', 'running'],
    ['loose.7z', 'stopped']
  ])
  expect(h.jobs.working()).toBe(1)
  h.jobs.clearFinished()
  expect(h.jobs.list().map((j) => j.name)).toEqual(['plain.zip'])
  gates.receive!.open()
  await uploading(h)
  // From 'upload' on its work is the queue's: quitting does not count it as extracting.
  expect(h.jobs.working()).toBe(0)
})

const GB = 1024 ** 3

describe('review M1: what landed must be what the archive lists', () => {
  it('a Linux-made zip with names that differ in letter case only is refused before anything is extracted', async () => {
    const h = harness()
    await h.jobs.start()
    const rel = h.put('case.zip')
    const before = statOf(h, rel)
    await h.go(['case.zip'], { afterwards: 'trash' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', phase: 'check', summary: collisionText(1) })
    expect(h.calls).toEqual(['list'])
    expect(existsSync(h.tmpOf())).toBe(false)
    expect(h.trash).toEqual([])
    archiveUntouched(h, rel, before)
  })

  it('a zip that lists one path twice is refused too', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('dup.zip')
    await h.go(['dup.zip'])
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: collisionText(1) })
    expect(h.calls).toEqual(['list'])
  })

  const keptAfter = async (after: (out: string, r: ExtractOutcome) => ExtractOutcome, files: number, dropped = 0) => {
    const h = harness({ after: { extract: after } })
    await h.jobs.start()
    const rel = h.put('plain.zip')
    const before = statOf(h, rel)
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await uploading(h)
    // What landed still goes up.
    expect(h.queue.enqueued).toHaveLength(1)
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files, why: KEPT.incomplete, dropped }) })
    expect(h.trash).toEqual([])
    archiveUntouched(h, rel, before)
    return h
  }
  it('a listed file that did not land (7-Zip said nothing): what landed goes up, kept, never trashed', () =>
    keptAfter((out, r) => {
      rmSync(path.join(out, 'top', 'sub', 'b.txt'))
      return r
    }, 2))
  it('review pass 2 (N4): a file that landed with another size is left out of the upload, and the row says how many', async () => {
    let up = ''
    const h = await keptAfter(
      (out, r) => {
        up = path.join(out, 'top')
        writeFileSync(path.join(out, 'top', 'a.txt'), 'cut')
        return r.kind === 'ok' ? { kind: 'ok', warnings: true } : r
      },
      2,
      1
    )
    expect(h.queue.batch(lastBatch(h).id)?.plannedFiles).toBe(2)
    expect(up).not.toBe('')
  })
  it('7-Zip told of warnings: kept', () => keptAfter((_out, r) => (r.kind === 'ok' ? { kind: 'ok', warnings: true } : r), 3))
  it('review pass 2 (N4): an extraction ended from outside fails (nothing goes up), the archive stays', async () => {
    const h = harness({ after: { extract: () => ({ kind: 'failed', reason: CUT_OFF }) } })
    await h.jobs.start()
    const rel = h.put('plain.zip')
    const before = statOf(h, rel)
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: CUT_OFF })
    expect(h.queue.enqueued).toEqual([])
    expect(existsSync(h.tmpOf())).toBe(false)
    archiveUntouched(h, rel, before)
  })
})

describe('review S1, S2, S4 and notes 6-13', () => {
  it('S2: two archives of one request that both wrap to `loose` go into two folders, though neither is in the vault yet', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('loose.7z')
    h.put('loose.zip')
    await h.go(['loose.7z', 'loose.zip'])
    await uploading(h, 0)
    await uploading(h, 1)
    expect(h.job(0).upload).toEqual({ shape: 'wrapped', name: 'loose', renamed: false })
    expect(h.job(1).upload).toEqual({ shape: 'wrapped', name: 'loose (1)', renamed: true })
    // A job that ended frees its name: the next one takes it again when the vault does not have it.
    h.queue.set(h.job(0).batches![0], { status: 'cancelled' })
    await ended(h, 0)
    await h.go(['loose.7z'])
    await uploading(h, 2)
    expect(h.job(2).upload?.name).toBe('loose')
  })

  it('S2: a name an unfinished upload of the queue puts into the folder is taken too', async () => {
    const h = harness()
    await h.jobs.start()
    const pc = mkdtempSync(path.join(root, 'pc-'))
    mkdirSync(path.join(pc, 'top'))
    writeFileSync(path.join(pc, 'top', 'x.txt'), 'x')
    h.queue.enqueueUpload([path.join(pc, 'top')], 'docs')
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await uploading(h)
    expect(h.job().upload).toEqual({ shape: 'folder', name: 'top (1)', renamed: true })
  })

  it('S1: while a given password is tried the job still asks (checking); a second answer meanwhile is busy', async () => {
    const gates: Gates = { test: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put('enc.7z')
    await h.go(['enc.7z'])
    await until(() => h.job().status === 'asking')
    const tried = h.jobs.answer({ id: h.job().id, password: ENC_PW })
    await gates.test!.reached
    expect(h.job()).toMatchObject({ status: 'asking', ask: { checking: true, wrong: false } })
    expect(await h.jobs.answer({ id: h.job().id, password: 'again' })).toEqual({ ok: false, reason: 'busy' })
    gates.test!.open()
    expect(await tried).toEqual({ ok: true })
    await uploading(h)
  })

  it('S4: a password that could not be saved (already saved, fifty saved) does not stop the job and is said', async () => {
    for (const note of ['alreadySaved', 'full', 'unavailable'] as const) {
      const h = harness({ saveNote: note })
      await h.jobs.start()
      h.put('enc.7z')
      await h.go(['enc.7z'])
      await until(() => h.job().status === 'asking')
      expect(await h.jobs.answer({ id: h.job().id, password: ENC_PW, save: true, label: '라벨' })).toEqual({ ok: true, saveNote: note })
      await uploading(h)
      expect(h.job().saveNote).toBe(note)
      expect(h.added).toEqual([{ label: '라벨', password: ENC_PW }])
    }
  })

  it('note 6: a job that asks gives its turn away; later archives go on; it takes the next turn once answered', async () => {
    const gates: Gates = { extract: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put('enc.7z')
    h.put('plain.zip')
    h.put('loose.7z')
    await h.go(['enc.7z', 'plain.zip', 'loose.7z'])
    await until(() => h.job(0).status === 'asking')
    // plain.zip has the turn now and is held at its extraction; loose.7z waits.
    await gates.extract!.reached
    expect([h.job(1).status, h.job(1).phase, h.job(2).status]).toEqual(['running', 'extract', 'waiting'])
    expect(await h.jobs.answer({ id: h.job(0).id, password: ENC_PW })).toEqual({ ok: true })
    // Its password fitted: it waits for the turn, before loose.7z.
    expect(h.job(0).status).toBe('waiting')
    gates.extract!.open()
    await uploading(h, 1)
    await uploading(h, 0)
    await uploading(h, 2)
    const order = h.queue.enqueued.map((e) => e.paths[0])
    expect(order[0]).toContain(h.ids()[1])
    expect(order[1]).toContain(h.ids()[0])
  })

  it('note 7: the downloaded archive leaves the temp folder before the upload; the extracted files stay', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await uploading(h)
    expect(readdirSync(h.tmpOf())).toEqual(['o'])
  })

  it('note 8: the temp drive falls under the stop margin while 7-Zip writes: stopped, failed with the reason, temp gone', async () => {
    const gates: Gates = { extract: new Gate() }
    let free = 10 * GB
    const h = harness({ gates, free: () => free, margin: 2 * GB })
    await h.jobs.start()
    const rel = h.put('plain.zip')
    const before = statOf(h, rel)
    await h.go(['plain.zip'])
    await gates.extract!.reached
    free = GB
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: diskLowText({ drive: 'C:', margin: 2 * GB, free: GB }) })
    expect(existsSync(h.tmpOf())).toBe(false)
    archiveUntouched(h, rel, before)
  })

  const crashWith = async (info: (pid: number) => ProcInfo | null) => {
    const gates: Gates = { extract: new Gate() }
    const h = harness({ gates })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await gates.extract!.reached
    // The job wrote down the 7-Zip it runs.
    const saved = JSON.parse(readFileSync(path.join(h.profile, 'extract-jobs.json'), 'utf8'))
    expect(saved.jobs[0].proc).toMatchObject({ pid: 4242 })
    expect(h.job()).not.toHaveProperty('proc')
    const tmp = h.tmpOf()
    await h.jobs.shutdown()
    gates.extract!.open()
    const killed: string[] = []
    const procs: Procs = {
      info: async (pid) => info(pid),
      killTree: async (pid) => void killed.push(`${pid}:${existsSync(tmp) ? 'temp still there' : 'temp gone'}`)
    }
    const again = harness({ profile: h.profile, vault: h.vault, procs })
    await again.jobs.start()
    expect(existsSync(tmp)).toBe(false)
    return killed
  }
  it('note 10: a 7-Zip a crash left running is ended at the next start, before its temp folder goes, when it is exactly ours', async () => {
    expect(await crashWith(() => ({ image: '7z.exe', path: path.join(TOOL_DIR, '7z.exe'), startedAt: Date.now() }))).toEqual(['4242:temp still there'])
  })
  it('note 10: never another program, another 7z.exe, another start or a process that is gone', async () => {
    expect(await crashWith(() => ({ image: 'notepad.exe' }))).toEqual([])
    expect(await crashWith(() => ({ image: '7z.exe', path: 'C:\\Program Files\\7-Zip\\7z.exe', startedAt: Date.now() }))).toEqual([])
    expect(await crashWith(() => ({ image: '7z.exe', path: path.join(TOOL_DIR, '7z.exe'), startedAt: Date.now() - 3_600_000 }))).toEqual([])
    expect(await crashWith(() => null)).toEqual([])
  })

  it('note 11: rclone text reaching the row and the file holds no ids or long-path heads', async () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz012'
    const h = harness({ receiveError: new Error(`couldn't find ${id} under \\\\?\\C:\\cache\\vfs`) })
    await h.jobs.start()
    h.put('plain.zip')
    await h.go(['plain.zip'])
    await ended(h)
    expect(h.job().status).toBe('failed')
    expect(h.job().summary).not.toContain(id)
    expect(h.job().summary).not.toContain('\\\\?\\')
    expect(h.job().summary).toContain('C:\\cache\\vfs')
    expect(readFileSync(path.join(h.profile, 'extract-jobs.json'), 'utf8')).not.toContain(id)
  })

  it('note 12: an uploading job whose record does not hold up at a start never trashes (kept)', async () => {
    const queue = new FakeQueue()
    const h = harness({ queue })
    await h.jobs.start()
    h.put('plain.zip')
    h.put('loose.zip')
    await h.go(['plain.zip'], { afterwards: 'trash' })
    await uploading(h)
    const b = lastBatch(h)
    await h.jobs.shutdown()
    const file = path.join(h.profile, 'extract-jobs.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    // The record would aim the trash step at another archive of the folder.
    raw.jobs[0].marks[0].path = 'docs/loose.zip'
    writeFileSync(file, JSON.stringify(raw))
    const again = harness({ profile: h.profile, vault: h.vault, queue })
    await again.jobs.start()
    queue.set(b.id, { status: 'done' })
    await ended(again)
    expect(again.job()).toMatchObject({ status: 'kept', summary: keptSummary({ files: 3, why: KEPT.record }) })
    expect(again.trash).toEqual([])
  })

  it('note 13: a Unix link out of the folder with a file "through" it: refused at the listing (a file where a folder goes)', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('link.zip')
    await h.go(['link.zip'], { afterwards: 'trash' })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: collisionText(1) })
    expect(h.calls).toEqual(['list'])
    expect(existsSync(path.join(h.profile, 'escaped'))).toBe(false)
  })

  it('note 13: a Unix link alone: 7-Zip 26.06 refuses to make it; nothing lands outside, the archive is never trashed', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('linkonly.zip')
    await h.go(['linkonly.zip'], { afterwards: 'trash' })
    await ended(h)
    // 7-Zip writes no link (an empty file instead) and ends with an error (2): the job fails, its temp folder goes.
    expect(h.job().status).toBe('failed')
    expect(h.job().summary).toContain('Dangerous link path was ignored')
    expect(existsSync(h.tmpOf())).toBe(false)
    expect(existsSync(path.join(h.profile, 'escaped'))).toBe(false)
    expect(existsSync(path.join(h.profile, 'extract-tmp', 'escaped'))).toBe(false)
    expect(h.trash).toEqual([])
  })

  it('note 13: a junction stored with -snl comes back as a plain folder; one planted in the output is removed, its target untouched', async () => {
    const src = mkdtempSync(path.join(root, 'jn-'))
    const target = mkdtempSync(path.join(root, 'target-'))
    writeFileSync(path.join(target, 'outside.txt'), 'outside')
    mkdirSync(path.join(src, 'top'))
    writeFileSync(path.join(src, 'top', 'in.txt'), 'in')
    execFileSync('cmd', ['/c', 'mklink', '/J', path.join(src, 'top', 'jn'), target], { windowsHide: true, stdio: 'ignore' })
    expect(lstatSync(path.join(src, 'top', 'jn')).isSymbolicLink()).toBe(true)
    expect((await run7z(src, ['a', '-snl', '-bso0', '-bsp0', path.join(fx, 'junction.7z'), 'top'])).code).toBe(0)
    const h = harness({
      after: {
        extract: (out, r) => {
          execFileSync('cmd', ['/c', 'mklink', '/J', path.join(out, 'top', 'planted'), target], { windowsHide: true, stdio: 'ignore' })
          return r
        }
      }
    })
    await h.jobs.start()
    h.put('junction.7z')
    await h.go(['junction.7z'])
    await uploading(h)
    const up = lastBatch(h).paths[0]
    expect(lstatSync(path.join(up, 'jn')).isSymbolicLink()).toBe(false)
    expect(readdirSync(path.join(up, 'jn'))).toEqual([])
    expect(existsSync(path.join(up, 'planted'))).toBe(false)
    expect(readFileSync(path.join(target, 'outside.txt'), 'utf8')).toBe('outside')
    expect(h.logs.some((l) => l.includes('링크 1개'))).toBe(true)
    // The planted link was no entry of the archive: every listed file landed.
    h.queue.set(lastBatch(h).id, { status: 'done' })
    await ended(h)
    expect(h.job().status).toBe('done')
  })
})

describe('review pass 2', () => {
  it('N3: a job queued while start() still cleans up is neither dropped nor written over; it runs after, and keeps its temp folder', async () => {
    const queue = new FakeQueue()
    const h = harness({ queue })
    await h.jobs.start()
    h.put('plain.zip')
    h.put('loose.7z')
    await h.go(['plain.zip'])
    await uploading(h)
    const tmpA = h.tmpOf()
    await h.jobs.shutdown()
    // The last run left a 7-Zip written down, and a temp folder no job names.
    const file = path.join(h.profile, 'extract-jobs.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.jobs[0].proc = { pid: 4242, at: Date.now() }
    writeFileSync(file, JSON.stringify(raw))
    const stray = path.join(h.profile, 'extract-tmp', 'zz9zz9')
    mkdirSync(path.join(stray, 'o'), { recursive: true })
    const windows = new Gate()
    const procs: Procs = {
      info: async () => {
        windows.hit()
        await windows.opened
        return null
      },
      killTree: async () => undefined
    }
    const again = harness({ profile: h.profile, vault: h.vault, queue, procs })
    const starting = again.jobs.start()
    await windows.reached
    // start() waits on Windows: a job is queued meanwhile.
    await again.go(['loose.7z'])
    const fresh = (): ExtractJob | undefined => again.jobs.list().find((j) => j.name === 'loose.7z')
    expect(fresh()?.status).toBe('waiting')
    const onDisk = JSON.parse(readFileSync(file, 'utf8')).jobs.map((j: ExtractJob) => [j.name, j.status])
    expect(onDisk).toEqual([
      ['plain.zip', 'running'],
      ['loose.7z', 'waiting']
    ])
    // Nothing of it runs while the last run's 7-Zip is looked for (N7).
    expect(again.received).toEqual([])
    windows.open()
    await starting
    expect(existsSync(stray)).toBe(false)
    expect(existsSync(tmpA)).toBe(true)
    await until(() => fresh()?.phase === 'upload')
    expect(existsSync(path.join(h.profile, 'extract-tmp', fresh()!.id))).toBe(true)
    expect(again.jobs.list().map((j) => j.name).sort()).toEqual(['loose.7z', 'plain.zip'])
    expect(JSON.parse(readFileSync(file, 'utf8')).jobs).toHaveLength(2)
    expect(JSON.parse(readFileSync(file, 'utf8')).jobs[0].proc).toBeUndefined()
  })

  it('N3: before start() nothing can be queued', async () => {
    const h = harness()
    h.put('plain.zip')
    await expect(h.go(['plain.zip'])).rejects.toThrow('압축 풀기를 준비하는 중입니다.')
  })

  it('N5: while a failed batch may be tried again, its names stay taken (the next job goes to `이름 (1)`)', async () => {
    const h = harness({ noUploadsInto: true })
    await h.jobs.start()
    h.put('loose.7z')
    h.put('loose.zip')
    await h.go(['loose.7z'])
    await uploading(h)
    const b = lastBatch(h).id
    h.queue.set(b, { status: 'failed', failed: 3 })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed' })
    await h.go(['loose.zip'])
    await uploading(h, 1)
    expect(h.job(1).upload).toEqual({ shape: 'wrapped', name: 'loose (1)', renamed: true })
    // Once the failed batch has left the list, its name is free again.
    const tmp0 = h.tmpOf(0)
    h.queue.batches.delete(b)
    h.queue.onChange()
    await until(() => !existsSync(tmp0))
    h.queue.set(lastBatch(h).id, { status: 'cancelled' })
    await ended(h, 1)
    await h.go(['loose.7z'])
    await uploading(h, 2)
    expect(h.job(2).upload?.name).toBe('loose')
  })

  it('waits for the room an earlier job gives back when its upload ends, says so, and goes on', async () => {
    let free = 100 * GB
    const h = harness({ free: () => free, margin: 2 * GB })
    await h.jobs.start()
    h.put('loose.7z')
    h.put('plain.zip')
    await h.go(['loose.7z'])
    await uploading(h, 0)
    free = 1 * GB
    await h.go(['plain.zip'])
    await until(() => h.job(1).waitsRoom === true)
    expect([h.job(1).status, h.received.length]).toEqual(['running', 1])
    free = 100 * GB
    await uploading(h, 1)
    expect(h.job(1).waitsRoom).toBeUndefined()
  })

  it('waiting for room: fails with the reason once no earlier upload is left, and [멈추기] ends it', async () => {
    let free = 100 * GB
    const h = harness({ free: () => free, margin: 2 * GB })
    await h.jobs.start()
    for (const a of ['loose.7z', 'plain.zip', 'loose.zip']) h.put(a)
    await h.go(['loose.7z'])
    await uploading(h, 0)
    free = 1 * GB
    await h.go(['plain.zip', 'loose.zip'])
    await until(() => h.job(1).waitsRoom === true)
    h.jobs.stop(h.job(1).id)
    await ended(h, 1)
    expect(h.job(1)).toMatchObject({ status: 'stopped' })
    await until(() => h.job(2).waitsRoom === true)
    h.queue.set(h.job(0).batches![0], { status: 'done' })
    await ended(h, 2)
    expect(h.job(2).summary).toMatch(/빈 공간이 부족해 받지 않았습니다/)
    expect(h.received.length).toBe(1)
  })

  it('N6: the room is looked at again when a job that asked gets its turn back (the same sentence)', async () => {
    let free = 100 * GB
    const h = harness({ free: () => free, margin: 2 * GB })
    await h.jobs.start()
    h.put('enc.7z')
    await h.go(['enc.7z'])
    await until(() => h.job().status === 'asking')
    const unpacked = h.job().unpacked as number
    free = 2 * GB
    expect(await h.jobs.answer({ id: h.job().id, password: ENC_PW })).toEqual({ ok: true })
    await ended(h)
    expect(h.job()).toMatchObject({ status: 'failed', summary: roomText({ need: unpacked, margin: 2 * GB, free: 2 * GB, drive: 'C:', verb: '풀지' }) })
    expect(h.calls).not.toContain('extract')
    expect(existsSync(h.tmpOf())).toBe(false)
  })

  it('sandbox: stopped during the upload, the folder this job made goes when it holds nothing (never a loose one)', async () => {
    const h = harness()
    await h.jobs.start()
    h.put('plain.zip')
    const stopUploading = async (i: number, make?: (dir: string) => void): Promise<void> => {
      await uploading(h, i)
      const dir = path.join(h.vault, 'docs', h.job(i).upload!.name)
      mkdirSync(dir)
      make?.(dir)
      const b = lastBatch(h).id
      h.queue.set(b, { status: 'running' })
      h.jobs.stop(h.job(i).id)
      h.queue.set(b, { status: 'cancelled', stopping: undefined })
      await ended(h, i)
    }
    // The batch had made the folder and nothing more: it goes, and the next run takes the same name again.
    await h.go(['plain.zip'])
    await stopUploading(0)
    expect(h.emptied).toEqual(['docs/top'])
    expect(existsSync(path.join(h.vault, 'docs', 'top'))).toBe(false)
    // Something arrived in it: it stays (rmdir refuses a folder that holds anything).
    await h.go(['plain.zip'])
    await stopUploading(1, (dir) => writeFileSync(path.join(dir, 'a.txt'), 'hello'))
    expect(h.job(1).upload?.name).toBe('top')
    expect(h.emptied).toEqual(['docs/top', 'docs/top'])
    expect(readFileSync(path.join(h.vault, 'docs', 'top', 'a.txt'), 'utf8')).toBe('hello')
    // A loose job never asks for it: its folders may have been there before.
    const l = harness()
    await l.jobs.start()
    l.put('loose.7z')
    await l.go(['loose.7z'], { wrap: 'none' })
    await uploading(l)
    const b = lastBatch(l).id
    l.queue.set(b, { status: 'running' })
    l.jobs.stop(l.job().id)
    l.queue.set(b, { status: 'cancelled', stopping: undefined })
    await ended(l)
    expect(l.emptied).toEqual([])
  })
})
