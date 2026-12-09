// The pure rules of the bin (v13 bundle C); recycleBin.ts does the calls. Measured on the real Drive (2026-12-08,
// raw/2026-12-08-v13/bundle-C1-report.md):
// - My Drive gives no time for when an item went to the trash;
// - a folder put in the trash is flagged at once, what is in it only seconds later (and the same on the way back);
// - taking an item out of the trash while a folder above it is in the trash makes Drive move it to the top of My Drive,
//   out of the vault. So a restore needs every folder above the item to be live, as Drive says right before the call.
import type { DriveFile } from '../drive/api'

/** rclone crypt: a 32-byte header, then blocks of up to 64 KiB of data, each with a 16-byte tag (transfer/counting.ts). */
const HEADER = 32
const BLOCK = 65536
const TAG = 16

/** The size of a vault file from the size Drive stores (the inverse of encryptedSize); null when no file can have that size. */
export function plainSize(encrypted: number | null | undefined): number | null {
  if (typeof encrypted !== 'number' || !Number.isInteger(encrypted) || encrypted < HEADER) return null
  const body = encrypted - HEADER
  const blocks = Math.floor(body / (BLOCK + TAG))
  const tail = body % (BLOCK + TAG)
  if (tail === 0) return blocks * BLOCK
  // A last block holds at least one byte beside its tag.
  if (tail <= TAG) return null
  return blocks * BLOCK + tail - TAG
}

/** How names are compared: as on a Windows drive (transfer/names.ts pairKey, repeated here). */
export const nameKey = (name: string): string => name.normalize('NFC').toLowerCase()

/** `이름 (복원).확장자`, then `(복원 2)`, `(복원 3)` …: the first that is not in `taken`. The rule of trash.ts restoreName, in the word the bin uses. */
export function restoredName(name: string, taken: Iterable<string>): string {
  const used = new Set<string>()
  for (const t of taken) used.add(nameKey(t))
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 1; ; n++) {
    const candidate = `${stem} (${n === 1 ? '복원' : `복원 ${n}`})${ext}`
    if (!used.has(nameKey(candidate))) return candidate
  }
}

/** A folder restore also brings back what was deleted separately within this long before it (and before each other). */
export const RUN_GAP_MS = 5 * 60 * 1000

/**
 * The separately deleted items under a folder that went in the same run of deletes as the folder: walking back from the
 * folder's time, each one while the gap to the one before is `gapMs` or less. One without a time counts as in the run,
 * as does one marked at or after the folder's time; a folder without a time takes all of them.
 */
export function sameRun<T extends { at: number | null }>(folderAt: number | null, items: readonly T[], gapMs: number): T[] {
  if (folderAt === null) return [...items]
  const run = items.filter((i) => i.at === null || i.at >= folderAt)
  const earlier = items.filter((i): i is T & { at: number } => i.at !== null && i.at < folderAt).sort((a, b) => b.at - a.at)
  let last = folderAt
  for (const i of earlier) {
    if (last - i.at > gapMs) break
    run.push(i)
    last = i.at
  }
  return run
}

/** What is known of a folder: its parent (null: none), its stored name and its flags. */
export type FolderFact = { parent: string | null; name: string; trashed: boolean; explicit: boolean }

/**
 * Where an item stands. `top`: the top-most folder above it that is in the trash (null: all are live). `names`: the
 * stored names of the folders from the vault folder down to the item's parent.
 */
export type Place = { inVault: true; top: string | null; names: string[] } | { inVault: false } | { missing: string }

const DEEPEST = 200

/**
 * Walks up from an item's parent. `known`: what is known of folders (null: there is no such folder to be seen). Answers
 * `missing` with the first folder it would need to know.
 */
export function placeOf(parentId: string | null, vaultId: string, known: ReadonlyMap<string, FolderFact | null>): Place {
  const names: string[] = []
  let top: string | null = null
  let cur = parentId
  for (let depth = 0; depth < DEEPEST; depth++) {
    if (cur === null) return { inVault: false }
    if (cur === vaultId) return { inVault: true, top, names }
    const fact = known.get(cur)
    if (fact === undefined) return { missing: cur }
    if (fact === null) return { inVault: false }
    names.unshift(fact.name)
    if (fact.trashed) top = cur
    cur = fact.parent
  }
  return { inVault: false }
}

/** An item and the folders above it as Drive answered just now: `above[0]` is its parent, the last one the vault folder when `reachedVault`. */
export type Chain = { item: DriveFile | null; above: DriveFile[]; reachedVault: boolean }

export type WriteRefusal = 'protected' | 'gone' | 'outside' | 'notTrashed' | 'parentTrashed' | 'settling'

/**
 * The guard of every write: why `id` may not be restored / deleted for good, from a look made right before, or null.
 * - 'protected': the vault folder itself or a folder above it — whatever the look says;
 * - 'gone': no such item; 'outside': the look does not prove, link by link, that it lies in the (live) vault folder;
 * - 'notTrashed': it is not in the trash;
 * - a restore also needs every folder above to be live: 'parentTrashed' when one was put in the trash itself, 'settling'
 *   when Google is still taking one (or the item) out of the trash after a folder above came back.
 */
export function writeRefusal(what: 'restore' | 'delete', id: string, chain: Chain, vault: { id: string; above: ReadonlySet<string> }): WriteRefusal | null {
  if (id === vault.id || vault.above.has(id)) return 'protected'
  const { item, above } = chain
  if (item === null) return 'gone'
  if (item.id !== id || item.parents.length !== 1 || !chain.reachedVault || above.length === 0) return 'outside'
  let below: DriveFile = item
  for (const folder of above) {
    if (!folder.isFolder || below.parents.length !== 1 || below.parents[0] !== folder.id) return 'outside'
    if (folder.id === id || vault.above.has(folder.id)) return 'outside'
    below = folder
  }
  const top = above[above.length - 1]
  if (top.id !== vault.id || top.trashed) return 'outside'
  if (above.slice(0, -1).some((f) => f.id === vault.id)) return 'outside'
  if (!item.trashed) return 'notTrashed'
  if (what === 'delete') return null
  if (above.some((f) => f.explicitlyTrashed)) return 'parentTrashed'
  if (above.some((f) => f.trashed) || !item.explicitlyTrashed) return 'settling'
  return null
}
