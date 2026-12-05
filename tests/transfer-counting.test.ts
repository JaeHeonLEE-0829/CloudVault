// Counting rules of a batch: plan, beginSend, applyProgress, failed names.
import { describe, expect, it } from 'vitest'
import {
  addFailedName, applyProgress, beginJob, beginSend, encryptedSize, failedCount, filesLeftOf, missingError, notSending, plan, planJobs, type Run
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

  // The first v12.2 rule (a finished file counted as 5 or 3 MB of work) failed under a speed limit: 300 files of 4 KiB
  // and one of 30 MiB at 0.3 MB/s showed about 10 s for 100 s. Now the bytes are counted as in v12.1, and an upload
  // shows at least the time its files left take.
  describe('v12.2 D: an upload shows the time of its bytes, and at least the time its files left take', () => {
    const MiB = 1024 * 1024
    /** A run that sends `bytes` (counted as they are, to keep the numbers plain). */
    const sending = (bytes: number): Run => {
      const r = run()
      r.sendBytes = bytes
      r.countedBytes = bytes
      return r
    }
    /** A run of one list copy of `files` files, `transfers` at once. */
    const copying = (bytes: number, files: number, transfers: number): Run => {
      const r = sending(bytes)
      planJobs(r, [{ files, transfers }])
      beginJob(r, { files, transfers })
      return r
    }

    it('the bytes are counted as before: while they say more than the files left, theirs is the value', () => {
      // 10 files of 1 MB, 4 at once.
      const b = batch({ plannedFiles: 10, plannedBytes: 10 * MiB })
      const r = copying(10 * MiB, 10, 4)
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 3 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 5 * MiB, transfers: 5 }, 30_000)
      // 5 MB left at 2 MB in 27 s: 67.5 s, as a download with these numbers shows. The 5 files left would take 2.1 s.
      expect(b.eta).toBe(67.5)
      // The percent and the 'n/m개' text read these, which are as before.
      expect([b.doneFiles, b.doneBytes, b.plannedBytes, b.plannedFiles]).toEqual([5, 5 * MiB, 10 * MiB, 10])
    })

    it('many small files left after the big ones: the files left times 0.42 s at 4 transfers, 0.24 s at 8', () => {
      for (const [transfers, seconds] of [[4, 420], [8, 240]]) {
        // Two films went first and fast; 1,000 small pictures are left, which the bytes take for a third of a second.
        const b = batch({ plannedFiles: 1002, plannedBytes: 1000 * MiB })
        const r = copying(1000 * MiB, 1002, transfers)
        applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
        applyProgress(b, r, { bytes: 100 * MiB, transfers: 0 }, 3_000)
        applyProgress(b, r, { bytes: 990 * MiB, transfers: 2 }, 30_000)
        expect(b.eta).toBeCloseTo(seconds, 6)
        expect([b.doneFiles, b.doneBytes]).toEqual([2, 990 * MiB])
      }
    })

    it('a download with the same numbers is its bytes alone, as before', () => {
      const b = batch({ direction: 'down', plannedFiles: 1002, plannedBytes: 1000 * MiB })
      const r = copying(1000 * MiB, 1002, 8)
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 100 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 990 * MiB, transfers: 2 }, 30_000)
      // 10 MB left at 890 MB in 27 s.
      expect(b.eta).toBeCloseTo((10 * 27) / 890, 6)
    })

    it('nothing shows before the bytes have a value, however many files are left', () => {
      const b = batch({ plannedFiles: 5000, plannedBytes: 1000 * MiB })
      const r = copying(1000 * MiB, 5000, 8)
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      expect(b.eta).toBeNull()
      applyProgress(b, r, { bytes: MiB, transfers: 10 }, 3_000)
      expect(b.eta).toBeNull()
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 20 }, 4_900)
      expect(b.eta).toBeNull()
      // Nor when nothing moves at all: no rate, no value.
      const still = batch({ plannedFiles: 5000, plannedBytes: 1000 * MiB })
      const r2 = copying(1000 * MiB, 5000, 8)
      for (const t of [0, 3_000, 10_000, 20_000]) applyProgress(still, r2, { bytes: 0, transfers: 0 }, t)
      expect(still.eta).toBeNull()
    })

    it('every byte is with Google while files are still being made: their time, and 0 once all are counted', () => {
      const b = batch({ plannedFiles: 2, plannedBytes: 2 * MiB })
      const r = copying(2 * MiB, 2, 4)
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 1 }, 10_000)
      expect(b.eta).toBe(0.42)
      applyProgress(b, r, { bytes: 2 * MiB, transfers: 2 }, 15_000)
      expect(b.eta).toBe(0)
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

    it('a run of several jobs shows the files left at the time per file of the job that runs now', () => {
      // 2 files copied 4 at once, then 1,000 small ones 8 at once: 100 MB of bytes went with the first two.
      const b = batch({ plannedFiles: 1002, plannedBytes: 101 * MiB })
      const r = sending(101 * MiB)
      planJobs(r, [{ files: 2, transfers: 4 }, { files: 1000, transfers: 8 }])
      beginJob(r, { files: 2, transfers: 4 })
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 10 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 50 * MiB, transfers: 1 }, 10_000)
      // 1,001 files left, at the first job's 0.42 s.
      expect(b.eta).toBeCloseTo(1001 * 0.42, 6)
      applyProgress(b, r, { bytes: 100 * MiB, transfers: 2 }, 20_000)
      beginJob(r, { files: 1000, transfers: 8 })
      applyProgress(b, r, { bytes: 100 * MiB, transfers: 2 }, 50_000)
      expect(b.eta).toBeCloseTo(1000 * 0.24, 6)
    })

    it('a run whose jobs are not known (nothing planned) is its bytes alone', () => {
      const b = batch({ plannedFiles: 1002, plannedBytes: 1000 * MiB })
      const r = sending(1000 * MiB)
      applyProgress(b, r, { bytes: 0, transfers: 0 }, 0)
      applyProgress(b, r, { bytes: 100 * MiB, transfers: 0 }, 3_000)
      applyProgress(b, r, { bytes: 990 * MiB, transfers: 2 }, 30_000)
      expect(b.eta).toBeCloseTo((10 * 27) / 890, 6)
    })

    it('the sandbox case: 300 files of 4 KiB and one of 30 MiB under a 0.3 MB/s limit show the time of the bytes, not about 10 s', () => {
      const sizes = [...Array.from({ length: 300 }, () => 4096), 30 * MiB]
      const total = sizes.reduce((n, s) => n + s, 0)
      const counted = sizes.reduce((n, s) => n + encryptedSize(s), 0)
      const b = batch({ plannedFiles: 301, plannedBytes: total })
      const r = run()
      r.sendBytes = total
      r.countedBytes = counted
      // Small on average: 8 at once.
      planJobs(r, [{ files: 301, transfers: 8 }])
      beginJob(r, { files: 301, transfers: 8 })
      // The limit holds the bytes at 0.3 MB/s whatever they belong to; the small files finish at Drive's 4.19 a second
      // and the big one with the last byte.
      const limit = 0.3 * MiB
      const end = counted / limit
      expect(end).toBeGreaterThan(100)
      const looks: { at: number; shown: number | null; real: number }[] = []
      for (let now = 0; now <= Math.floor(end); now++) {
        const bytes = Math.min(counted, limit * now)
        applyProgress(b, r, { bytes, transfers: Math.min(300, Math.floor(4.19 * now)) }, now * 1000)
        looks.push({ at: now, shown: b.eta, real: end - now })
      }
      // The small files are done after 72 s, with the big one still at 0.3 MB/s for half a minute.
      expect(b.doneFiles).toBe(300)
      for (const look of looks.filter((l) => l.at >= 5)) {
        // A shown value within two minutes is up to 5 s old: never less than the real time left, never 6 s more.
        expect(look.shown).not.toBeNull()
        expect((look.shown as number) - look.real).toBeGreaterThanOrEqual(-0.001)
        expect((look.shown as number) - look.real).toBeLessThan(6)
      }
      // What the first rule showed about 10 s for: 99 s at the first value, 84 s after 20 s.
      expect(looks[5].shown).toBeGreaterThan(95)
      expect(looks[20].shown).toBeGreaterThan(80)
    })

    /**
     * Sends `sizes` one after another as the 12-05 measurements say an upload goes (`perFile` seconds for each file
     * whatever its size, then its bytes at 13.2 MB/s), reads the progress every second and returns, for every tenth
     * second, the time left the batch showed and the time that was really left.
     */
    function simulate(direction: 'up' | 'down', sizes: number[], transfers: 4 | 8, perFile: number): { shown: number | null; real: number }[] {
      const total = sizes.reduce((n, s) => n + s, 0)
      const b = batch({ direction, plannedFiles: sizes.length, plannedBytes: total })
      const r = copying(total, sizes.length, transfers)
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

    /** The looks between the first minute and the last five; `share` is the shown time left over the real one (0 while none shows). */
    const shares = (points: { shown: number | null; real: number }[]): number[] =>
      points.filter((p, i) => i >= 6 && p.real > 300).map((p) => (p.shown === null ? 0 : p.shown / p.real))

    it('2,530 small files and a few large ones: the time left is never far below the real one (it was 5 minutes with 19 left)', () => {
      const points = simulate('up', pictureFolder(), 4, 0.4)
      // Nearly 19 minutes in all.
      expect(points[0].real).toBeGreaterThan(1100)
      // At every look at least four fifths of the real time left.
      expect(Math.min(...shares(points))).toBeGreaterThan(0.8)
      // By its bytes alone (as a download still counts) the same batch falls to a fraction of it once a film has gone.
      expect(Math.min(...shares(simulate('down', pictureFolder(), 4, 0.4)))).toBeLessThan(0.5)
    })

    it('the same folder 8 at a time (0.24 s a file) is never far below either', () => {
      expect(Math.min(...shares(simulate('up', pictureFolder(), 8, 0.24)))).toBeGreaterThan(0.8)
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
