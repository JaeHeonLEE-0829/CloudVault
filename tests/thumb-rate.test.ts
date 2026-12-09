// v13.2 T1: the token bucket all thumbnail reads share, and the back-off after Google refused (a fake clock).
import { describe, expect, it } from 'vitest'
import { REFUSAL_PAUSE_MS, REFUSALS_IN_A_ROW, RefusalBackoff, TokenBucket } from '../src/main/vault/thumbRate'

describe('TokenBucket', () => {
  it('starts full: a burst goes at once, then one token every 1 / rate seconds', () => {
    const b = new TokenBucket(10, 60, 0)
    for (let i = 0; i < 60; i++) expect(b.take(0)).toBe(true)
    expect(b.take(0)).toBe(false)
    expect(b.waitMs(0)).toBe(100)
    expect(b.take(99)).toBe(false)
    expect(b.take(100)).toBe(true)
    expect(b.take(100)).toBe(false)
  })

  it('over a minute gives at most burst + rate × 60', () => {
    const b = new TokenBucket(10, 60, 0)
    let taken = 0
    for (let t = 0; t <= 60_000; t += 10) while (b.take(t)) taken++
    expect(taken).toBe(60 + 600)
  })

  it('never holds more than the burst, however long it was quiet', () => {
    const b = new TokenBucket(14, 80, 0)
    expect(b.available(10 * 60_000)).toBe(80)
  })

  it('a reserve keeps the lower part for others; waitMs says when a take with it can go', () => {
    const b = new TokenBucket(10, 10, 0)
    expect(b.take(0, 5)).toBe(true) // 9 left
    for (let i = 0; i < 4; i++) expect(b.take(0, 5)).toBe(true) // 5 left
    expect(b.take(0, 5)).toBe(false)
    expect(b.take(0)).toBe(true) // without a reserve it still goes
    expect(b.waitMs(0, 5)).toBe(200) // 4 there, 6 wanted
    expect(b.waitMs(0, 10)).toBe(Infinity) // the bucket can never hold 11
  })

  it('a new rate cuts what is kept to the new burst and adds nothing', () => {
    const b = new TokenBucket(14, 80, 0)
    b.set(5, 30, 0)
    expect(b.available(0)).toBe(30)
    b.set(10, 60, 0)
    expect(b.available(0)).toBe(30)
    expect(b.available(1000)).toBe(40)
  })

  it('a clock that goes back adds nothing', () => {
    const b = new TokenBucket(10, 1, 1000)
    expect(b.take(1000)).toBe(true)
    expect(b.take(500)).toBe(false)
    expect(b.take(1050)).toBe(false)
    expect(b.take(1100)).toBe(true)
  })
})

describe('RefusalBackoff', () => {
  it('three refusals in a row stop reads for a minute', () => {
    expect(REFUSALS_IN_A_ROW).toBe(3)
    expect(REFUSAL_PAUSE_MS).toBe(60_000)
    const b = new RefusalBackoff()
    expect(b.refused(1000)).toBe(false)
    expect(b.refused(1100)).toBe(false)
    expect(b.pausedUntil(1100)).toBeNull()
    expect(b.refused(1200)).toBe(true)
    expect(b.pausedUntil(1200)).toBe(61_200)
    expect(b.pausedUntil(61_199)).toBe(61_200)
    expect(b.pausedUntil(61_200)).toBeNull()
  })

  it('a read that went through ends the row', () => {
    const b = new RefusalBackoff()
    b.refused(0)
    b.refused(1)
    b.ok()
    expect(b.refused(2)).toBe(false)
    expect(b.refused(3)).toBe(false)
    expect(b.pausedUntil(3)).toBeNull()
  })

  it('refusals of reads asked before the pause do not lengthen it nor count afterwards', () => {
    const b = new RefusalBackoff()
    b.refused(0)
    b.refused(0)
    b.refused(0)
    for (let i = 0; i < 10; i++) expect(b.refused(30_000)).toBe(false)
    expect(b.pausedUntil(30_000)).toBe(60_000)
    // After the pause the row starts again from nothing.
    expect(b.refused(60_000)).toBe(false)
    expect(b.refused(60_001)).toBe(false)
    expect(b.refused(60_002)).toBe(true)
  })
})
