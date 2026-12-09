// The bin (v13 bundle C) as the main process and the window share it: one flat list of what is in the vault's trash on
// Google Drive, and what restoring or deleting lines of it came to. Kept apart from types.ts on purpose.

/**
 * One line of the bin: something put in the trash by itself whose folder is in the vault now.
 * `folder`: the vault path of the folder it was deleted from ('' = the top). `deletedAt`: epoch ms, null when not known
 * (Google gives no time for My Drive; the app knows it for what it deleted itself). `size`: the file's own size in
 * bytes, null for a folder or when it can not be told. `nested`: for a folder, how many things under it were put in the
 * trash separately (they are part of this line, not lines of their own).
 */
export type BinLine = {
  id: string
  name: string
  isDir: boolean
  folder: string
  deletedAt: number | null
  size: number | null
  nested: number
}

/** `scanned`: trash entries read from Google; `pages`: list calls made; `ms`: how long it took. */
export type BinListing = { lines: BinLine[]; scanned: number; pages: number; ms: number }

/** While the bin is read: entries read so far, and how many of them may be lines. */
export type BinProgress = { scanned: number; lines: number }

/** What runs now: `done` of `total` items dealt with (for a folder restore the total grows by what comes back with it). */
export type BinRunning = { kind: 'restore' | 'delete' | 'empty'; done: number; total: number }

/**
 * One restored line. `name` / `path`: as it is in the vault now (`renamed` when its own name was taken). A folder
 * comes back with everything under it, also what was deleted separately (Google Drive does that itself): `came` of
 * those are back, `left` are still in the bin; `renamedUnder` of them got a (복원) name because theirs was taken.
 */
export type BinRestored = { id: string; name: string; path: string; isDir: boolean; renamed: boolean; came: number; left: number; renamedUnder: number }

/** `stopped`: lines not started because a stop was asked. `reason`: why the first line that did not come back did not. */
export type BinRestoreResult = { requested: number; restored: BinRestored[]; failed: number; stopped: number; reason?: string }

/**
 * `doneIds`: gone for good now. `goneIds`: were already gone when looked at. `failed`: neither. `stopped`: lines not
 * started because a stop was asked. `reason`: why the first failed line was not deleted.
 */
export type BinDeleteResult = { requested: number; doneIds: string[]; goneIds: string[]; failed: number; stopped: number; reason?: string }

/** The vault path of a line (`folder` + name). */
export function binPath(line: { folder: string; name: string }): string {
  return line.folder === '' ? line.name : `${line.folder}/${line.name}`
}
