// route(): where each file of a pre-check goes, with a fake stat and a fake list of other batches.
import { describe, expect, it } from 'vitest'
import { route, sameTarget } from '../src/main/transfer/route'
import type { ScanFile, ScanGroup, ScanResult } from '../src/main/transfer/scan'
import type { TransferBatch } from '../src/shared/types'

const file = (rel: string, size = 10, dstRel?: string): ScanFile => ({ rel, size, modTime: '2020-01-01T00:00:00Z', dstRel })

function batch(over: Partial<TransferBatch> = {}): TransferBatch {
  return {
    id: 'b', direction: 'up', sources: [], target: 'T', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0,
    doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...over
  }
}

function scanOf(files: ScanFile[], over: Partial<ScanResult> = {}): ScanResult {
  const g: ScanGroup = { srcFs: 'C:/s', dstFs: 'v:/d', files, emptyDirs: [] }
  return { groups: [g], newFiles: [], identical: [], conflicts: [], existing: [], missing: [], totalFiles: files.length, totalBytes: 0, ...over }
}

const noStat = async (): Promise<null> => null
const alone = (b: TransferBatch) => ({ others: () => [b], stat: noStat })

describe('route', () => {
  it('new files go to their receiving path without overwrite', async () => {
    const a = file('a.txt'), b2 = file('b.txt', 5, 'B.txt')
    const b = batch()
    const r = await route(b, scanOf([a, b2], { newFiles: ['a.txt', 'b.txt'] }), alone(b))
    expect(r.sends.map((s) => [s.f.rel, s.to, s.overwrite])).toEqual([['a.txt', undefined, false], ['b.txt', 'B.txt', false]])
    expect(r.unsent).toEqual([])
    expect(r.ask).toEqual([])
  })

  it('skip counts each skipped conflict once across runs and lowers plannedBytes', async () => {
    const c = file('c.txt', 7)
    const b = batch({ policy: 'skip', plannedBytes: 20 })
    const scan = scanOf([c], { conflicts: ['c.txt'] })
    const r1 = await route(b, scan, alone(b))
    expect(r1.sends).toEqual([])
    expect([b.skipped, b.plannedBytes, b.conflicts]).toEqual([1, 13, ['c.txt']])
    await route(b, scan, alone(b))
    expect([b.skipped, b.plannedBytes, b.conflicts]).toEqual([1, 13, ['c.txt']])
  })

  it('replace sends only the answered conflicts and asks about the rest', async () => {
    const x = file('x.txt'), y = file('y.txt')
    const b = batch({ policy: 'replace', conflicts: ['x.txt'] })
    const r = await route(b, scanOf([x, y], { conflicts: ['x.txt', 'y.txt'] }), alone(b))
    expect(r.sends.map((s) => [s.f.rel, s.overwrite])).toEqual([['x.txt', true]])
    expect(r.ask.map((f) => f.rel)).toEqual(['y.txt'])
  })

  it('keepBoth picks "a (2).txt" avoiding names of other batches into the same target', async () => {
    const a = file('a.txt')
    const b = batch({ policy: 'keepBoth' })
    const other = batch({ id: 'o', target: '/T/', keepBothNames: { 'z.txt': 'a (2).txt' } })
    const elsewhere = batch({ id: 'e', target: 'Other', keepBothNames: { 'q.txt': 'a (3).txt' } })
    const scan = scanOf([a], { conflicts: ['a.txt'], existing: ['a.txt'] })
    const r = await route(b, scan, { others: () => [b, other, elsewhere], stat: noStat })
    expect(r.sends.map((s) => [s.f.rel, s.to, s.overwrite])).toEqual([['a.txt', 'a (3).txt', false]])
    expect(b.keepBothNames).toEqual({ 'a.txt': 'a (3).txt' })
  })

  it('a recorded keepBoth name holding a file of the same size counts as sent (not in sends)', async () => {
    const a = file('a.txt', 10)
    const b = batch({ policy: 'keepBoth', keepBothNames: { 'a.txt': 'a (2).txt' } })
    const scan = scanOf([a], { conflicts: ['a.txt'], existing: ['a.txt', 'a (2).txt'] })
    const r = await route(b, scan, { others: () => [b], stat: async () => ({ Size: 10, IsDir: false }) })
    expect(r.sends).toEqual([])
    expect(r.unsent).toEqual([])
  })

  it('a recorded name holding another size is unsent', async () => {
    const a = file('a.txt', 10)
    const b = batch({ policy: 'keepBoth', keepBothNames: { 'a.txt': 'a (2).txt' } })
    const scan = scanOf([a], { conflicts: ['a.txt'], existing: ['a.txt', 'a (2).txt'] })
    const r = await route(b, scan, { others: () => [b], stat: async () => ({ Size: 11, IsDir: false }) })
    expect(r.sends).toEqual([])
    expect(r.unsent.map((f) => f.rel)).toEqual(['a.txt'])
  })

  it('an unknown policy asks about every conflict', async () => {
    const x = file('x.txt'), y = file('y.txt')
    const b = batch({ policy: 'weird' as never })
    const r = await route(b, scanOf([x, y], { conflicts: ['x.txt', 'y.txt'] }), alone(b))
    expect(r.sends).toEqual([])
    expect(r.ask.map((f) => f.rel)).toEqual(['x.txt', 'y.txt'])
  })

  it('sameTarget ignores outer slashes and letter case', () => {
    expect(sameTarget('/A/b/', 'a/B')).toBe(true)
    expect(sameTarget('a', 'b')).toBe(false)
  })
})
