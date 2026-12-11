// v13.11: the transfer list with each extract job's upload batches under it, and what a row's 앱에서 열기 /
// 탐색기에서 열기 focuses (the items as they landed, from the row's own data).
import { describe, expect, it } from 'vitest'
import { extractFocus, transferRows, type ListRow } from '../src/renderer/src/screens/extractView'
import { FOCUS_MAX, batchTops, extractTops, landedPath, moveTops } from '../src/shared/landed'
import { arrivedOf, MoveJobs } from '../src/main/vault/moveJobs'
import { OPEN_TEXT, revealItemOr } from '../src/main/vault/open'
import type { ExtractJob, TransferBatch, VaultJob } from '../src/shared/types'

function job(over: Partial<ExtractJob> = {}): ExtractJob {
  return { id: 'x1', name: '사진.zip', path: '여행/사진.zip', folder: '여행', volumes: 1, bytes: 1000, afterwards: 'keep', status: 'running', phase: 'receive', createdAt: 1, ...over }
}
function move(over: Partial<VaultJob> = {}): VaultJob {
  return { id: 'move-1', kind: 'move', name: 'a', count: 1, target: '', status: 'running', done: 0, moved: 0, startedAt: 10, ...over }
}
const batch = (id: string, over: Partial<TransferBatch> = {}): TransferBatch =>
  ({ id, direction: 'up', sources: [], target: '', name: id, status: 'waiting', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 1, ...over }) as TransferBatch

const ids = (rows: ListRow[]): string[] =>
  rows.map((r) => (r.kind === 'batch' ? `${r.under === null ? '' : '  '}${r.batch.id}${r.last ? '.' : ''}` : r.job.id))

describe('transferRows: an extract job and its upload batches side by side', () => {
  it('puts each job its own batches right under it, the rest in the queue order', () => {
    const batches = [batch('b1'), batch('e1a'), batch('b2'), batch('e1b'), batch('e2a')]
    const ex = [job({ id: 'e1', phase: 'upload', batches: ['e1a', 'e1b'] }), job({ id: 'e2', status: 'done', endedAt: 9, batches: ['e2a'] })]
    const rows = transferRows(batches, [move({ id: 'm1' })], ex)
    expect(ids(rows)).toEqual(['e1', '  e1a', '  e1b.', 'm1', 'b1', 'b2', 'e2', '  e2a.'])
    expect(rows[0]).toMatchObject({ kind: 'extract', joined: 2 })
    expect(rows[6]).toMatchObject({ kind: 'extract', joined: 1 })
  })

  it('joins by the ids the job recorded, never by names; a batch already cleared is simply not there', () => {
    const batches = [batch('b1', { name: '사진' }), batch('e1b')]
    const rows = transferRows(batches, [], [job({ id: 'e1', name: '사진.zip', status: 'done', endedAt: 5, batches: ['gone', 'e1b'] })])
    expect(ids(rows)).toEqual(['b1', 'e1', '  e1b.'])
  })

  it('a batch claimed by two jobs is joined to the first one only; a job without batches stands alone', () => {
    const rows = transferRows([batch('s')], [], [job({ id: 'a', batches: ['s'] }), job({ id: 'b', status: 'waiting', batches: ['s'] }), job({ id: 'c' })])
    expect(ids(rows)).toEqual(['a', '  s.', 'b', 'c'])
    expect(rows.find((r) => r.kind === 'extract' && r.job.id === 'c')).toMatchObject({ joined: 0 })
  })

  it('every batch and job appears exactly once', () => {
    const batches = [batch('1'), batch('2'), batch('3')]
    const rows = transferRows(batches, [move({ id: 'm', status: 'done', endedAt: 3 })], [job({ id: 'e', batches: ['2', '3', '2'] })])
    expect(rows).toHaveLength(5)
    expect(ids(rows)).toEqual(['e', '  2', '  3.', '1', 'm'])
  })
})

describe('batchTops: an upload batch top items as they landed', () => {
  it('as recorded when queued, a kept-both top file by its new name', () => {
    const b = batch('u', { target: '사진/2024', tops: ['사진/2024/a.jpg', '사진/2024/폴더', '사진/2024/b.txt'], keepBothNames: { 'a.jpg': 'a (2).jpg', '폴더/x.jpg': '폴더/x (2).jpg' } })
    expect(batchTops(b)).toEqual(['사진/2024/a (2).jpg', '사진/2024/폴더', '사진/2024/b.txt'])
  })
  it('none for a download or a batch from before v13.11', () => {
    expect(batchTops(batch('d', { direction: 'down', tops: ['x'] }))).toEqual([])
    expect(batchTops(batch('old', { sources: ['C:\\a\\b.jpg'] }))).toEqual([])
  })
  it('at the top of the vault, and never more than FOCUS_MAX', () => {
    expect(batchTops(batch('t', { target: '', tops: ['a'], keepBothNames: { a: 'a (2)' } }))).toEqual(['a (2)'])
    const many = Array.from({ length: FOCUS_MAX + 5 }, (_, i) => `f${i}`)
    expect(batchTops(batch('m', { tops: many }))).toHaveLength(FOCUS_MAX)
    expect(landedPath('/A/', 'x')).toBe('A/x')
  })
})

describe('extract and move jobs', () => {
  it('an extract job: its recorded tops, else its one folder; loose entries from its batches (kept-both names included)', () => {
    expect(extractTops(job({ tops: ['여행/사진'] }))).toEqual(['여행/사진'])
    expect(extractTops(job({ upload: { shape: 'wrapped', name: '사진 (2)', renamed: true } }))).toEqual(['여행/사진 (2)'])
    expect(extractTops(job({ upload: { shape: 'loose', name: 'a', renamed: false } }))).toEqual([])
    const loose = job({ upload: { shape: 'loose', name: 'a.jpg', renamed: false }, tops: ['여행/a.jpg', '여행/b.jpg'], batches: ['u1'] })
    const b = batch('u1', { target: '여행', tops: ['여행/a.jpg', '여행/b.jpg'], keepBothNames: { 'b.jpg': 'b (2).jpg' } })
    expect(extractFocus(loose, [b])).toEqual(['여행/a.jpg', '여행/b (2).jpg'])
    // Its batches cleared already: what the job recorded.
    expect(extractFocus(loose, [])).toEqual(['여행/a.jpg', '여행/b.jpg'])
  })

  it('a move job: where the picked items arrived (a kept-both name, a merged folder by its name)', () => {
    const changes = [
      { kind: 'move', from: 'A/x.jpg', to: 'B/x (1).jpg' },
      { kind: 'move', from: 'A/F/inner.txt', to: 'B/F/inner.txt' },
      { kind: 'remove', path: 'A/F' },
      { kind: 'move', from: 'A/y.jpg', to: 'B/y.jpg' }
    ]
    expect(arrivedOf(['A/x.jpg', 'A/F', 'A/y.jpg'], changes, 'B')).toEqual(['B/x (1).jpg', 'B/F', 'B/y.jpg'])
    expect(arrivedOf([], changes, 'B')).toEqual([])
    expect(moveTops(move({ arrived: ['B/x (1).jpg'] }))).toEqual(['B/x (1).jpg'])
    expect(moveTops(move())).toEqual([])
  })

  it('MoveJobs keeps the arrived items with the ended job', () => {
    const jobs = new MoveJobs({ now: () => 100 })
    const id = jobs.begin({ name: 'x.jpg', count: 2, target: 'B' })
    jobs.end(id, { report: { moved: 2, total: 2, went: ['A/x.jpg', 'A/y.jpg'] } }, ['B/x.jpg', 'B/y.jpg'])
    expect(jobs.list()[0].arrived).toEqual(['B/x.jpg', 'B/y.jpg'])
    const id2 = jobs.begin({ name: 'z', count: 1, target: 'B' })
    jobs.end(id2, { report: { moved: 1, total: 1, went: ['A/z'] } })
    expect(jobs.list().find((j) => j.id === id2)?.arrived).toBeUndefined()
  })
})

describe('revealItemOr: Explorer with the row item selected', () => {
  const there = (set: string[]) => async (x: string) => set.includes(x)
  const base = { folder: 'A', openFolder: true, mounted: true, mountPoint: 'X:' }
  it('selects the item when the drive has it', async () => {
    expect(await revealItemOr({ ...base, item: 'A/b.jpg' }, there(['X:\\A\\b.jpg', 'X:\\A']))).toEqual({ select: 'X:\\A\\b.jpg' })
  })
  it('opens the folder when the item is not there, or there is none', async () => {
    expect(await revealItemOr({ ...base, item: 'A/gone.jpg' }, there(['X:\\A']))).toEqual({ open: 'X:\\A' })
    expect(await revealItemOr({ ...base, item: null }, there(['X:\\A']))).toEqual({ open: 'X:\\A' })
  })
  it('keeps the refusal when the drive is not connected', async () => {
    expect(await revealItemOr({ ...base, mounted: false, item: 'A/b.jpg' }, there([]))).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
  })
})
