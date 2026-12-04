import { describe, expect, it } from 'vitest'
import { KeptRecent } from '../src/main/keepRecent'

describe('KeptRecent (D1: the notifications on show are held until clicked or closed, the last 20)', () => {
  it('holds what it is given until that is let go', () => {
    const kept = new KeptRecent<object>(20)
    const a = {}
    const b = {}
    const dropA = kept.keep(a)
    kept.keep(b)
    expect(kept.items).toEqual([a, b])
    dropA()
    expect(kept.items).toEqual([b])
    expect(kept.items[0]).toBe(b)
  })

  it('lets the oldest go once there are more than the limit', () => {
    const kept = new KeptRecent<number>(20)
    for (let i = 1; i <= 20; i++) kept.keep(i)
    expect(kept.items).toHaveLength(20)
    expect(kept.items[0]).toBe(1)
    kept.keep(21)
    expect(kept.items).toHaveLength(20)
    expect(kept.items[0]).toBe(2)
    expect(kept.items[19]).toBe(21)
  })

  it('letting go twice, or after the item was pushed out, changes nothing else', () => {
    const kept = new KeptRecent<string>(2)
    const dropA = kept.keep('a')
    const dropB = kept.keep('b')
    kept.keep('c')
    expect(kept.items).toEqual(['b', 'c'])
    dropA()
    expect(kept.items).toEqual(['b', 'c'])
    dropB()
    dropB()
    expect(kept.items).toEqual(['c'])
  })

  it('tells two equal items apart by their place: letting one go keeps the other', () => {
    const kept = new KeptRecent<string>(5)
    const dropFirst = kept.keep('same')
    kept.keep('same')
    dropFirst()
    expect(kept.items).toEqual(['same'])
  })
})
