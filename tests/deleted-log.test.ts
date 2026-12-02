// deleted.json: what the app deleted lately, and the folder restore that was cut short.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DELETED_KEEP_MS, DELETED_MAX, DeletedLog } from '../src/main/vault/deletedLog'

const DAY = 24 * 60 * 60 * 1000
let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cv-deleted-'))
  file = path.join(dir, 'deleted.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const item = (n: number | string) => ({ id: `id${n}`, path: `a/${n}`, name: String(n), isDir: false, size: 1 })
const clock = (start = 1_000_000) => {
  let t = start
  return { now: () => t, set: (v: number) => (t = v) }
}

it('keeps what the app deleted, newest first, and tells its listeners', () => {
  const c = clock()
  const log = new DeletedLog(file, c.now)
  let updates = 0
  log.on('update', () => updates++)
  log.add(item(1))
  c.set(c.now() + 1000)
  log.add(item(2))
  expect(log.recent().items.map((i) => [i.name, i.at])).toEqual([['2', 1_001_000], ['1', 1_000_000]])
  expect(updates).toBe(2)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  expect(onDisk.version).toBe(1)
  expect(onDisk.items.map((i: { name: string }) => i.name)).toEqual(['2', '1'])
  expect(onDisk.restoring).toBeNull()
})

it('drops what is older than thirty days and what is beyond two hundred', () => {
  const c = clock(0)
  const log = new DeletedLog(file, c.now)
  log.add(item('old'))
  c.set(DELETED_KEEP_MS + DAY)
  log.add(item('new'))
  expect(log.recent().items.map((i) => i.name)).toEqual(['new'])
  // an item that grows too old is left out of recent() even when nothing was added
  c.set(DELETED_KEEP_MS + DAY + DELETED_KEEP_MS + 1)
  expect(log.recent().items).toEqual([])

  const c2 = clock(5_000_000)
  const many = new DeletedLog(path.join(dir, 'many.json'), c2.now)
  for (let i = 0; i < DELETED_MAX + 5; i++) {
    c2.set(c2.now() + 1)
    many.add(item(i))
  }
  const names = many.recent().items.map((i) => i.name)
  expect(names).toHaveLength(DELETED_MAX)
  expect(names[0]).toBe(String(DELETED_MAX + 4))
  expect(names).not.toContain('4')
  expect(names).toContain('5')
})

it('starts empty from a missing, damaged or foreign file, and keeps the good items of a half-good one', () => {
  const empty = { items: [], restoring: null }
  expect(new DeletedLog(file).recent()).toEqual(empty)
  for (const text of ['', 'not json', '{"items":3}', '[]', 'null']) {
    writeFileSync(file, text)
    expect(new DeletedLog(file).recent()).toEqual(empty)
  }
  const now = 2_000_000
  const good = { id: 'g1', path: 'a/b', name: 'b', isDir: false, size: 3, at: now }
  writeFileSync(file, JSON.stringify({ version: 1, items: [good, { path: 5, name: 'x', isDir: false, at: now }, { ...good, name: 'c', id: 'g2' }], restoring: { id: 1 } }))
  const r = new DeletedLog(file, () => now).recent()
  expect(r.items.map((i) => i.name)).toEqual(['b', 'c'])
  expect(r.restoring).toBeNull()
})

it('remembers an item without an id, and takes out by id only the items that have it', () => {
  const log = new DeletedLog(file, clock().now)
  log.add({ path: 'a/noid', name: 'noid', isDir: true })
  log.add(item(1))
  log.add(item(2))
  log.add({ ...item(3), id: 'id1' })
  log.remove('id1')
  expect(log.recent().items.map((i) => i.name)).toEqual(['2', 'noid'])
  log.remove('absent')
  expect(log.recent().items).toHaveLength(2)
  expect(new DeletedLog(file, clock().now).recent().items.map((i) => i.name)).toEqual(['2', 'noid'])
})

it('remembers the folder restore that was cut short across a restart', () => {
  const m = { id: 'DIRDIR01', path: 'a/폴더', name: '폴더', at: 5 }
  const log = new DeletedLog(file, clock().now)
  let updates = 0
  log.on('update', () => updates++)
  log.setRestoring(m)
  expect(updates).toBe(1)
  expect(new DeletedLog(file, clock().now).recent().restoring).toEqual(m)
  log.setRestoring(null)
  expect(new DeletedLog(file, clock().now).recent().restoring).toBeNull()
})

it('goes on when the file can not be written', () => {
  // the folder of the file is a file, so it can not be made
  const blocker = path.join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  const log = new DeletedLog(path.join(blocker, 'sub', 'deleted.json'), clock().now)
  expect(() => log.add(item(1))).not.toThrow()
  expect(log.recent().items.map((i) => i.name)).toEqual(['1'])
  expect(() => log.setRestoring({ id: 'DIRDIR01', path: 'a', name: 'a', at: 1 })).not.toThrow()
  expect(log.recent().restoring?.name).toBe('a')
})
