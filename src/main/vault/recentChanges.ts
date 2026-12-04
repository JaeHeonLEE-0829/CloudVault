// What the app itself changed in the vault, laid over the listings for two minutes (spec 4).
//
// Drive's files.list can answer a few seconds behind an item that was just made, so a listing read right after the
// app's own change may lack it (or still hold a deleted one). Each change is kept as facts about one folder: "this
// name is there" / "this name is not there". A listing that already agrees makes the fact unnecessary.
import type { DirEntry } from '../../shared/types'

export const RECENT_MS = 120_000

/** How many entries `seen` remembers for the data a move or rename carries. */
const SEEN_MAX = 5_000

export type VaultChange =
  | { kind: 'add'; entry: DirEntry } // new folder, uploaded top item, file X: uploaded, restored item
  | { kind: 'remove'; path: string; isDir: boolean } // a delete that was sent
  | { kind: 'move'; from: string; to: string; isDir: boolean } // rename or move

type Fact = {
  dir: string
  name: string
  isDir: boolean
  at: number
  /** Present facts only: the entry to show. */
  entry?: DirEntry
  /** Present fact of a move whose data is still a stub: the old folder's listing may fill it in. */
  stubFrom?: string
}

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

const byFolderThenName = (a: DirEntry, b: DirEntry): number =>
  a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, 'ko')

export class RecentChanges {
  private readonly seenByPath = new Map<string, DirEntry>()
  /** Keyed by folder and name; a newer fact about the same name replaces the older one. */
  private readonly facts = new Map<string, Fact>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Remembers the newest 5,000 entries by path. */
  seen(entries: readonly DirEntry[]): void {
    for (const e of entries) {
      // Re-inserted so that the oldest key is always the first one.
      this.seenByPath.delete(e.path)
      this.seenByPath.set(e.path, e)
    }
    while (this.seenByPath.size > SEEN_MAX) {
      const oldest = this.seenByPath.keys().next()
      if (oldest.done) break
      this.seenByPath.delete(oldest.value)
    }
  }

  record(c: VaultChange): void {
    const at = this.now()
    if (c.kind === 'add') {
      this.put({ dir: parentOf(c.entry.path), name: c.entry.name, isDir: c.entry.isDir, at, entry: c.entry })
    } else if (c.kind === 'remove') {
      this.put({ dir: parentOf(c.path), name: lastPiece(c.path), isDir: c.isDir, at })
    } else {
      this.put({ dir: parentOf(c.from), name: lastPiece(c.from), isDir: c.isDir, at })
      const known = this.seenByPath.get(c.from)
      const name = lastPiece(c.to)
      this.put({
        dir: parentOf(c.to),
        name,
        isDir: c.isDir,
        at,
        entry: {
          name,
          path: c.to,
          isDir: c.isDir,
          size: known?.size ?? 0,
          modTime: known?.modTime ?? ''
        },
        stubFrom: known ? undefined : c.from
      })
    }
  }

  apply(dir: string, listing: readonly DirEntry[], dirsOnly = false): DirEntry[] {
    const now = this.now()
    for (const [key, f] of this.facts) {
      if (now - f.at >= RECENT_MS) this.facts.delete(key)
    }
    // Nothing live concerns this folder (and no move waits for its data here): the listing goes back as it came.
    let concerned = false
    for (const f of this.facts.values()) {
      if (f.dir === dir && !(dirsOnly && !f.isDir)) concerned = true
      else if (f.stubFrom !== undefined && f.entry !== undefined && parentOf(f.stubFrom) === dir) concerned = true
      if (concerned) break
    }
    if (!concerned) return listing as DirEntry[]
    const byName = new Map<string, DirEntry>()
    for (const e of listing) byName.set(e.name, e)
    const out = new Map(byName)
    for (const [key, f] of [...this.facts]) {
      // A file is not part of a folders-only listing: that listing says nothing about it.
      if (dirsOnly && !f.isDir) continue
      if (f.entry) {
        if (f.dir === dir) {
          if (byName.has(f.name)) this.facts.delete(key)
          else out.set(f.name, f.entry)
        }
        continue
      }
      if (f.dir !== dir) continue
      if (byName.has(f.name)) out.delete(f.name)
      else this.facts.delete(key)
    }
    // The old folder's own listing still holds what a move carries when nothing was seen of it before.
    for (const f of this.facts.values()) {
      if (!f.stubFrom || f.entry === undefined) continue
      if (parentOf(f.stubFrom) !== dir) continue
      const old = byName.get(lastPiece(f.stubFrom))
      if (old) {
        f.entry = { ...f.entry, size: old.size, modTime: old.modTime }
        f.stubFrom = undefined
      }
    }
    return [...out.values()].sort(byFolderThenName)
  }

  /** The vault was reset: nothing of what was recorded or seen holds any more. */
  clear(): void {
    this.facts.clear()
    this.seenByPath.clear()
  }

  private put(f: Fact): void {
    this.facts.set(`${f.dir}\u0000${f.name}`, f)
  }
}
