// v13.20: 업데이트 확인에 쓰는 GitHub 토큰. `<profile>\update-token.json` = `{ version: 1, secret }`, secret 은
// Electron safeStorage.encryptString 의 base64 (DPAPI: 이 Windows 계정으로만 풀린다). 평문은 디스크에도 로그에도
// 남지 않고, 화면에는 있다/없다만 간다. 저장할 수 없는 PC(암호화 불가)에서는 저장하지 않는다.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { checkUpdateToken, TOKEN_TEXT } from '../../shared/update'

/** What the store needs of Electron's safeStorage (tests give a fake). */
export type SafeStorageLike = {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export const UPDATE_TOKEN_FILE = 'update-token.json'

export class UpdateTokenStore {
  constructor(private readonly o: { file: string; safe: SafeStorageLike }) {}

  /** Whether a token can be saved and read on this PC. */
  canSave(): boolean {
    try {
      return this.o.safe.isEncryptionAvailable() === true
    } catch {
      return false
    }
  }

  /** The saved token; null when there is none, the file is damaged, or it is not this account's to decrypt. */
  get(): string | null {
    if (!this.canSave()) return null
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.o.file, 'utf8'))
    } catch {
      return null
    }
    const r = raw as Record<string, unknown> | null | undefined
    if (!r || r.version !== 1 || typeof r.secret !== 'string' || r.secret === '') return null
    try {
      return this.o.safe.decryptString(Buffer.from(r.secret, 'base64'))
    } catch {
      return null
    }
  }

  has(): boolean {
    return this.get() !== null
  }

  /** Encrypts and saves `token`; throws a Korean sentence when it is not a token, cannot be encrypted or cannot be written. */
  set(token: unknown): void {
    const value = checkUpdateToken(token)
    if (!this.canSave()) throw new Error(TOKEN_TEXT.unavailable)
    let secret: string
    try {
      secret = this.o.safe.encryptString(value).toString('base64')
    } catch {
      throw new Error(TOKEN_TEXT.failed)
    }
    try {
      mkdirSync(path.dirname(this.o.file), { recursive: true })
      const tmp = `${this.o.file}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, secret }), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, this.o.file)
    } catch {
      throw new Error(TOKEN_TEXT.failed)
    }
  }

  clear(): void {
    try {
      rmSync(this.o.file, { force: true })
    } catch {
      /* the next get() still tells whether a token is there */
    }
  }
}
