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
