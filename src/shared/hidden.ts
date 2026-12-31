// Hidden items: vault files and folders the user does not want on the app's screens. Kept in hidden.json of each PC, which
// the PCs of a vault keep the same (hiddenSync.ts); nothing here changes the vault (the drive letter and Explorer still show them). Everything inside a hidden folder is
// hidden with it.
//
// Pure rules: every change takes the state and gives a new one (the same object when nothing changed). No text holds a
// name or a path: these errors reach app.log.
import type { HiddenItem, VaultItem } from './types'

/** The content of hidden.json. */
export type Hidden = { version: 1; items: HiddenItem[] }

export const EMPTY_HIDDEN: Hidden = { version: 1, items: [] }

/** Each state's paths, made at its first look-up: a listing asks thousands of times. */
const pathSets = new WeakMap<Hidden, Set<string>>()
function pathsOf(h: Hidden): Set<string> {
  let set = pathSets.get(h)
  if (set === undefined) {
    set = new Set(h.items.map((i) => i.path))
    pathSets.set(h, set)
  }
  return set
}

/** Whether an item is hidden: itself, or a folder above it. The top of the vault ('') never is. */
export function isHidden(h: Hidden, path: string): boolean {
  if (h.items.length === 0) return false
  const paths = pathsOf(h)
  for (let p = path; p !== ''; p = p.slice(0, Math.max(0, p.lastIndexOf('/')))) if (paths.has(p)) return true
  return false
}

/**
 * What a view of folder `dir` shows: inside a hidden folder everything while unlocked and nothing while locked; anywhere
 * else what is not hidden, locked or not.
 */
export function shownIn(h: Hidden, unlocked: boolean, dir: string): (path: string) => boolean {
  if (isHidden(h, dir)) return () => unlocked
  return (path) => !isHidden(h, path)
}

/**
 * Deletes (pending ones, or how they ended) as a window gets them: one `lockedAway` keeps its id, so it can still be taken
 * back, but not its name, its path or a reason that may hold them. The path stands for no item: never '' (the window
 * takes that for the whole vault) and never one a listing can hold.
 */
export function maskDeletes<T extends { path: string; name: string; id?: string; error?: string }>(list: readonly T[], lockedAway: (path: string) => boolean): T[] {
  return list.map((d) => (lockedAway(d.path) ? { ...d, path: `//${d.id ?? 'hidden'}`, name: '숨긴 항목', error: undefined } : d))
}

/** Hides items; one that is hidden already keeps its time. One inside a hidden folder is kept as its own entry. */
export function hideItems(h: Hidden, items: readonly VaultItem[], now: number): Hidden {
  const known = new Set(pathsOf(h))
  const fresh: HiddenItem[] = []
  for (const i of items) {
    if (i.path === '' || known.has(i.path)) continue
    known.add(i.path)
    fresh.push({ path: i.path, isDir: i.isDir, at: now })
  }
  return fresh.length === 0 ? h : { ...h, items: [...h.items, ...fresh] }
}

export function unhideItems(h: Hidden, paths: readonly string[]): Hidden {
  const gone = new Set(paths)
  const items = h.items.filter((i) => !gone.has(i.path))
  return items.length === h.items.length ? h : { ...h, items }
}

/** How many items hidden by themselves lie below these folders (each once; the folders themselves are not counted). */
export function insideCount(h: Hidden, folders: readonly string[]): number {
  const roots = new Set(folders)
  return h.items.filter((i) => {
    for (let at = i.path.lastIndexOf('/'); at > 0; at = i.path.lastIndexOf('/', at - 1)) if (roots.has(i.path.slice(0, at))) return true
    return false
  }).length
}

/** The app moved or renamed a vault item: its entry, and every entry under a moved folder, follows (as favourites do). */
export function applyHiddenMove(h: Hidden, from: string, to: string): Hidden {
  if (from === to || from === '') return h
  const prefix = `${from}/`
  const moved = new Map<string, string>()
  for (const i of h.items) {
    if (i.path === from) moved.set(i.path, to)
    else if (i.path.startsWith(prefix)) moved.set(i.path, `${to}/${i.path.slice(prefix.length)}`)
  }
  if (moved.size === 0) return h
  const landed = new Set(moved.values())
  const items: HiddenItem[] = []
  for (const i of h.items) {
    const next = moved.get(i.path)
    if (next !== undefined) items.push({ ...i, path: next })
    else if (!landed.has(i.path)) items.push(i)
  }
  return { ...h, items }
}

/** Reads the content of hidden.json: a broken entry is dropped, a second one of a path too. */
export function parseHidden(raw: unknown): Hidden {
  const r = raw as { version?: unknown; items?: unknown } | null | undefined
  if (!r || typeof r !== 'object' || r.version !== 1 || !Array.isArray(r.items)) return EMPTY_HIDDEN
  const items: HiddenItem[] = []
  const paths = new Set<string>()
  for (const x of r.items as unknown[]) {
    const v = x as Partial<HiddenItem> | null
    if (!v || typeof v !== 'object' || typeof v.path !== 'string' || v.path === '' || paths.has(v.path)) continue
    if (typeof v.isDir !== 'boolean') continue
    paths.add(v.path)
    items.push({ path: v.path, isDir: v.isDir, at: typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0 })
  }
  return { version: 1, items }
}

/** A restored copy with what is hidden now added: going back to an older list shows nothing that is hidden now. */
export function mergeHidden(restored: Hidden, now: Hidden): Hidden {
  return parseHidden({ version: 1, items: [...restored.items, ...now.items] })
}
