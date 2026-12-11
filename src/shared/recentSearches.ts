// v13.10 C: the recent searches of the vault screen (최근에 검색함), as pure functions. Kept with the screen preferences
// (uiPrefs) on this PC; never written to a log, and the diagnostics count them only.

/** The fewest and the most the settings let the list hold, and the default. */
export const RECENT_MIN = 1
export const RECENT_MAX = 10
export const RECENT_DEFAULT = 4
/** A longer query is cut to this many characters when it is kept. */
export const RECENT_TEXT_MAX = 200

/** The text as it is kept: trimmed, at most RECENT_TEXT_MAX characters. */
export function recentText(q: string): string {
  return q.trim().slice(0, RECENT_TEXT_MAX)
}

/** What makes two queries the same one: trimmed, NFC, case ignored. */
export function recentKey(q: string): string {
  return recentText(q).normalize('NFC').toLocaleLowerCase()
}

/** A stored list as it may be used: strings only, kept as recentText, no empty ones, no repeats (the first stays), at most RECENT_MAX. */
export function cleanRecent(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const x of v) {
    if (typeof x !== 'string') continue
    const text = recentText(x)
    const key = recentKey(text)
    if (text === '' || seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= RECENT_MAX) break
  }
  return out
}

/** The first `max` of the list (max held to RECENT_MIN … RECENT_MAX). */
export function trimRecent(list: readonly string[], max: number): string[] {
  const n = Number.isFinite(max) ? Math.min(RECENT_MAX, Math.max(RECENT_MIN, Math.floor(max))) : RECENT_DEFAULT
  return list.slice(0, n)
}

/** The list with `q` on top: the same query further down goes (no repeats), the list keeps at most `max`. An empty query changes nothing. */
export function addRecent(list: readonly string[], q: string, max: number): string[] {
  const text = recentText(q)
  if (text === '') return trimRecent(list, max)
  const key = recentKey(text)
  return trimRecent([text, ...list.filter((x) => recentKey(x) !== key)], max)
}

/** The list without `q` (compared as the same query). */
export function removeRecent(list: readonly string[], q: string): string[] {
  const key = recentKey(q)
  return list.filter((x) => recentKey(x) !== key)
}

/** Whether two lists are the same, item by item (a record that changes nothing is not saved). */
export function sameRecent(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
