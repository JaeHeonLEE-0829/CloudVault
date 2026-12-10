// v13.7: saved archive passwords (design "Saved passwords"). `<profile>\archive-passwords.json`:
// `[{ id, label, secret, addedAt, usedAt }]`, `secret` = base64 of Electron's safeStorage.encryptString (DPAPI: only this
// Windows account on this PC can read it). Nothing in plain text on disk; the screens get labels and dates only; nothing
// about a password is logged here. When encryption is not available, saving is off (and the screens say so).
// The file follows the rule of jsonStore.ts: one that is there but does not read is never saved over.
import { randomUUID } from 'node:crypto'
import { JsonStore } from '../jsonStore'
import { BAD_PASSWORD_TEXT } from './sevenZip'
import type { ArchivePassword, ArchivePasswords, ExtractSaveNote } from '../../shared/types'

/** What the store needs of Electron's safeStorage (tests give a fake). */
export type SafeStorageLike = {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type SavedPassword = { id: string; label: string; secret: string; addedAt: number; usedAt?: number }

export const PASSWORDS_FILE = 'archive-passwords.json'
export const PASSWORD_TEXT = {
  off: '이 PC에서는 암호를 안전하게 저장할 수 없어 저장하지 않았습니다.',
  empty: '암호를 입력해 주세요.',
  long: '암호는 500자를 넘을 수 없습니다.',
  labelLong: '이름은 60자를 넘을 수 없습니다.',
  same: '같은 암호가 이미 저장되어 있습니다.',
  full: '암호는 50개까지 저장할 수 있습니다.',
  blocked: '저장된 암호 파일을 읽을 수 없어 바꾸지 않았습니다. 파일은 그대로 두었습니다.',
  failed: '암호를 저장하지 못했습니다.'
} as const

export const PASSWORDS_MAX = 50
const PASSWORD_MAX = 500
const LABEL_MAX = 60

const isSaved = (x: unknown): x is SavedPassword => {
  const r = x as SavedPassword | null
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    typeof r.label === 'string' &&
    typeof r.secret === 'string' &&
    typeof r.addedAt === 'number' &&
    (r.usedAt === undefined || typeof r.usedAt === 'number')
  )
}

/** The file's content as this build reads it (an array of entries), or null. */
export function readPasswords(raw: unknown): SavedPassword[] | null {
  if (!Array.isArray(raw)) return null
  return raw.every(isSaved) ? (raw as SavedPassword[]) : null
}

/** A password as 7-Zip gets it: not empty, no line break (it goes on one line of 7-Zip's input), at most 500 characters. */
export function checkPassword(p: unknown): string {
  if (typeof p !== 'string' || p === '') throw new Error(PASSWORD_TEXT.empty)
  if (/[\r\n]/.test(p)) throw new Error(BAD_PASSWORD_TEXT)
  if ([...p].length > PASSWORD_MAX) throw new Error(PASSWORD_TEXT.long)
  return p
}

export class PasswordStore {
  private readonly store: JsonStore<SavedPassword[]>
  private readonly now: () => number
  private readonly newId: () => string

  constructor(private readonly o: { file: string; safe: SafeStorageLike; now?: () => number; newId?: () => string }) {
    this.now = o.now ?? Date.now
    this.newId = o.newId ?? (() => randomUUID())
    this.store = new JsonStore<SavedPassword[]>({ file: o.file, read: readPasswords, write: (v) => v, empty: [], blocked: PASSWORD_TEXT.blocked })
  }

  /** Whether passwords can be saved on this PC (safeStorage can encrypt). */
  canSave(): boolean {
    try {
      return this.o.safe.isEncryptionAvailable() === true
    } catch {
      return false
    }
  }

  /** Labels and dates, newest first; never a value. */
  view(): ArchivePasswords {
    const items: ArchivePassword[] = [...this.store.get()]
      .sort((a, b) => b.addedAt - a.addedAt)
      .map((p) => ({ id: p.id, label: p.label, addedAt: p.addedAt, ...(p.usedAt !== undefined ? { usedAt: p.usedAt } : {}) }))
    return { canSave: this.canSave(), items }
  }

  count(): number {
    return this.store.get().length
  }

  /**
   * Saves `password` encrypted under `label` (empty: `암호 N`). Refused with a sentence when saving is off, the value is
   * not usable, the same password is saved already, or fifty are.
   */
  add(label: unknown, password: unknown): ArchivePasswords {
    const value = checkPassword(password)
    if (!this.canSave()) throw new Error(PASSWORD_TEXT.off)
    const list = this.store.get()
    if (this.store.blockedBy() !== null) throw new Error(PASSWORD_TEXT.blocked)
    let name = typeof label === 'string' ? label.trim().replace(/[\r\n\t]+/g, ' ') : ''
    if ([...name].length > LABEL_MAX) throw new Error(PASSWORD_TEXT.labelLong)
    if (this.decrypted().some((d) => d.password === value)) throw new Error(PASSWORD_TEXT.same)
    if (list.length >= PASSWORDS_MAX) throw new Error(PASSWORD_TEXT.full)
    if (name === '') name = `암호 ${list.length + 1}`
    let secret: string
    try {
      secret = this.o.safe.encryptString(value).toString('base64')
    } catch {
      throw new Error(PASSWORD_TEXT.failed)
    }
    this.store.save([...list, { id: this.newId(), label: name, secret, addedAt: this.now() }])
    return this.view()
  }

  /**
   * `이 암호 저장` of the password window (review S4): never throws, says what became of it. The label is cut to 60
   * characters rather than refused (an archive's long name is the default label).
   */
  trySave(label: string, password: string): ExtractSaveNote {
    if (!this.canSave() || this.store.blockedBy() !== null) return 'unavailable'
    let value: string
    try {
      value = checkPassword(password)
    } catch {
      return 'unavailable'
    }
    if (this.decrypted().some((d) => d.password === value)) return 'alreadySaved'
    if (this.store.get().length >= PASSWORDS_MAX) return 'full'
    try {
      this.add([...label.trim().replace(/[\r\n\t]+/g, ' ')].slice(0, LABEL_MAX).join(''), value)
      return 'saved'
    } catch (e) {
      const why = (e as Error)?.message
      return why === PASSWORD_TEXT.same ? 'alreadySaved' : why === PASSWORD_TEXT.full ? 'full' : 'unavailable'
    }
  }

  remove(id: unknown): ArchivePasswords {
    const list = this.store.get()
    if (typeof id === 'string' && list.some((p) => p.id === id)) this.store.save(list.filter((p) => p.id !== id))
    return this.view()
  }

  /**
   * The saved passwords to try, most recently used first (never used: by when they were added). Main process only:
   * the values never leave it. One that does not decrypt (another account's, a damaged entry) is left out.
   */
  candidates(): { id: string; password: string }[] {
    return this.decrypted()
      .sort((a, b) => b.at - a.at)
      .map(({ id, password }) => ({ id, password }))
  }

  /** The password `id` fitted an archive now. A failure to write that down changes nothing else. */
  used(id: string): void {
    try {
      const list = this.store.get()
      if (!list.some((p) => p.id === id)) return
      this.store.save(list.map((p) => (p.id === id ? { ...p, usedAt: this.now() } : p)))
    } catch {
      /* only the order of the next tries */
    }
  }

  private decrypted(): { id: string; password: string; at: number }[] {
    if (!this.canSave()) return []
    const out: { id: string; password: string; at: number }[] = []
    for (const p of this.store.get()) {
      try {
        out.push({ id: p.id, password: this.o.safe.decryptString(Buffer.from(p.secret, 'base64')), at: p.usedAt ?? p.addedAt })
      } catch {
        /* not this account's, or damaged: left out */
      }
    }
    return out
  }
}
