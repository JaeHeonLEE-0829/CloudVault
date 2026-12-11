// v13.10 B: grouping the vault list (분류): the group of an item for each key, the order of the groups, the menu, and
// the flat model of header lines and item lines that the list, the grid, the selection and the keyboard share.
import { describe, expect, it } from 'vitest'
import {
  GROUP_BUTTON,
  dateBand,
  dateBounds,
  dateGroup,
  groupEntries,
  groupFromMenu,
  groupLayout,
  groupMenu,
  groupOf,
  groupTitle,
  headTitle,
  itemBand,
  itemsInLines,
  nameGroup,
  rectLines,
  shownItems,
  sizeGroup,
  startDir,
  stepLines,
  toggleFold,
  typeGroup,
  type Group
} from '../src/renderer/src/screens/groupView'
import type { DirEntry } from '../src/shared/types'

const file = (name: string, size = 1, modTime = '2026-01-01T00:00:00Z'): DirEntry => ({ name, path: `x/${name}`, isDir: false, size, modTime })
const folder = (name: string, modTime = ''): DirEntry => ({ name, path: `x/${name}`, isDir: true, size: 0, modTime })
/** A local time as the ISO text the vault gives. */
const at = (y: number, m: number, d: number, h = 12): string => new Date(y, m - 1, d, h).toISOString()

describe('이름 groups', () => {
  it('puts digits, three Latin bands, three Hangul bands and the rest apart', () => {
    const label = (n: string): string => nameGroup(n).label
    expect(label('2026 사진')).toBe('0–9')
    expect(label('apple')).toBe('A–H')
    expect(label('Hello')).toBe('A–H')
    expect(label('ink')).toBe('I–P')
    expect(label('Photo')).toBe('I–P')
    expect(label('queue')).toBe('Q–Z')
    expect(label('Zebra')).toBe('Q–Z')
    expect(label('.hidden')).toBe('기타')
    expect(label('_tmp')).toBe('기타')
    expect(label('日本')).toBe('기타')
    expect(label('')).toBe('기타')
  })

  it('takes a Hangul syllable by its initial consonant, a double consonant with its base', () => {
    const label = (n: string): string => nameGroup(n).label
    expect(label('가족')).toBe('ㄱ–ㄷ')
    expect(label('까치')).toBe('ㄱ–ㄷ')
    expect(label('나무')).toBe('ㄱ–ㄷ')
    expect(label('따옴표')).toBe('ㄱ–ㄷ')
    expect(label('라면')).toBe('ㄹ–ㅅ')
    expect(label('빵')).toBe('ㄹ–ㅅ')
    expect(label('사진')).toBe('ㄹ–ㅅ')
    expect(label('쌀')).toBe('ㄹ–ㅅ')
    expect(label('아기')).toBe('ㅇ–ㅎ')
    expect(label('짜장')).toBe('ㅇ–ㅎ')
    expect(label('힘')).toBe('ㅇ–ㅎ')
    // A bare consonant, and a name stored decomposed (NFD).
    expect(label('ㄲ메모')).toBe('ㄱ–ㄷ')
    expect(label('ㅎ')).toBe('ㅇ–ㅎ')
    expect(label('사진'.normalize('NFD'))).toBe('ㄹ–ㅅ')
  })

  it('counts full-width digits and letters as their plain ones', () => {
    expect(nameGroup('１월').label).toBe('0–9')
    expect(nameGroup('Ｚｏｏ').label).toBe('Q–Z')
    expect(nameGroup('ｂ').label).toBe('A–H')
  })
})

describe('수정한 날짜 groups (local time, weeks from Monday)', () => {
  // Thursday 2026-12-10, 15:00. This week began Monday 12-07; last week Monday 11-30; this month 12-01; last month 11-01.
  const now = new Date(2026, 11, 10, 15)
  const label = (t: string): string => dateGroup(t, now).label

  it('knows where the buckets begin', () => {
    const b = dateBounds(now)
    expect(b.today).toBe(new Date(2026, 11, 10).getTime())
    expect(b.yesterday).toBe(new Date(2026, 11, 9).getTime())
    expect(b.thisWeek).toBe(new Date(2026, 11, 7).getTime())
    expect(b.lastWeek).toBe(new Date(2026, 10, 30).getTime())
    expect(b.thisMonth).toBe(new Date(2026, 11, 1).getTime())
    expect(b.lastMonth).toBe(new Date(2026, 10, 1).getTime())
    expect(b.thisYear).toBe(new Date(2026, 0, 1).getTime())
  })

  it('puts each time in the first bucket that holds it, newest first', () => {
    expect(label(at(2026, 12, 10, 0))).toBe('오늘')
    expect(label(at(2026, 12, 10, 23))).toBe('오늘')
    expect(label(at(2026, 12, 9))).toBe('어제')
    expect(label(at(2026, 12, 8))).toBe('이번 주 초')
    expect(label(at(2026, 12, 7, 0))).toBe('이번 주 초')
    expect(label(at(2026, 12, 6))).toBe('지난주')
    expect(label(at(2026, 11, 30))).toBe('지난주')
    // 12-01 and 12-02 lie in last week: 지난주 wins over 이번 달 초.
    expect(label(at(2026, 12, 1))).toBe('지난주')
    expect(label(at(2026, 11, 29))).toBe('지난달')
    expect(label(at(2026, 11, 1, 0))).toBe('지난달')
    expect(label(at(2026, 10, 31))).toBe('올해 초')
    expect(label(at(2026, 1, 1, 0))).toBe('올해 초')
    expect(label(at(2025, 12, 31, 23))).toBe('오래 전')
  })

  it('takes a time after today as today, and a time that can not be read (a folder without one) as 알 수 없음', () => {
    expect(label(at(2027, 3, 1))).toBe('오늘')
    expect(label('')).toBe('알 수 없음')
    expect(label('not a date')).toBe('알 수 없음')
    expect(groupOf(folder('a'), 'modTime', now)?.label).toBe('알 수 없음')
    expect(groupOf(folder('a', at(2026, 12, 9)), 'modTime', now)?.label).toBe('어제')
  })

  it('on a Monday has no 이번 주 초 and Sunday is 어제', () => {
    const monday = new Date(2026, 11, 14, 9)
    expect(dateGroup(at(2026, 12, 13), monday).label).toBe('어제')
    expect(dateGroup(at(2026, 12, 12), monday).label).toBe('지난주')
    expect(dateGroup(at(2026, 12, 7), monday).label).toBe('지난주')
    expect(dateGroup(at(2026, 12, 6), monday).label).toBe('이번 달 초')
  })

  it('on a Sunday counts the week from the Monday six days before', () => {
    const sunday = new Date(2026, 11, 13, 9)
    expect(dateBounds(sunday).thisWeek).toBe(new Date(2026, 11, 7).getTime())
    expect(dateGroup(at(2026, 12, 7), sunday).label).toBe('이번 주 초')
  })

  it('crosses the turn of a year (January: last month is December, the year began today)', () => {
    const jan2 = new Date(2027, 0, 2, 9)
    expect(dateGroup(at(2027, 1, 1), jan2).label).toBe('어제')
    expect(dateGroup(at(2026, 12, 20), jan2).label).toBe('지난달')
    expect(dateGroup(at(2026, 11, 20), jan2).label).toBe('오래 전')
    expect(dateBand(at(2026, 12, 28), jan2)).toBe(dateGroup(at(2026, 12, 28), jan2).rank)
  })
})

describe('크기 groups', () => {
  it('uses Explorer’s bands, folders apart', () => {
    const label = (size: number): string => sizeGroup({ isDir: false, size }).label
    expect(sizeGroup({ isDir: true, size: 0 }).label).toBe('폴더')
    expect(label(0)).toBe('비어 있음')
    expect(label(1)).toBe('매우 작음')
    expect(label(16 * 1024 - 1)).toBe('매우 작음')
    expect(label(16 * 1024)).toBe('작음')
    expect(label(1024 * 1024 - 1)).toBe('작음')
    expect(label(1024 * 1024)).toBe('중간')
    expect(label(128 * 1024 * 1024 - 1)).toBe('중간')
    expect(label(128 * 1024 * 1024)).toBe('큼')
    expect(label(1024 ** 3 - 1)).toBe('큼')
    expect(label(1024 ** 3)).toBe('매우 큼')
    expect(label(4 * 1024 ** 3 - 1)).toBe('매우 큼')
    expect(label(4 * 1024 ** 3)).toBe('거대함')
  })
})

describe('유형 groups', () => {
  it('uses the type the list shows; folders are 폴더', () => {
    expect(typeGroup({ name: 'a.JPG', isDir: false }).label).toBe('JPG 파일')
    expect(typeGroup({ name: 'README', isDir: false }).label).toBe('파일')
    expect(typeGroup({ name: 'a.b', isDir: true }).label).toBe('폴더')
    expect(groupOf(file('x'), 'none', new Date())).toBeNull()
  })
})

describe('groupEntries', () => {
  const now = new Date(2026, 11, 10, 15)
  const items = [folder('사진'), folder('Apps'), file('zeta.txt', 0), file('alpha.jpg', 5 * 1024 * 1024), file('바다.png', 10), file('42.mp4', 2 * 1024 ** 3)]

  it('makes no groups for (없음), and no empty groups', () => {
    expect(groupEntries(items, { key: 'none', dir: 'asc' }, now)).toBeNull()
    const g = groupEntries(items, { key: 'name', dir: 'asc' }, now)!
    expect(g.map((x) => x.label)).toEqual(['0–9', 'A–H', 'Q–Z', 'ㄹ–ㅅ'])
    // The order inside a group is the list's own.
    expect(g[1].items.map((e) => e.name)).toEqual(['Apps', 'alpha.jpg'])
    expect(g[3].items.map((e) => e.name)).toEqual(['사진', '바다.png'])
  })

  it('turns the groups round for 내림차순', () => {
    const g = groupEntries(items, { key: 'name', dir: 'desc' }, now)!
    expect(g.map((x) => x.label)).toEqual(['ㄹ–ㅅ', 'Q–Z', 'A–H', '0–9'])
  })

  it('keeps the folders’ group first by size and by type, either way', () => {
    expect(groupEntries(items, { key: 'size', dir: 'asc' }, now)!.map((x) => x.label)).toEqual(['폴더', '비어 있음', '매우 작음', '중간', '매우 큼'])
    expect(groupEntries(items, { key: 'size', dir: 'desc' }, now)!.map((x) => x.label)).toEqual(['폴더', '매우 큼', '중간', '매우 작음', '비어 있음'])
    expect(groupEntries(items, { key: 'type', dir: 'asc' }, now)!.map((x) => x.label)).toEqual(['폴더', 'JPG 파일', 'MP4 파일', 'PNG 파일', 'TXT 파일'])
    expect(groupEntries(items, { key: 'type', dir: 'desc' }, now)!.map((x) => x.label)).toEqual(['폴더', 'TXT 파일', 'PNG 파일', 'MP4 파일', 'JPG 파일'])
  })

  it('orders the date groups from the oldest ascending, today first descending', () => {
    const dated = [file('a', 1, at(2026, 12, 10)), file('b', 1, at(2020, 1, 1)), folder('c'), file('d', 1, at(2026, 12, 9))]
    expect(groupEntries(dated, { key: 'modTime', dir: 'asc' }, now)!.map((x) => x.label)).toEqual(['알 수 없음', '오래 전', '어제', '오늘'])
    expect(groupEntries(dated, { key: 'modTime', dir: 'desc' }, now)!.map((x) => x.label)).toEqual(['오늘', '어제', '오래 전', '알 수 없음'])
  })
})

describe('the [분류] menu', () => {
  it('lists the keys and (없음), then the directions; the choice is marked', () => {
    const m = groupMenu({ key: 'modTime', dir: 'desc' })
    expect(m.map((c) => c.label)).toEqual(['이름', '수정한 날짜', '유형', '크기', '(없음)', '', '오름차순', '내림차순'])
    expect(m.filter((c) => c.mark).map((c) => c.label)).toEqual(['수정한 날짜', '내림차순'])
    // Without a grouping the directions are dimmed.
    const none = groupMenu({ key: 'none', dir: 'asc' })
    expect(none.filter((c) => c.mark).map((c) => c.label)).toEqual(['(없음)'])
    expect(none.slice(6).every((c) => !c.enabled)).toBe(true)
  })

  it('starts a new key in its own direction (the date newest first), keeps the key for a direction', () => {
    expect(startDir('modTime')).toBe('desc')
    expect(startDir('name')).toBe('asc')
    expect(groupFromMenu({ key: 'none', dir: 'asc' }, 'group:modTime')).toEqual({ key: 'modTime', dir: 'desc' })
    expect(groupFromMenu({ key: 'modTime', dir: 'asc' }, 'group:modTime')).toEqual({ key: 'modTime', dir: 'asc' })
    expect(groupFromMenu({ key: 'modTime', dir: 'desc' }, 'group:size')).toEqual({ key: 'size', dir: 'asc' })
    expect(groupFromMenu({ key: 'size', dir: 'asc' }, 'gdir:desc')).toEqual({ key: 'size', dir: 'desc' })
    expect(groupFromMenu({ key: 'none', dir: 'asc' }, 'gdir:desc')).toBeNull()
    expect(groupFromMenu({ key: 'size', dir: 'asc' }, 'group:color')).toBeNull()
    expect(groupFromMenu({ key: 'size', dir: 'asc' }, 'sort:name')).toBeNull()
  })

  it('says the grouping in the button’s tooltip', () => {
    expect(GROUP_BUTTON).toBe('분류')
    expect(groupTitle({ key: 'none', dir: 'asc' })).toBe('분류: (없음)')
    expect(groupTitle({ key: 'size', dir: 'desc' })).toBe('분류: 크기 · 내림차순')
  })
})

describe('the flat model', () => {
  const e = (n: string): DirEntry => file(n)
  const groups: Group<DirEntry>[] = [
    { id: 'g1', label: 'A', items: [e('a1'), e('a2'), e('a3'), e('a4'), e('a5')] },
    { id: 'g2', label: 'B', items: [e('b1')] },
    { id: 'g3', label: 'C', items: [e('c1'), e('c2'), e('c3')] }
  ]
  const names = (xs: readonly DirEntry[]): string[] => xs.map((x) => x.name)

  it('lists a header per group, then its items; a group starts a new line', () => {
    const l = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 100 })
    expect(l.lines.map((x) => (x.kind === 'head' ? `[${x.label} ${x.count}]` : names(x.items).join(',')))).toEqual([
      '[A 5]',
      'a1,a2,a3',
      'a4,a5',
      '[B 1]',
      'b1',
      '[C 3]',
      'c1,c2,c3'
    ])
    expect(l.tops).toEqual([0, 36, 136, 236, 272, 372, 408])
    expect(l.heights).toEqual([36, 100, 100, 36, 100, 36, 100])
    expect(l.height).toBe(508)
    expect(l.count).toBe(9)
    expect(l.lineOf).toEqual([1, 1, 1, 2, 2, 4, 6, 6, 6])
    const starts = l.lines.filter((x) => x.kind === 'items').map((x) => (x.kind === 'items' ? x.start : -1))
    expect(starts).toEqual([0, 3, 5, 6])
  })

  it('shows a folded group’s header only, with its count; the shown order leaves its items out', () => {
    const folded = new Set(['g1'])
    const l = groupLayout(groups, folded, { columns: 1, headPx: 34, linePx: 34 })
    expect(l.lines[0]).toEqual({ kind: 'head', id: 'g1', label: 'A', count: 5, folded: true })
    expect(l.lines[1]).toMatchObject({ kind: 'head', id: 'g2', folded: false })
    expect(l.count).toBe(4)
    expect(names(shownItems(groups, folded))).toEqual(['b1', 'c1', 'c2', 'c3'])
    expect(names(shownItems(groups, new Set()))).toHaveLength(9)
    expect(headTitle(l.lines[0] as never)).toBe('A (5) — 펼치기')
    expect(headTitle(l.lines[1] as never)).toBe('B (1) — 접기')
  })

  it('folds and unfolds by a press', () => {
    const once = toggleFold(new Set(), 'g2')
    expect([...once]).toEqual(['g2'])
    expect([...toggleFold(once, 'g2')]).toEqual([])
  })

  it('turns a range of lines into the items they draw', () => {
    const l = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 100 })
    expect(itemsInLines(l, 0, 1)).toEqual([0, 0])
    expect(itemsInLines(l, 0, 3)).toEqual([0, 5])
    expect(itemsInLines(l, 2, 5)).toEqual([3, 6])
    expect(itemsInLines(l, 5, 99)).toEqual([6, 9])
  })

  it('scrolls an item into view with its group’s header when it is on the group’s first line', () => {
    const l = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 100 })
    expect(itemBand(l, 1)).toEqual({ top: 0, height: 136 })
    expect(itemBand(l, 4)).toEqual({ top: 136, height: 100 })
    expect(itemBand(l, 5)).toEqual({ top: 236, height: 136 })
    expect(itemBand(l, 99)).toBeNull()
  })

  it('moves up and down by lines, headers skipped, keeping the column where it can', () => {
    const l = groupLayout(groups, new Set(), { columns: 3, headPx: 36, linePx: 100 })
    // a3 (column 2) down: a5 (the shorter line's last); down again: b1; down again: c1 (column 0).
    expect(stepLines(l, 2, 1)).toBe(4)
    expect(stepLines(l, 4, 1)).toBe(5)
    expect(stepLines(l, 5, 1)).toBe(6)
    // c3 up: b1; a2 down two lines: b1.
    expect(stepLines(l, 8, -1)).toBe(5)
    expect(stepLines(l, 1, 2)).toBe(5)
    // Held at the ends.
    expect(stepLines(l, 7, 1)).toBe(7)
    expect(stepLines(l, 1, -1)).toBe(1)
    expect(stepLines(l, 0, 99)).toBe(6)
    expect(stepLines(l, 8, -99)).toBe(2)
  })

  it('skips folded groups when moving', () => {
    const l = groupLayout(groups, new Set(['g2']), { columns: 3, headPx: 36, linePx: 100 })
    // a4 down: c1 (index 5 in the shown order, b1 is folded away).
    expect(stepLines(l, 3, 1)).toBe(5)
    expect(stepLines(l, 5, -1)).toBe(3)
  })

  it('gives the rectangle selection the item lines only, below the padding', () => {
    const l = groupLayout(groups, new Set(['g2']), { columns: 3, headPx: 36, linePx: 100 })
    expect(rectLines(l, 6)).toEqual([
      { top: 42, height: 100, start: 0, count: 3 },
      { top: 142, height: 100, start: 3, count: 2 },
      { top: 314, height: 100, start: 5, count: 3 }
    ])
  })
})
