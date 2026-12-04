// Counting rules of a batch: plan, beginSend, applyProgress, failed names.
import { describe, expect, it } from 'vitest'
import {
  addFailedName, applyProgress, beginSend, encryptedSize, failedCount, missingError, notSending, plan, type Run
} from '../src/main/transfer/counting'
import type { ScanFile, ScanGroup, ScanResult } from '../src/main/transfer/scan'
import type { TransferBatch } from '../src/shared/types'

const file = (rel: string, size: number): ScanFile => ({ rel, size, modTime: '2020-01-01T00:00:00Z' })

function batch(over: Partial<TransferBatch> = {}): TransferBatch {
  return {
    id: 'b', direction: 'up', sources: [], target: 'T', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0,
    doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...over
  }
}

const run = (): Run => ({
  group: 'g', baseFiles: 0, baseBytes: 0, errors: 0, transfers: 0, sendBytes: 0, countedBytes: 0, heldBytes: 0, failedNames: new Set(), listFiles: []
})

function scanOf(files: ScanFile[], over: Partial<ScanResult> = {}): ScanResult {
  const g: ScanGroup = { srcFs: 'C:/s', dstFs: 'v:/d', files, emptyDirs: [] }
  return { groups: [g], newFiles: [], identical: [], conflicts: [], existing: [], existingDirs: [], missing: [], totalFiles: files.length, totalBytes: 0, ...over }
}

describe('counting', () => {
  it('encryptedSize', () => {
    expect(encryptedSize(0)).toBe(32)
    expect(encryptedSize(65536)).toBe(32 + 65536 + 16)
    expect(encryptedSize(65537)).toBe(32 + 65537 + 32)
  })

  it('missingError', () => {
    expect(missingError(['a'])).toBe('보낼 항목을 찾을 수 없습니다: a')
    expect(missingError(['a', 'b'])).toBe('보낼 항목 2개를 찾을 수 없습니다: a 외')
  })

  it('plan sets plannedFiles to totalFiles + missing and only once', () => {
    const b = batch()
    const scan = scanOf([file('a', 10), file('b', 20)], { identical: ['b'], missing: ['gone'] })
    plan(b, scan)
    expect([b.plannedFiles, b.plannedBytes, b.skipped]).toEqual([3, 10, 1])
    const at = b.scannedAt
    plan(b, scanOf([file('a', 99)]))
    expect([b.plannedFiles, b.plannedBytes, b.scannedAt]).toEqual([3, 10, at])
  })

  it('beginSend counts what earlier runs sent as base', () => {
    const a = file('a', 10), c = file('c', 30)
    const b = batch({ plannedFiles: 4, plannedBytes: 60 })
    const scan = scanOf([a, c, file('d', 20), file('e', 0)])
    const r = run()
    // 4 planned: a is sent now, c is held back, 2 were sent by earlier runs.
    beginSend(b, scan, r, { sends: [{ g: scan.groups[0], f: a, overwrite: false }], unsent: [], ask: [c] })
    expect([r.baseFiles, r.baseBytes, r.sendBytes, r.countedBytes]).toEqual([2, 20, 10, encryptedSize(10)])
    expect([b.doneFiles, b.doneBytes]).toEqual([2, 20])
    // What the run holds back (the conflict it asks about): 30 bytes.
    expect(r.heldBytes).toBe(30)
  })

  it('C2: the time left does not count the bytes of files the run holds back for a conflict question', () => {
    // 1000 planned: 600 are sent now, 400 belong to a file that waits for the answer.
    const send = file('send.bin', 600), held = file('held.bin', 400)
    const b = batch({ direction: 'down', plannedFiles: 2, plannedBytes: 1000 })
    const scan = scanOf([send, held])
    const r = run()
    beginSend(b, scan, r, { sends: [{ g: scan.groups[0], f: send, overwrite: false }], unsent: [], ask: [held] })
    expect([r.heldBytes, r.baseBytes, r.sendBytes]).toEqual([400, 0, 600])
    applyProgress(b, r, { bytes: 0 }, 0)
    applyProgress(b, r, { bytes: 30 }, 3_000)
    applyProgress(b, r, { bytes: 300 }, 30_000)
    // 300 of the 600 this run sends are left at 10 bytes/s: 30 s. With the held 400 it would read 70 s.
    expect(b.eta).toBe(30)
    // And it reaches 0 when the run has sent everything it sends (the batch's bytes stay below planned).
    applyProgress(b, r, { bytes: 600, transfers: 1 }, 60_000)
    expect([b.doneBytes, b.eta]).toEqual([600, 0])
    // A 'keepBoth' file whose name was taken is held back the same way.
    const r2 = run()
    beginSend(batch({ plannedFiles: 2, plannedBytes: 1000 }), scan, r2, { sends: [{ g: scan.groups[0], f: send, overwrite: false }], unsent: [held], ask: [] })
    expect(r2.heldBytes).toBe(400)
  })

  it('beginSend names missing and unsent files and the missing error', () => {
    const u = file('u', 1)
    const b = batch({ plannedFiles: 3, plannedBytes: 1 })
    const scan = scanOf([u], { missing: ['m1', 'm2'] })
    const r = run()
    beginSend(b, scan, r, { sends: [], unsent: [u], ask: [] })
    expect([...r.failedNames]).toEqual(['m1', 'm2', 'u'])
    expect(r.error).toBe('보낼 항목 2개를 찾을 수 없습니다: m1 외')
  })

  it('applyProgress shows encrypted bytes as a share of plain bytes and caps at plannedBytes', () => {
    const b = batch({ plannedFiles: 2, plannedBytes: 1000 })
    const r = run()
    r.baseFiles = 1
    r.baseBytes = 400
    r.sendBytes = 600
    r.countedBytes = 1200
    applyProgress(b, r, { bytes: 600, transfers: 1, speed: 5, eta: 3, errors: 0, transferring: [{ name: 'd/f.bin', percentage: 50, size: 1, bytes: 1 }] })
    // rclone's eta is not shown: the batch's own time left has nothing yet at the first reading.
    expect([b.doneFiles, b.doneBytes, b.speed, b.eta]).toEqual([2, 700, 5, null])
    expect(b.current).toEqual([{ name: 'f.bin', percent: 50 }])
    applyProgress(b, r, { bytes: 99999, transfers: 1 })
    expect(b.doneBytes).toBe(1000)
    expect(b.current).toEqual([])
    expect(r.transfers).toBe(1)
  })

  it("applyProgress shows the time left of the whole batch from its own numbers, not rclone's eta", () => {
    const b = batch({ plannedFiles: 3, plannedBytes: 1000 })
    const r = run()
    r.sendBytes = 1000
    r.countedBytes = 1000
    applyProgress(b, r, { bytes: 0, transfers: 0, eta: 5 }, 0)
    expect(b.eta).toBeNull()
    applyProgress(b, r, { bytes: 30, transfers: 0, eta: 5 }, 3_000)
    applyProgress(b, r, { bytes: 300, transfers: 1, eta: 5 }, 30_000)
    expect(b.eta).toBe(70)
  })

  it('a run of two jobs: the numbers add up across the jobs and the time left is the whole batch\'s between them', () => {
    // Two list copies of 400 and 600 bytes in one stats group: rclone's bytes and transfers go on counting.
    const b = batch({ direction: 'down', plannedFiles: 2, plannedBytes: 1000 })
    const r = run()
    r.sendBytes = 1000
    r.countedBytes = 1000
    const moving = (name: string, percentage: number) => [{ name, percentage, size: 1, bytes: 1 }]
    applyProgress(b, r, { bytes: 0, transfers: 0, transferring: moving('one/a.bin', 0) }, 0)
    applyProgress(b, r, { bytes: 30, transfers: 0, transferring: moving('one/a.bin', 7) }, 3_000)
    applyProgress(b, r, { bytes: 400, transfers: 1, transferring: [] }, 40_000)
    // Between the jobs: the first file is counted, nothing is being sent, and 600 bytes are left at 10 bytes/s.
    expect([b.doneFiles, b.doneBytes, b.current, b.eta]).toEqual([1, 400, [], 60])
    // The second job starts 2 s later; nothing moved meanwhile, and the shown time left stands (it is not 0, not unknown).
    applyProgress(b, r, { bytes: 400, transfers: 1, transferring: moving('two/b.bin', 0) }, 42_000)
    expect([b.doneFiles, b.doneBytes, b.eta]).toEqual([1, 400, 60])
    expect(b.current).toEqual([{ name: 'b.bin', percent: 0 }])
    applyProgress(b, r, { bytes: 1000, transfers: 2, transferring: [] }, 102_000)
    expect([b.doneFiles, b.doneBytes, b.eta, r.transfers]).toEqual([2, 1000, 0, 2])
  })

  it('applyProgress starts the time left afresh for a new run (after a pause)', () => {
    const b = batch({ plannedFiles: 3, plannedBytes: 1000 })
    const first = run()
    first.sendBytes = 1000
    first.countedBytes = 1000
    applyProgress(b, first, { bytes: 0 }, 0)
    applyProgress(b, first, { bytes: 30 }, 3_000)
    applyProgress(b, first, { bytes: 300 }, 30_000)
    expect(b.eta).toBe(70)
    const next = run()
    next.baseBytes = 300
    next.sendBytes = 700
    next.countedBytes = 700
    applyProgress(b, next, { bytes: 100 }, 31_000)
    expect(b.eta).toBeNull()
  })

  it('addFailedName keeps at most 20 names', () => {
    const r = run()
    for (let i = 0; i < 30; i++) addFailedName(r, `f${i}`)
    expect(r.failedNames.size).toBe(20)
  })

  it('notSending and failedCount', () => {
    const b = batch({ plannedFiles: 5, doneFiles: 2, skipped: 1, current: [], currentMore: 2 })
    notSending(b)
    expect('current' in b || 'currentMore' in b).toBe(false)
    expect(failedCount(b)).toBe(2)
    b.doneFiles = 9
    expect(failedCount(b)).toBe(0)
  })
})
