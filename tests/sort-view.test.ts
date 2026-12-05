// The order of the vault list (v12.3 C): the comparator, what a press on a column header or the [정렬] menu does, and
// when the results of a search follow the chosen order.
import { describe, expect, it } from 'vitest'
import {
  SORT_BUTTON,
  SORT_KEYS,
  SORT_LABEL,
  ariaSort,
  extOf,
  nextSort,
  searchSortStep,
  shownOrder,
  sortEntries,
  sortFromMenu,
  sortMark,
  sortMenu,
  typeLabel
} from '../src/renderer/src/screens/sortView'
import type { DirEntry } from '../src/shared/types'
import type { SortDir, SortKey } from '../src/shared/uiPrefs'

const file = (name: string, size = 1, modTime = '2026-01-01T00:00:00Z'): DirEntry => ({ name, path: `d/${name}`, isDir: false, size, modTime })
const dir = (name: string, modTime = '2026-01-01T00:00:00Z'): DirEntry => ({ name, path: `d/${name}`, isDir: true, size: -1, modTime })
const names = (list: readonly DirEntry[]): string[] => list.map((e) => e.name)
const sorted = (list: DirEntry[], key: SortKey, dir: SortDir): string[] => names(sortEntries(list, { key, dir }))

describe('sortEntries', () => {
  const mixed = [file('b.txt'), dir('나'), file('a10.txt'), dir('가'), file('a2.txt')]

  it('by name ascending is the order the list always had: folders first, numbers as numbers', () => {
    expect(sorted(mixed, 'name', 'asc')).toEqual(['가', '나', 'a2.txt', 'a10.txt', 'b.txt'])
  })

  it('by name descending keeps the folders first and turns both groups round', () => {
    expect(sorted(mixed, 'name', 'desc')).toEqual(['나', '가', 'b.txt', 'a10.txt', 'a2.txt'])
  })

  it('does not change the list it is given', () => {
    const before = names(mixed)
    sortEntries(mixed, { key: 'name', dir: 'desc' })
    expect(names(mixed)).toEqual(before)
  })

  it('by modified date sorts folders and files each by their date, folders first both ways', () => {
    const list = [
      file('new.txt', 1, '2026-03-01T00:00:00Z'),
      dir('late', '2026-02-01T00:00:00Z'),
      file('old.txt', 1, '2025-01-01T00:00:00Z'),
      dir('early', '2024-01-01T00:00:00Z')
    ]
    expect(sorted(list, 'modTime', 'asc')).toEqual(['early', 'late', 'old.txt', 'new.txt'])
    expect(sorted(list, 'modTime', 'desc')).toEqual(['late', 'early', 'new.txt', 'old.txt'])
  })

  it('by modified date falls back to the name (ascending) when the dates are equal', () => {
    const list = [file('b.txt'), file('a.txt'), file('c.txt', 1, '2020-01-01T00:00:00Z')]
    expect(sorted(list, 'modTime', 'asc')).toEqual(['c.txt', 'a.txt', 'b.txt'])
    expect(sorted(list, 'modTime', 'desc')).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })

  it('by size sorts the files by size and leaves the folders in name order, ascending, both ways', () => {
    const list = [file('big.bin', 300), dir('나'), file('small.bin', 5), dir('가'), file('mid.bin', 40)]
    expect(sorted(list, 'size', 'asc')).toEqual(['가', '나', 'small.bin', 'mid.bin', 'big.bin'])
    expect(sorted(list, 'size', 'desc')).toEqual(['가', '나', 'big.bin', 'mid.bin', 'small.bin'])
  })

  it('by size falls back to the name when the sizes are equal', () => {
    const list = [file('b.bin', 7), file('a.bin', 7), file('c.bin', 1)]
    expect(sorted(list, 'size', 'asc')).toEqual(['c.bin', 'a.bin', 'b.bin'])
    expect(sorted(list, 'size', 'desc')).toEqual(['a.bin', 'b.bin', 'c.bin'])
  })

  it('by type sorts the files by extension (lower case), one without an extension first, then by name', () => {
    const list = [file('z.JPG'), file('b.txt'), dir('나'), file('README'), file('a.jpg'), dir('가'), file('a.txt'), file('.hidden')]
    expect(sorted(list, 'type', 'asc')).toEqual(['가', '나', '.hidden', 'README', 'a.jpg', 'z.JPG', 'a.txt', 'b.txt'])
    // The folders stay in name order; the extensions turn round, the names inside one extension do not.
    expect(sorted(list, 'type', 'desc')).toEqual(['가', '나', 'a.txt', 'b.txt', 'a.jpg', 'z.JPG', '.hidden', 'README'])
  })

  it('reads a date that is not one as the oldest', () => {
    const list = [file('a.txt', 1, '2026-01-01T00:00:00Z'), file('b.txt', 1, '')]
    expect(sorted(list, 'modTime', 'asc')).toEqual(['b.txt', 'a.txt'])
  })
})

describe('extOf / typeLabel', () => {
  it('is the text after the last dot, in lower case; none for no dot, a leading dot or a trailing dot', () => {
    expect(extOf('a.JPG')).toBe('jpg')
    expect(extOf('a.tar.gz')).toBe('gz')
    expect(extOf('README')).toBe('')
    expect(extOf('.gitignore')).toBe('')
    expect(extOf('odd.')).toBe('')
  })

  it('names the type as the list shows it', () => {
    expect(typeLabel(dir('가'))).toBe('폴더')
    expect(typeLabel(file('a.jpg'))).toBe('JPG 파일')
    expect(typeLabel(file('README'))).toBe('파일')
  })
})

describe('nextSort', () => {
  it('another column: that key, ascending; the same column: the other direction', () => {
    expect(nextSort({ key: 'name', dir: 'asc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'desc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
    expect(nextSort({ key: 'size', dir: 'asc' }, 'size')).toEqual({ key: 'size', dir: 'desc' })
    expect(nextSort({ key: 'size', dir: 'desc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
  })

  it('a list that is not in that order yet (results as found) takes the pressed column ascending, the remembered one too', () => {
    expect(nextSort({ key: 'size', dir: 'asc' }, 'size', false)).toEqual({ key: 'size', dir: 'asc' })
    expect(nextSort({ key: 'size', dir: 'desc' }, 'size', false)).toEqual({ key: 'size', dir: 'asc' })
    expect(nextSort({ key: 'size', dir: 'desc' }, 'name', false)).toEqual({ key: 'name', dir: 'asc' })
  })
})

describe('the column header', () => {
  it('marks the pressed column only', () => {
    expect(sortMark({ key: 'type', dir: 'asc' }, 'type')).toBe('▲')
    expect(sortMark({ key: 'type', dir: 'desc' }, 'type')).toBe('▼')
    expect(sortMark({ key: 'type', dir: 'desc' }, 'name')).toBe('')
    expect(ariaSort({ key: 'type', dir: 'asc' }, 'type')).toBe('ascending')
    expect(ariaSort({ key: 'type', dir: 'desc' }, 'type')).toBe('descending')
    expect(ariaSort({ key: 'type', dir: 'desc' }, 'size')).toBe('none')
  })

  it('has the four keys with their fixed names', () => {
    expect(SORT_BUTTON).toBe('정렬')
    expect(SORT_KEYS).toEqual(['name', 'modTime', 'type', 'size'])
    expect(SORT_KEYS.map((k) => SORT_LABEL[k])).toEqual(['이름', '수정한 날짜', '유형', '크기'])
  })
})

describe('the [정렬] menu', () => {
  it('lists the four keys, a line, and the two directions, with the chosen ones marked', () => {
    const menu = sortMenu({ key: 'type', dir: 'desc' })
    expect(menu.map((m) => (m.separator ? '-' : m.label))).toEqual(['이름', '수정한 날짜', '유형', '크기', '-', '오름차순', '내림차순'])
    expect(menu.filter((m) => m.mark === true).map((m) => m.label)).toEqual(['유형', '내림차순'])
    expect(menu.filter((m) => !m.separator).every((m) => m.enabled)).toBe(true)
  })

  it('a key keeps the direction; a direction keeps the key; anything else changes nothing', () => {
    const cur = { key: 'type', dir: 'desc' } as const
    const menu = sortMenu(cur)
    const id = (label: string): string => menu.find((m) => m.label === label)!.id
    expect(sortFromMenu(cur, id('크기'))).toEqual({ key: 'size', dir: 'desc' })
    expect(sortFromMenu(cur, id('오름차순'))).toEqual({ key: 'type', dir: 'asc' })
    expect(sortFromMenu(cur, id('유형'))).toEqual(cur)
    expect(sortFromMenu(cur, 'open')).toBeNull()
    expect(sortFromMenu(cur, 'sort:colour')).toBeNull()
  })
})

describe('the results of a search', () => {
  const hits = [file('b.txt', 2), dir('z'), file('a.txt', 9)]

  it('stay in the order found until the order is changed during that search', () => {
    expect(names(shownOrder(hits, { key: 'size', dir: 'desc' }, false))).toEqual(['b.txt', 'z', 'a.txt'])
    expect(names(shownOrder(hits, { key: 'size', dir: 'desc' }, true))).toEqual(['z', 'a.txt', 'b.txt'])
  })

  it('remember a change made while searching, and forget it when the search is left', () => {
    let touched = false
    touched = searchSortStep(touched, { searching: false, changed: true })
    expect(touched).toBe(false) // changed in a folder: the next search still starts in the order found
    touched = searchSortStep(touched, { searching: true, changed: false })
    expect(touched).toBe(false)
    touched = searchSortStep(touched, { searching: true, changed: true })
    expect(touched).toBe(true)
    touched = searchSortStep(touched, { searching: true, changed: false }) // another query of the same search
    expect(touched).toBe(true)
    touched = searchSortStep(touched, { searching: false, changed: false })
    expect(touched).toBe(false)
  })
})
