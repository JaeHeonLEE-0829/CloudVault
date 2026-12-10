// v13.4 against a real rclone (openVault): safe mode holds back the batches a restart would resume (new ones run, and
// nothing of the hold is saved), and a download that can not fit where it goes fails before it writes anything.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as setup from '../src/main/setup'
import { TransferQueue, type TransferDeps } from '../src/main/transfer/queue'
import { cryptcheckChecker } from '../src/main/transfer/scan'
import type { TransferBatch, TransferState } from '../src/shared/types'
import { openVault, put, settings, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
const queues: TransferQueue[] = []
beforeAll(async () => {
  fx = await openVault('cloudvault-hold-')
}, 60_000)
afterEach(async () => {
  await Promise.all(queues.splice(0).map((q) => q.stop()))
})
afterAll(async () => {
  await fx?.close()
})

function newQueue(name: string, extra: Partial<TransferDeps> = {}): TransferQueue {
  const tmpDir = path.join(fx.tmp, `${name}-tmp`)
  const q = new TransferQueue({
    rc: () => fx.daemon.rc,
    statePath: path.join(fx.tmp, `${name}.json`),
    tmpDir,
    vaultRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(fx.daemon.rc, settings),
    check: cryptcheckChecker(fx.daemon.rc, tmpDir),
    pollMs: 100,
    ...extra
  })
  queues.push(q)
  return q
}

function waitFor(q: TransferQueue, id: string, ok: (b: TransferBatch) => boolean, ms = 60_000): Promise<TransferBatch> {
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
      reject(new Error(`timeout: ${JSON.stringify(q.state.batches.find((x) => x.id === id))}`))
    }, ms)
    q.on('update', check)
    check(q.state)
  })
}
const ended = (q: TransferQueue, id: string): Promise<TransferBatch> => waitFor(q, id, (b) => ['done', 'failed', 'cancelled', 'asking'].includes(b.status))

describe('safe mode holds back the batches a restart would resume', () => {
  it('held: they wait; a new batch runs; nothing of the hold is saved; started by hand they run', async () => {
    const src = put(path.join(fx.tmp, 'pc-h1', 'old.txt'), 'old')
    const statePath = path.join(fx.tmp, 'qh1.json')
    const cut: TransferBatch = {
      id: 'cut-1',
      direction: 'up',
      sources: [src],
      target: 'h1',
      name: 'old.txt',
      status: 'running',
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
    fs.writeFileSync(statePath, JSON.stringify({ batches: [cut], paused: false, blocked: {}, limits: {} }))
    const q = newQueue('qh1')
    q.start({ holdWaiting: true })
    expect(q.heldCount).toBe(1)
    expect(q.state.held).toEqual(['cut-1'])
    expect(q.state.batches[0].status).toBe('waiting')

    const [fresh] = q.enqueueUpload([put(path.join(fx.tmp, 'pc-h1b', 'new.txt'), 'new')], 'h1')
    expect((await ended(q, fresh.id)).status).toBe('done')
    expect(q.state.batches.find((b) => b.id === 'cut-1')!.status).toBe('waiting')
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).held).toBeUndefined()

    q.releaseHeld()
    expect(q.state.held).toBeUndefined()
    expect((await ended(q, 'cut-1')).status).toBe('done')
  }, 90_000)

  it('without the hold the same file resumes at once', async () => {
    const src = put(path.join(fx.tmp, 'pc-h2', 'old.txt'), 'old')
    fs.writeFileSync(
      path.join(fx.tmp, 'qh2.json'),
      JSON.stringify({
        batches: [{ id: 'cut-2', direction: 'up', sources: [src], target: 'h2', name: 'old.txt', status: 'scanning', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 1 }],
        paused: false,
        blocked: {},
        limits: {}
      })
    )
    const q = newQueue('qh2')
    q.start()
    expect(q.heldCount).toBe(0)
    expect((await ended(q, 'cut-2')).status).toBe('done')
  }, 90_000)
})

describe('a download that can not fit', () => {
  it('fails with the reason before anything is written; an upload is never asked', async () => {
    await fx.inVault('room1/a.bin', Buffer.alloc(5000, 1))
    await fx.inVault('room1/b.txt', 'hello')
    const asked: { direction: string; bytes: number }[] = []
    const q = newQueue('qr1', {
      roomFor: (b, bytes) => {
        asked.push({ direction: b.direction, bytes })
        return 'E: 드라이브에 빈 공간이 부족해 받지 않았습니다.'
      }
    })
    q.start()
    const out = path.join(fx.tmp, 'room-out')
    const [down] = q.enqueueDownload([{ path: 'room1', isDir: true }], out)
    const end = await ended(q, down.id)
    expect(end.status).toBe('failed')
    expect(end.error).toBe('E: 드라이브에 빈 공간이 부족해 받지 않았습니다.')
    expect(end.doneFiles).toBe(0)
    expect(asked).toEqual([{ direction: 'down', bytes: 5005 }])
    expect(fs.existsSync(path.join(out, 'room1', 'a.bin'))).toBe(false)

    const [up] = q.enqueueUpload([put(path.join(fx.tmp, 'pc-r1', 'u.txt'), 'u')], 'room-up')
    expect((await ended(q, up.id)).status).toBe('done')
    expect(asked).toHaveLength(1)
  }, 90_000)

  it('room enough (or not known): it goes as ever', async () => {
    await fx.inVault('room2/c.txt', 'cc')
    const q = newQueue('qr2', { roomFor: () => null })
    q.start()
    const out = path.join(fx.tmp, 'room2-out')
    const [down] = q.enqueueDownload([{ path: 'room2/c.txt', isDir: false }], out)
    expect((await ended(q, down.id)).status).toBe('done')
    expect(fs.readFileSync(path.join(out, 'c.txt'), 'utf8')).toBe('cc')
  }, 90_000)
})
