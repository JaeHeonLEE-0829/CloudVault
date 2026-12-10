// v13.5 R2: the look at the drive never holds a click for more than 250 ms; only a "missing" that came in time refuses.
import { describe, expect, it } from 'vitest'
import { LOOK_MS, OPEN_TEXT, goesOn, lookNote, openTargetChecked, quickLook, revealTarget } from '../src/main/vault/open'

/** A controllable clock and timer: `after(ms)` settles when the test moves time past it. */
function clock() {
  let now = 0
  const timers: { at: number; resolve: () => void }[] = []
  return {
    now: () => now,
    after: (ms: number) => new Promise<void>((resolve) => void timers.push({ at: now + ms, resolve })),
    advance: async (ms: number) => {
      now += ms
      for (const t of timers.filter((x) => x.at <= now)) t.resolve()
      await new Promise((r) => setTimeout(r, 0))
    }
  }
}

/** A look the test answers by hand. */
function look() {
  let answer: ((yes: boolean) => void) | undefined
  let fail: ((e: Error) => void) | undefined
  const p = new Promise<boolean>((resolve, reject) => {
    answer = resolve
    fail = reject
  })
  return { exists: () => p, answer: (yes: boolean) => answer!(yes), fail: (e: Error) => fail!(e) }
}

describe('the race of the look against 250 ms', () => {
  it('there in time: on to Windows, with the time it took', async () => {
    const c = clock()
    const l = look()
    const r = quickLook(l.exists, c)
    await c.advance(40)
    l.answer(true)
    const got = await r
    expect(got).toEqual({ answer: 'there', ms: 40 })
    expect(goesOn(got)).toBe(true)
    expect(lookNote(got)).toBe('확인 40 ms')
  })

  it('missing in time: refused as today', async () => {
    const c = clock()
    const l = look()
    const r = quickLook(l.exists, c)
    await c.advance(10)
    l.answer(false)
    const got = await r
    expect(got.answer).toBe('missing')
    expect(goesOn(got)).toBe(false)
  })

  it('no answer within 250 ms: on to Windows now, and a late "missing" is ignored', async () => {
    const c = clock()
    const l = look()
    const r = quickLook(l.exists, c)
    await c.advance(LOOK_MS)
    const got = await r
    expect(got).toEqual({ answer: 'late', ms: LOOK_MS })
    expect(goesOn(got)).toBe(true)
    expect(lookNote(got)).toBe('확인 생략')
    l.answer(false)
    expect(await r).toEqual(got)
  })

  it('a look that fails counts as missing (as before)', async () => {
    const c = clock()
    const l = look()
    const r = quickLook(l.exists, c)
    l.fail(new Error('ENOENT'))
    expect((await r).answer).toBe('missing')
  })
})

describe('with the open and reveal rules', () => {
  const quick = (answer: 'there' | 'missing' | 'late') => async (): Promise<boolean> => goesOn({ answer, ms: 1 })
  it('a late look still opens and reveals; a missing one refuses with the same sentence', async () => {
    const o = { path: '사진/a.jpg', mounted: true, mountPoint: 'X:' }
    expect(await openTargetChecked(o, quick('late'))).toEqual({ xPath: 'X:\\사진\\a.jpg' })
    expect(await openTargetChecked(o, quick('missing'))).toEqual({ refused: OPEN_TEXT.notFound('X:') })
    expect(await revealTarget({ ...o, openFolder: false }, quick('late'))).toEqual({ select: 'X:\\사진\\a.jpg' })
    expect(await revealTarget({ ...o, openFolder: false, mounted: false }, quick('there'))).toEqual({ refused: OPEN_TEXT.notConnected('X:') })
  })
})
