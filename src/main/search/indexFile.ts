// The index file (spec 7): one head line, then one line per folder.
//   {"version":1,"identity":"…","builtAt":123,"count":N}
//   ["folder path",[["name",1|0,size,"modTime"],…]]
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { NameIndex, type IndexEntry } from './nameIndex'

export const INDEX_FILE = 'names.jsonl'
export type IndexHead = { version: 1; identity: string; builtAt: number; count: number }

const write = (out: fs.WriteStream, text: string): Promise<void> =>
  out.write(text) ? Promise.resolve() : new Promise((resolve) => out.once('drain', () => resolve()))

/** Writes `names.jsonl.tmp` and renames it over `names.jsonl`; the directory is created when it is missing. */
export async function saveIndex(dir: string, head: Omit<IndexHead, 'version' | 'count'>, index: NameIndex): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, INDEX_FILE)
  const tmp = file + '.tmp'
  const out = fs.createWriteStream(tmp, { encoding: 'utf8' })
  const failed = new Promise<never>((_, reject) => out.once('error', reject))
  failed.catch(() => undefined)
  try {
    const body = async (): Promise<void> => {
      const full: IndexHead = { version: 1, identity: head.identity, builtAt: head.builtAt, count: index.size }
      await write(out, JSON.stringify(full) + '\n')
      for (const [folder, items] of index.folders()) {
        const rows: [string, number, number, string][] = []
        for (const [name, e] of items) rows.push([name, e.isDir ? 1 : 0, e.size, e.modTime])
        await write(out, JSON.stringify([folder, rows]) + '\n')
      }
      await new Promise<void>((resolve) => out.end(() => resolve()))
    }
    await Promise.race([body(), failed])
    await fs.promises.rename(tmp, file)
  } catch (err) {
    out.destroy()
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

class Broken extends Error {}

/**
 * The saved index when it is there, of this version and for this identity; otherwise null. A file that is cut or does
 * not add up is deleted.
 */
export async function loadIndex(dir: string, identity: string): Promise<{ head: IndexHead; index: NameIndex } | null> {
  const file = path.join(dir, INDEX_FILE)
  if (!fs.existsSync(file)) return null
  const input = fs.createReadStream(file, { encoding: 'utf8' })
  const lines = readline.createInterface({ input, crlfDelay: Infinity })
  try {
    let head: IndexHead | null = null
    const index = new NameIndex()
    for await (const line of lines) {
      if (line === '') continue
      if (head === null) {
        const h = JSON.parse(line) as Partial<IndexHead>
        if (typeof h !== 'object' || h === null) throw new Broken()
        if (h.version !== 1 || h.identity !== identity) return null
        if (typeof h.builtAt !== 'number' || typeof h.count !== 'number') throw new Broken()
        head = { version: 1, identity: h.identity, builtAt: h.builtAt, count: h.count }
        continue
      }
      const row = JSON.parse(line) as unknown
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !Array.isArray(row[1])) throw new Broken()
      const folder: string = row[0]
      for (const it of row[1] as unknown[]) {
        if (!Array.isArray(it) || typeof it[0] !== 'string') throw new Broken()
        const e: IndexEntry = { name: it[0], isDir: it[1] === 1, size: Number(it[2]) || 0, modTime: String(it[3] ?? '') }
        index.put(folder === '' ? e.name : `${folder}/${e.name}`, e, 0)
      }
    }
    if (head === null || index.size !== head.count) throw new Broken()
    return { head, index }
  } catch (err) {
    if (!(err instanceof Broken) && !(err instanceof SyntaxError)) throw err
    lines.close()
    input.destroy()
    await fs.promises.rm(file, { force: true }).catch(() => undefined)
    return null
  } finally {
    lines.close()
    input.destroy()
  }
}
