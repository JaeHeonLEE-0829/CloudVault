// The name index (spec 7): every name of the vault in memory, grouped by folder.
//
// File names are encrypted on Drive, so Drive cannot search them; this index is kept on this PC instead.
// Layout: Map<folder path, Map<name, node>>. A folder entry sits in its parent's Map; what is inside it sits in the Map
// of its own path. '' is the top of the vault.
import { matchRank, matchesWords, nameKey, queryWords } from '../../shared/searchText'
import { showsOnX, thumbKind } from '../../shared/vaultNames'
import { fileKind } from '../../shared/fileKinds'
import type { DirEntry, PropertiesTotals, SearchHit, ThumbItem } from '../../shared/types'
import type { VaultChange } from '../vault/recentChanges'

export const SEARCH_MAX = 500

export type IndexEntry = { name: string; isDir: boolean; size: number; modTime: string }

type Node = {
  e: IndexEntry
  /** Only when nameKey(name) differs from the name. */
  key?: string
  /** When it was put (ms). */
  at: number
}

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}
/** True when `to` is `from` itself or lies under it. */
const isInside = (from: string, to: string): boolean => to === from || to.startsWith(from + '/')
const join = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

const collator = new Intl.Collator('ko', { numeric: true })
/** How many levels of subfolders a folder with no media of its own looks into for its tile (v13.1 A4). */
const PREVIEW_DEPTH = 2

type Cand = { dir: string; name: string; e: IndexEntry }
const compare = (a: Cand, b: Cand): number => {
  if (a.e.isDir !== b.e.isDir) return a.e.isDir ? -1 : 1
  return collator.compare(a.name, b.name) || collator.compare(a.dir, b.dir)
}

/** Keeps the best SEARCH_MAX candidates of a stream without sorting all of them. */
class Best {
  private buf: Cand[] = []
  private worst: Cand | null = null
  total = 0

  add(c: Cand): void {
    this.total++
    if (this.worst && compare(c, this.worst) >= 0) return
    this.buf.push(c)
    if (this.buf.length >= SEARCH_MAX * 3) this.cut()
  }

  result(): Cand[] {
    this.cut()
    return this.buf
  }

  private cut(): void {
    this.buf.sort(compare)
    if (this.buf.length > SEARCH_MAX) this.buf.length = SEARCH_MAX
    if (this.buf.length === SEARCH_MAX) this.worst = this.buf[SEARCH_MAX - 1]
  }
}

/** One folder path as compared for a search scope: NFC, case ignored (the vault takes such names as the same one). */
const scopeKey = (p: string): string => p.normalize('NFC').toLowerCase()

/**
 * Whether a folder of the index (a `dirs` key: the folder that holds some names) lies in the scope `under`: the folder
 * itself (its names are inside it) or any folder below it. '' takes every folder.
 */
export function scopeTest(under: string): (dir: string) => boolean {
  if (under === '') return () => true
  const key = scopeKey(under)
  const prefix = key + '/'
  return (dir) => {
    if (dir === under || dir.startsWith(under + '/')) return true
    const d = scopeKey(dir)
    return d === key || d.startsWith(prefix)
  }
}

export class NameIndex {
  private readonly dirs = new Map<string, Map<string, Node>>()
  private count = 0

  get size(): number {
    return this.count
  }

  put(path: string, e: IndexEntry, now: number): void {
    const dir = parentOf(path)
    const name = lastPiece(path)
    let m = this.dirs.get(dir)
    if (!m) {
      m = new Map()
      this.dirs.set(dir, m)
    }
    const old = m.get(name)
    if (!old) this.count++
    const k = nameKey(name)
    m.set(name, { e, key: k !== name ? k : undefined, at: now })
    // A folder that became a file: what the index held inside it is no longer there.
    if (old?.e.isDir && !e.isDir) this.dropTree(path)
  }

  /** Removes the item; a folder takes everything under it. */
  remove(path: string): void {
    const dir = parentOf(path)
    const name = lastPiece(path)
    const m = this.dirs.get(dir)
    const node = m?.get(name)
    if (node) {
      m!.delete(name)
      this.count--
      // A folder left without a name keeps no empty Map (and so no empty line in the file).
      if (m!.size === 0) this.dirs.delete(dir)
    }
    // Scanning every folder is only worth it for a folder.
    if (node === undefined || node.e.isDir) this.dropTree(path)
  }

  /**
   * Moves the item; a folder takes everything under it, even when its own entry is missing (the folder then gets an
   * entry at `to`, so that it is found by its name there). Returns false (and does nothing) when the index knows
   * nothing at `from`, or when `to` is `from` or inside it.
   */
  move(from: string, to: string, now: number): boolean {
    if (isInside(from, to)) return false
    const fromDir = parentOf(from)
    const fromMap = this.dirs.get(fromDir)
    const node = fromMap?.get(lastPiece(from))
    // Collect what lies under a folder before anything changes (`to` may sit inside `from`'s parent chain).
    const moved: [string, Map<string, Node>][] = []
    const prefix = from + '/'
    if (node === undefined || node.e.isDir) {
      for (const [dir, m] of this.dirs) {
        if (dir === from || dir.startsWith(prefix)) moved.push([dir, m])
      }
    }
    if (node === undefined && moved.length === 0) return false
    for (const [dir] of moved) this.dirs.delete(dir)
    for (const [, m] of moved) this.count -= m.size
    if (node) {
      fromMap!.delete(lastPiece(from))
      this.count--
      if (fromMap!.size === 0) this.dirs.delete(fromDir)
    }
    // Whatever was at the target is replaced. A folder entry already there (a listing put it) stands in for the entry
    // the moved folder never had.
    const there = this.get(to)
    this.remove(to)
    if (node) this.put(to, { ...node.e, name: lastPiece(to) }, now)
    else this.put(to, there?.e.isDir ? there.e : { name: lastPiece(to), isDir: true, size: 0, modTime: '' }, now)
    for (const [dir, m] of moved) {
      this.dirs.set(to + dir.slice(from.length), m)
      this.count += m.size
    }
    return true
  }

  apply(c: VaultChange, now: number): void {
    if (c.kind === 'add') {
      const { name, isDir, size, modTime } = c.entry
      this.put(c.entry.path, { name, isDir, size, modTime }, now)
    } else if (c.kind === 'remove') {
      this.remove(c.path)
    } else if (!isInside(c.from, c.to) && !this.move(c.from, c.to, now)) {
      // The index knew nothing at `from`: show the destination anyway, with what the change tells. An entry of that
      // kind already at `to` (a listing read after the move put it, with its size and date) is the better one: it stays.
      if (this.get(c.to)?.e.isDir === c.isDir) return
      this.put(c.to, { name: lastPiece(c.to), isDir: c.isDir, size: 0, modTime: '' }, now)
    }
  }

  /** What the index holds of one item, or undefined. */
  entry(path: string): IndexEntry | undefined {
    return this.get(path)?.e
  }

  /** Whether anything is known to be directly in a folder. */
  hasFolder(path: string): boolean {
    return this.dirs.has(path)
  }

  /**
   * The first `max` pictures and videos directly in a folder, by name: what its tile shows (v13 A5). Only files a
   * thumbnail can be made of (thumbKind, and a name the drive shows).
   */
  previewOf(dir: string, max: number): ThumbItem[] {
    const m = this.dirs.get(dir)
    if (!m || max <= 0) return []
    const names: string[] = []
    for (const [name, node] of m) {
      if (!node.e.isDir && thumbKind(name) !== null && showsOnX(name)) names.push(name)
    }
    names.sort(collator.compare)
    return names.slice(0, max).map((name) => {
      const e = m.get(name)!.e
      return { path: join(dir, name), size: e.size, modTime: e.modTime }
    })
  }

  /**
   * What a folder's tile shows (v13.1 A4): its own first pictures and videos (previewOf); a folder with none of its own
   * takes them from its subfolders, nearest first (the subfolders, then theirs; each level in name order), up to `max`.
   * Deeper is not looked at: a "double folder" (a folder holding only a folder of the same name) shows what is in the inner one.
   */
  previewDeep(dir: string, max: number): ThumbItem[] {
    const own = this.previewOf(dir, max)
    if (own.length > 0 || max <= 0) return own
    const out: ThumbItem[] = []
    let level = this.subfolders(dir)
    for (let depth = 1; depth <= PREVIEW_DEPTH && out.length < max; depth++) {
      const next: string[] = []
      for (const d of level) {
        if (out.length < max) out.push(...this.previewOf(d, max - out.length))
        if (depth < PREVIEW_DEPTH) next.push(...this.subfolders(d))
      }
      level = next
    }
    return out
  }

  /**
   * v13.5 P2: one combined count of picked paths ('' = the top: everything). A pick is a folder when the index has it
   * as one or knows something inside it. Duplicates, and picks inside a picked folder, are counted once (with that
   * folder). Picked files are counted from their own entries; everything under the picked folders in ONE pass over the
   * index (each folder's place under a pick is looked up once).
   */
  totals(paths: readonly string[]): PropertiesTotals {
    const out: PropertiesTotals = { picked: { files: 0, folders: 0 }, files: 0, folders: 0, bytes: 0, kinds: {}, unknown: 0 }
    const picks: { path: string; isDir: boolean; e?: IndexEntry }[] = []
    for (const p of new Set(paths)) {
      if (p === '') {
        picks.push({ path: '', isDir: true })
        continue
      }
      const e = this.entry(p)
      if (e) picks.push({ path: p, isDir: e.isDir, e })
      else if (this.dirs.has(p)) picks.push({ path: p, isDir: true })
      else out.unknown++
    }
    const roots = new Set(picks.filter((k) => k.isDir).map((k) => k.path))
    // Whether a folder lies under (or is) a picked folder; each folder's answer is kept.
    const memo = new Map<string, boolean>()
    const under = (dir: string): boolean => {
      if (roots.has('')) return true
      const hit = memo.get(dir)
      if (hit !== undefined) return hit
      const yes = roots.has(dir) || (dir !== '' && under(parentOf(dir)))
      memo.set(dir, yes)
      return yes
    }
    const kind = (name: string): void => {
      const k = fileKind(name)
      out.kinds[k] = (out.kinds[k] ?? 0) + 1
    }
    for (const k of picks) {
      // Inside another picked folder: counted with it.
      if (k.path !== '' && under(parentOf(k.path))) continue
      if (k.isDir) {
        out.picked.folders++
        continue
      }
      out.picked.files++
      out.files++
      out.bytes += k.e?.size ?? 0
      kind(lastPiece(k.path))
    }
    if (roots.size === 0) return out
    for (const [dir, m] of this.dirs) {
      if (!under(dir)) continue
      for (const [name, node] of m) {
        if (node.e.isDir) out.folders++
        else {
          out.files++
          out.bytes += node.e.size
          kind(name)
        }
      }
    }
    return out
  }

  /** The folders directly in `dir`, by name. */
  private subfolders(dir: string): string[] {
    const m = this.dirs.get(dir)
    if (!m) return []
    const names: string[] = []
    for (const [name, node] of m) if (node.e.isDir) names.push(name)
    names.sort(collator.compare)
    return names.map((n) => join(dir, n))
  }

  private get(path: string): Node | undefined {
    return this.dirs.get(parentOf(path))?.get(lastPiece(path))
  }

  /**
   * Makes one folder agree with a listing read for it. Everything listed is put. A name the listing lacks goes only if
   * it was already there when the listing started and the app did not just make it (`protect`).
   */
  fitFolder(
    dir: string,
    listing: readonly DirEntry[],
    startedAt: number,
    now: number,
    protect: (path: string) => boolean
  ): void {
    const listed = new Set<string>()
    for (const e of listing) {
      listed.add(e.name)
      this.put(join(dir, e.name), { name: e.name, isDir: e.isDir, size: e.size, modTime: e.modTime }, now)
    }
    const m = this.dirs.get(dir)
    if (!m) return
    const gone: string[] = []
    for (const [name, node] of m) {
      if (listed.has(name)) continue
      if (node.at < startedAt && !protect(join(dir, name))) gone.push(name)
    }
    for (const name of gone) this.remove(join(dir, name))
  }

  /**
   * The names holding every word of `query`, best first (at most SEARCH_MAX; `total` counts all). v13.10 A: `under` keeps
   * the search to what lies inside that folder at any depth (the folder itself is not found); '' is the whole vault.
   */
  search(query: string, hidden: (path: string) => boolean, under = ''): { total: number; hits: SearchHit[] } {
    const words = queryWords(query)
    if (words.length === 0) return { total: 0, hits: [] }
    const ranks = [new Best(), new Best(), new Best()]
    const inScope = scopeTest(under)
    for (const [dir, m] of this.dirs) {
      if (!inScope(dir)) continue
      for (const [name, node] of m) {
        const key = node.key ?? name
        if (!matchesWords(key, words)) continue
        if (hidden(join(dir, name))) continue
        ranks[matchRank(key, words)].add({ dir, name, e: node.e })
      }
    }
    const hits: SearchHit[] = []
    let total = 0
    for (const r of ranks) {
      total += r.total
      for (const c of r.result()) {
        if (hits.length >= SEARCH_MAX) break
        hits.push({
          name: c.name,
          path: join(c.dir, c.name),
          isDir: c.e.isDir,
          size: c.e.size,
          modTime: c.e.modTime,
          folder: c.dir
        })
      }
    }
    return { total, hits }
  }

  /**
   * v13.10 A: whether the index knows a folder at `path` (by its own entry, or by names inside it); case and NFC ignored
   * as for a search scope. The top ('') always.
   */
  knowsFolder(path: string): boolean {
    if (path === '') return true
    if (this.dirs.has(path) || this.dirs.get(parentOf(path))?.get(lastPiece(path))?.e.isDir === true) return true
    const key = scopeKey(path)
    for (const dir of this.dirs.keys()) {
      const d = scopeKey(dir)
      if (d === key || d.startsWith(key + '/')) return true
    }
    for (const [dir, m] of this.dirs) {
      if (scopeKey(dir) !== scopeKey(parentOf(path))) continue
      for (const [name, node] of m) if (node.e.isDir && scopeKey(name) === scopeKey(lastPiece(path))) return true
    }
    return false
  }

  /** Every folder with what it holds, for the file. */
  folders(): Iterable<[string, Iterable<[string, IndexEntry]>]> {
    const dirs = this.dirs
    return (function* () {
      for (const [dir, m] of dirs) {
        yield [
          dir,
          (function* (): Generator<[string, IndexEntry]> {
            for (const [name, node] of m) yield [name, node.e]
          })()
        ] as [string, Iterable<[string, IndexEntry]>]
      }
    })()
  }

  /** Drops the Maps of a folder and of every folder below it. */
  private dropTree(path: string): void {
    const prefix = path + '/'
    for (const [dir, m] of [...this.dirs]) {
      if (dir === path || dir.startsWith(prefix)) {
        this.count -= m.size
        this.dirs.delete(dir)
      }
    }
  }
}
