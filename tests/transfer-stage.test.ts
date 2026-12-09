// v13.3 P2: the step the queue says a batch is in (batch.stage), on the test daemon's fake cloud (a folder).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import * as setup from '../src/main/setup'
import { STAGE_EMIT_MS, TransferQueue, type TransferDeps } from '../src/main/transfer/queue'
import { cryptcheckChecker } from '../src/main/transfer/scan'
import type { TransferBatch, TransferState } from '../src/shared/types'
import { statusText } from '../src/renderer/src/screens/transferView'
import { FIXED, OLD, openVault, put, settings, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
let tmp: string
const queues: TransferQueue[] = []

beforeAll(async () => {
  fx = await openVault('cloudvault-stage-')
  tmp = fx.tmp
}, 60000)

afterEach(async () => {
  await Promise.all(queues.splice(0).map((q) => q.stop()))
})

afterAll(async () => {
  await fx?.close()
})

function newQueue(name: string, rc: RcCaller = fx.daemon.rc, extra: Partial<TransferDeps> = {}): { q: TransferQueue; file: string } {
  const tmpDir = path.join(tmp, `${name}-tmp`)
  const file = path.join(tmp, `${name}.json`)
  const q = new TransferQueue({
    rc: () => rc,
    statePath: file,
    tmpDir,
    vaultRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(fx.daemon.rc, settings),
    check: cryptcheckChecker(fx.daemon.rc, tmpDir),
    pollMs: 100,
    ...extra
  })
  queues.push(q)
  return { q, file }
}

type Seen = { at: number; status: string; kind?: string; count?: number; comparing: boolean; text: string }

/** Every update of the batch: its status, step, count, and the row's text for it; the state file is read at each, too. */
function watch(q: TransferQueue, file: string, id: string): { seen: Seen[]; saved: string[] } {
  const seen: Seen[] = []
  const saved: string[] = []
  q.on('update', (s: TransferState) => {
    const b = s.batches.find((x) => x.id === id)
    if (!b) return
    seen.push({ at: Date.now(), status: b.status, kind: b.stage?.kind, count: b.stage?.count, comparing: !!b.checking, text: statusText(b) })
    if (fs.existsSync(file)) saved.push(fs.readFileSync(file, 'utf8'))
  })
  return { seen, saved }
}

/** The steps in the order they were first seen: 'compare' for the content check, then the stage kinds. */
function order(seen: Seen[]): string[] {
  const out: string[] = []
  for (const s of seen) {
    const step = s.comparing ? 'compare' : s.kind
    if (step && out[out.length - 1] !== step) out.push(step)
  }
  return out
}

function ended(q: TransferQueue, id: string, ms = 60000): Promise<TransferBatch> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    const look = (s: TransferState): void => {
      const b = s.batches.find((x) => x.id === id)
      if (!b || !['done', 'failed', 'cancelled', 'asking'].includes(b.status)) return
      clearTimeout(timer)
      q.off('update', look)
      resolve(structuredClone(b))
    }
    q.on('update', look)
    look(q.state)
  })
}

describe('v13.3 P2: stages of a batch', () => {
  it('an upload goes prepare, target, source, (target again: the vault folder it pairs with), compare, send, folders - and nothing of it is saved or left', async () => {
    const dir = path.join(tmp, 'pc-up')
    // One file that is there already with another date (compared), one new file, one empty folder.
    put(path.join(dir, 'tree', 'same.txt'), 'same', OLD)
    put(path.join(dir, 'tree', 'new.txt'), 'new')
    fs.mkdirSync(path.join(dir, 'tree', 'hollow'), { recursive: true })
    await fx.inVault('up-stage/tree/same.txt', 'same', FIXED)
    const { q, file } = newQueue('q-up')
    q.start()
    const [b] = q.enqueueUpload([path.join(dir, 'tree')], 'up-stage')
    const w = watch(q, file, b.id)
    const end = await ended(q, b.id)

    expect(end.status).toBe('done')
    expect(order(w.seen)).toEqual(['prepare', 'target', 'source', 'target', 'compare', 'send', 'folders'])
    // Upload wording.
    const texts = new Set(w.seen.map((s) => s.text))
    expect([...texts].some((t) => t.startsWith('PC 파일 세는 중'))).toBe(true)
    expect(texts.has('암호화하며 올리는 중')).toBe(true)
    expect([...texts].some((t) => t.startsWith('비교 중 1 / 1') || t.startsWith('비교 중 0 / 1'))).toBe(true)
    expect([...texts].some((t) => /^빈 폴더 만드는 중 \d+ \/ 1$/.test(t))).toBe(true)
    // Not in the file at any save, and gone from the finished batch and the queue's state.
    expect(w.saved.length).toBeGreaterThan(0)
    expect(w.saved.some((t) => t.includes('"stage"'))).toBe(false)
    expect(end.stage).toBeUndefined()
    expect(q.state.batches[0].stage).toBeUndefined()
  }, 90000)

  it('a download goes the same steps, with the download wording', async () => {
    await fx.inVault('dl-stage/tree/same.txt', 'same', FIXED)
    await fx.inVault('dl-stage/tree/new.txt', 'new')
    await fx.daemon.rc('operations/mkdir', { fs: 'gcrypt:', remote: 'dl-stage/tree/hollow' })
    const out = path.join(tmp, 'pc-down-out')
    put(path.join(out, 'tree', 'same.txt'), 'same', OLD)
    const { q, file } = newQueue('q-down')
    q.start()
    const [b] = q.enqueueDownload([{ path: 'dl-stage/tree', isDir: true }], out)
    const w = watch(q, file, b.id)
    const end = await ended(q, b.id)

    expect(end.status).toBe('done')
    expect(order(w.seen)).toEqual(['prepare', 'target', 'source', 'target', 'compare', 'send', 'folders'])
    const texts = new Set(w.seen.map((s) => s.text))
    expect([...texts].some((t) => t.startsWith('PC 목록 읽는 중') || t.startsWith('PC 목록 읽는 중…'))).toBe(true)
    expect([...texts].some((t) => t.startsWith('보관함 목록 읽는 중'))).toBe(true)
    expect(texts.has('받으며 복호화하는 중')).toBe(true)
    expect(w.saved.some((t) => t.includes('"stage"'))).toBe(false)
    expect(end.stage).toBeUndefined()
  }, 90000)

  it('S1: while the vault listing of a re-upload is pending, the row names the vault listing, not the PC count', async () => {
    const dir = path.join(tmp, 'pc-s1')
    put(path.join(dir, 'tree', 'a.txt'), 'a')
    put(path.join(dir, 'tree', 'b.txt'), 'b')
    await fx.inVault('up-s1/tree/a.txt', 'a')
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    let blocked = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      const opt = params?.opt as { recurse?: boolean } | undefined
      // The recursive listing of the vault folder that pairs with the picked one.
      if (p === 'operations/list' && opt?.recurse && String(params?.fs).startsWith('gcrypt')) {
        blocked = true
        await gate
      }
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const { q } = newQueue('q-s1', rc)
    q.start()
    const [b] = q.enqueueUpload([path.join(dir, 'tree')], 'up-s1')
    for (let i = 0; i < 400 && !blocked; i++) await new Promise((r) => setTimeout(r, 25))
    expect(blocked).toBe(true)
    const shown = q.state.batches.find((x) => x.id === b.id)!
    // The PC folder has been counted (2 files); the step now is the vault listing, with no count of its own yet.
    expect(shown.stage?.kind).toBe('target')
    expect(statusText(shown, undefined, Date.now() + 5000)).toMatch(/^보관함 목록 읽는 중/)
    release()
    expect((await ended(q, b.id)).status).toBe('done')
  }, 90000)

  it('a count reaches the window at most every STAGE_EMIT_MS (the steps themselves at once)', async () => {
    const dir = path.join(tmp, 'pc-many')
    const sources: string[] = []
    for (let i = 0; i < 300; i++) sources.push(put(path.join(dir, `f${i}.txt`), `c${i}`))
    let stats = 0
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'operations/stat') stats++
      return fx.daemon.rc(p, params)
    }) as RcCaller
    const { q, file } = newQueue('q-many', rc)
    q.start()
    const [b] = q.enqueueUpload(sources, 'up-many')
    const w = watch(q, file, b.id)
    const end = await ended(q, b.id, 120000)

    expect(end.status).toBe('done')
    // The source count changes only at updates at least STAGE_EMIT_MS apart.
    const counts = w.seen.filter((s) => s.kind === 'source' && s.count !== undefined)
    const distinct = counts.filter((s, i) => i === 0 || s.count !== counts[i - 1].count)
    for (let i = 1; i < distinct.length; i++) expect(distinct[i].at - distinct[i - 1].at).toBeGreaterThanOrEqual(STAGE_EMIT_MS - 50)
    // The queue made far more stat calls than the window heard of (one per source file, 300 and more).
    expect(stats).toBeGreaterThanOrEqual(300)
    expect(distinct.length).toBeLessThan(stats / 2)
  }, 150000)
})
