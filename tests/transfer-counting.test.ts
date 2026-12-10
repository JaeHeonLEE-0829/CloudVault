// Counting rules of a batch: plan, beginSend, applyProgress, failed names.
import { describe, expect, it } from 'vitest'
import {
  addFailedName, applyProgress, beginJob, beginSend, encryptedSize, failedCount, filesLeftOf, leftOf, missingError, notSending, plan, planJobs, type Run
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

  it('v13.7 review pass 2 (N2): assumedSame is raised on every run, and the rerun file still counts as not compared', () => {
    const b = batch()
    // Run 1: X is new; nothing is taken for the same.
    plan(b, scanOf([file('x', 5), file('y', 5)], { newFiles: ['x', 'y'] }))
    expect(b.assumedSame).toBeUndefined()
    // The run is cut after y went. Run 2: X meanwhile has a same-size, other-date twin there, and the setting says 'same'.
    const second = scanOf([file('x', 5), file('y', 5)], { identical: ['x', 'y'], assumedSame: ['x'] })
    plan(b, second)
    expect([b.plannedFiles, b.skipped, b.assumedSame]).toEqual([2, 0, 1])
    // beginSend then counts X as sent by an earlier run: only the mark says it never arrived.
    const r = run()
    beginSend(b, second, r, { sends: [], unsent: [], ask: [] })
    expect(b.doneFiles).toBe(2)
    // A later run with fewer such files never lowers it.
    plan(b, scanOf([file('x', 5), file('y', 5)], { identical: ['x', 'y'] }))
    expect(b.assumedSame).toBe(1)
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
    // 1000 MiB planned: 600 are sent now, 400 belong to a file that waits for the answer.
    const MiB = 1024 * 1024
    const send = file('send.bin', 600 * MiB), held = file('held.bin', 400 * MiB)
    const b = batch({ direction: 'down', plannedFiles: 2, plannedBytes: 1000 * MiB })
    const scan = scanOf([send, held])
    const r = run()
    beginSend(b, scan, r, { sends: [{ g: scan.groups[0], f: send, overwrite: false }], unsent: [], ask: [held] })
    expect([r.heldBytes, r.baseBytes, r.sendBytes]).toEqual([400 * MiB, 0, 600 * MiB])
    // What is left for the time left is what the run sends, never the held 400.
    expect(leftOf(r, 0, 300 * MiB, r.sendBytes, () => 1).small.bytes).toBe(300 * MiB)
    // One file moving at 10 MiB/s: with 300 of its 600 left the batch shows about 30 s (with the held 400 it would read 70).
    for (let t = 0; t <= 30; t++) {
      applyProgress(b, r, { bytes: 10 * MiB * t, transferring: [{ name: 'send.bin', size: 600 * MiB, bytes: 10 * MiB * t, percentage: (10 * t) / 6 }] }, t * 1000)
    }
    expect(b.eta).toBeGreaterThan(24)
    expect(b.eta).toBeLessThan(36)
    // And it is 0 when the run has sent everything it sends (the batch's bytes stay below planned).
    applyProgress(b, r, { bytes: 600 * MiB, transfers: 1 }, 60_000)
    expect([b.doneBytes, b.eta]).toEqual([600 * MiB, 0])
    // A 'keepBoth' file whose name was taken is held back the same way.
    const r2 = run()
    beginSend(batch({ plannedFiles: 2, plannedBytes: 1000 }), scan, r2, { sends: [{ g: scan.groups[0], f: send, overwrite: false }], unsent: [held], ask: [] })
    expect(r2.heldBytes).toBe(400 * MiB)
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
    expect(b.current).toEqual([{ name: 'f.bin', percent: 50, size: 1, bytes: 1 }])
    applyProgress(b, r, { bytes: 99999, transfers: 1 })
    expect(b.doneBytes).toBe(1000)
    expect(b.current).toEqual([])
    expect(r.transfers).toBe(1)
  })

  describe('v13 B2: every file on its way', () => {
    it('each file has its name, percent, size, bytes sent and speed; what rclone does not say is left out', () => {
      const b = batch({ plannedFiles: 3, plannedBytes: 3000 })
      const r = run()
      r.sendBytes = 3000
      r.countedBytes = 3000
      applyProgress(b, r, {
        bytes: 10,
        transferring: [
          { name: 'a/b/one.bin', size: 2000, bytes: 500, percentage: 25, speed: 123.4 },
          // An encrypted upload counts a little more than the file: never shown as more than its size.
          { name: 'two.jpg', size: 100, bytes: 132, percentage: 101, speed: 0 },
          // No size yet.
          { name: 'three.jpg' },
          // Not a transfer rclone names.
          { size: 5 }
        ]
      })
      expect(b.current).toEqual([
        { name: 'one.bin', percent: 25, size: 2000, bytes: 500, speed: 123.4 },
        { name: 'two.jpg', percent: 100, size: 100, bytes: 100 },
        { name: 'three.jpg', percent: 0 }
      ])
      expect(b.currentMore).toBeUndefined()
    })

    it('up to 32 are listed; beyond that they are counted', () => {
      const b = batch({ plannedFiles: 40, plannedBytes: 4000 })
      const r = run()
      r.sendBytes = 4000
      r.countedBytes = 4000
      const flying = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, size: 100, bytes: 10, percentage: 10 }))
      applyProgress(b, r, { bytes: 1, transferring: flying(32) })
      expect([b.current?.length, b.currentMore]).toEqual([32, undefined])
      applyProgress(b, r, { bytes: 2, transferring: flying(35) })
      expect([b.current?.length, b.currentMore]).toEqual([32, 3])
      applyProgress(b, r, { bytes: 3, transferring: flying(2) })
      expect([b.current?.length, b.currentMore]).toEqual([2, undefined])
    })
  })

  // The time left itself is judged on simulated batches in transfer-estimator.test.ts; here: what applyProgress gives it.
  describe('v13 B1: the time left of a run', () => {
    const MiB = 1024 * 1024
    const sending = (bytes: number): Run => {
      const r = run()
      r.sendBytes = bytes
      r.countedBytes = bytes
      return r
    }
    const moving = (name: string, size: number, bytes: number) => [{ name, size, bytes, percentage: (100 * bytes) / size }]

    it("is the batch's own, not rclone's eta: nothing in the first 5 seconds, then a value at every read", () => {
      const b = batch({ direction: 'down', plannedFiles: 1, plannedBytes: 100 * MiB })
      const r = sending(100 * MiB)
      const seen: (number | null)[] = []
      for (let t = 0; t <= 60; t++) {
        applyProgress(b, r, { bytes: t * MiB, eta: 5, transferring: moving('film.mkv', 100 * MiB, t * MiB) }, t * 1000)
        seen.push(b.eta)
      }
      expect(seen.slice(0, 5).every((v) => v === null)).toBe(true)
      expect(seen.slice(5).every((v) => v !== null)).toBe(true)
      // 1 MiB/s with 40 MiB left: about 40 s, whatever rclone's own eta says (and though 30 MiB/s was expected).
      expect(b.eta).toBeGreaterThan(34)
      expect(b.eta).toBeLessThan(46)
      // Another value at every read (no 30-second holds).
      expect(new Set(seen.slice(5)).size).toBe(seen.length - 5)
    })

    it('no value while nothing has moved', () => {
      const b = batch({ plannedFiles: 5000, plannedBytes: 1000 * MiB })
      const r = sending(1000 * MiB)
      for (const t of [0, 3_000, 10_000, 20_000]) applyProgress(b, r, { bytes: 0, transfers: 0 }, t)
      expect(b.eta).toBeNull()
    })

    it('every byte is with Google while files are still being made: not 0 until all are counted', () => {
      const b = batch({ plannedFiles: 2, plannedBytes: 2 * MiB })
      const r = sending(2 * MiB)
      planJobs(r, [{ files: 2, transfers: 4 }])
      beginJob(r, { files: 2, transfers: 4 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 1 }, 10_000)
      // One file is still to be confirmed: about the seconds a file takes, not nothing.
      expect(b.eta).toBeGreaterThan(0)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 2 }, 15_000)
      expect(b.eta).toBe(0)
    })

    it('a new run (after a pause) starts afresh', () => {
      const b = batch({ plannedFiles: 3, plannedBytes: 1000 })
      const first = sending(1000)
      for (let t = 0; t <= 10; t++) applyProgress(b, first, { bytes: 10 * t, transferring: moving('a', 1000, 10 * t) }, t * 1000)
      expect(b.eta).not.toBeNull()
      const next = run()
      next.baseBytes = 100
      next.sendBytes = 900
      next.countedBytes = 900
      applyProgress(b, next, { bytes: 100 }, 11_000)
      expect(b.eta).toBeNull()
    })

    it('small files that only wait for Google: the files left at the seconds one takes, by how many go at once', () => {
      for (const [transfers, perFile] of [[8, 0.26], [16, 0.14], [32, 0.08]] as const) {
        const b = batch({ plannedFiles: 3000, plannedBytes: 3000 * 1000 })
        const r = sending(3000 * 1000)
        const job = { files: 3000, transfers, bytes: 3000 * 1000, kind: 'small' as const }
        planJobs(r, [job])
        beginJob(r, job)
        // As many a second as the measurement gave; no file is ever seen part-sent.
        const perSecond = 1 / perFile
        for (let t = 0; t <= 60; t++) {
          const done = Math.floor(perSecond * t)
          applyProgress(b, r, { bytes: done * 1000, transfers: done, transferring: Array.from({ length: transfers }, (_, i) => ({ name: `f${i}`, size: 1000, bytes: 0 })) }, t * 1000)
        }
        const real = (3000 - Math.floor(perSecond * 60)) * perFile
        expect(Math.abs((b.eta as number) - real) / real).toBeLessThan(0.1)
      }
    })

    it('what the queue gives the run (pace.json, the speed limit) is what its time left starts from', () => {
      const b = batch({ plannedFiles: 1000, plannedBytes: 1000 })
      const r = sending(1000)
      const job = { files: 1000, transfers: 16, bytes: 1000, kind: 'small' as const }
      planJobs(r, [job])
      beginJob(r, job)
      // Earlier batches found a file to take half a second here.
      r.pace = { priors: { perByte: { small: 1e-7, big: 1e-7 } }, secondsPerFile: () => 0.5 }
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 1, transfers: 1 }, 1_000)
      applyProgress(b, r, { bytes: 10, transfers: 10 }, 5_000)
      // 990 files at about 0.5 s each (the run's own 5 seconds say the same).
      expect(b.eta).toBeGreaterThan(990 * 0.5 * 0.9)
      expect(b.eta).toBeLessThan(990 * 0.5 * 1.1)

      // A speed limit: no byte is counted faster than it, from the first value.
      const big = batch({ plannedFiles: 1, plannedBytes: 100 * MiB })
      const r2 = sending(100 * MiB)
      r2.pace = { priors: { perByte: { small: 1e-8, big: 1e-8 } }, secondsPerFile: () => 0.1, limit: MiB }
      applyProgress(big, r2, { bytes: 0 }, 0)
      applyProgress(big, r2, { bytes: 1 }, 5_000)
      expect(big.eta).toBeGreaterThan(95)
    })

    it('the files left of a run of several jobs: a file on its way counts as left, a job that ended counts wholly, the later jobs wait', () => {
      // 4 small files, 8 at once, then 1 file copied alone.
      const r = sending(5 * MiB)
      planJobs(r, [{ files: 4, transfers: 8 }, { files: 1, transfers: 1 }])
      expect(filesLeftOf(r, 0)).toBe(5)
      beginJob(r, { files: 4, transfers: 8 })
      expect([filesLeftOf(r, 0), filesLeftOf(r, 3), r.jobs?.transfers]).toEqual([5, 2, 8])
      // The list copy ends having sent 3 of its 4 files (one was already there and was left alone): that one is no
      // longer on its way.
      r.transfers = 3
      beginJob(r, { files: 1, transfers: 1 })
      expect([filesLeftOf(r, 3), filesLeftOf(r, 4), r.jobs?.transfers]).toEqual([1, 0, 1])
      // Never below nothing, should rclone count more than the job has.
      expect(filesLeftOf(r, 9)).toBe(0)
      // The most files a job of the run sent at once (the app.log line of the batch).
      expect(r.maxTransfers).toBe(8)
    })

    it('leftOf: files and bytes left by kind of job, each job at its own seconds per file', () => {
      const r = sending(1000 + 5000 + 300)
      const small = { files: 10, transfers: 16, bytes: 1000, kind: 'small' as const }
      const large = { files: 2, transfers: 4, bytes: 5000, kind: 'big' as const }
      const alone = { files: 1, transfers: 1, bytes: 300, kind: 'small' as const }
      const perFile = (n: number): number => ({ 16: 0.14, 4: 0.42, 1: 2 })[n] ?? 9
      planJobs(r, [small, large, alone])
      // Before any job runs: everything is still to come.
      const before = leftOf(r, 0, 0, r.sendBytes, perFile)
      expect(before.small.fileSeconds).toBeCloseTo(10 * 0.14 + 2, 9)
      expect(before.big.fileSeconds).toBeCloseTo(2 * 0.42, 9)
      expect([before.small.bytes, before.big.bytes]).toEqual([1300, 5000])
      beginJob(r, small, 0)
      // 4 of the 10 are counted and 400 bytes sent.
      const during = leftOf(r, 4, 400, r.sendBytes, perFile)
      expect(during.small.fileSeconds).toBeCloseTo(6 * 0.14 + 2, 9)
      expect(during.small.bytes).toBe(600 + 300)
      expect(during.big).toEqual({ fileSeconds: 2 * 0.42, bytes: 5000 })
      // The small job ended one file short (it was already there): the large job starts, and only its own are left.
      r.transfers = 9
      beginJob(r, large, 900)
      const later = leftOf(r, 10, 900 + 2500, r.sendBytes, perFile)
      expect(later.big.fileSeconds).toBeCloseTo(1 * 0.42, 9)
      expect(later.big.bytes).toBe(2500)
      expect(later.small).toEqual({ fileSeconds: 2, bytes: 300 })
    })

    it('leftOf: a run whose jobs do not say their bytes, or with none planned, counts every byte left with the job that runs now', () => {
      const r = sending(1000)
      expect(leftOf(r, 0, 250, 1000, () => 1)).toEqual({ small: { fileSeconds: 0, bytes: 750 }, big: { fileSeconds: 0, bytes: 0 } })
      planJobs(r, [{ files: 3, transfers: 4 }])
      beginJob(r, { files: 3, transfers: 4 })
      expect(leftOf(r, 1, 250, 1000, () => 0.5)).toEqual({ small: { fileSeconds: 1, bytes: 750 }, big: { fileSeconds: 0, bytes: 0 } })
    })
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
