// The thumbnail progress and its log (v13.1 A3).
import { describe, expect, it } from 'vitest'
import {
  NO_PROGRESS,
  PAUSE_TEXT,
  pauseShown,
  THUMB_LOG_MAX,
  logLineText,
  progressAnswer,
  progressAsk,
  progressBgAnswer,
  progressBgAsk,
  progressMode,
  progressRatio,
  progressReset,
  progressText,
  progressVisible,
  thumbName
} from '../src/renderer/src/screens/thumbProgress'

const ans = (key: string, outcome: 'made' | 'stored' | 'none' | 'timeout' | undefined = 'made', ms?: number) => ({ key, name: key, outcome, ms })

describe('thumb progress', () => {
  it('counts what was answered of what was asked, and ends when all are answered', () => {
    let p = progressAsk(NO_PROGRESS, ['a', 'b', 'c', 'd'])
    expect(progressVisible(p)).toBe(true)
    expect(progressText(p)).toBe('썸네일 0 / 4')
    p = progressAnswer(p, [ans('a'), ans('b', 'stored')])
    expect(progressText(p)).toBe('썸네일 2 / 4')
    expect(progressRatio(p)).toBe(0.5)
    p = progressAnswer(p, [ans('c', 'none'), ans('d', 'timeout')])
    expect(progressVisible(p)).toBe(false)
    expect(p.done).toBe(0)
  })

  it('drops what a newer request no longer names, and keeps the answered count', () => {
    let p = progressAsk(NO_PROGRESS, ['a', 'b', 'c'])
    p = progressAnswer(p, [ans('a')])
    p = progressAsk(p, ['c', 'x']) // scrolled: b is gone, x is new
    expect(progressText(p)).toBe('썸네일 1 / 3')
    p = progressAnswer(p, [ans('b')]) // late answer of a dropped one: logged, not counted
    expect(progressText(p)).toBe('썸네일 1 / 3')
    expect(p.log.map((l) => l.name)).toEqual(['a', 'b'])
  })

  it('an empty request or a reset ends the round but keeps the log', () => {
    let p = progressAnswer(progressAsk(NO_PROGRESS, ['a', 'b']), [ans('a')])
    expect(progressAsk(p, []).pending.size).toBe(0)
    expect(progressAsk(p, []).done).toBe(0)
    p = progressReset(p)
    expect(progressVisible(p)).toBe(false)
    expect(p.log).toHaveLength(1)
  })

  it('counts a result without an outcome but gives it no log line; keeps the last 30 lines', () => {
    let p = progressAnswer(progressAsk(NO_PROGRESS, ['a', 'b']), [{ key: 'a', name: 'a', outcome: undefined }])
    expect(p.log).toHaveLength(0)
    expect(p.done).toBe(1)
    const keys = Array.from({ length: 40 }, (_, i) => `k${i}`)
    p = progressAnswer(progressAsk(NO_PROGRESS, keys), keys.map((k) => ans(k)))
    expect(p.log).toHaveLength(THUMB_LOG_MAX)
    expect(p.log[0].name).toBe('k10')
    expect(p.log[THUMB_LOG_MAX - 1].name).toBe('k39')
  })

  it('writes one line per thumbnail: name, outcome, time', () => {
    expect(logLineText({ id: 1, name: 'a.jpg', outcome: 'made', ms: 1234 })).toBe('a.jpg — 만듦 · 1.2초')
    expect(logLineText({ id: 1, name: 'a.jpg', outcome: 'made', ms: 40 })).toBe('a.jpg — 만듦 · 0.1초 미만')
    expect(logLineText({ id: 2, name: 'b.png', outcome: 'stored' })).toBe('b.png — 저장된 것')
    expect(logLineText({ id: 3, name: 'c.mp4', outcome: 'none', ms: 2000 })).toBe('c.mp4 — 없음 · 2.0초')
    expect(logLineText({ id: 4, name: 'd.mp4', outcome: 'timeout', ms: 15000 })).toBe('d.mp4 — 시간 초과 · 15.0초')
    expect(thumbName('사진/여행/a.jpg')).toBe('a.jpg')
  })
})

describe('v13.2: the pause after Google refused', () => {
  it('shows one short sentence while reads are stopped and thumbnails are waited for', () => {
    const waiting = progressAsk(NO_PROGRESS, ['a', 'b'])
    expect(PAUSE_TEXT).toBe('Google 이 요청을 잠시 막아 1분 뒤 이어 만듭니다.')
    expect(pauseShown(waiting, 61_000, 1_000)).toBe(true)
    expect(pauseShown(waiting, 61_000, 61_000)).toBe(false)
    expect(pauseShown(waiting, null, 1_000)).toBe(false)
    expect(pauseShown(NO_PROGRESS, 61_000, 1_000)).toBe(false)
  })
})

describe('background progress (v13.2 T3)', () => {
  const bg = (key: string, outcome: 'made' | 'stored' | 'none' = 'made') => ({ key, name: key, outcome, background: true })

  it('counts the background list apart: only while nothing in view is left the line shows the quieter text', () => {
    let p = progressBgAsk(NO_PROGRESS, 4)
    expect(progressMode(p)).toBe('background')
    expect(progressText(p)).toBe('미리 만드는 중 0 / 4')
    p = progressAsk(p, ['a', 'b'])
    expect(progressMode(p)).toBe('view')
    expect(progressText(p)).toBe('썸네일 0 / 2')
    p = progressAnswer(p, [bg('x'), bg('y', 'stored'), ans('a')])
    expect(progressText(p)).toBe('썸네일 1 / 2') // the background answers did not count in view
    p = progressAnswer(p, [ans('b')])
    expect(progressMode(p)).toBe('background')
    expect(progressText(p)).toBe('미리 만드는 중 2 / 4')
    expect(progressRatio(p)).toBe(0.5)
  })

  it('ends the background round when every file of the list answered, and logs both kinds', () => {
    let p = progressBgAsk(progressAsk(NO_PROGRESS, ['a']), 2)
    p = progressAnswer(p, [ans('a'), bg('x'), bg('y', 'none')])
    expect(progressVisible(p)).toBe(false)
    expect(p.bgTotal).toBe(0)
    expect(p.log.map((l) => l.name)).toEqual(['a', 'x', 'y'])
  })

  it('a new list replaces the count; a reset or an empty list ends it; answers with no list under way are only logged', () => {
    let p = progressBgAsk(NO_PROGRESS, 5)
    p = progressAnswer(p, [bg('x')])
    p = progressBgAsk(p, 3)
    expect(progressText(p)).toBe('미리 만드는 중 0 / 3')
    expect(progressVisible(progressBgAsk(p, 0))).toBe(false)
    expect(progressVisible(progressReset(p))).toBe(false)
    const late = progressAnswer(NO_PROGRESS, [bg('z')])
    expect(late.bgTotal).toBe(0)
    expect(late.log).toHaveLength(1)
  })

  it('the pause sentence shows with the background line too', () => {
    expect(pauseShown(progressBgAsk(NO_PROGRESS, 3), 5000, 1000)).toBe(true)
  })
})

describe('review S1: background answers come counted, and the log is not copied per answer', () => {
  it('a batch adds its count and its last lines once; the round ends at the list size', () => {
    let p = progressBgAsk(NO_PROGRESS, 21_500)
    const lines = Array.from({ length: 30 }, (_, i) => ({ name: `p${i}.jpg`, outcome: 'stored' as const }))
    p = progressBgAnswer(p, 21_000, lines)
    expect([p.bgDone, p.bgTotal]).toEqual([21_000, 21_500])
    expect(p.log.map((l) => l.name)).toEqual(lines.map((l) => l.name))
    expect(p.nextId).toBe(31)
    p = progressBgAnswer(p, 500, [{ name: 'last.jpg', outcome: 'made', ms: 1200 }])
    expect([p.bgDone, p.bgTotal]).toEqual([0, 0])
    expect(p.log).toHaveLength(THUMB_LOG_MAX)
    expect(p.log[p.log.length - 1]).toMatchObject({ name: 'last.jpg', outcome: 'made', ms: 1200, id: 31 })
    // With no background round under way a batch changes nothing.
    expect(progressBgAnswer(NO_PROGRESS, 5, lines)).toBe(NO_PROGRESS)
  })

  it('21,000 answers in one call keep 30 lines with the right ids, the newest last', () => {
    const many = Array.from({ length: 21_000 }, (_, i) => ans(`k${i}`, 'stored'))
    const p = progressAnswer(progressAsk(NO_PROGRESS, ['k20999']), many)
    expect(p.log).toHaveLength(THUMB_LOG_MAX)
    expect(p.log[0]).toMatchObject({ id: 20_971, name: 'k20970' })
    expect(p.log[29]).toMatchObject({ id: 21_000, name: 'k20999' })
    expect(p.nextId).toBe(21_001)
    expect(progressVisible(p)).toBe(false)
  })
})
