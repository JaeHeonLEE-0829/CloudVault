// The time left as every screen shows it: a rounded estimate, never down to the second.
import { describe, expect, it } from 'vitest'
import { formatEta, formatTimeLeft } from '../src/renderer/src/format'

const cases: [number | null | undefined, string][] = [
  [null, '계산 중'],
  [undefined, '계산 중'],
  [-1, '계산 중'],
  [Number.NaN, '계산 중'],
  [0, '1분 이내'],
  [59, '1분 이내'],
  [60, '약 1분'],
  [89, '약 1분'],
  [90, '약 2분'],
  [599, '약 10분'],
  [600, '약 10분'],
  [749, '약 10분'],
  [750, '약 15분'],
  [1500, '약 25분'],
  [3449, '약 55분'],
  [3450, '약 1시간'],
  [3599, '약 1시간'],
  [3600, '약 1시간'],
  [4200, '약 1시간 10분'],
  [7799, '약 2시간 10분'],
  [7800, '약 2시간 10분'],
  [86399, '약 1일'],
  [86400, '약 1일'],
  [97200, '약 1일 3시간'],
  [172800, '약 2일']
]

describe('formatEta', () => {
  it.each(cases)('%s s → %s', (seconds, text) => {
    expect(formatEta(seconds)).toBe(text)
  })

  it('with { seconds: true } gives 10 s steps under a minute', () => {
    expect(formatEta(0, { seconds: true })).toBe('약 10초')
    expect(formatEta(5, { seconds: true })).toBe('약 10초')
    expect(formatEta(11, { seconds: true })).toBe('약 20초')
    expect(formatEta(50, { seconds: true })).toBe('약 50초')
    expect(formatEta(51, { seconds: true })).toBe('약 1분')
    expect(formatEta(59)).toBe('1분 이내') // without the option: as before
    expect(formatEta(null, { seconds: true })).toBe('계산 중')
    expect(formatEta(600, { seconds: true })).toBe(formatEta(600))
  })

  it('with { seconds: true }: just over 50 s is already a minute, and a full minute is the minute of every screen (A4)', () => {
    // 10 s steps are rounded up, so 50.5 s would be '약 60초': it reads '약 1분'.
    expect(formatEta(50.5, { seconds: true })).toBe('약 1분')
    expect(formatEta(50.01, { seconds: true })).toBe('약 1분')
    expect(formatEta(59.9, { seconds: true })).toBe('약 1분')
    expect(formatEta(60, { seconds: true })).toBe('약 1분')
    expect(formatEta(60, { seconds: true })).toBe(formatEta(60))
    // Just under the step: still the step.
    expect(formatEta(40.5, { seconds: true })).toBe('약 50초')
    expect(formatEta(10.2, { seconds: true })).toBe('약 20초')
  })
})

// v13 B1: the time left of a transfer, shown every second.
describe('formatTimeLeft', () => {
  const left: [number | null | undefined, string][] = [
    [null, '계산 중'],
    [undefined, '계산 중'],
    [Number.NaN, '계산 중'],
    [-1, '계산 중'],
    [0, '약 1초'],
    [0.4, '약 1초'],
    [45, '약 45초'],
    [59.4, '약 59초'],
    [59.6, '약 1분 0초'],
    [200, '약 3분 20초'],
    [3599, '약 59분 59초'],
    [3600, '약 1시간 0분'],
    [7530, '약 2시간 5분'],
    [90_000, '약 25시간 0분']
  ]
  it.each(left)('%s -> %s', (seconds, text) => {
    expect(formatTimeLeft(seconds)).toBe(text)
  })
})
