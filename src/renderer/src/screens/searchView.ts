// What the vault screen's search says and does, as pure functions (the screen draws them).
import type { DirEntry, IndexStatus, SearchHit, SearchResult } from '../../../shared/types'
import { matchRank, matchesWords, nameKey, queryWords } from '../../../shared/searchText'
import type { ViewMode } from '../../../shared/uiPrefs'
import { formatCount, formatDateTime } from '../format'
import { placePath, replaceHere, visit, type History } from './folderHistory'

export const SEARCH_PLACEHOLDER = '보관함에서 찾기'
/** How long the query must stay as it is before the index is asked. */
export const SEARCH_DELAY_MS = 200
export const NOTHING_FOUND = '찾은 것이 없습니다.'
export const REBUILD_BUTTON = '색인 새로 고침'
export const INDEX_HELP = '찾기에 쓰는 이름 목록입니다. 이름은 이 PC 에 암호 없이 저장됩니다.'
/** The most results shown. */
export const MAX_HITS = 500

export function foundLine(total: number): string {
  return `찾은 것 ${formatCount(total)}개`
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
 * White space alone is an empty box (no search place, no step to go back to).
 */
export function typeInSearch(h: History, text: string): History {
  if (text.trim() === '') return leaveSearch(h)
  // From a folder or from the favourites the search is a new place ([뒤로] returns there).
  if (h.here.kind !== 'search') return visit(h, { kind: 'search', query: text, from: placePath(h.here) })
  return replaceHere(h, { kind: 'search', query: text, from: h.here.from })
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

/** An answer of the index, with the query it was asked for. */
export type Answer = { query: string; result: SearchResult }

/**
 * The answer to show for the query on display: only one made for that very query. A changed query shows nothing of
 * the old one; the same query asked again (after a rename, move or delete) keeps its answer until the new one comes.
 */
export function answerFor(answer: Answer | null, query: string): SearchResult | null {
  return answer !== null && answer.query === query ? answer.result : null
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
