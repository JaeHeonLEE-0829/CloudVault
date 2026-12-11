// v13.11 review S1 / S2: an upload batch records as its `tops` only the top-level items it really put into its folder
// (sent or replaced by it, under the name rclone wrote), against a real `rclone rcd` with the fake cloud and vault of
// transfer-fixture.ts. And the vault names of a batch's sources as the kept-both record keys them (a name with `?`).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as setup from '../src/main/setup'
import { TransferQueue } from '../src/main/transfer/queue'
import { cryptcheckChecker } from '../src/main/transfer/scan'
import { fromLocalName } from '../src/main/vault/rcloneNames'
import { batchNames, batchTops } from '../src/shared/landed'
import type { TransferBatch, TransferState } from '../src/shared/types'
import { FIXED, openVault, put, settings, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
let tmp: string
const queues: TransferQueue[] = []

beforeAll(async () => {
  fx = await openVault('cloudvault-landed-')
  tmp = fx.tmp
}, 60000)

afterEach(async () => {
  await Promise.all(queues.splice(0).map((q) => q.stop()))
})

afterAll(async () => {
  await fx?.close()
})

function newQueue(name: string): TransferQueue {
  const tmpDir = path.join(tmp, `${name}-tmp`)
  const q = new TransferQueue({
    rc: () => fx.daemon.rc,
    statePath: path.join(tmp, `${name}.json`),
    tmpDir,
    vaultRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(fx.daemon.rc, settings),
    check: cryptcheckChecker(fx.daemon.rc, tmpDir),
    pollMs: 100,
    notify: () => undefined
  })
  queues.push(q)
  q.start()
  return q
}

const FINAL = ['done', 'failed', 'cancelled', 'asking']

function settled(q: TransferQueue, id: string, ms = 60000): Promise<TransferBatch> {
  return new Promise((resolve, reject) => {
    const check = (s: TransferState): void => {
      const b = s.batches.find((x) => x.id === id)
      if (!b || !FINAL.includes(b.status)) return
      clearTimeout(timer)
      q.off('update', check)
      resolve(structuredClone(b))
    }
    const timer = setTimeout(() => {
      q.off('update', check)
      reject(new Error('timeout'))
    }, ms)
    q.on('update', check)
    check(q.state)
  })
}

/** The batch as the queue holds it (the windows never get `tops`). */
const held = (q: TransferQueue, id: string): TransferBatch => structuredClone(q.state.batches.find((b) => b.id === id)!)

describe('tops: only what the batch put there', () => {
  it('skip and same: neither the skipped conflict nor the identical file is the batch own', async () => {
    const dir = path.join(tmp, 'pcL1')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    const same = put(path.join(dir, 'same.txt'), 'same', FIXED)
    await fx.inVault('upL1/doc.txt', 'old text', FIXED)
    await fx.inVault('upL1/same.txt', 'same', FIXED)
    const q = newQueue('qL1')
    const [b] = q.enqueueUpload([doc, fresh, same], 'upL1')
    expect(batchTops(held(q, b.id))).toEqual([])
    expect((await settled(q, b.id)).status).toBe('asking')
    q.answer(b.id, 'skip')
    expect((await settled(q, b.id)).status).toBe('done')
    expect(batchTops(held(q, b.id))).toEqual(['upL1/fresh.txt'])
  }, 60000)

  it('a batch that failed half-way: what arrived only, never the file that was not sent', async () => {
    const dir = path.join(tmp, 'pcL2')
    const a = put(path.join(dir, 'a.txt'), 'a')
    const c = put(path.join(dir, 'c.txt'), 'c')
    const q = newQueue('qL2')
    const [b] = q.enqueueUpload([a, path.join(dir, 'gone.txt'), c], 'upL2')
    expect((await settled(q, b.id)).status).toBe('failed')
    expect(batchTops(held(q, b.id)).sort()).toEqual(['upL2/a.txt', 'upL2/c.txt'])
  }, 60000)

  it('replace: the file it replaced is its own; a folder it sent into, by its name', async () => {
    const dir = path.join(tmp, 'pcL3')
    const doc = put(path.join(dir, 'doc.txt'), 'my newer, longer text')
    put(path.join(dir, 'docs', 'in.txt'), 'inside')
    await fx.inVault('upL3/doc.txt', 'old text', FIXED)
    const q = newQueue('qL3')
    const [b] = q.enqueueUpload([doc, path.join(dir, 'docs')], 'upL3')
    expect((await settled(q, b.id)).status).toBe('asking')
    q.answer(b.id, 'replace')
    expect((await settled(q, b.id)).status).toBe('done')
    expect(batchTops(held(q, b.id)).sort()).toEqual(['upL3/doc.txt', 'upL3/docs'])
  }, 60000)

  it('keep-both: under the new name; the record is keyed by the vault-style name (a ？ on this PC is ? there)', async () => {
    const dir = path.join(tmp, 'pcL4')
    put(path.join(dir, 'docs', 'a\uFF1Fb.txt'), 'my odd one, longer')
    const plain = put(path.join(dir, 'plain.txt'), 'my plain one, longer')
    await fx.inVault('upL4/docs/a?b.txt', 'old odd')
    await fx.inVault('upL4/plain.txt', 'old plain')
    const q = newQueue('qL4')
    const [b] = q.enqueueUpload([path.join(dir, 'docs'), plain], 'upL4')
    expect((await settled(q, b.id)).status).toBe('asking')
    q.answer(b.id, 'keepBoth')
    const end = await settled(q, b.id)
    expect(end.status).toBe('done')
    // What the queue writes: keyed by the path rclone lists for the local file (vault-style: ? not ？), the value a vault path.
    expect(end.keepBothNames).toEqual({ 'docs/a?b.txt': 'docs/a?b (2).txt', 'plain.txt': 'plain (2).txt' })
    expect(batchTops(held(q, b.id)).sort()).toEqual(['upL4/docs', 'upL4/plain (2).txt'])
    // Review S2: the names the batch takes in its folder, read the same way (uploadsInto).
    expect(batchNames(end, fromLocalName)).toEqual(['docs', 'plain (2).txt'])
    const r = await fx.daemon.rc<{ list: { Path: string }[] }>('operations/list', { fs: 'gcrypt:upL4', remote: '', opt: { recurse: true, filesOnly: true } })
    expect(r.list.map((e) => e.Path).sort()).toEqual(['docs/a?b (2).txt', 'docs/a?b.txt', 'plain (2).txt', 'plain.txt'])
    expect(fs.existsSync(plain)).toBe(true)
  }, 60000)
})
