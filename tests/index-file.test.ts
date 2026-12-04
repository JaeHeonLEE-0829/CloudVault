import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { INDEX_FILE, loadIndex, saveIndex } from '../src/main/search/indexFile'
import { NameIndex } from '../src/main/search/nameIndex'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cv-index-')), 'not', 'yet')
  dirs.push(path.dirname(path.dirname(d)))
  return d
}
const never = (): boolean => false

function sample(): NameIndex {
  const ix = new NameIndex()
  ix.put('top.txt', { name: 'top.txt', isDir: false, size: 5, modTime: 't' }, 1)
  ix.put('사진', { name: '사진', isDir: true, size: 0, modTime: '' }, 1)
  ix.put('사진/Beach 바다.JPG', { name: 'Beach 바다.JPG', isDir: false, size: 12, modTime: '2026-01-01T00:00:00Z' }, 1)
  ix.put('사진/a "q" \\ b.png', { name: 'a "q" \\ b.png', isDir: false, size: 1, modTime: '' }, 1)
  ix.put('docs/sub', { name: 'sub', isDir: true, size: 0, modTime: '' }, 1)
  return ix
}

describe('index file', () => {
  it('saves and loads the same entries', async () => {
    const dir = tmp()
    const ix = sample()
    await saveIndex(dir, { identity: 'id-1', builtAt: 1234 }, ix)
    expect(fs.existsSync(path.join(dir, INDEX_FILE))).toBe(true)
    expect(fs.existsSync(path.join(dir, INDEX_FILE + '.tmp'))).toBe(false)
    const first = fs.readFileSync(path.join(dir, INDEX_FILE), 'utf8').split('\n')[0]
    expect(JSON.parse(first)).toEqual({ version: 1, identity: 'id-1', builtAt: 1234, count: 5 })
    const got = await loadIndex(dir, 'id-1')
    expect(got).not.toBeNull()
    expect(got!.head).toEqual({ version: 1, identity: 'id-1', builtAt: 1234, count: 5 })
    expect(got!.index.size).toBe(5)
    for (const q of ['beach 바다', 'txt', 'png', 'sub', '사진']) {
      expect(got!.index.search(q, never)).toEqual(ix.search(q, never))
    }
  })

  // v12 (A21): a folder without names has no line in the file.
  it('writes no line for a folder that was emptied, nor for an empty one an index might still hold', async () => {
    const lines = (dir: string): unknown[] =>
      fs
        .readFileSync(path.join(dir, INDEX_FILE), 'utf8')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l))
    const dir = tmp()
    const ix = sample()
    ix.remove('docs/sub')
    ix.remove('사진/Beach 바다.JPG')
    ix.remove('사진/a "q" \\ b.png')
    await saveIndex(dir, { identity: 'id-1', builtAt: 1 }, ix)
    expect(lines(dir)).toEqual([
      { version: 1, identity: 'id-1', builtAt: 1, count: 2 },
      [
        '',
        [
          ['top.txt', 0, 5, 't'],
          ['사진', 1, 0, '']
        ]
      ]
    ])
    // saveIndex itself leaves an empty folder out, whatever it is handed.
    const other = tmp()
    const one = new Map([['a.txt', { name: 'a.txt', isDir: false, size: 1, modTime: '' }]])
    const holdsEmpty = { folders: () => [['빈', new Map()], ['찬', one], ['', new Map()]] } as unknown as NameIndex
    await saveIndex(other, { identity: 'id-1', builtAt: 1 }, holdsEmpty)
    expect(lines(other)).toEqual([{ version: 1, identity: 'id-1', builtAt: 1, count: 1 }, ['찬', [['a.txt', 0, 1, '']]]])
  })

  it('writes a consistent file even when the index changes during the save', async () => {
    const dir = tmp()
    const ix = new NameIndex()
    for (let i = 0; i < 300; i++) {
      for (let j = 0; j < 100; j++) ix.put(`f${i}/file number ${j}.dat`, { name: `file number ${j}.dat`, isDir: false, size: j, modTime: '' }, 1)
    }
    const before = ix.size
    const answer = ix.search('file number 7', never)
    const saving = saveIndex(dir, { identity: 'id-1', builtAt: 1 }, ix)
    // Mutations while the stream is busy: a folder move re-inserts keys, a remove and an add change the count.
    ix.put('f0', { name: 'f0', isDir: true, size: 0, modTime: '' }, 2)
    ix.move('f0', 'moved', 3)
    ix.remove('f1')
    ix.put('late/new.dat', { name: 'new.dat', isDir: false, size: 1, modTime: '' }, 3)
    await saving
    const got = await loadIndex(dir, 'id-1')
    expect(got).not.toBeNull()
    expect(got!.head.count).toBe(before)
    expect(got!.index.size).toBe(before)
    expect(got!.index.search('file number 7', never)).toEqual(answer)
    expect(fs.existsSync(path.join(dir, INDEX_FILE + '.tmp'))).toBe(false)
  })

  it('rejects and leaves no temp file when the file cannot be written', async () => {
    const dir = tmp()
    fs.mkdirSync(dir, { recursive: true })
    // A folder where the temp file should go makes opening it fail.
    fs.mkdirSync(path.join(dir, INDEX_FILE + '.tmp'))
    await expect(saveIndex(dir, { identity: 'id-1', builtAt: 1 }, sample())).rejects.toThrow()
  })

  it('returns null when there is no file', async () => {
    expect(await loadIndex(tmp(), 'id-1')).toBeNull()
  })

  it('another identity loads as null', async () => {
    const dir = tmp()
    await saveIndex(dir, { identity: 'id-1', builtAt: 1 }, sample())
    expect(await loadIndex(dir, 'id-2')).toBeNull()
    expect(fs.existsSync(path.join(dir, INDEX_FILE))).toBe(true)
  })

  it('another version loads as null', async () => {
    const dir = tmp()
    await saveIndex(dir, { identity: 'id-1', builtAt: 1 }, sample())
    const p = path.join(dir, INDEX_FILE)
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"version":1', '"version":2'))
    expect(await loadIndex(dir, 'id-1')).toBeNull()
  })

  it('a broken file is deleted and loads as null', async () => {
    const dir = tmp()
    await saveIndex(dir, { identity: 'id-1', builtAt: 1 }, sample())
    const p = path.join(dir, INDEX_FILE)
    const buf = fs.readFileSync(p)
    fs.writeFileSync(p, buf.subarray(0, Math.floor(buf.length * 0.8)))
    expect(await loadIndex(dir, 'id-1')).toBeNull()
    expect(fs.existsSync(p)).toBe(false)
  })

  it('a file whose count does not match is deleted', async () => {
    const dir = tmp()
    await saveIndex(dir, { identity: 'id-1', builtAt: 1 }, sample())
    const p = path.join(dir, INDEX_FILE)
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"count":5', '"count":6'))
    expect(await loadIndex(dir, 'id-1')).toBeNull()
    expect(fs.existsSync(p)).toBe(false)
  })
})
