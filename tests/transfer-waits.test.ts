import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Waits } from '../src/main/transfer/waits'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Waits.sleepUntil', () => {
  it('ends early once over holds and interrupt() is called', async () => {
    const waits = new Waits()
    let over = false
    let done = false
    const p = waits.sleepUntil(60_000, () => over).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(1000)
    expect(done).toBe(false)
    over = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(done).toBe(false) // nobody looked yet
    waits.interrupt()
    await p
    expect(done).toBe(true)
  })

  it('ends at ms otherwise', async () => {
    const waits = new Waits()
    let done = false
    const p = waits.sleepUntil(5000, () => false).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(4999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(done).toBe(true)
  })

  it('resolves at once when over already holds', async () => {
    const waits = new Waits()
    await waits.sleepUntil(60_000, () => true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Waits.unlessHalted', () => {
  it("resolves the work's value", async () => {
    const waits = new Waits()
    await expect(waits.unlessHalted(Promise.resolve(7), () => false)).resolves.toBe(7)
  })

  it('resolves undefined as soon as halted holds on interrupt', async () => {
    const waits = new Waits()
    let halted = false
    const p = waits.unlessHalted(new Promise<number>(() => {}), () => halted)
    halted = true
    waits.interrupt()
    await expect(p).resolves.toBeUndefined()
  })

  it("rejects with the work's error", async () => {
    const waits = new Waits()
    await expect(waits.unlessHalted(Promise.reject(new Error('boom')), () => false)).rejects.toThrow('boom')
  })
})

describe('Waits.until', () => {
  it('resolves on the interrupt after over turns true', async () => {
    const waits = new Waits()
    let over = false
    let done = false
    const p = waits.until(() => over).then(() => (done = true))
    over = true
    await Promise.resolve()
    expect(done).toBe(false)
    waits.interrupt()
    await p
    expect(done).toBe(true)
  })
})
