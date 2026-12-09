// compared.bin (v13 B3): the verdicts of content comparisons, kept across batches and restarts, so that a pair that was
// compared once is not compared again while both files are still what they were.
//
// A verdict is kept under a hash of the PC path, the vault path, both sizes and both times (as rclone gave them): if
// any of the six changes, the key is another one and the pair is compared again. The file holds no name and no path,
// only these hashes (salted with random bytes of this file's own, so the same pair gives another hash on another PC)
// and one bit each: same or different. At most MAX_VERDICTS; the oldest go first.
//
// File: 'CVC1', 16 bytes of salt, then records of 17 bytes (16 of hash, 1 of verdict), oldest first. New verdicts are
// appended; the file is written anew when it has grown past the limit. A new file: v12.4 does not read it. One that is
// missing or does not read is an empty memory (every pair is compared, as before v13).
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const MAX_VERDICTS = 300_000
const MAGIC = Buffer.from('CVC1', 'latin1')
const SALT_BYTES = 16
const HASH_BYTES = 16
const RECORD = HASH_BYTES + 1
const HEADER = MAGIC.length + SALT_BYTES
/** The file is written anew once it holds this many records more than are kept (a later verdict of a pair is a second record). */
const REWRITE_SLACK = 20_000

/** The two files of a pair as a comparison saw them. The times are rclone's own text, compared letter for letter. */
export type PairValues = {
  localPath: string
  vaultPath: string
  localSize: number
  vaultSize: number
  localModTime: string
  vaultModTime: string
}

export type VerdictStore = {
  get(v: PairValues): boolean | undefined
  set(v: PairValues, same: boolean): void
  /** Many at once (the pairs of one comparison): one write to the file instead of one each. */
  setAll?(items: readonly { values: PairValues; same: boolean }[]): void
}

export class ComparedStore implements VerdictStore {
  /** Hash (as a latin1 string) -> same. Map order is the age: the oldest first. */
  private verdicts = new Map<string, boolean>()
  private salt: Buffer = randomBytes(SALT_BYTES)
  private loaded = false
  /** Records in the file now (more than `verdicts` when a pair was judged twice). */
  private records = 0
  /** The file could not be written: the memory goes on in this run only. */
  private broken = false

  constructor(
    private file: string,
    private max: number = MAX_VERDICTS
  ) {}

  get size(): number {
    this.load()
    return this.verdicts.size
  }

  get(v: PairValues): boolean | undefined {
    this.load()
    return this.verdicts.get(this.key(v))
  }

  set(v: PairValues, same: boolean): void {
    this.setAll([{ values: v, same }])
  }

  setAll(items: readonly { values: PairValues; same: boolean }[]): void {
    if (!items.length) return
    this.load()
    const added: [string, boolean][] = []
    for (const item of items) {
      const key = this.key(item.values)
      // Judged again: it is the newest now.
      this.verdicts.delete(key)
      this.verdicts.set(key, item.same)
      added.push([key, item.same])
    }
    while (this.verdicts.size > this.max) this.verdicts.delete(this.verdicts.keys().next().value as string)
    this.write(added)
  }

  /** Forgets everything (the vault was reset). */
  clear(): void {
    this.load()
    this.verdicts.clear()
    this.rewrite()
  }

  private key(v: PairValues): string {
    const h = createHash('sha256')
    h.update(this.salt)
    // JSON keeps the six apart whatever characters a path holds.
    h.update(JSON.stringify([v.localPath, v.vaultPath, v.localSize, v.vaultSize, v.localModTime, v.vaultModTime]), 'utf8')
    return h.digest().subarray(0, HASH_BYTES).toString('latin1')
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    let data: Buffer
    try {
      data = readFileSync(this.file)
    } catch {
      return
    }
    // Anything that is not this format is not read (and is replaced by the first verdict that is kept).
    if (data.length < HEADER || !data.subarray(0, MAGIC.length).equals(MAGIC)) return
    this.salt = Buffer.from(data.subarray(MAGIC.length, HEADER))
    const count = Math.floor((data.length - HEADER) / RECORD)
    for (let i = 0; i < count; i++) {
      const at = HEADER + i * RECORD
      const key = data.toString('latin1', at, at + HASH_BYTES)
      this.verdicts.delete(key)
      this.verdicts.set(key, data[at + HASH_BYTES] === 1)
    }
    this.records = count
    while (this.verdicts.size > this.max) this.verdicts.delete(this.verdicts.keys().next().value as string)
    // A cut-off last record (a power cut) or too many records: written anew.
    if ((data.length - HEADER) % RECORD !== 0 || this.records > this.max + REWRITE_SLACK) this.rewrite()
  }

  private write(added: readonly [string, boolean][]): void {
    if (this.broken) return
    if (this.records === 0 || this.records + added.length > this.max + REWRITE_SLACK) return this.rewrite()
    try {
      const out = Buffer.alloc(RECORD * added.length)
      added.forEach(([key, same], i) => {
        out.write(key, i * RECORD, HASH_BYTES, 'latin1')
        out[i * RECORD + HASH_BYTES] = same ? 1 : 0
      })
      appendFileSync(this.file, out)
      this.records += added.length
    } catch {
      this.broken = true
    }
  }

  private rewrite(): void {
    if (this.broken) return
    try {
      const out = Buffer.alloc(HEADER + this.verdicts.size * RECORD)
      MAGIC.copy(out, 0)
      this.salt.copy(out, MAGIC.length)
      let at = HEADER
      for (const [key, same] of this.verdicts) {
        out.write(key, at, HASH_BYTES, 'latin1')
        out[at + HASH_BYTES] = same ? 1 : 0
        at += RECORD
      }
      mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, out)
      renameSync(tmp, this.file)
      this.records = this.verdicts.size
    } catch {
      this.broken = true
    }
  }
}
