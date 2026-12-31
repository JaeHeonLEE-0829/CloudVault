// The hidden list as every PC of the vault shares it: one encrypted file beside the vault folder on Google Drive
// (src/main/vault/hiddenSync.ts reads and writes it). Pure rules: which of two lists wins, item by item.
//
// Each path has one last word: hidden at a time, or shown again at a time. The newer one wins, and at the same time
// 'hidden' does. A path that only one side knows is taken over, so a list that is missing or older shows nothing that is
// hidden elsewhere: only the user's own '숨김 해제' (or a move) does.
import { parseHidden, type Hidden } from './hidden'
import type { HiddenItem } from './types'

/** A path that was hidden and is not any more, and since when. */
export type ShownMark = { path: string; at: number }

/** hidden-sync.json of the profile: what hidden.json does not say. `synced`: this profile has had the shared list once. */
export type HiddenSyncState = { version: 1; synced: boolean; shown: ShownMark[] }
export const EMPTY_SYNC: HiddenSyncState = { version: 1, synced: false, shown: [] }

/** The shared file. */
export type SharedHidden = { version: 1; items: HiddenItem[]; shown: ShownMark[] }

/** Marks kept; the oldest go first (an item a PC away since then still hides is then hidden again, never the other way). */
export const SHOWN_KEPT = 5000

const newest = (marks: ShownMark[]): ShownMark[] => (marks.length <= SHOWN_KEPT ? marks : [...marks].sort((a, b) => b.at - a.at).slice(0, SHOWN_KEPT))

export function parseMarks(raw: unknown): ShownMark[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, ShownMark>()
  for (const x of raw as unknown[]) {
    const v = x as Partial<ShownMark> | null
    if (!v || typeof v !== 'object' || typeof v.path !== 'string' || v.path === '' || typeof v.at !== 'number' || !Number.isFinite(v.at)) continue
    const had = out.get(v.path)
    if (!had || had.at < v.at) out.set(v.path, { path: v.path, at: v.at })
  }
  return newest([...out.values()])
}

/** The shared file's content, or null when it is not one this build knows (it is then neither used nor written over). */
export function parseShared(raw: unknown): SharedHidden | null {
  const r = raw as { version?: unknown; items?: unknown; shown?: unknown } | null
  if (!r || typeof r !== 'object' || r.version !== 1 || !Array.isArray(r.items) || !Array.isArray(r.shown)) return null
  return { version: 1, items: parseHidden(r).items, shown: parseMarks(r.shown) }
}

/**
 * This PC's list changed from `before` to `after`: what is new in it gets a time later than its mark, and what is gone
 * a mark later than its time, whatever the clocks of the PCs say.
 */
export function noteHiddenChange(before: Hidden, after: Hidden, shown: readonly ShownMark[], now: number): { hidden: Hidden; shown: ShownMark[] } {
  const marks = new Map(shown.map((m) => [m.path, m.at]))
  const was = new Map(before.items.map((i) => [i.path, i.at]))
  const items = after.items.map((i) => {
    const mark = marks.get(i.path)
    if (mark === undefined) return i
    marks.delete(i.path)
    return was.has(i.path) && i.at > mark ? i : { ...i, at: Math.max(i.at, mark + 1) }
  })
  const is = new Set(items.map((i) => i.path))
  for (const [path, at] of was) if (!is.has(path)) marks.set(path, Math.max(now, at + 1))
  return {
    hidden: items.some((i, n) => i !== after.items[n]) ? { ...after, items } : after,
    shown: newest([...marks].map(([path, at]) => ({ path, at })))
  }
}

/** Both lists as one. `hidden` is `local` itself when nothing changes for this PC; `upload`: the shared file lacks something. */
export function mergeShared(local: Hidden, shown: readonly ShownMark[], shared: SharedHidden | null): { hidden: Hidden; shown: ShownMark[]; upload: boolean } {
  type Word = { hidden: boolean; isDir: boolean; at: number }
  const words = new Map<string, Word>()
  const say = (path: string, w: Word): void => {
    const had = words.get(path)
    if (!had || w.at > had.at || (w.at === had.at && w.hidden && !had.hidden)) words.set(path, w)
  }
  for (const m of shown) say(m.path, { hidden: false, isDir: false, at: m.at })
  for (const i of local.items) {
    // Hidden here and marked here as shown: only a backup put back does that, and the user asked for it. It counts anew.
    const mark = words.get(i.path)
    words.set(i.path, { hidden: true, isDir: i.isDir, at: mark ? Math.max(i.at, mark.at + 1) : i.at })
  }
  for (const i of shared?.items ?? []) say(i.path, { hidden: true, isDir: i.isDir, at: i.at })
  for (const m of shared?.shown ?? []) say(m.path, { hidden: false, isDir: false, at: m.at })

  const items: HiddenItem[] = []
  const marks: ShownMark[] = []
  for (const [path, w] of words) {
    if (w.hidden) items.push({ path, isDir: w.isDir, at: w.at })
    else marks.push({ path, at: w.at })
  }
  const kept = newest(marks)
  const same = items.length === local.items.length && local.items.every((i) => {
    const w = words.get(i.path)
    return w?.hidden === true && w.at === i.at && w.isDir === i.isDir
  })
  return { hidden: same ? local : { version: 1, items }, shown: kept, upload: spell(items, kept) !== spell(shared?.items ?? [], shared?.shown ?? []) }
}

/** The two lists in one order, to compare what they say. */
const spell = (items: readonly HiddenItem[], shown: readonly ShownMark[]): string =>
  [...items.map((i) => JSON.stringify([i.path, 1, i.isDir, i.at])), ...shown.map((m) => JSON.stringify([m.path, 0, false, m.at]))].sort().join('\n')

/** The paths hidden in one of the two lists and not in the other. */
export function hiddenDifference(a: Hidden, b: Hidden): string[] {
  const inA = new Set(a.items.map((i) => i.path))
  const inB = new Set(b.items.map((i) => i.path))
  return [...a.items.filter((i) => !inB.has(i.path)), ...b.items.filter((i) => !inA.has(i.path))].map((i) => i.path)
}
