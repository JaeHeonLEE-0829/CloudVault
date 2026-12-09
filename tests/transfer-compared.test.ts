// v13 B3: the verdicts of content comparisons kept across batches and restarts (compared.ts).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ComparedStore, MAX_VERDICTS, type PairValues } from '../src/main/transfer/compared'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-compared-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const pair = (over: Partial<PairValues> = {}): PairValues => ({
  localPath: 'C:\\사진\\여름 휴가\\바다.jpg',
  vaultPath: '가족/2026/바다.jpg',
  localSize: 1234,
  vaultSize: 1234,
  localModTime: '2026-07-01T10:00:00.123456789+09:00',
  vaultModTime: '2026-07-02T10:00:00Z',
  ...over
})

describe('ComparedStore', () => {
  it('keeps a verdict, same or different, and gives it back after a restart', () => {
    const file = path.join(tmp, 'a', 'compared.bin')
    const s = new ComparedStore(file)
    expect(s.get(pair())).toBeUndefined()
    s.set(pair(), true)
    s.set(pair({ localPath: 'C:\\b.txt', vaultPath: 'b.txt' }), false)
    expect([s.get(pair()), s.get(pair({ localPath: 'C:\\b.txt', vaultPath: 'b.txt' }))]).toEqual([true, false])
    const again = new ComparedStore(file)
    expect([again.get(pair()), again.get(pair({ localPath: 'C:\\b.txt', vaultPath: 'b.txt' })), again.size]).toEqual([true, false, 2])
  })

  it('a pair whose path, size or time is another is not the pair that was compared', () => {
    const s = new ComparedStore(path.join(tmp, 'b', 'compared.bin'))
    s.set(pair(), true)
    const others: Partial<PairValues>[] = [
      { localPath: 'C:\\사진\\여름 휴가\\바다2.jpg' },
      { vaultPath: '가족/2025/바다.jpg' },
      { localSize: 1235 },
      { vaultSize: 1235 },
      { localModTime: '2026-07-01T10:00:00.123456788+09:00' },
      { vaultModTime: '2026-07-02T10:00:01Z' }
    ]
    for (const o of others) expect(s.get(pair(o))).toBeUndefined()
    // The two paths are not one string: what one loses the other must not gain.
    s.set(pair({ localPath: 'a', vaultPath: 'b/c' }), true)
    expect(s.get(pair({ localPath: 'a/b', vaultPath: 'c' }))).toBeUndefined()
  })

  it('the file holds no name and no path: hashes and one bit each', () => {
    const file = path.join(tmp, 'c', 'compared.bin')
    const s = new ComparedStore(file)
    s.set(pair(), true)
    s.set(pair({ localPath: 'C:\\secret-report.pdf', vaultPath: 'work/secret-report.pdf' }), false)
    const data = fs.readFileSync(file)
    // 4 of magic, 16 of salt, 17 a verdict.
    expect(data.length).toBe(20 + 2 * 17)
    for (const text of [data.toString('utf8'), data.toString('latin1'), data.toString('utf16le')]) {
      for (const word of ['secret', 'report', 'pdf', 'work', '바다', '사진', '가족', 'jpg', '2026']) expect(text).not.toContain(word)
    }
  })

  it('another PC (another salt) gives the same pair another hash', () => {
    const one = path.join(tmp, 'd1', 'compared.bin')
    const two = path.join(tmp, 'd2', 'compared.bin')
    new ComparedStore(one).set(pair(), true)
    new ComparedStore(two).set(pair(), true)
    expect(fs.readFileSync(one).subarray(20).equals(fs.readFileSync(two).subarray(20))).toBe(false)
  })

  it('at most 300,000 verdicts; the oldest go first, and a pair judged again is the newest', () => {
    expect(MAX_VERDICTS).toBe(300_000)
    const file = path.join(tmp, 'e', 'compared.bin')
    const s = new ComparedStore(file, 3)
    const p = (n: number): PairValues => pair({ localPath: `C:\\f${n}` })
    s.set(p(1), true)
    s.set(p(2), true)
    s.set(p(3), true)
    // 1 is judged again (now different): it is the newest, so 2 is the oldest.
    s.set(p(1), false)
    s.set(p(4), true)
    expect([s.get(p(1)), s.get(p(2)), s.get(p(3)), s.get(p(4)), s.size]).toEqual([false, undefined, true, true, 3])
    const again = new ComparedStore(file, 3)
    expect([again.get(p(1)), again.get(p(2)), again.get(p(3)), again.get(p(4)), again.size]).toEqual([false, undefined, true, true, 3])
  })

  it('the file is written anew once it has grown past the limit, and holds only what is kept', () => {
    const file = path.join(tmp, 'f', 'compared.bin')
    const s = new ComparedStore(file, 10)
    // In lists, as a comparison gives them (one write each).
    for (let i = 0; i < 20_060; i += 20) s.setAll(Array.from({ length: 20 }, (_, k) => ({ values: pair({ localSize: i + k }), same: (i + k) % 2 === 0 })))
    expect(s.size).toBe(10)
    expect(fs.statSync(file).size).toBeLessThan(20 + 17 * 15_000)
    const again = new ComparedStore(file, 10)
    expect(again.size).toBe(10)
    expect([again.get(pair({ localSize: 20_059 })), again.get(pair({ localSize: 20_058 })), again.get(pair({ localSize: 5 }))]).toEqual([false, true, undefined])
  })

  it('a file that is not this format, or cut off, reads as far as it is sound and is put right', () => {
    const junk = path.join(tmp, 'g', 'compared.bin')
    fs.mkdirSync(path.dirname(junk), { recursive: true })
    fs.writeFileSync(junk, 'not a verdict file')
    const s = new ComparedStore(junk)
    expect(s.size).toBe(0)
    s.set(pair(), true)
    expect(new ComparedStore(junk).get(pair())).toBe(true)

    const cut = path.join(tmp, 'h', 'compared.bin')
    const t = new ComparedStore(cut)
    t.set(pair(), true)
    t.set(pair({ localSize: 2 }), false)
    fs.writeFileSync(cut, fs.readFileSync(cut).subarray(0, 20 + 17 + 9))
    const read = new ComparedStore(cut)
    expect([read.get(pair()), read.get(pair({ localSize: 2 })), read.size]).toEqual([true, undefined, 1])
    expect(fs.statSync(cut).size).toBe(20 + 17)
  })

  it('clear() forgets everything, also after a restart', () => {
    const file = path.join(tmp, 'i', 'compared.bin')
    const s = new ComparedStore(file)
    s.set(pair(), true)
    s.clear()
    expect(s.get(pair())).toBeUndefined()
    expect(new ComparedStore(file).size).toBe(0)
  })

  it('a folder that can not be written keeps the memory for this run and fails nothing', () => {
    const blocker = path.join(tmp, 'j')
    fs.writeFileSync(blocker, 'a file where the folder should be')
    const s = new ComparedStore(path.join(blocker, 'compared.bin'))
    expect(() => s.set(pair(), true)).not.toThrow()
    expect(s.get(pair())).toBe(true)
  })
})
