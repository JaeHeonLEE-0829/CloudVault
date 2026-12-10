// v13.7 review pass 2 (N1): what the REAL transfer queue reports for NFC/NFD twins — two top-level names that are two
// files on NTFS but one name by the vault's pairing rule. Against a real `rclone rcd` (transfer-fixture.ts). It proves,
// with the queue's own numbers, why the archive rules must refuse such archives at the listing: the queue takes the
// second twin for the first, and the archive job's verdict would call everything arrived.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import * as setup from '../src/main/setup'
import { TransferQueue } from '../src/main/transfer/queue'
import { cryptcheckChecker } from '../src/main/transfer/scan'
import { batchVerdict, collisionPairs, uploadOutcome } from '../src/main/archive/archiveRules'
import type { TransferBatch, TransferState } from '../src/shared/types'
import { FIXED, openVault, put, settings, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
let q: TransferQueue | undefined

beforeAll(async () => {
  fx = await openVault('cloudvault-twins-')
}, 60000)

afterAll(async () => {
  await q?.stop()
  await fx?.close()
})

function settled(queue: TransferQueue, id: string): Promise<TransferBatch> {
  return new Promise((resolve, reject) => {
    const check = (s: TransferState): void => {
      const b = s.batches.find((x) => x.id === id)
      if (!b || !['done', 'failed', 'cancelled', 'asking'].includes(b.status)) return
      clearTimeout(timer)
      queue.off('update', check)
      resolve(structuredClone(b))
    }
    const timer = setTimeout(() => reject(new Error('timeout')), 60000)
    queue.on('update', check)
    check(queue.state)
  })
}

it('NFC/NFD twins of one size and time: two batches, the second twin skipped as identical — and the job would call it arrived', async () => {
  const dir = path.join(fx.tmp, 'pc-twins')
  const nfcName = '한글.txt'.normalize('NFC')
  const nfdName = '한글.txt'.normalize('NFD')
  // Same size and time, other content: what a macOS-made archive with a file added on Windows can hold.
  const nfc = put(path.join(dir, nfcName), 'abc', FIXED)
  const nfd = put(path.join(dir, nfdName), 'xyz', FIXED)
  expect(fs.readdirSync(dir)).toHaveLength(2)
  const tmpDir = path.join(fx.tmp, 'twins-tmp')
  q = new TransferQueue({
    rc: () => fx.daemon.rc,
    statePath: path.join(fx.tmp, 'twins.json'),
    tmpDir,
    vaultRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(fx.daemon.rc, settings),
    check: cryptcheckChecker(fx.daemon.rc, tmpDir),
    pollMs: 100
  })
  q.start()
  const batches = q.enqueueUpload([nfc, nfd], 'twins')
  // The queue keeps names that pair apart: one batch each.
  expect(batches).toHaveLength(2)
  const first = await settled(q, batches[0].id)
  const second = await settled(q, batches[1].id)
  expect([first.status, first.plannedFiles, first.doneFiles]).toEqual(['done', 1, 1])
  // The second twin finds the first one's file as its counterpart (pairing rule) with its size and time: identical.
  expect([second.status, second.plannedFiles, second.doneFiles, second.skipped, second.failed, second.assumedSame]).toEqual(['done', 1, 0, 1, 0, undefined])
  // The vault holds one of them; the other's content is nowhere in it.
  const listed = await fx.daemon.rc<{ list: { Name: string }[] }>('operations/list', { fs: 'gcrypt:', remote: 'twins' })
  expect(listed.list).toHaveLength(1)
  // The archive job's verdict, on these real numbers, would call both arrived (and trash the archive) ...
  expect(batchVerdict(second)).toEqual({ status: 'done', planned: 1, short: null })
  expect(uploadOutcome([first.id, second.id], (id) => [first, second].find((b) => b.id === id), {})).toEqual({ kind: 'done', planned: 2, short: null })
  // ... so the archive rules refuse such an archive at its listing, before anything is extracted.
  expect(collisionPairs([nfcName, nfdName].map((p) => ({ path: `top\\${p}`, isDir: false, size: 3, encrypted: false })))).toBe(1)
}, 120000)
