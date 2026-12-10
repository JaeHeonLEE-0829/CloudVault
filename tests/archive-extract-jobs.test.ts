// v13.7: the archive jobs (extractJobs.ts) with the shipped 7z.exe, a vault that is a folder of the OS temp folder, and a
// transfer queue the test moves by hand. Gates hold a step so that [멈추기] or the app's end can meet it there.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ExtractJobs, planJobs, type ExtractDeps, type FolderEntry, type SevenZipLike } from '../src/main/archive/extractJobs'
import { SevenZip, SEVEN_ZIP_SHA256, TOOL_CHANGED, type Handle } from '../src/main/archive/sevenZip'
import { SUMMARY, unsafeText } from '../src/main/archive/archiveRules'
import type { Volume } from '../src/main/archive/receive'
import type { ExtractJob, ExtractRequest, TransferBatch } from '../src/shared/types'
import { makeArchive, rar4, rar4Split, rawZip, TOOL_DIR } from './helpers/archives'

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

/** The real wrapper, with a gate before each kind of run: the run starts only once the test opens it. */
function gated(real: SevenZip, gates: Gates, calls: string[]): SevenZipLike {
  const wrap = <T>(name: 'list' | 'test' | 'extract', make: () => Handle<T>, stopped: T): Handle<T> => {
    calls.push(name)
    const g = gates[name]
    if (!g) return make()
    let inner: Handle<T> | null = null
    let stop = false
    const result = (async (): Promise<T> => {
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
    list: (a, o) => wrap('list', () => real.list(a, o), { kind: 'stopped' }),
    test: (a, o) => wrap('test', () => real.test(a, o), { kind: 'stopped' }),
    extract: (a, out, o) => wrap('extract', () => real.extract(a, out, o), { kind: 'stopped' })
  }
}

let n = 0
const mkBatch = (id: string, sources: string[], target: string): TransferBatch => ({
  id,
  direction: 'up',
  sources,
  target,
  name: path.basename(sources[0]),
  status: 'waiting',
  plannedFiles: 0,
  plannedBytes: 0,
  doneFiles: 0,
  doneBytes: 0,
  skipped: 0,
  failed: 0,
  failedNames: [],
  speed: 0,
  eta: null,
  createdAt: Date.now()
})

/** The transfer queue as the jobs see it; every change tells the jobs at once (as the queue's 'update' does). */
class FakeQueue {
  batches = new Map<string, TransferBatch>()
  enqueued: { id: string; paths: string[]; folder: string }[] = []
  cancels: string[] = []
  unread = false
  onChange: () => void = () => undefined
  enqueueUpload(paths: string[], folder: string): string[] {
    const id = `b${++n}`
    this.batches.set(id, mkBatch(id, paths, folder))
    this.enqueued.push({ id, paths, folder })
    this.onChange()
    return [id]
  }
  batch(id: string): TransferBatch | undefined {
    return this.batches.get(id)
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
    Object.assign(this.batches.get(id) as TransferBatch, patch)
    this.onChange()
  }
}

type Pw = { id: string; password: string }

function harness(o: { gates?: Gates; free?: number; margin?: number; hashes?: Record<string, string>; saved?: Pw[]; canSave?: boolean; profile?: string; vault?: string; queue?: FakeQueue } = {}) {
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
  const saved = o.saved ?? []
  const deps: ExtractDeps = {
    profile,
    settleMs: 0,
    sevenZip: gated(new SevenZip({ dir: TOOL_DIR, ...(o.hashes ? { hashes: o.hashes } : {}) }), gates, calls),
    passwords: {
      canSave: () => o.canSave ?? true,
      count: () => saved.length,
      candidates: () => saved,
      used: (id) => void used.push(id),
      add: (label, password) => void added.push({ label, password })
    },
    vault: {
      list: async (folder) =>
        readdirSync(path.join(vault, folder)).map((name): FolderEntry => {
          const st = statSync(path.join(vault, folder, name))
          return { name, isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modTime: st.mtime.toISOString() }
        }),
      receive: async (r) => {
        received.push(r.volumes)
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
      }
    },
    queue: { enqueueUpload: (p, f) => queue.enqueueUpload(p, f), batch: (id) => queue.batch(id), cancel: (id) => queue.cancel(id), unreadable: () => queue.unread },
    disk: { free: () => o.free ?? 1e15, drive: () => 'C:', margin: o.margin ?? 0 },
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
  return { jobs, deps, queue, profile, vault, calls, trash, received, logs, asked, used, added, put, go, job, tmpOf, ids }
}

type H = ReturnType<typeof harness>
const uploading = (h: H, i = 0) => until(() => h.job(i)?.phase === 'upload' && h.job(i)?.status === 'running')
const ended = (h: H, i = 0) => until(() => ['done', 'failed', 'stopped'].includes(h.job(i)?.status as string))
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
    expect(h.job().summary).toBe('풀었습니다 · 파일 3개 · 압축 파일은 휴지통으로')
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
    expect(await h.jobs.answer({ id: h.job().id, password: '비밀번호123' })).toBe('wrong')
    expect(h.job()).toMatchObject({ status: 'asking', ask: { wrong: true } })
    expect(await h.jobs.answer({ id: 'zzzzzz', password: ENC_PW })).toBe('gone')
    expect(await h.jobs.answer({ id: h.job().id, password: ENC_PW, save: true, label: '' })).toBe('fits')
    expect(h.added).toEqual([{ label: 'enc', password: ENC_PW }])
    await uploading(h)
    expect(h.job().ask).toBeUndefined()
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
    expect(await h.jobs.answer({ id: h.job().id, password: '한국암호' })).toBe('wrong')
    expect(await h.jobs.answer({ id: h.job().id, password: HDR_PW })).toBe('fits')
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
    expect(await h.jobs.answer({ id: h.job().id, skip: true })).toBe('skipped')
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
    expect(JSON.parse(readFileSync(path.join(h.profile, 'extract-jobs.json'), 'utf8')).jobs).toEqual([])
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

  it('files skipped on the user’s answer `skip`: the archive stays; skipped as identical is fine', async () => {
    const one = await upTo()
    one.h.queue.set(one.b.id, { status: 'done', policy: 'skip', conflicts: ['a.txt'], skipped: 1 })
    await ended(one.h)
    expect(one.h.job()).toMatchObject({ status: 'failed', summary: SUMMARY.upload.skipped })
    expect(one.h.trash).toEqual([])

    const two = await upTo()
    two.h.queue.set(two.b.id, { status: 'done', skipped: 3, policy: 'skip', conflicts: [] })
    await ended(two.h)
    expect(two.h.job().status).toBe('done')
    expect(two.h.trash).toEqual([['docs/plain.zip']])
  })

  it('the archive changed meanwhile: not trashed, and the row says so', async () => {
    const { h, rel, b } = await upTo()
    utimesSync(path.join(h.vault, rel), new Date(2020, 1, 1), new Date(2020, 1, 1))
    h.queue.set(b.id, { status: 'done' })
    await ended(h)
    expect(h.job().summary).toBe('풀었습니다 · 파일 3개 · 압축 파일은 그대로 두었습니다 (그사이 바뀌어)')
    expect(h.trash).toEqual([])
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
