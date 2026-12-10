// v13.7: saved archive passwords (archive-passwords.json), with a fake of Electron's safeStorage.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PASSWORD_TEXT, PasswordStore, readPasswords, type SafeStorageLike } from '../src/main/archive/passwords'
import { BAD_PASSWORD_TEXT } from '../src/main/archive/sevenZip'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cv-pw-'))
  file = path.join(dir, 'archive-passwords.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A stand-in for DPAPI: XOR with a key and a marker, so the bytes on disk never hold the text. */
function fakeSafe(o: { available?: boolean; key?: number } = {}): SafeStorageLike & { available: boolean } {
  const key = o.key ?? 0x5a
  const s = {
    available: o.available ?? true,
    isEncryptionAvailable: () => s.available,
    encryptString: (plain: string) => Buffer.concat([Buffer.from('DPAPI'), Buffer.from(Buffer.from(plain, 'utf8').map((b) => b ^ key))]),
    decryptString: (enc: Buffer) => {
      if (enc.subarray(0, 5).toString() !== 'DPAPI') throw new Error('not ours')
      const body = Buffer.from(enc.subarray(5).map((b) => b ^ key))
      if (key !== 0x5a) throw new Error('another account')
      return body.toString('utf8')
    }
  }
  return s
}

const clock = (start = 1000) => {
  let t = start
  return () => (t += 1000)
}

it('saves encrypted only: the file never holds the password, in any spelling', () => {
  let n = 0
  const store = new PasswordStore({ file, safe: fakeSafe(), now: clock(), newId: () => `id${++n}` })
  store.add('회사 자료', '비밀 번호!123')
  store.add('', 'abc')
  const text = readFileSync(file, 'utf8')
  for (const secret of ['비밀 번호!123', 'abc', Buffer.from('비밀 번호!123').toString('base64'), Buffer.from('abc').toString('hex')]) expect(text).not.toContain(secret)
  const raw = JSON.parse(text)
  expect(readPasswords(raw)?.map((p) => p.label)).toEqual(['회사 자료', '암호 2'])
  expect(Object.keys(raw[0]).sort()).toEqual(['addedAt', 'id', 'label', 'secret'])
})

it('the view has labels and dates only, newest first; never a value', () => {
  let n = 0
  const store = new PasswordStore({ file, safe: fakeSafe(), now: clock(), newId: () => `id${++n}` })
  store.add('a', 'p1')
  const v = store.add('b', 'p2')
  expect(v).toEqual({ canSave: true, items: [{ id: 'id2', label: 'b', addedAt: 3000 }, { id: 'id1', label: 'a', addedAt: 2000 }] })
  expect(JSON.stringify(v)).not.toContain('p1')
  expect(JSON.stringify(v)).not.toContain('secret')
})

it('candidates: most recently used first, then by when added; used() moves one up', () => {
  let n = 0
  const store = new PasswordStore({ file, safe: fakeSafe(), now: clock(), newId: () => `id${++n}` })
  store.add('a', 'p1')
  store.add('b', 'p2')
  store.add('c', 'p3')
  expect(store.candidates().map((c) => c.password)).toEqual(['p3', 'p2', 'p1'])
  store.used('id1')
  expect(store.candidates().map((c) => c.password)).toEqual(['p1', 'p3', 'p2'])
  expect(store.view().items.find((i) => i.id === 'id1')?.usedAt).toBeGreaterThan(0)
})

it('refuses empty, line breaks, the same password twice, a long label; removes by id', () => {
  let n = 0
  const store = new PasswordStore({ file, safe: fakeSafe(), now: clock(), newId: () => `id${++n}` })
  expect(() => store.add('x', '')).toThrow(PASSWORD_TEXT.empty)
  expect(() => store.add('x', 'a\nb')).toThrow(BAD_PASSWORD_TEXT)
  store.add('x', 'same')
  expect(() => store.add('y', 'same')).toThrow(PASSWORD_TEXT.same)
  expect(() => store.add('가'.repeat(61), 'other')).toThrow(PASSWORD_TEXT.labelLong)
  expect(store.remove('id1').items).toEqual([])
  expect(store.remove('nope').items).toEqual([])
})

it('review S4: trySave never throws, cuts a long label, and says saved / alreadySaved / full / unavailable', () => {
  let n = 0
  const store = new PasswordStore({ file, safe: fakeSafe(), now: clock(), newId: () => `id${++n}` })
  const long = '아주긴압축파일이름'.repeat(10)
  expect(store.trySave(long, 'p1')).toBe('saved')
  expect([...store.view().items[0].label].length).toBe(60)
  expect(store.trySave('x', 'p1')).toBe('alreadySaved')
  expect(store.trySave('x', 'a\nb')).toBe('unavailable')
  for (let i = 2; i <= 50; i++) expect(store.trySave(`l${i}`, `p${i}`)).toBe('saved')
  expect(store.trySave('x', 'p51')).toBe('full')
  expect(new PasswordStore({ file: path.join(dir, 'off.json'), safe: fakeSafe({ available: false }) }).trySave('x', 'p')).toBe('unavailable')
})

it('when encryption is not available nothing is saved and nothing is tried', () => {
  const safe = fakeSafe({ available: false })
  const store = new PasswordStore({ file, safe })
  expect(() => store.add('x', 'p')).toThrow(PASSWORD_TEXT.off)
  expect(existsSync(file)).toBe(false)
  expect(store.view()).toEqual({ canSave: false, items: [] })
  expect(store.candidates()).toEqual([])
})

it('an entry that does not decrypt (another account) is left out of the tries', () => {
  writeFileSync(file, JSON.stringify([{ id: 'x', label: 'old', secret: Buffer.from('garbage').toString('base64'), addedAt: 1 }]))
  const store = new PasswordStore({ file, safe: fakeSafe() })
  expect(store.candidates()).toEqual([])
  expect(store.view().items.map((i) => i.label)).toEqual(['old'])
})

it('a file that does not read is never saved over', () => {
  writeFileSync(file, '{ broken')
  const store = new PasswordStore({ file, safe: fakeSafe() })
  expect(() => store.add('x', 'p')).toThrow(PASSWORD_TEXT.blocked)
  expect(readFileSync(file, 'utf8')).toBe('{ broken')
})
