// v13.6 T1: the moves of the vault as jobs of the transfer tab (vault/moveJobs.ts): statuses, the told list and how
// often it is told, the rate, the newest 30 finished kept, a stop and a clear. With a fake clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FINISHED_KEPT, MoveJobs, RATE_WINDOW_MS, TELL_MS, moveTimeText } from '../src/main/vault/moveJobs'
import type { VaultJob } from '../src/shared/types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => {
  vi.useRealTimers()
})

/** Jobs telling into a list, on the fake clock. */
function jobs(): { j: MoveJobs; told: VaultJob[][] } {
  const told: VaultJob[][] = []
  return { j: new MoveJobs({ tell: (l) => void told.push(l), now: () => Date.now() }), told }
}
const start = { name: '사진.jpg', count: 3, target: '보관/2026' }
const ID_LIKE = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123'

describe('MoveJobs', () => {
  it('a job begins running (told at once), counts as it goes, and ends done with the whole job’s rate', () => {
    const { j, told } = jobs()
    const id = j.begin({ ...start, choice: 'merge' })
    expect(told).toHaveLength(1)
    expect(told[0]).toEqual([
      { id, kind: 'merge', name: '사진.jpg', count: 3, target: '보관/2026', status: 'running', done: 0, moved: 0, startedAt: 1_000_000 }
    ])
    vi.advanceTimersByTime(1000)
    j.progress(id, 1, 4)
    expect(j.list()[0]).toMatchObject({ done: 1, moved: 4, rate: 4 })
    vi.advanceTimersByTime(3000)
    j.end(id, { report: { moved: 3, total: 3, done: { choice: 'merge', items: 10, renamed: 1, merged: 2, kept: ['a', 'b'] } } })
    expect(told.at(-1)).toEqual([
      { id, kind: 'merge', name: '사진.jpg', count: 3, target: '보관/2026', status: 'done', done: 3, moved: 10, rate: 2.5, startedAt: 1_000_000, endedAt: 1_004_000, kept: 2 }
    ])
  })

  it('the rate is absent until two items went, then over about the last RATE_WINDOW_MS', () => {
    const { j } = jobs()
    const id = j.begin(start)
    vi.advanceTimersByTime(500)
    j.progress(id, 1, 1)
    expect(j.list()[0].rate).toBeUndefined()
    vi.advanceTimersByTime(500)
    j.progress(id, 2, 2)
    expect(j.list()[0].rate).toBe(2)
    // 30 seconds later at a steady 1 a second: the window forgets the fast start.
    for (let s = 1; s <= 30; s++) {
      vi.advanceTimersByTime(1000)
      j.progress(id, 2, 2 + s)
    }
    expect(j.list()[0].rate).toBe(1)
    expect(RATE_WINDOW_MS).toBe(10_000)
    // Done counts never pass the picked count, nor go back.
    j.progress(id, 9, 1)
    expect(j.list()[0]).toMatchObject({ done: 3, moved: 32 })
  })

  it('progress is told at most every TELL_MS while running; a stop asked and the end are told at once and drop what was waiting', () => {
    const { j, told } = jobs()
    const id = j.begin(start)
    expect(told).toHaveLength(1)
    vi.advanceTimersByTime(10)
    j.progress(id, 1, 1)
    j.progress(id, 2, 2)
    expect(told).toHaveLength(1)
    vi.advanceTimersByTime(TELL_MS - 11)
    expect(told).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(told).toHaveLength(2)
    expect(told[1][0]).toMatchObject({ done: 2, moved: 2 })
    // Long after the last tell, progress is told at once.
    vi.advanceTimersByTime(1000)
    j.progress(id, 3, 3)
    expect(told).toHaveLength(3)
    // A progress waiting, then a stop: told at once (the waiting progress with it).
    vi.advanceTimersByTime(10)
    j.progress(id, 3, 4)
    expect(j.requestStop(id)).toBe(true)
    expect(told).toHaveLength(4)
    expect(told[3][0]).toMatchObject({ status: 'stopping', moved: 4 })
    // Progress right after waits; the end is told at once and the waiting one is not told after it.
    j.progress(id, 3, 5)
    expect(told).toHaveLength(4)
    j.end(id, { report: { moved: 3, total: 3 } })
    expect(told).toHaveLength(5)
    expect(told[4][0]).toMatchObject({ status: 'done' })
    vi.advanceTimersByTime(TELL_MS * 4)
    expect(told).toHaveLength(5)
    expect(TELL_MS).toBe(250)
  })

  it('statuses: stopping then stopped; failed with where and why (ids dropped); failed from what was thrown; a resumed move is marked', () => {
    const { j } = jobs()
    const a = j.begin(start)
    expect(j.stopAsked(a)).toBe(false)
    expect(j.requestStop(a)).toBe(true)
    expect(j.stopAsked(a)).toBe(true)
    expect(j.list()[0].status).toBe('stopping')
    j.end(a, { report: { moved: 1, total: 3, stopped: true } })
    expect(j.list().find((x) => x.id === a)).toMatchObject({ status: 'stopped', done: 1, moved: 1 })
    const b = j.begin({ ...start, choice: 'keepBoth', resumed: true })
    j.end(b, { report: { moved: 0, total: 3, failed: { name: 'Album/b.txt', error: `file ${ID_LIKE} not found` }, done: { choice: 'keepBoth', items: 2, renamed: 0, merged: 0, kept: [] } } })
    const fb = j.list().find((x) => x.id === b)!
    expect(fb).toMatchObject({ kind: 'keepBoth', resumed: true, status: 'failed', failedName: 'Album/b.txt', error: 'file … not found', done: 0, moved: 2 })
    expect(fb.kept).toBeUndefined()
    const c = j.begin(start)
    j.end(c, { error: new Error(`옮기지 못했습니다: ${ID_LIKE}`) })
    expect(j.list().find((x) => x.id === c)).toMatchObject({ kind: 'move', status: 'failed', error: '옮기지 못했습니다: …' })
    expect(j.list().find((x) => x.id === c)?.failedName).toBeUndefined()
    expect(j.list().find((x) => x.id === a)?.resumed).toBeUndefined()
  })

  it('a stop of an unknown or finished id changes nothing; a second end and late progress are ignored', () => {
    const { j, told } = jobs()
    const id = j.begin(start)
    expect(j.requestStop('move-999')).toBe(false)
    expect(j.stopAsked('move-999')).toBe(false)
    j.end(id, { report: { moved: 3, total: 3 } })
    const n = told.length
    expect(j.requestStop(id)).toBe(false)
    expect(j.stopAsked(id)).toBe(false)
    j.end(id, { error: new Error('late') })
    j.progress(id, 1, 1)
    vi.advanceTimersByTime(TELL_MS * 4)
    expect(told).toHaveLength(n)
    expect(j.list()[0]).toMatchObject({ status: 'done', done: 3 })
    expect(j.list()[0].error).toBeUndefined()
  })

  it('the newest FINISHED_KEPT finished jobs are kept (newest first), running ones always, and listed first', () => {
    const { j } = jobs()
    const running = j.begin({ ...start, name: 'still' })
    const ids: string[] = []
    for (let i = 0; i < FINISHED_KEPT + 5; i++) {
      vi.advanceTimersByTime(10)
      const id = j.begin({ ...start, name: `n${i}` })
      ids.push(id)
      j.end(id, { report: { moved: 3, total: 3 } })
    }
    const list = j.list()
    expect(FINISHED_KEPT).toBe(30)
    expect(list).toHaveLength(FINISHED_KEPT + 1)
    expect(list[0].id).toBe(running)
    expect(list.slice(1).map((x) => x.id)).toEqual(ids.slice(5).reverse())
  })

  it('clearing drops the finished ones only, and is told', () => {
    const { j, told } = jobs()
    const a = j.begin(start)
    const b = j.begin(start)
    j.end(a, { report: { moved: 3, total: 3 } })
    const n = told.length
    j.clearFinished()
    expect(told).toHaveLength(n + 1)
    expect(j.list().map((x) => x.id)).toEqual([b])
    expect(told.at(-1)!.map((x) => x.id)).toEqual([b])
  })

  it('follow-up 1: a move that threw before anything went is discarded: gone from the list at once, told at once', () => {
    const { j, told } = jobs()
    const keep = j.begin({ ...start, name: 'keep' })
    const id = j.begin(start)
    vi.advanceTimersByTime(TELL_MS)
    j.progress(keep, 1, 1)
    // A progress waiting, then the discard: told at once, and the waiting one is not told after it.
    vi.advanceTimersByTime(10)
    j.progress(keep, 2, 2)
    const n = told.length
    expect(j.discard(id)).toBe(true)
    expect(told).toHaveLength(n + 1)
    expect(told.at(-1)!.map((x) => x.id)).toEqual([keep])
    expect(told.at(-1)![0]).toMatchObject({ done: 2, moved: 2 })
    vi.advanceTimersByTime(TELL_MS * 4)
    expect(told).toHaveLength(n + 1)
    expect(j.list().map((x) => x.id)).toEqual([keep])
    // Gone for good: no stop, no end, no progress brings it back.
    expect(j.stopAsked(id)).toBe(false)
    expect(j.requestStop(id)).toBe(false)
    j.progress(id, 1, 1)
    j.end(id, { error: new Error('late') })
    expect(j.list().map((x) => x.id)).toEqual([keep])
    // A stopping job can be discarded too.
    expect(j.requestStop(keep)).toBe(true)
    expect(j.discard(keep)).toBe(true)
    expect(j.list()).toEqual([])
  })

  it('follow-up 1: discarding an unknown or finished id changes nothing and tells nothing', () => {
    const { j, told } = jobs()
    const id = j.begin(start)
    j.end(id, { report: { moved: 0, total: 3, failed: { name: '사진.jpg', error: 'boom' } } })
    const n = told.length
    expect(j.discard('move-999')).toBe(false)
    expect(j.discard(id)).toBe(false)
    expect(told).toHaveLength(n)
    // A report with nothing gone is a real result and stays.
    expect(j.list()).toEqual([expect.objectContaining({ id, status: 'failed', failedName: '사진.jpg', done: 0, moved: 0 })])
  })

  it('follow-up 1: discarded jobs do not count toward the FINISHED_KEPT kept', () => {
    const { j } = jobs()
    const ids: string[] = []
    for (let i = 0; i < FINISHED_KEPT; i++) {
      vi.advanceTimersByTime(10)
      const id = j.begin({ ...start, name: `n${i}` })
      ids.push(id)
      j.end(id, { report: { moved: 3, total: 3 } })
      // Between every two kept ones, one refused before anything went.
      vi.advanceTimersByTime(10)
      j.discard(j.begin({ ...start, name: `refused${i}` }))
    }
    const list = j.list()
    expect(list).toHaveLength(FINISHED_KEPT)
    expect(list.map((x) => x.id)).toEqual([...ids].reverse())
  })

  it('review S-2: a resume counts what it runs on: progress takes the run’s total, the end the report’s; done never passes count', () => {
    const { j, told } = jobs()
    // Begun with the 5 paths the journal still names; 3 had gone already, so the move runs on 2.
    const id = j.begin({ ...start, count: 5, resumed: true })
    vi.advanceTimersByTime(1000)
    j.progress(id, 1, 1, 2)
    expect(j.list()[0]).toMatchObject({ count: 2, done: 1 })
    j.end(id, { report: { moved: 2, total: 2, went: ['a', 'b'] } })
    expect(j.list()[0]).toMatchObject({ status: 'done', count: 2, done: 2, resumed: true })
    expect(told.at(-1)![0]).toMatchObject({ count: 2, done: 2 })
    // Without progress (one item, or nothing told), the end alone sets it.
    const b = j.begin({ ...start, count: 4 })
    j.end(b, { report: { moved: 1, total: 1, failed: { name: 'x', error: 'boom' }, went: [] } })
    expect(j.list().find((x) => x.id === b)).toMatchObject({ count: 1, done: 1, status: 'failed' })
    // A total progress can not read is ignored.
    const c = j.begin({ ...start, count: 4 })
    j.progress(c, 1, 1, Number.NaN)
    j.progress(c, 2, 2, -1)
    expect(j.list().find((x) => x.id === c)).toMatchObject({ count: 4, done: 2 })
  })

  it('review S-2: a report of nothing to do (0 of 0: a resume whose items had all gone) leaves the list at once', () => {
    const { j, told } = jobs()
    const id = j.begin({ ...start, count: 3, resumed: true })
    const n = told.length
    j.end(id, { report: { moved: 0, total: 0, went: [] } })
    expect(j.list()).toEqual([])
    expect(told).toHaveLength(n + 1)
    expect(told.at(-1)).toEqual([])
    // A report with something to do but nothing gone stays (a real result).
    const b = j.begin(start)
    j.end(b, { report: { moved: 0, total: 3, stopped: true, went: [] } })
    expect(j.list()).toEqual([expect.objectContaining({ id: b, status: 'stopped', count: 3, done: 0 })])
  })

  it('the list is a copy: changing it changes nothing inside', () => {
    const { j } = jobs()
    const id = j.begin(start)
    j.list()[0].status = 'done'
    expect(j.list()[0].status).toBe('running')
    expect(j.requestStop(id)).toBe(true)
  })

  it('a listener that throws does not stop the jobs', () => {
    const j = new MoveJobs({
      tell: () => {
        throw new Error('window gone')
      }
    })
    const id = j.begin(start)
    j.end(id, { report: { moved: 3, total: 3 } })
    expect(j.list()[0].status).toBe('done')
  })
})

describe('moveTimeText (M4)', () => {
  it('the seconds (one decimal under ten) and the items a second', () => {
    expect(moveTimeText(41, 12_000)).toBe('(12초, 초당 3.4개)')
    expect(moveTimeText(3, 400)).toBe('(0.4초, 초당 7.5개)')
    expect(moveTimeText(0, 2_500)).toBe('(2.5초, 초당 0.0개)')
    expect(moveTimeText(5, 0)).toBe('(0.0초, 초당 5000.0개)')
    expect(moveTimeText(250, 73_600)).toBe('(74초, 초당 3.4개)')
  })
})
