// The ten-second list of deletes that have been asked for but not sent yet (fake clock).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PendingDeletes } from '../src/main/vault/pendingDeletes'
import { DELETE_REFUSAL } from '../src/main/vault/remove'
import type { DeleteOutcome, PendingDelete } from '../src/shared/types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
function make(commit = vi.fn(async (_d: PendingDelete) => {})) {
  const events: { pending: PendingDelete[]; last?: DeleteOutcome }[] = []
  const p = new PendingDeletes({ commit })
  p.on('update', (e) => events.push(structuredClone(e)))
  return { p, commit, events }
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
  expect(events.at(-1)).toEqual({ pending: [], last: { path: '애니/a.txt', name: 'a.txt', ok: true } })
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
  expect(events.at(-1)).toEqual({ pending: [], last: { path: '사진', name: '사진', ok: false, error: DELETE_REFUSAL.transfer } })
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
  expect(events.at(-1)).toEqual({ pending: [a] })
  const b = p.add({ path: 'b.txt', name: 'b.txt', isDir: false })
  expect(events.at(-1)).toEqual({ pending: [a, b] })
  p.undo(a.id)
  expect(events.at(-1)).toEqual({ pending: [b] })
  p.cancelAll()
  expect(events.at(-1)).toEqual({ pending: [] })
  expect(events.every((e) => !('last' in e))).toBe(true)
})
it('keeps a delete that is being sent in the list, marked as such, and no longer takes it back', async () => {
  let finish!: () => void
  const { p, events } = make(vi.fn(() => new Promise<void>((r) => (finish = r))))
  const d = p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(p.list()).toEqual([{ ...d, sending: true }])
  expect(events.at(-1)).toEqual({ pending: [{ ...d, sending: true }] })
  expect(p.undo(d.id)).toBe(false)
  expect(p.cancelAll()).toBe(0)
  expect(p.list()).toHaveLength(1)
  expect(() => p.add({ path: '애니/a.txt', name: 'a.txt', isDir: false })).toThrow('이미 삭제 예정인 항목입니다.')
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(p.list()).toEqual([])
  expect(events.at(-1)).toEqual({ pending: [], last: { path: '애니/a.txt', name: 'a.txt', ok: true } })
})
it('a listener that throws can neither make a scheduled delete look failed nor hide its outcome', async () => {
  const { p, commit, events } = make()
  p.on('update', () => { throw new Error('the window is gone') })
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })   // must not throw: the delete IS scheduled
  expect(p.list()).toEqual([d])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(commit).toHaveBeenCalledTimes(1)
  expect(events.at(-1)).toEqual({ pending: [], last: { path: 'a.txt', name: 'a.txt', ok: true } })
  expect(p.cancelAll()).toBe(0)
})
it('a listener that throws does not keep the listeners after it from hearing, nor make undo throw', () => {
  const { p, events } = make()
  p.prependListener('update', () => { throw new Error('the window is gone') })
  const d = p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  expect(events.at(-1)).toEqual({ pending: [d] })
  expect(p.undo(d.id)).toBe(true)
  expect(events.at(-1)).toEqual({ pending: [] })
})
it('gives a readable reason even when the failure is not an Error', async () => {
  const { p, events } = make(vi.fn(async () => { throw 'rclone went away' }))
  p.add({ path: 'a.txt', name: 'a.txt', isDir: false })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(events.at(-1)).toEqual({ pending: [], last: { path: 'a.txt', name: 'a.txt', ok: false, error: 'rclone went away' } })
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
