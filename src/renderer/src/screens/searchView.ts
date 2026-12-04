// What the vault screen's search says and does, as pure functions (the screen draws them).
import type { DirEntry, IndexStatus, SearchHit, SearchResult } from '../../../shared/types'
import { matchesWords, nameKey, queryWords } from '../../../shared/searchText'
import { formatCount, formatDateTime } from '../format'
import { replaceHere, visit, type History } from './folderHistory'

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
      return `색인을 만드는 중… (${formatCount(s.count)}개)`
    case 'failed':
      return `색인을 만들지 못했습니다: ${s.reason}`
    case 'none':
      return '색인이 아직 없습니다.'
  }
}

/** The entries of one folder whose names hold every word of the query; each gets the folder it is in. */
export function filterFolder(entries: readonly DirEntry[], folder: string, query: string): SearchHit[] {
  const words = queryWords(query)
  if (words.length === 0) return []
  return entries.filter((e) => matchesWords(nameKey(e.name), words)).map((e) => ({ ...e, folder }))
}

/** Where a result leads: a folder is entered; a file shows in its folder and is picked there. */
export function resultTarget(hit: SearchHit): { folder: string; pick: string | null } {
  return hit.isDir ? { folder: hit.path, pick: null } : { folder: hit.folder, pick: hit.path }
}

/** The text of the search box changed: the first letter starts a search, later ones replace it, an empty box ends it. */
export function typeInSearch(h: History, text: string): History {
  if (text === '') return leaveSearch(h)
  if (h.here.kind === 'folder') return visit(h, { kind: 'search', query: text, from: h.here.path })
  return replaceHere(h, { kind: 'search', query: text, from: h.here.from })
}

/** Back to the folder view of the folder the search started from (Esc, an empty box); a folder place stays as it is. */
export function leaveSearch(h: History): History {
  return h.here.kind === 'search' ? replaceHere(h, { kind: 'folder', path: h.here.from }) : h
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
