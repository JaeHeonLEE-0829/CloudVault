// The order of the vault list (v12.3): by name, modified date, type or size, either way, folders always first. Pure:
// the comparator, what a press on a column header and the [정렬] menu do, and when the results of a search follow it.
import type { DirEntry, MenuChoice } from '../../../shared/types'
import { SORT_DIRS, SORT_KEYS, type SortDir, type SortKey } from '../../../shared/uiPrefs'

export { SORT_KEYS }
export type Sort = { key: SortKey; dir: SortDir }

export const SORT_BUTTON = '정렬'
export const SORT_LABEL: Record<SortKey, string> = { name: '이름', modTime: '수정한 날짜', type: '유형', size: '크기' }
export const DIR_LABEL: Record<SortDir, string> = { asc: '오름차순', desc: '내림차순' }

// The collator the list has always used: numbers inside a name count as numbers.
const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** A file's extension in lower case: what follows the last dot, when that dot is neither the first nor the last character. */
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

/** What the type column says. */
export function typeLabel(e: { name: string; isDir: boolean }): string {
  if (e.isDir) return '폴더'
  const ext = extOf(e.name)
  return ext === '' ? '파일' : `${ext.toUpperCase()} 파일`
}

/** A modified date as a number; one that can not be read counts as the oldest. */
const timeOf = (modTime: string): number => {
  const t = Date.parse(modTime)
  return Number.isNaN(t) ? 0 : t
}

/**
 * The entries in the chosen order (a new list). Folders come first whatever the direction. Among folders, name and
 * modified date follow the choice; type and size mean nothing for a folder, so they stay in name order, ascending.
 * Among files: the type is the extension (none comes first when ascending). Equal values fall back to the name,
 * ascending whatever the direction.
 */
export function sortEntries<T extends DirEntry>(entries: readonly T[], sort: Sort): T[] {
  const turn = sort.dir === 'desc' ? -1 : 1
  const byName = (a: T, b: T): number => collator.compare(a.name, b.name)
  const byKey = (a: T, b: T): number => {
    switch (sort.key) {
      case 'name':
        return byName(a, b)
      case 'modTime':
        return timeOf(a.modTime) - timeOf(b.modTime)
      case 'type':
        return a.isDir ? 0 : collator.compare(extOf(a.name), extOf(b.name))
      case 'size':
        return a.isDir ? 0 : a.size - b.size
    }
  }
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    const c = byKey(a, b)
    return c !== 0 ? c * turn : sort.key === 'name' ? 0 : byName(a, b)
  })
}

/**
 * A press on a column header: another column is taken ascending, the same one turns round. `inUse` false: the list on
 * display is not in the remembered order (results still as found), so any column, the remembered one too, starts ascending.
 */
export function nextSort(cur: Sort, key: SortKey, inUse = true): Sort {
  return inUse && cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
}

/** The mark after a column's name: ▲ / ▼ on the column the list is ordered by, nothing on the others. */
export function sortMark(sort: Sort, key: SortKey): '▲' | '▼' | '' {
  return sort.key !== key ? '' : sort.dir === 'asc' ? '▲' : '▼'
}

export function ariaSort(sort: Sort, key: SortKey): 'ascending' | 'descending' | 'none' {
  return sort.key !== key ? 'none' : sort.dir === 'asc' ? 'ascending' : 'descending'
}

const KEY_ID = 'sort:'
const DIR_ID = 'dir:'

/** The [정렬] menu: the four keys, a line, the two directions; the chosen key and direction are marked. */
export function sortMenu(sort: Sort): MenuChoice[] {
  return [
    ...SORT_KEYS.map((key) => ({ id: `${KEY_ID}${key}`, label: SORT_LABEL[key], enabled: true, mark: key === sort.key })),
    { id: 'sep', label: '', enabled: false, separator: true },
    ...SORT_DIRS.map((dir) => ({ id: `${DIR_ID}${dir}`, label: DIR_LABEL[dir], enabled: true, mark: dir === sort.dir }))
  ]
}

/** What a choice of the [정렬] menu makes of the order: a key keeps the direction, a direction the key. Null: not one of its ids. */
export function sortFromMenu(cur: Sort, id: string): Sort | null {
  if (id.startsWith(KEY_ID)) {
    const key = SORT_KEYS.find((k) => k === id.slice(KEY_ID.length))
    return key === undefined ? null : { key, dir: cur.dir }
  }
  if (id.startsWith(DIR_ID)) {
    const dir = SORT_DIRS.find((d) => d === id.slice(DIR_ID.length))
    return dir === undefined ? null : { key: cur.key, dir }
  }
  return null
}

/**
 * Whether the order was changed during the search on display. A change made while searching sets it; it lasts through
 * the queries of that search and goes when the search is left. A change made in a folder never sets it.
 */
export function searchSortStep(touched: boolean, at: { searching: boolean; changed: boolean }): boolean {
  if (!at.searching) return false
  return touched || at.changed
}

/** The results as the list shows them: in the order found, until the order is changed during that search. */
export function shownOrder<T extends DirEntry>(hits: T[], sort: Sort, touched: boolean): T[] {
  return touched ? sortEntries(hits, sort) : hits
}
