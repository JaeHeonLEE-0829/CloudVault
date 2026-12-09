// v13 B1: pace.json - what earlier batches learned about the time per file and per byte (paceStore.ts).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { emptyPace, loadPace, paceSecondsPerFile, priorsOf, savePace, withLearned } from '../src/main/transfer/paceStore'
import { SECONDS_PER_BYTE } from '../src/main/transfer/pace'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pace-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('pace.json', () => {
  it('a file that is not there, or does not read, is the measured defaults', () => {
    expect(loadPace(path.join(tmp, 'none.json'))).toEqual(emptyPace())
    const bad = path.join(tmp, 'bad.json')
    fs.writeFileSync(bad, '{ not json')
    expect(loadPace(bad)).toEqual(emptyPace())
    expect(paceSecondsPerFile(emptyPace(), 'up', 16)).toBe(0.14)
    expect(paceSecondsPerFile(undefined, 'down', 8)).toBe(0.152)
    expect(priorsOf(undefined, 'up')).toEqual({ perByte: { small: SECONDS_PER_BYTE.up, big: SECONDS_PER_BYTE.up } })
  })

  it('what a run learned is kept per direction and per number at once, and read back', () => {
    const file = path.join(tmp, 'a', 'pace.json')
    const pace = withLearned(emptyPace(), 'up', { perFile: [{ transfers: 16, seconds: 0.2 }], perByte: 2e-7 })
    savePace(file, pace)
    const read = loadPace(file)
    expect(read).toEqual({ version: 1, up: { perFile: { '16': 0.2 }, perByte: 2e-7 }, down: { perFile: {} } })
    expect(paceSecondsPerFile(read, 'up', 16)).toBe(0.2)
    // Another number at once, and the other direction, are still the defaults.
    expect(paceSecondsPerFile(read, 'up', 32)).toBe(0.08)
    expect(paceSecondsPerFile(read, 'down', 16)).toBe(0.077)
    expect(priorsOf(read, 'up').perByte.big).toBe(2e-7)
    expect(priorsOf(read, 'down').perByte.big).toBe(SECONDS_PER_BYTE.down)
    // Numbers only.
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^[\s{}":,.\dA-Za-z+-]+$/)
  })

  it('a later run moves a kept value part of the way (30 %, in the log)', () => {
    const first = withLearned(emptyPace(), 'down', { perFile: [{ transfers: 8, seconds: 0.1 }], perByte: 1e-7 })
    const second = withLearned(first, 'down', { perFile: [{ transfers: 8, seconds: 0.4 }], perByte: 4e-7 })
    expect(second.down.perFile['8']).toBeCloseTo(0.1 * 4 ** 0.3, 9)
    expect(second.down.perByte).toBeCloseTo(1e-7 * 4 ** 0.3, 15)
    // The earlier object is not changed.
    expect(first.down.perFile['8']).toBe(0.1)
  })

  it('nothing learned changes nothing; values out of range are neither kept nor read', () => {
    const pace = emptyPace()
    expect(withLearned(pace, 'up', { perFile: [] })).toBe(pace)
    expect(withLearned(pace, 'up', { perFile: [{ transfers: 8, seconds: 0 }, { transfers: 8, seconds: 99 }], perByte: 5 })).toBe(pace)
    const file = path.join(tmp, 'b.json')
    fs.writeFileSync(file, JSON.stringify({ version: 1, up: { perFile: { '8': -1, x: 0.2, '16': 0.3, '32': 'fast' }, perByte: 'quick' }, down: 7 }))
    expect(loadPace(file)).toEqual({ version: 1, up: { perFile: { '16': 0.3 } }, down: { perFile: {} } })
  })
})
