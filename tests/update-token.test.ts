// v13.20: the GitHub update token store — DPAPI (safeStorage) only, never in plain text on disk.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TOKEN_TEXT } from '../src/shared/update'
import { UPDATE_TOKEN_FILE, UpdateTokenStore, type SafeStorageLike } from '../src/main/update/token'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cv-utok-'))
  file = path.join(dir, UPDATE_TOKEN_FILE)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fakeSafe(o: { available?: boolean; key?: number } = {}): SafeStorageLike {
  const key = o.key ?? 0x5a
  const head = `DPAPI${key}:`
  const s = {
    isEncryptionAvailable: () => o.available ?? true,
    encryptString: (plain: string) =>
      Buffer.concat([Buffer.from(head), Buffer.from(Buffer.from(plain, 'utf8').map((b) => b ^ key))]),
    decryptString: (enc: Buffer) => {
      if (enc.subarray(0, head.length).toString() !== head) throw new Error('not ours')
      return Buffer.from(enc.subarray(head.length).map((b) => b ^ key)).toString('utf8')
    }
  }
  return s
}

describe('UpdateTokenStore', () => {
  it('saves encrypted: the file never holds the token in any spelling', () => {
    const store = new UpdateTokenStore({ file, safe: fakeSafe() })
    expect(store.has()).toBe(false)
    store.set('  ghp_abc123TOKEN  ')
    expect(store.get()).toBe('ghp_abc123TOKEN')
    expect(store.has()).toBe(true)
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain('ghp_abc123TOKEN')
    expect(text).not.toContain(Buffer.from('ghp_abc123TOKEN').toString('base64'))
    expect(text).not.toContain(Buffer.from('ghp_abc123TOKEN').toString('hex'))
    expect(JSON.parse(text)).toMatchObject({ version: 1 })
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['secret', 'version'])
  })

  it('another Windows account (another DPAPI key) reads null, not an error', () => {
    new UpdateTokenStore({ file, safe: fakeSafe({ key: 1 }) }).set('ghp_one')
    expect(new UpdateTokenStore({ file, safe: fakeSafe({ key: 2 }) }).get()).toBeNull()
    expect(new UpdateTokenStore({ file, safe: fakeSafe({ key: 1 }) }).get()).toBe('ghp_one')
  })

  it('refuses bad tokens and a PC where encryption is not available', () => {
    const store = new UpdateTokenStore({ file, safe: fakeSafe() })
    expect(() => store.set('')).toThrow(TOKEN_TEXT.empty)
    expect(() => store.set('ghp two')).toThrow(TOKEN_TEXT.bad)
    expect(() => store.set('a'.repeat(501))).toThrow(TOKEN_TEXT.long)
    expect(existsSync(file)).toBe(false)

    const off = new UpdateTokenStore({ file, safe: fakeSafe({ available: false }) })
    expect(off.canSave()).toBe(false)
    expect(() => off.set('ghp_abc')).toThrow(TOKEN_TEXT.unavailable)
    expect(off.get()).toBeNull()
  })

  it('a damaged file reads as no token and a new save replaces it', () => {
    writeFileSync(file, '{not json', 'utf8')
    const store = new UpdateTokenStore({ file, safe: fakeSafe() })
    expect(store.get()).toBeNull()
    store.set('ghp_fixed')
    expect(store.get()).toBe('ghp_fixed')
  })

  it('clear deletes the file; saving again works', () => {
    const store = new UpdateTokenStore({ file, safe: fakeSafe() })
    store.set('ghp_abc')
    expect(existsSync(file)).toBe(true)
    store.clear()
    expect(existsSync(file)).toBe(false)
    expect(store.has()).toBe(false)
    store.set('ghp_abc')
    expect(store.get()).toBe('ghp_abc')
  })
})
