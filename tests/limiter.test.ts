// At most N jobs at a time, the rest in order; and through PendingDeletes (a delete waiting for a slot is still being sent).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { limiter } from '../src/main/vault/limiter'
import { PendingDeletes } from '../src/main/vault/pendingDeletes'
import type { PendingDelete } from '../src/shared/types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function never() {
  const started: number[] = []
  const finish: (() => void)[] = []
  const job = (i: number) => () => {
    started.push(i)
    return new Promise<void>((r) => finish.push(r))
  }
  return { started, finish, job }
}

it('runs four jobs at once, the fifth waits, and when one ends the next starts, in order', async () => {
  const run = limiter(4)
  const { started, finish, job } = never()
  const done = [0, 1, 2, 3, 4, 5].map((i) => run(job(i)))
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual([0, 1, 2, 3])
  finish[1]()
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual([0, 1, 2, 3, 4])
  finish[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual([0, 1, 2, 3, 4, 5])
  finish.forEach((f) => f())
  await Promise.all(done)
})

it('hands the result or the failure of a job to its caller, and a failure frees the place', async () => {
  const run = limiter(1)
  const bad = run(async () => { throw new Error('x') })
  const good = run(async () => 7)
  await expect(bad).rejects.toThrow('x')
  await expect(good).resolves.toBe(7)
})

it('PendingDeletes through the limiter: all ten are being sent (cannot be taken back), four commit, the rest wait', async () => {
  const run = limiter(4)
  const { started, finish, job } = never()
  const commit = vi.fn((d: PendingDelete) => run(job(Number(d.name))))
  const p = new PendingDeletes({ commit })
  const added = p.addMany(Array.from({ length: 10 }, (_, i) => ({ path: String(i), name: String(i), isDir: false })))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(started).toEqual([0, 1, 2, 3])
  expect(p.list().every((d) => d.sending === true)).toBe(true)
  expect(p.undo(added[9].id)).toBe(false)
  expect(p.cancelAll()).toBe(0)
  finish[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual([0, 1, 2, 3, 4])
  expect(p.list()).toHaveLength(9)
})
