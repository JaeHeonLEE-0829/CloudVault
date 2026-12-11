// What the vault screen's search says and does, as pure functions (the screen draws them).
import type { DirEntry, IndexStatus, SearchHit, SearchResult } from '../../../shared/types'
import { matchRank, matchesWords, nameKey, queryWords } from '../../../shared/searchText'
import type { ViewMode } from '../../../shared/uiPrefs'
import { formatCount, formatDateTime } from '../format'
import { placePath, replaceHere, visit, type History, type Place } from './folderHistory'

/** v13.10 A: the search box's placeholder over the whole vault, and with the chip of a folder (as MEGA). */
export const SEARCH_PLACEHOLDER_ALL = '보관함 모두 검색'
export const SEARCH_PLACEHOLDER_HERE = '이 폴더에서 찾기'
/** The chip's ×. */
export const SCOPE_CLEAR = '보관함 모두 검색으로'
/** How long the query must stay as it is before the index is asked. */
export const SEARCH_DELAY_MS = 200
export const NOTHING_FOUND = '찾은 것이 없습니다.'
export const REBUILD_BUTTON = '색인 새로 고침'
export const INDEX_HELP = '찾기에 쓰는 이름 목록입니다. 이름은 이 PC 에 암호 없이 저장됩니다.'
/** The most results shown. */
export const MAX_HITS = 500

/**
 * The count of what was found. v13.10 A: with `under` it says where: '' the whole vault, else inside that folder (by
 * its name). Without it (the fallback over one folder) the count alone.
 */
export function foundLine(total: number, under?: string): string {
  const count = `찾은 것 ${formatCount(total)}개`
  if (under === undefined) return count
  return under === '' ? `보관함 전체에서 ${count}` : `‘${folderName(under)}’ 안에서 ${count}`
}

/** The last name of a vault path ('' for the top). */
export function folderName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function tooManyLine(total: number): string | null {
  return total > MAX_HITS ? `${formatCount(total)}개 중 ${MAX_HITS}개만 보입니다. 더 자세히 쳐 주세요.` : null
}

export function folderOnlyLine(s: IndexStatus | null): string {
  const base = '지금 폴더에서만 찾았습니다. 보관함 전체는 색인을 다 만든 뒤에 찾을 수 있습니다.'
  return s?.state === 'building' && s.has === null ? `${base} (만드는 중 ${formatCount(s.count)}개)` : base
}

export function indexLine(s: IndexStatus | null): string {
  if (s === null) return ''
  switch (s.state) {
    case 'ready':
      return `색인 ${formatCount(s.count)}개 · ${formatDateTime(s.builtAt)}`
    case 'building':
      // A rebuild that is only waiting has counted nothing yet.
      return s.count > 0 ? `색인을 만드는 중… (${formatCount(s.count)}개)` : '색인을 만드는 중…'
    case 'failed':
      return `색인을 만들지 못했습니다: ${s.reason}`
    case 'none':
      return '색인이 아직 없습니다.'
  }
}

// The index's order (nameIndex.ts): the same collator, folders first.
const collator = new Intl.Collator('ko', { numeric: true })

/**
 * The entries of one folder whose names hold every word of the query; each gets the folder it is in. In the order the
 * index gives its answers: the exact name, then names starting with the first word, then the rest; folders first in each.
 */
export function filterFolder(entries: readonly DirEntry[], folder: string, query: string): SearchHit[] {
  const words = queryWords(query)
  if (words.length === 0) return []
  const ranks: DirEntry[][] = [[], [], []]
  for (const e of entries) {
    const key = nameKey(e.name)
    if (matchesWords(key, words)) ranks[matchRank(key, words)].push(e)
  }
  const out: SearchHit[] = []
  for (const rank of ranks) {
    rank.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)))
    for (const e of rank) out.push({ ...e, folder })
  }
  return out
}

/** Where a result leads: a folder is entered; a file shows in its folder and is picked there. */
export function resultTarget(hit: SearchHit): { folder: string; pick: string | null } {
  return hit.isDir ? { folder: hit.path, pick: null } : { folder: hit.folder, pick: hit.path }
}

/**
 * The text of the search box changed: the first letter starts a search, later ones replace it, an empty box ends it.
 * White space alone is an empty box (no search place, no step to go back to). v13.10 A: a new search is kept inside
 * the folder on display unless `whole` (the chip was taken off before typing), it starts from the favourites, or the
 * folder is the vault's top; its scope then stays as it is for the whole search.
 */
export function typeInSearch(h: History, text: string, whole = false): History {
  if (text.trim() === '') return leaveSearch(h)
  // From a folder or from the favourites the search is a new place ([뒤로] returns there).
  if (h.here.kind !== 'search') {
    const from = placePath(h.here)
    const all = whole || h.here.kind !== 'folder' || from === ''
    return visit(h, { kind: 'search', query: text, from, ...(all ? { whole: true } : {}) })
  }
  return replaceHere(h, { ...h.here, query: text })
}

/** v13.10 A: the folder a search is kept inside ('' : the whole vault). Not a search: ''. */
export function searchUnder(here: Place): string {
  return here.kind === 'search' && here.whole !== true ? here.from : ''
}

/**
 * v13.10 A: the folder the chip in the search box names, or null for none. In a search: its scope. Over a folder: that
 * folder, unless it is the top or the chip was taken off there (`dropped`: the folder it was taken off in). Over the
 * favourites: none (their search goes over the whole vault).
 */
export function scopeChip(here: Place, dropped: string | null): string | null {
  if (here.kind === 'search') return searchUnder(here) === '' ? null : here.from
  if (here.kind === 'folder') return here.path === '' || here.path === dropped ? null : here.path
  return null
}

/** v13.10 A: the chip's × during a search: the same query over the whole vault (no new step in the history). */
export function searchWhole(h: History): History {
  return h.here.kind === 'search' && h.here.whole !== true ? replaceHere(h, { ...h.here, whole: true }) : h
}

/** Back to the folder view of the folder the search started from (Esc, an empty box); a folder place stays as it is. */
export function leaveSearch(h: History): History {
  return h.here.kind === 'search' ? replaceHere(h, { kind: 'folder', path: h.here.from }) : h
}

/** An Esc this soon after a syllable ended is still the press that ended it (some IMEs pass the key on). */
export const ESC_AFTER_COMPOSING_MS = 100

/**
 * What an Escape key in the search box does. While the IME composes a syllable (`isComposing`, or the key arrives as
 * `Process`) the key is the IME's alone: 'ignore', the app does not even stop it (stopping it could cost the text typed
 * so far along with the syllable). `sinceComposedMs`: how long ago the last composition in the box ended (null: none
 * yet); an Esc within ESC_AFTER_COMPOSING_MS of that is the same press again: 'swallow' (stopped, and the search
 * stays). Any other Esc leaves a search ('leave'); over a folder, and for every other key, 'ignore'.
 */
export function searchEscape(
  e: { key: string; code: string; isComposing: boolean },
  searching: boolean,
  sinceComposedMs: number | null = null
): 'leave' | 'swallow' | 'ignore' {
  const byIme = e.key === 'Process'
  if (e.key !== 'Escape' && !(byIme && e.code === 'Escape')) return 'ignore'
  if (e.isComposing || byIme) return 'ignore'
  if (sinceComposedMs !== null && sinceComposedMs <= ESC_AFTER_COMPOSING_MS) return 'swallow'
  return searching ? 'leave' : 'ignore'
}

/** The large-icon view draws tiles: the entries of a folder, and since v12.2 the results of a search too. */
export const drawsTiles = (view: ViewMode): boolean => view === 'icons'

/** Thumbnails are asked for in a folder (rows and tiles) and for result tiles; the rows of the results list have none. */
export const wantsThumbs = (at: { searching: boolean; tiles: boolean }): boolean => !at.searching || at.tiles

/** The tooltip of a result tile: its name, and the folder it is in (the tile itself shows the name only). */
export function resultTileTitle(hit: SearchHit): string {
  return `${hit.name}\n들어 있는 폴더: ${hit.folder === '' ? '보관함 맨 위' : hit.folder}`
}

/** Shown in place of the results, and of their count, until the answer to a new query comes. */
export const SEARCHING = '찾는 중…'

/** An answer of the index, with the query (and v13.10 A: the scope, '' or none the whole vault) it was asked for. */
export type Answer = { query: string; under?: string; result: SearchResult }

/**
 * The answer to show for the query on display: only one made for that very query. A changed query shows nothing of
 * the old one; the same query asked again (after a rename, move or delete) keeps its answer until the new one comes.
 */
export function answerFor(answer: Answer | null, query: string, under = ''): SearchResult | null {
  return answer !== null && answer.query === query && (answer.under ?? '') === under ? answer.result : null
}

/**
 * A result was opened: its folder is shown and, once that folder is read, the item is picked. `armed` once that read
 * has started (until then the list on display is still the old folder's).
 */
export type WantPick = { folder: string; pick: string; armed: boolean }

/**
 * One look at the wish after a render: `pick` is the path to pick now (the wish is used up). The wish is dropped
 * without picking when the folder could not be read, or the screen is somewhere else by now (another folder, or a
 * search again): opening that folder later must not pick the old item.
 */
export function wantPickStep(
  want: WantPick | null,
  at: { searching: boolean; status: 'loading' | 'loaded' | 'error'; path: string }
): { want: WantPick | null; pick: string | null } {
  if (want === null) return { want: null, pick: null }
  if (at.searching || at.path !== want.folder || at.status === 'error') return { want: null, pick: null }
  if (at.status === 'loading') return { want: want.armed ? want : { ...want, armed: true }, pick: null }
  return want.armed ? { want: null, pick: want.pick } : { want, pick: null }
}

export type ShownResults = { hits: SearchHit[]; total: number; folderOnly: boolean }

/**
 * What the results list holds: the index's answer, or when there is no usable index the matches in the folder the
 * search started from (`entries`, null while it is not read yet). Null while nothing can be shown yet.
 */
export function shownResults(
  answer: SearchResult | null,
  entries: readonly DirEntry[] | null,
  from: string,
  query: string
): ShownResults | null {
  if (answer === null) return null
  if (answer.ready) return { hits: answer.hits, total: answer.total, folderOnly: false }
  if (entries === null) return null
  const all = filterFolder(entries, from, query)
  return { hits: all.slice(0, MAX_HITS), total: all.length, folderOnly: true }
}

/** v13.10 C: the panel of recent searches under the empty search box (as MEGA). */
export const RECENT_TITLE = '최근에 검색함'
export const RECENT_CLEAR = '모두 지우기'

/**
 * A key in the search box while the recent searches are open; `hi` is the highlighted one (-1: none, the box itself).
 * ↓ / ↑ move (↑ from the first goes back to the box; held at the last), Enter runs the highlighted one, Delete removes
 * it (the highlight stays at its place, or on the new last), Esc shuts the panel. Null: not the panel's key (Enter and
 * Delete without a highlight are the box's own).
 */
export function recentKeyStep(
  key: string,
  hi: number,
  count: number
): { hi: number; action: 'move' | 'run' | 'remove' | 'close' } | null {
  if (count <= 0) return null
  switch (key) {
    case 'ArrowDown':
      return { hi: Math.min(count - 1, hi + 1), action: 'move' }
    case 'ArrowUp':
      return { hi: Math.max(-1, hi - 1), action: 'move' }
    case 'Enter':
      return hi >= 0 ? { hi: -1, action: 'run' } : null
    case 'Delete':
      return hi >= 0 ? { hi: Math.min(hi, count - 2), action: 'remove' } : null
    case 'Escape':
      return { hi: -1, action: 'close' }
    default:
      return null
  }
}

/** v13.10 A: the folder the search is kept inside is not in the vault (any more), e.g. a search gone back to after it was deleted. */
export const SCOPE_GONE = '그 폴더가 지금은 없습니다.'
