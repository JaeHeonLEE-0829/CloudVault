import { describe, expect, it } from 'vitest'
import { daysUntil, evaluate, nextMorning, recordQuota, warningText } from '../src/main/subscription'
import type { Settings } from '../src/shared/types'

const base: Settings = {
  sourceRemote: 'mega',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: true,
  extraProtected: []
}
const TB = 1024 ** 4
const usage = { total: 5 * TB, used: 2 * TB, free: 3 * TB }
const at = (s: string): Date => new Date(s)

describe('daysUntil', () => {
  it('counts whole local days regardless of the time of day', () => {
    expect(daysUntil('2027-01-10', at('2027-01-03T23:59:00'))).toBe(7)
    expect(daysUntil('2027-01-10', at('2027-01-03T00:00:01'))).toBe(7)
    expect(daysUntil('2027-01-10', at('2027-01-10T15:00:00'))).toBe(0)
    expect(daysUntil('2027-01-10', at('2027-01-11T09:00:00'))).toBe(-1)
  })
  it('rejects malformed and impossible dates', () => {
    expect(daysUntil('2027/01/10', at('2027-01-01'))).toBeUndefined()
    expect(daysUntil('2027-02-31', at('2027-01-01'))).toBeUndefined()
  })
})

describe('evaluate', () => {
  it('is silent with no date and a healthy quota', () => {
    expect(evaluate(base, usage, at('2027-01-01T10:00'))).toMatchObject({ warning: 'none', asking: false })
  })

  it('stays silent 8 days out and starts asking exactly 7 days out', () => {
    const s = { ...base, subscriptionEndsOn: '2027-01-10' }
    expect(evaluate(s, usage, at('2027-01-02T10:00'))).toMatchObject({ warning: 'none', daysLeft: 8 })
    expect(evaluate(s, usage, at('2027-01-03T10:00'))).toMatchObject({
      warning: 'ending-soon',
      daysLeft: 7,
      asking: true
    })
  })

  it('keeps asking after the end date has passed', () => {
    const s = { ...base, subscriptionEndsOn: '2027-01-10' }
    expect(evaluate(s, usage, at('2027-02-20T10:00'))).toMatchObject({ warning: 'ended', asking: true })
  })

  it('"not now" silences it only until the next day', () => {
    const now = at('2027-01-05T14:00')
    const s = { ...base, subscriptionEndsOn: '2027-01-10', subscriptionSnoozedUntil: nextMorning(now) }
    expect(evaluate(s, usage, now)).toMatchObject({ warning: 'ending-soon', asking: false })
    expect(evaluate(s, usage, at('2027-01-05T23:59'))).toMatchObject({ asking: false })
    expect(evaluate(s, usage, at('2027-01-06T00:00:01'))).toMatchObject({ asking: true })
  })

  it('a local copy from this week answers the question, an old one does not', () => {
    const now = at('2027-01-05T14:00')
    const s = { ...base, subscriptionEndsOn: '2027-01-10' }
    expect(evaluate({ ...s, lastBackupAt: now.getTime() - 86_400_000 }, usage, now).asking).toBe(false)
    expect(evaluate({ ...s, lastBackupAt: now.getTime() - 30 * 86_400_000 }, usage, now).asking).toBe(true)
  })

  it('warns when the quota shrinks even though no date was entered', () => {
    const s = { ...base, lastKnownTotal: 5 * TB }
    expect(recordQuota(s, { total: 15 * 1024 ** 3, used: 2 * TB })).toBe(true)
    expect(s.quotaShrunkFrom).toBe(5 * TB)
    // over-quota outranks quota-shrunk
    expect(evaluate(s, { total: 15 * 1024 ** 3, used: 2 * TB }, at('2027-01-01')).warning).toBe('over-quota')
    expect(evaluate(s, { total: 3 * TB, used: 2 * TB }, at('2027-01-01'))).toMatchObject({
      warning: 'quota-shrunk',
      asking: true,
      previousTotal: 5 * TB
    })
  })

  it('ends the shrink warning once the quota is back, not on a smaller growth', () => {
    const s: Settings = { ...base, lastKnownTotal: 3 * TB, quotaShrunkFrom: 5 * TB }
    expect(recordQuota(s, { total: 4 * TB, used: 1 })).toBe(true)
    expect(s.quotaShrunkFrom).toBe(5 * TB)
    expect(recordQuota(s, usage)).toBe(true)
    expect(s.quotaShrunkFrom).toBeUndefined()
    expect(evaluate(s, usage, at('2027-01-01')).warning).toBe('none')
  })

  it('does not flag growth or an unchanged quota', () => {
    const s = { ...base, lastKnownTotal: 5 * TB }
    expect(recordQuota(s, usage)).toBe(false)
    expect(recordQuota(s, { total: 6 * TB, used: 1 })).toBe(true)
    expect(s.quotaShrunkFrom).toBeUndefined()
    expect(recordQuota(s, undefined)).toBe(false)
  })
})

describe('warningText', () => {
  it('names the days left and offers local storage', () => {
    const st = evaluate({ ...base, subscriptionEndsOn: '2027-01-10' }, usage, at('2027-01-07T10:00'))
    const t = warningText(st)
    expect(t.title).toContain('3일')
    expect(t.body).toContain('로컬 저장소')
  })
})
