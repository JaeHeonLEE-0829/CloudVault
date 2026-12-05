// Counting rules of a batch: plan, beginSend, applyProgress, failed names.
import { describe, expect, it } from 'vitest'
import {
  addFailedName, applyProgress, beginJob, beginSend, encryptedSize, failedCount, missingError, notSending, plan, planWork, type Run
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

  describe('v12.2 D: the time left of an upload counts files as work beside their bytes', () => {
    const MiB = 1024 * 1024
    /** A run that sends `bytes` (counted as they are, to keep the numbers plain). */
    const sending = (bytes: number): Run => {
      const r = run()
      r.sendBytes = bytes
      r.countedBytes = bytes
      return r
    }

    it('at 4 transfers a file is 5 MB of work: done = bytes + finished files x 5 MB, of all bytes + all files x 5 MB', () => {
      // 10 files of 1 MB: 10 MB of bytes and 50 MB of file work.
      const b = batch({ plannedFiles: 10, plannedBytes: 10 * MiB })
      const r = sending(10 * MiB)
      planWork(r, 'up', [{ files: 10, transfers: 4 }])
      beginJob(r, 'up', { files: 10, transfers: 4 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 3 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 5 * MiB, transfers: 5 }, 30_000)
      // 30 of 60 MB of work are done, 27 of them in the 27 s since the first 3 seconds: 30 s left.
      expect(b.eta).toBe(30)
      // The percent and the 'n/m개' text read these, which are as before.
      expect([b.doneFiles, b.doneBytes, b.plannedBytes, b.plannedFiles]).toEqual([5, 5 * MiB, 10 * MiB, 10])
    })

    it('the same numbers as a download: the bytes alone, as before', () => {
      const b = batch({ direction: 'down', plannedFiles: 10, plannedBytes: 10 * MiB })
      const r = sending(10 * MiB)
      planWork(r, 'down', [{ files: 10, transfers: 4 }])
      beginJob(r, 'down', { files: 10, transfers: 4 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 3 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 5 * MiB, transfers: 5 }, 30_000)
      // 5 MB left at 2 MB in 27 s.
      expect(b.eta).toBe(67.5)
    })

    it('at 8 transfers a file is 3 MB of work', () => {
      const b = batch({ plannedFiles: 10, plannedBytes: 10 * MiB })
      const r = sending(10 * MiB)
      planWork(r, 'up', [{ files: 10, transfers: 8 }])
      beginJob(r, 'up', { files: 10, transfers: 8 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 5 * MiB, transfers: 5 }, 30_000)
      // 20 of 40 MB are done, 18 of them in 27 s: 20 MB left take 30 s.
      expect(b.eta).toBe(30)
    })

    it('nothing is left only when every file is counted, not when the bytes have gone', () => {
      const b = batch({ plannedFiles: 2, plannedBytes: 2 * MiB })
      const r = sending(2 * MiB)
      planWork(r, 'up', [{ files: 2, transfers: 4 }])
      beginJob(r, 'up', { files: 2, transfers: 4 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: MiB, transfers: 0 }, 3_000)
      // Every byte is with Google, and Google is still making the second file.
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 1 }, 10_000)
      expect(b.eta).toBeGreaterThan(0)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 2 }, 15_000)
      expect(b.eta).toBe(0)
    })

    it('a run of several jobs: each job has its own weight, and a job that ended counts wholly (a file it left alone is not on its way)', () => {
      // 4 small files at 8 (3 MB each), then 1 file copied alone (5 MB): 17 MB of file work beside 5 MB of bytes.
      const b = batch({ plannedFiles: 5, plannedBytes: 5 * MiB })
      const r = sending(5 * MiB)
      planWork(r, 'up', [{ files: 4, transfers: 8 }, { files: 1, transfers: 1 }])
      expect(r.work?.total).toBe(17 * MiB)
      beginJob(r, 'up', { files: 4, transfers: 8 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: MiB, transfers: 0 }, 3_000)
      // The list copy ends having sent 3 of its 4 files (one was already there and was left alone).
      applyProgress(b, r, { bytes: 3 * MiB, transfers: 3 }, 20_000)
      beginJob(r, 'up', { files: 1, transfers: 1 })
      // (A shown value within two minutes stands for 5 s: the next look comes after that.)
      applyProgress(b, r, { bytes: 3 * MiB, transfers: 3 }, 26_000)
      // Done: 3 MB of bytes and the whole first job (12 MB); left: 2 MB of bytes and the last file's 5 MB.
      const done = 3 * MiB + 12 * MiB
      const rate = (done - MiB) / 23
      expect(b.eta).toBeCloseTo((22 * MiB - done) / rate, 6)
      // The most files a job of the run sent at once.
      expect(r.maxTransfers).toBe(8)
    })

    it('files skipped as identical are in neither total: the work is that of the files the run sends', () => {
      const send = file('new.jpg', MiB)
      const b = batch({ plannedFiles: 3, plannedBytes: MiB, skipped: 2 })
      const scan = scanOf([send, file('same1.jpg', MiB), file('same2.jpg', MiB)], { identical: ['same1.jpg', 'same2.jpg'] })
      const r = run()
      beginSend(b, scan, r, { sends: [{ g: scan.groups[0], f: send, overwrite: false }], unsent: [], ask: [] })
      planWork(r, 'up', [{ files: 1, transfers: 8 }])
      expect(r.work?.total).toBe(3 * MiB)
    })

    /**
     * Sends `sizes` one after another as the 12-05 measurements say an upload goes (`perFile` seconds for each file
     * whatever its size, then its bytes at 13.2 MB/s), reads the progress every second and returns, for every tenth
     * second, the time left the batch showed and the time that was really left.
     */
    function simulate(direction: 'up' | 'down', sizes: number[], transfers: 4 | 8, perFile: number): { shown: number | null; real: number }[] {
      const total = sizes.reduce((n, s) => n + s, 0)
      const b = batch({ direction, plannedFiles: sizes.length, plannedBytes: total })
      const r = sending(total)
      planWork(r, direction, [{ files: sizes.length, transfers }])
      beginJob(r, direction, { files: sizes.length, transfers })
      const perByte = 0.076 / MiB
      // When each file is done, and the bytes sent before it.
      const ends: number[] = []
      const before: number[] = []
      let t = 0
      let sent = 0
      for (const s of sizes) {
        before.push(sent)
        t += perFile + s * perByte
        sent += s
        ends.push(t)
      }
      const out: { shown: number | null; real: number }[] = []
      let i = 0
      for (let now = 0; now <= Math.ceil(t); now++) {
        while (i < sizes.length && ends[i] <= now) i++
        // The file on its way: Google's own time first, then its bytes.
        const into = i < sizes.length ? Math.max(0, now - (ends[i] - sizes[i] * perByte)) / perByte : 0
        const bytes = i < sizes.length ? before[i] + Math.min(sizes[i], into) : total
        applyProgress(b, r, { bytes, transfers: i }, now * 1000)
        if (now % 10 === 0) out.push({ shown: b.eta, real: Math.max(0, t - now) })
      }
      return out
    }

    /**
     * 2,530 pictures with five films of 100-274 MB between them, shaped like the 12-05 batch: the first 1,000 pictures
     * are 50 KB to 1.5 MB, the rest 50 KB each, and three of the films come near the end.
     */
    function pictureFolder(): number[] {
      const sizes = Array.from({ length: 2530 }, (_, i) => (i >= 1000 ? 50 * 1024 : i % 5 === 0 ? 1.5 * MiB : i % 5 === 1 ? 600 * 1024 : 50 * 1024))
      for (const [at, mb] of [[2500, 100], [2400, 120], [2300, 150], [400, 200], [100, 274]]) sizes.splice(at, 0, mb * MiB)
      return sizes
    }

    /** The largest miss of the shown time left, as a share of the real one, between the first minute and the last five. */
    const worstMiss = (points: { shown: number | null; real: number }[]): number =>
      Math.max(...points.filter((p, i) => i >= 6 && p.real > 300).map((p) => (p.shown === null ? 1 : Math.abs(p.shown - p.real) / p.real)))

    it('2,530 small files and a few large ones, 4 at a time: the time left stays near the real one from start to end', () => {
      const points = simulate('up', pictureFolder(), 4, 0.4)
      // Nearly 19 minutes in all.
      expect(points[0].real).toBeGreaterThan(1100)
      // Within a fifth of the real time left at every look (a shown value is up to 30 s old).
      expect(worstMiss(points)).toBeLessThan(0.2)
      // By its bytes alone (as before v12.2, and as a download still counts) the same batch is off by several times.
      expect(worstMiss(simulate('down', pictureFolder(), 4, 0.4))).toBeGreaterThan(2)
    })

    it('the same folder 8 at a time (0.24 s a file, 3 MB of work each) is as near', () => {
      const points = simulate('up', pictureFolder(), 8, 0.24)
      expect(worstMiss(points)).toBeLessThan(0.2)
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
