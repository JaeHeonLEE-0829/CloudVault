import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LIST_HEADER } from '../src/shared/shellContract'
import { LIST_TOO_BIG, LIST_UNREADABLE, MAX_LIST_BYTES, clearStaleInbox, readUploadList } from '../src/main/upload/listFile'

let root: string
let inbox: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-list-'))
  inbox = path.join(root, 'inbox')
  fs.mkdirSync(inbox)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const write = (dir: string, name: string, text: string): string => {
  const f = path.join(dir, name)
  fs.writeFileSync(f, text, 'utf8')
  return f
}

describe('readUploadList', () => {
  it('reads the lines after the header and removes the file', () => {
    const f = write(inbox, 'a.txt', `${LIST_HEADER}\r\nC:\\a.txt\r\n\r\nD:\\b\r\n`)
    expect(readUploadList(f, inbox)).toEqual(['C:\\a.txt', 'D:\\b'])
    expect(fs.existsSync(f)).toBe(false)
  })
  it('refuses a file outside the inbox (and leaves it)', () => {
    const f = write(root, 'a.txt', `${LIST_HEADER}\nC:\\a\n`)
    expect(() => readUploadList(f, inbox)).toThrow(LIST_UNREADABLE)
    expect(fs.existsSync(f)).toBe(true)
  })
  it('refuses a file in a subfolder of the inbox (and leaves it)', () => {
    const sub = path.join(inbox, 'sub')
    fs.mkdirSync(sub)
    const f = write(sub, 'a.txt', `${LIST_HEADER}\nC:\\a\n`)
    expect(() => readUploadList(f, inbox)).toThrow(LIST_UNREADABLE)
    expect(fs.existsSync(f)).toBe(true)
  })
  it('refuses a missing file', () => {
    expect(() => readUploadList(path.join(inbox, 'none.txt'), inbox)).toThrow(LIST_UNREADABLE)
  })
  it('refuses a wrong header with LIST_UNREADABLE and removes it', () => {
    const f = write(inbox, 'a.txt', 'nope\nC:\\a\n')
    expect(() => readUploadList(f, inbox)).toThrow(LIST_UNREADABLE)
    expect(fs.existsSync(f)).toBe(false)
  })
  it('refuses a list over 4 MB with LIST_TOO_BIG and removes it', () => {
    const f = path.join(inbox, 'big.txt')
    fs.writeFileSync(f, LIST_HEADER + '\n' + 'x'.repeat(MAX_LIST_BYTES))
    expect(() => readUploadList(f, inbox)).toThrow(LIST_TOO_BIG)
    expect(fs.existsSync(f)).toBe(false)
  })
  it('reads CRLF and LF', () => {
    const a = write(inbox, 'a.txt', `${LIST_HEADER}\r\nC:\\a\r\nC:\\b`)
    const b = write(inbox, 'b.txt', `${LIST_HEADER}\nC:\\a\nC:\\b\n`)
    expect(readUploadList(a, inbox)).toEqual(['C:\\a', 'C:\\b'])
    expect(readUploadList(b, inbox)).toEqual(['C:\\a', 'C:\\b'])
  })
  it('takes 3,000 Korean paths', () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `D:\\사진\\${'가나다라마바사'.repeat(8)}\\파일${i}.jpg`)
    const f = write(inbox, 'k.txt', [LIST_HEADER, ...lines].join('\r\n') + '\r\n')
    expect(readUploadList(f, inbox)).toEqual(lines)
  })
})

describe('clearStaleInbox', () => {
  it('removes only files older than 24 h', () => {
    const old = write(inbox, 'old.txt', 'x')
    const fresh = write(inbox, 'fresh.txt', 'x')
    const now = Date.now()
    fs.utimesSync(old, new Date(now - 25 * 3600e3), new Date(now - 25 * 3600e3))
    fs.utimesSync(fresh, new Date(now - 3600e3), new Date(now - 3600e3))
    expect(clearStaleInbox(inbox, now)).toBe(1)
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })
  it('tolerates a missing inbox', () => {
    expect(clearStaleInbox(path.join(root, 'nope'), Date.now())).toBe(0)
  })
})
