// The ten-second list of deletes that have been asked for but not sent yet (fake clock).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_PENDING, COALESCE_MS, PendingDeletes } from '../src/main/vault/pendingDeletes'
import { DELETE_REFUSAL } from '../src/main/vault/remove'
import type { DeleteOutcome, PendingDelete } from '../src/shared/types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
function make(commit = vi.fn(async (_d: PendingDelete) => {})) {
  const events: { pending: PendingDelete[]; outcomes?: DeleteOutcome[] }[] = []
  const p = new PendingDeletes({ commit })
  p.on('update', (e) => events.push(structuredClone(e)))
  return { p, commit, events }
}
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(COALESCE_MS)
}
it('sends the delete ten seconds after it was asked for', async () => {
  const { p, commit, events } = make()
  const d = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  expect(d.commitAt - Date.now()).toBe(10_000)
  expect(p.list()).toEqual([d])
  await vi.advanceTimersByTimeAsync(9_999)
  expect(commit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(commit).toHaveBeenCalledWith(d)
  expect(p.list()).toEqual([])
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: '애니/a.txt', name: 'a.txt', ok: true }] })
})
it('sends nothing when it is taken back in time', async () => {
  const { p, commit } = make()
  const d = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(p.undo(d.id)).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(commit).not.toHaveBeenCalled()
  expect([p.list(), p.undo(d.id)]).toEqual([[], false])
})
it('drops everything that is still waiting when the app quits', async () => {
  const { p, commit } = make()
  p.add({ path: 'a', name: 'a', isDir: true }); p.add({ path: 'b.txt', name: 'b.txt', isDir: false })
  expect(p.cancelAll()).toBe(2)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(commit).not.toHaveBeenCalled()
  expect(p.list()).toEqual([])
})
it('tells why a delete did not happen when it is refused or fails at the moment it is sent', async () => {
  const { p, events } = make(vi.fn(async () => { throw new Error(DELETE_REFUSAL.transfer) }))
  p.add({ path: '사진', name: '사진', isDir: true })
  await vi.advanceTimersByTimeAsync(10_000)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: '사진', name: '사진', ok: false, error: DELETE_REFUSAL.transfer }] })
})
it('does not take a path twice, nor one inside a folder that is already waiting', () => {
  const { p } = make()
  p.add({ path: '애니', name: '애니', isDir: true })
  expect(() => p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })).toThrow('이미 삭제 예정인 항목입니다.')
  expect(() => p.add({ path: '애니', name: '애니', isDir: true })).toThrow('이미 삭제 예정인 항목입니다.')
  expect(p.list()).toHaveLength(1)
})

it('tells the screen about every change of the list, without an outcome', async () => {
  const { p, events } = make()
  const a = p.add({ path: 'a', name: 'a', isDir: true })
  await settle()
  expect(events.at(-1)).toEqual({ pending: [a] })
  const b = p.add({ path: 'b.txt', name: 'b.txt', isDir: false })
  await settle()
  expect(events.at(-1)).toEqual({ pending: [a, b] })
  p.undo(a.id)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [b] })
  p.cancelAll()
  await settle()
  expect(events.at(-1)).toEqual({ pending: [] })
  expect(events).toHaveLength(4)
  expect(events.every((e) => !('outcomes' in e))).toBe(true)
})
it('keeps a delete that is being sent in the list, marked as such, and no longer takes it back', async () => {
  let finish!: () => void
  const { p, events } = make(vi.fn(() => new Promise<void>((r) => (finish = r))))
  const d = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(p.list()).toEqual([{ ...d, sending: true }])
  await settle()
  expect(events.at(-1)).toEqual({ pending: [{ ...d, sending: true }] })
  expect(p.undo(d.id)).toBe(false)
  expect(p.cancelAll()).toBe(0)
  expect(p.list()).toHaveLength(1)
  expect(() => p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })).toThrow('이미 삭제 예정인 항목입니다.')
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(p.list()).toEqual([])
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: '애니/a.txt', name: 'a.txt', ok: true }] })
})
it('a listener that throws can neither make a scheduled delete look failed nor hide its outcome', async () => {
  const { p, commit, events } = make()
  p.on('update', () => { throw new Error('the window is gone') })
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })   // must not throw: the delete IS scheduled
  expect(p.list()).toEqual([d])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(commit).toHaveBeenCalledTimes(1)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: 'a.txt', name: 'a.txt', ok: true }] })
  expect(p.cancelAll()).toBe(0)
})
it('a listener that throws does not keep the listeners after it from hearing, nor make undo throw', async () => {
  const { p, events } = make()
  p.prependListener('update', () => { throw new Error('the window is gone') })
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await settle()
  expect(events.at(-1)).toEqual({ pending: [d] })
  expect(p.undo(d.id)).toBe(true)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [] })
})
it('gives a readable reason even when the failure is not an Error', async () => {
  const { p, events } = make(vi.fn(async () => { throw 'rclone went away' }))
  p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(10_000)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: 'a.txt', name: 'a.txt', ok: false, error: 'rclone went away' }] })
})
it('uses the delay of the call when one is given', () => {
  const p = new PendingDeletes({ commit: vi.fn(async (_d: PendingDelete) => {}), delayMs: 3000, now: () => 500 })
  expect(p.add({ path: 'a.txt', name: 'a.txt', isDir: false }, 30_000).commitAt).toBe(30_500)
  const many = p.addMany(
    [
      { path: 'b.txt', name: 'b.txt', isDir: false },
      { path: 'c.txt', name: 'c.txt', isDir: false }
    ],
    5_000
  )
  expect(many.map((d) => d.commitAt)).toEqual([5_500, 5_500])
  expect(p.add({ path: 'd.txt', name: 'd.txt', isDir: false }).commitAt).toBe(3_500)
})
it('keeps separate paths apart, each on its own clock', async () => {
  const commit = vi.fn(async (_d: PendingDelete) => {})
  const p = new PendingDeletes({ commit, delayMs: 3000, now: () => 500 })
  const a = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  expect(a.commitAt).toBe(3500)
  await vi.advanceTimersByTimeAsync(2000)
  const b = p.add({ path: '애니/b.txt', name: 'b.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(1000)
  expect(commit.mock.calls.map(([d]) => d.path)).toEqual(['애니/a.txt'])
  expect(p.list()).toEqual([b])
  await vi.advanceTimersByTimeAsync(2000)
  expect(commit.mock.calls.map(([d]) => d.path)).toEqual(['애니/a.txt', '애니/b.txt'])
  expect(a.id).not.toBe(b.id)
})

// While the quit question is open the deletes are held, so that none is sent behind its promise that they will be
// dropped (spec 5.8).
it('sends nothing while held, however long, and after the release waits only the time that was left', async () => {
  const { p, commit, events } = make()
  const d = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(4_000)
  p.hold()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(commit).not.toHaveBeenCalled()
  expect(p.list()).toEqual([d])
  await settle()
  const told = events.length
  p.release()
  const moved = { ...d, commitAt: Date.now() + 6_000 }
  expect(p.list()).toEqual([moved])
  await settle()
  expect(events.length).toBe(told + 1)
  expect(events.at(-1)).toEqual({ pending: [moved] })
  await vi.advanceTimersByTimeAsync(5_999 - COALESCE_MS)
  expect(commit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(commit).toHaveBeenCalledWith(moved)
})
it('drops held deletes when the app quits, takes one back while held, and never sends them', async () => {
  const { p, commit } = make()
  const a = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  p.add({ path: 'b.txt', name: 'b.txt', isDir: false })
  p.hold()
  expect(p.undo(a.id)).toBe(true)
  expect(p.cancelAll()).toBe(1)
  p.release()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(commit).not.toHaveBeenCalled()
  expect(p.list()).toEqual([])
})
it('leaves a delete that is being sent alone when holding and releasing', async () => {
  let finish!: () => void
  const { p, commit, events } = make(vi.fn(() => new Promise<void>((r) => (finish = r))))
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(10_000)
  p.hold()
  expect(p.list()).toEqual([{ ...d, sending: true }])
  p.release()
  expect(p.list()).toEqual([{ ...d, sending: true }])
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(commit).toHaveBeenCalledTimes(1)
  await settle()
  expect(events.at(-1)).toEqual({ pending: [], outcomes: [{ path: 'a.txt', name: 'a.txt', ok: true }] })
})
it('a second hold, and a release without a hold, change nothing', async () => {
  const { p, commit, events } = make()
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await settle()
  const told = events.length
  p.release()
  await settle()
  expect(events.length).toBe(told)
  await vi.advanceTimersByTimeAsync(3_000)
  p.hold()
  await vi.advanceTimersByTimeAsync(2_000)
  p.hold() // must not measure the time left again
  p.release()
  p.release()
  expect(p.list()).toEqual([{ ...d, commitAt: Date.now() + 7_000 - 2 * COALESCE_MS }])
  await settle()
  expect(events.length).toBe(told + 1)
  await vi.advanceTimersByTimeAsync(6_999 - 3 * COALESCE_MS)
  expect(commit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(commit).toHaveBeenCalledTimes(1)
})
it('a delete asked for while held waits for the release too, with its whole time', async () => {
  const { p, commit } = make()
  p.hold()
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(commit).not.toHaveBeenCalled()
  p.release()
  expect(p.list()).toEqual([{ ...d, commitAt: Date.now() + 10_000 }])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(commit).toHaveBeenCalledTimes(1)
})
it('a delete whose time ran out just before the hold is sent right after the release', async () => {
  let t = 0
  const commit = vi.fn(async (_d: PendingDelete) => {})
  const p = new PendingDeletes({ commit, now: () => t })
  p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  t = 12_000 // the clock went past commitAt before its timer ran (a busy main thread)
  p.hold()
  p.release()
  expect(p.list()[0].commitAt).toBe(12_000)
  await vi.advanceTimersByTimeAsync(0)
  expect(commit).toHaveBeenCalledTimes(1)
})
it('tells when no delete is being sent any more, so that quitting can wait for one that is', async () => {
  let finish!: () => void
  const { p } = make(vi.fn(() => new Promise<void>((r) => (finish = r))))
  p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await expect(p.idle()).resolves.toBeUndefined() // waiting is not being sent
  await vi.advanceTimersByTimeAsync(10_000)
  let idle = false
  void p.idle().then(() => (idle = true))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(idle).toBe(false)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(idle).toBe(true)
  expect(p.list()).toEqual([])
})

describe('addMany', () => {
  const file = (path: string) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), isDir: false })
  it('adds a thousand items with ONE update, one commitAt, and sends each on its own', async () => {
    const { p, commit, events } = make()
    const items = Array.from({ length: 1000 }, (_, i) => file(`사진/p${i}.jpg`))
    const added = p.addMany(items)
    expect(added).toHaveLength(1000)
    expect(new Set(added.map((d) => d.commitAt))).toEqual(new Set([Date.now() + 10_000]))
    expect(p.list()).toEqual(added)
    await settle()
    expect(events).toHaveLength(1)
    expect(events[0].pending).toHaveLength(1000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(commit).toHaveBeenCalledTimes(1000)
  })
  it('refuses the whole batch, adding nothing, when one item overlaps what is pending', async () => {
    const { p, events } = make()
    const folder = p.add({ path: '애니', name: '애니', isDir: true })
    await settle()
    const told = events.length
    expect(() => p.addMany([file('사진/a.txt'), file('애니/b.txt'), file('사진/c.txt')])).toThrow(ALREADY_PENDING)
    expect(p.list()).toEqual([folder])
    await settle()
    expect(events.length).toBe(told)
  })
  it('accepts paths that differ only in letter case (two real files), and counts an exact duplicate once', () => {
    const { p } = make()
    const added = p.addMany([file('x/a.txt'), file('x/A.txt'), file('x/a.txt')])
    expect(added.map((d) => d.path)).toEqual(['x/a.txt', 'x/A.txt'])
  })
  it('refuses a batch in which one item lies inside another', () => {
    const { p } = make()
    expect(() => p.addMany([{ path: 'x', name: 'x', isDir: true }, file('x/y')])).toThrow(ALREADY_PENDING)
    expect(() => p.addMany([file('x/y'), { path: 'x', name: 'x', isDir: true }])).toThrow(ALREADY_PENDING)
    expect(p.list()).toEqual([])
  })
})

describe('undoMany', () => {
  it('takes back what is still waiting, skips what is being sent and unknown ids, with ONE update', async () => {
    const { p, events } = make(vi.fn(() => new Promise<void>(() => {})))
    const a = p.add({ path: 'a', name: 'a', isDir: false }, 1_000)
    const [b, c] = p.addMany([{ path: 'b', name: 'b', isDir: false }, { path: 'c', name: 'c', isDir: false }])
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    const told = events.length
    expect(p.list().find((d) => d.id === a.id)?.sending).toBe(true)
    expect(p.undoMany([a.id, 'nope', b.id, c.id])).toEqual([b.id, c.id])
    expect(p.list().map((d) => d.id)).toEqual([a.id])
    await settle()
    expect(events).toHaveLength(told + 1)
    expect(events.at(-1)!.pending.map((d) => d.id)).toEqual([a.id])
  })
  it('sends no update when nothing could be taken back', async () => {
    const { p, events } = make()
    expect(p.undoMany(['x'])).toEqual([])
    await settle()
    expect(events).toHaveLength(0)
  })
})

describe('coalesced updates', () => {
  it('tells N deletes that end in one tick with ONE event: the latest list and every outcome, in order', async () => {
    const { p, events } = make(vi.fn(async (d: PendingDelete) => { if (d.name === 'b') throw new Error('nope') }))
    p.addMany(['a', 'b', 'c'].map((n) => ({ path: n, name: n, isDir: false })))
    await vi.advanceTimersByTimeAsync(10_000)
    await settle()
    const last = events.at(-1)!
    expect(last.pending).toEqual([])
    expect(last.outcomes).toEqual([
      { path: 'a', name: 'a', ok: true },
      { path: 'b', name: 'b', ok: false, error: 'nope' },
      { path: 'c', name: 'c', ok: true }
    ])
    // The adding (one event) and the whole sending and ending (one more): no event per delete.
    expect(events).toHaveLength(2)
  })
  it('keeps the synchronous answers synchronous, and builds the list when the event goes out', async () => {
    const { p, events } = make()
    const a = p.add({ path: 'a', name: 'a', isDir: false })
    const b = p.add({ path: 'b', name: 'b', isDir: false })
    expect(p.undo(a.id)).toBe(true)
    expect(p.list()).toEqual([b])
    expect(events).toHaveLength(0)
    await settle()
    expect(events).toEqual([{ pending: [b] }])
  })
})

it('addMany checks a big batch against a big pending list quickly, with the same refusals', () => {
  const { p } = make()
  p.addMany(Array.from({ length: 2000 }, (_, i) => ({ path: `애니/폴더 ${i}/파일.txt`, name: 'f', isDir: false })))
  const t0 = Date.now()
  const fresh = Array.from({ length: 2000 }, (_, i) => ({ path: `애니/다른 ${i}/파일.txt`, name: 'f', isDir: false }))
  expect(p.addMany(fresh)).toHaveLength(2000)
  expect(Date.now() - t0).toBeLessThan(500)
  expect(() => p.addMany([{ path: '애니/폴더 7', name: 'x', isDir: true }])).toThrow(ALREADY_PENDING)
  expect(() => p.addMany([{ path: '애니/폴더 7/파일.txt/속', name: 'x', isDir: false }])).toThrow(ALREADY_PENDING)
  expect(() => p.addMany([{ path: '애니/폴더 7/파일.TXT', name: 'x', isDir: false }])).toThrow(ALREADY_PENDING)
  expect(() => p.addMany([{ path: '애니/폴더 7/다른.txt', name: 'x', isDir: false }])).not.toThrow()
})
