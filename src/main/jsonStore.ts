// A small JSON file of the app's data folder that holds the user's own arrangement (favorites.json, downloads.json).
// The rule (v13 review S1): only a file that is NOT THERE is an empty one. A file that is there but does not open, does
// not parse, or is not a version this build knows is never read as empty and never saved over: changes are refused
// while it is so, the file stays where it is, and what could be read of it is also kept beside it as `<file>.bad`
// (`.bad2`, … when an older copy holds something else — no copy is ever replaced). Nothing of the content is logged.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { saveJsonFile } from './downloads'

/** Thrown by `save` while the file on the disk is not understood. Its message is the store's fixed sentence. */
export class StoreBlocked extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StoreBlocked'
  }
}

/** `raw` is an object with `version: 1` whose `keys` are all arrays: the shape of both files. */
export function versionOne(raw: unknown, keys: readonly string[]): boolean {
  const r = raw as Record<string, unknown> | null
  return !!r && typeof r === 'object' && !Array.isArray(r) && r.version === 1 && keys.every((k) => Array.isArray(r[k]))
}

const BAD_COPIES = 20

/** Keeps `bytes` beside `file` under the first free `.bad` name; true when a copy with exactly these bytes is there. */
export function keepBadCopy(file: string, bytes: Buffer): boolean {
  for (let n = 1; n <= BAD_COPIES; n++) {
    const copy = `${file}.bad${n === 1 ? '' : n}`
    try {
      if (existsSync(copy)) {
        if (readFileSync(copy).equals(bytes)) return true
        continue
      }
      writeFileSync(copy, bytes, { flag: 'wx' })
      return readFileSync(copy).equals(bytes)
    } catch {
      // This name can not be used: the next one.
    }
  }
  return false
}

export type StoreTrouble = 'unreadable' | 'bad'

export class JsonStore<T> {
  private value: T | undefined
  private trouble: { why: StoreTrouble; kept: boolean } | null = null

  /**
   * `read`: the content of a parsed file, or null when it is not a file this build knows (another `version` too).
   * `empty`: what a missing file is — and what is shown, unchanged, while the file is not understood.
   * `blocked`: the fixed sentence of a refused change.
   */
  constructor(private o: { file: string; read: (raw: unknown) => T | null; write: (value: T) => unknown; empty: T; blocked: string }) {}

  /** The content. While the file is not understood: `empty`, and the file is looked at again at the next call. */
  get(): T {
    if (this.value !== undefined) return this.value
    let bytes: Buffer
    try {
      bytes = readFileSync(this.o.file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        this.trouble = null
        return (this.value = this.o.empty)
      }
      this.trouble = { why: 'unreadable', kept: false }
      return this.o.empty
    }
    let read: T | null = null
    try {
      read = this.o.read(JSON.parse(bytes.toString('utf8')))
    } catch {
      read = null
    }
    if (read === null) {
      this.trouble = { why: 'bad', kept: keepBadCopy(this.o.file, bytes) }
      return this.o.empty
    }
    this.trouble = null
    return (this.value = read)
  }

  /** Why changes are refused now, or null. */
  blockedBy(): StoreTrouble | null {
    this.get()
    return this.trouble?.why ?? null
  }

  /**
   * Saves; the content in memory changes only when the file was written. Refused (StoreBlocked) while the file is not
   * understood — but for `startAnew` (the user resets the vault), and then only when the `.bad` copy is there.
   */
  save(next: T, o: { startAnew?: boolean } = {}): void {
    this.get()
    const t = this.trouble
    if (t !== null && !(o.startAnew === true && t.why === 'bad' && t.kept)) throw new StoreBlocked(this.o.blocked)
    saveJsonFile(this.o.file, this.o.write(next))
    this.trouble = null
    this.value = next
  }
}
