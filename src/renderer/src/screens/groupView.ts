// v13.10 B: grouping the vault list (분류), as Windows Explorer's "Group by". Pure: the group of an item for each key,
// the order of the groups, the [분류] menu, and the flat model the list and the grid draw (a header line per group, then
// its items; a folded group shows its header only), with what the selection, the keyboard and the scrolling need to
// know of it. The order inside a group is the list's own (the sort, or the order the search found).
import type { DirEntry, MenuChoice } from '../../../shared/types'
import { GROUP_KEYS, SORT_DIRS, type GroupKey, type SortDir } from '../../../shared/uiPrefs'
import { formatCount } from '../format'
import { DIR_LABEL, typeLabel } from './sortView'

export { GROUP_KEYS }
export type Grouping = { key: GroupKey; dir: SortDir }

export const GROUP_BUTTON = '분류'
export const GROUP_LABEL: Record<GroupKey, string> = { name: '이름', modTime: '수정한 날짜', type: '유형', size: '크기', none: '(없음)' }

/** The tooltip of the [분류] button. */
export function groupTitle(g: Grouping): string {
  return g.key === 'none' ? `${GROUP_BUTTON}: ${GROUP_LABEL.none}` : `${GROUP_BUTTON}: ${GROUP_LABEL[g.key]} · ${DIR_LABEL[g.dir]}`
}

/** A group an item falls in: `id` is stable for the key, `rank` orders the groups ascending, `label` is shown. */
export type GroupId = { id: string; label: string; rank: number; sub?: string }

// ---------------------------------------------------------------------------------------------------------------------
// 이름: by the first character. Latin letters in three bands, digits, Hangul by the initial consonant in three bands
// (double consonants with their base), anything else 기타.
// ---------------------------------------------------------------------------------------------------------------------

export const NAME_GROUPS: readonly { id: string; label: string }[] = [
  { id: 'n:digit', label: '0–9' },
  { id: 'n:a-h', label: 'A–H' },
  { id: 'n:i-p', label: 'I–P' },
  { id: 'n:q-z', label: 'Q–Z' },
  { id: 'n:g-d', label: 'ㄱ–ㄷ' },
  { id: 'n:r-s', label: 'ㄹ–ㅅ' },
  { id: 'n:o-h', label: 'ㅇ–ㅎ' },
  { id: 'n:other', label: '기타' }
]

// The 19 initial consonants of a Hangul syllable, in Unicode order: ㄱ ㄲ ㄴ ㄷ ㄸ | ㄹ ㅁ ㅂ ㅃ ㅅ ㅆ | ㅇ ㅈ ㅉ ㅊ ㅋ ㅌ ㅍ ㅎ.
const INITIAL_BAND = [4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6]
// The consonants as compatibility jamo (a name that starts with a bare ㄱ), in the same order.
const JAMO_INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'

/** The band (index into NAME_GROUPS) of a name's first character. */
export function nameBand(name: string): number {
  const first = name.normalize('NFC').codePointAt(0)
  if (first === undefined) return 7
  const c = first
  if (c >= 0x30 && c <= 0x39) return 0
  // Full-width digits and letters count as their plain ones.
  if (c >= 0xff10 && c <= 0xff19) return 0
  const latin = c >= 0xff21 && c <= 0xff3a ? c - 0xff21 + 0x41 : c >= 0xff41 && c <= 0xff5a ? c - 0xff41 + 0x61 : c
  const upper = latin >= 0x61 && latin <= 0x7a ? latin - 0x20 : latin
  if (upper >= 0x41 && upper <= 0x5a) return upper <= 0x48 ? 1 : upper <= 0x50 ? 2 : 3
  if (c >= 0xac00 && c <= 0xd7a3) return INITIAL_BAND[Math.floor((c - 0xac00) / 588)]
  const jamo = JAMO_INITIALS.indexOf(String.fromCodePoint(c))
  if (jamo >= 0) return INITIAL_BAND[jamo]
  return 7
}

export function nameGroup(name: string): GroupId {
  const band = nameBand(name)
  return { ...NAME_GROUPS[band], rank: band }
}

// ---------------------------------------------------------------------------------------------------------------------
// 수정한 날짜: Explorer's buckets, in local time, the week starting on Monday. Ranks go from the oldest (ascending = the
// oldest first, as the sort by date); a time that can not be read is older than any (as in the sort), 알 수 없음.
// ---------------------------------------------------------------------------------------------------------------------

export const DATE_GROUPS: readonly { id: string; label: string }[] = [
  { id: 'd:unknown', label: '알 수 없음' },
  { id: 'd:long-ago', label: '오래 전' },
  { id: 'd:this-year', label: '올해 초' },
  { id: 'd:last-month', label: '지난달' },
  { id: 'd:this-month', label: '이번 달 초' },
  { id: 'd:last-week', label: '지난주' },
  { id: 'd:this-week', label: '이번 주 초' },
  { id: 'd:yesterday', label: '어제' },
  { id: 'd:today', label: '오늘' }
]

const dayStart = (y: number, m: number, d: number): number => new Date(y, m, d).getTime()

/** The starts (local midnight, epoch ms) of the buckets around `now`, newest first. */
export type DateBounds = { today: number; yesterday: number; thisWeek: number; lastWeek: number; thisMonth: number; lastMonth: number; thisYear: number }

export function dateBounds(now: Date): DateBounds {
  const y = now.getFullYear()
  const m = now.getMonth()
  const d = now.getDate()
  // getDay: 0 Sunday … 6 Saturday; days since Monday.
  const sinceMonday = (now.getDay() + 6) % 7
  return {
    today: dayStart(y, m, d),
    yesterday: dayStart(y, m, d - 1),
    thisWeek: dayStart(y, m, d - sinceMonday),
    lastWeek: dayStart(y, m, d - sinceMonday - 7),
    thisMonth: dayStart(y, m, 1),
    lastMonth: dayStart(y, m - 1, 1),
    thisYear: dayStart(y, 0, 1)
  }
}

/**
 * The bucket of a time. The first that holds it wins, newest first: 오늘 (a time later than today counts as today),
 * 어제, 이번 주 초, 지난주, 이번 달 초, 지난달, 올해 초, else 오래 전. So on a Monday 이번 주 초 is empty and Sunday is 어제;
 * a day of last week that is also this month is 지난주.
 */
export function dateBand(modTime: string, now: Date): number {
  return dateBandIn(modTime, dateBounds(now))
}

/** dateBand with the bounds worked out once (groupEntries: once per list, not per item). */
export function dateBandIn(modTime: string, b: DateBounds): number {
  const t = modTime === '' ? NaN : Date.parse(modTime)
  if (Number.isNaN(t)) return 0
  if (t >= b.today) return 8
  if (t >= b.yesterday) return 7
  if (t >= b.thisWeek) return 6
  if (t >= b.lastWeek) return 5
  if (t >= b.thisMonth) return 4
  if (t >= b.lastMonth) return 3
  if (t >= b.thisYear) return 2
  return 1
}

export function dateGroup(modTime: string, now: Date): GroupId {
  const band = dateBand(modTime, now)
  return { ...DATE_GROUPS[band], rank: band }
}

// ---------------------------------------------------------------------------------------------------------------------
// 크기: folders apart (always first), then Explorer's size bands.
// ---------------------------------------------------------------------------------------------------------------------

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

export const SIZE_GROUPS: readonly { id: string; label: string }[] = [
  { id: 's:folder', label: '폴더' },
  { id: 's:empty', label: '비어 있음' },
  { id: 's:tiny', label: '매우 작음' },
  { id: 's:small', label: '작음' },
  { id: 's:medium', label: '중간' },
  { id: 's:large', label: '큼' },
  { id: 's:huge', label: '매우 큼' },
  { id: 's:gigantic', label: '거대함' }
]

export function sizeBand(e: { isDir: boolean; size: number }): number {
  if (e.isDir) return 0
  const s = Number.isFinite(e.size) ? e.size : 0
  if (s <= 0) return 1
  if (s < 16 * KB) return 2
  if (s < MB) return 3
  if (s < 128 * MB) return 4
  if (s < GB) return 5
  if (s < 4 * GB) return 6
  return 7
}

export function sizeGroup(e: { isDir: boolean; size: number }): GroupId {
  const band = sizeBand(e)
  return { ...SIZE_GROUPS[band], rank: band }
}

// ---------------------------------------------------------------------------------------------------------------------
// 유형: the type the list shows (typeLabel); folders first, the rest by that text (`sub`).
// ---------------------------------------------------------------------------------------------------------------------

export function typeGroup(e: { name: string; isDir: boolean }): GroupId {
  const label = typeLabel(e)
  return e.isDir ? { id: 't:folder', label, rank: 0 } : { id: `t:${label}`, label, rank: 1, sub: label }
}

/** The group of an item for a key ('none': null). `now` (or its bounds, worked out once) is used by the date only. */
export function groupOf(e: DirEntry, key: GroupKey, now: Date | DateBounds): GroupId | null {
  switch (key) {
    case 'name':
      return nameGroup(e.name)
    case 'modTime': {
      const band = dateBandIn(e.modTime, now instanceof Date ? dateBounds(now) : now)
      return { ...DATE_GROUPS[band], rank: band }
    }
    case 'type':
      return typeGroup(e)
    case 'size':
      return sizeGroup(e)
    case 'none':
      return null
  }
}

export type Group<T> = { id: string; label: string; items: T[] }

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/**
 * The items in their groups (empty groups are not made). The items keep their order inside a group. The groups are in
 * rank order, turned round for 'desc'; folders' groups (크기, 유형) stay first either way, as folders do in the sort.
 * Null for 'none'.
 */
export function groupEntries<T extends DirEntry>(items: readonly T[], g: Grouping, now: Date): Group<T>[] | null {
  if (g.key === 'none') return null
  const byId = new Map<string, { gid: GroupId; items: T[] }>()
  const bounds = dateBounds(now)
  for (const e of items) {
    const gid = groupOf(e, g.key, bounds)
    if (gid === null) continue
    let slot = byId.get(gid.id)
    if (slot === undefined) {
      slot = { gid, items: [] }
      byId.set(gid.id, slot)
    }
    slot.items.push(e)
  }
  const turn = g.dir === 'desc' ? -1 : 1
  const pinnedFirst = (gid: GroupId): boolean => (g.key === 'size' || g.key === 'type') && gid.rank === 0
  const slots = [...byId.values()].sort((a, b) => {
    const pa = pinnedFirst(a.gid)
    const pb = pinnedFirst(b.gid)
    if (pa !== pb) return pa ? -1 : 1
    const c = a.gid.rank - b.gid.rank || collator.compare(a.gid.sub ?? '', b.gid.sub ?? '')
    return c * turn
  })
  return slots.map((s) => ({ id: s.gid.id, label: s.gid.label, items: s.items }))
}

// ---------------------------------------------------------------------------------------------------------------------
// The [분류] menu.
// ---------------------------------------------------------------------------------------------------------------------

const KEY_ID = 'group:'
const DIR_ID = 'gdir:'

/** The [분류] menu: the four keys and (없음), a line, the two directions (dimmed with no grouping); the choice is marked. */
export function groupMenu(g: Grouping): MenuChoice[] {
  return [
    ...GROUP_KEYS.map((key) => ({ id: `${KEY_ID}${key}`, label: GROUP_LABEL[key], enabled: true, mark: key === g.key })),
    { id: 'sep', label: '', enabled: false, separator: true },
    ...SORT_DIRS.map((dir) => ({ id: `${DIR_ID}${dir}`, label: DIR_LABEL[dir], enabled: g.key !== 'none', mark: g.key !== 'none' && dir === g.dir }))
  ]
}

/** The direction a key starts with when it is chosen: the date newest first (as Explorer), the others ascending. */
export function startDir(key: GroupKey): SortDir {
  return key === 'modTime' ? 'desc' : 'asc'
}

/** What a choice of the [분류] menu makes of the grouping: another key starts in its own direction, a direction keeps the key. */
export function groupFromMenu(cur: Grouping, id: string): Grouping | null {
  if (id.startsWith(KEY_ID)) {
    const key = GROUP_KEYS.find((k) => k === id.slice(KEY_ID.length))
    if (key === undefined) return null
    return key === cur.key ? cur : { key, dir: startDir(key) }
  }
  if (id.startsWith(DIR_ID)) {
    const dir = SORT_DIRS.find((d) => d === id.slice(DIR_ID.length))
    return dir === undefined || cur.key === 'none' ? null : { key: cur.key, dir }
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// The flat model: lines of the list or the grid.
// ---------------------------------------------------------------------------------------------------------------------

/** A group's header line: its label, how many items it holds (folded or not), whether it is folded. */
export type HeadLine = { kind: 'head'; id: string; label: string; count: number; folded: boolean }
/** A line of items: one in the list, up to `columns` in the grid; `start` is the index of the first in the shown order. */
export type ItemLine<T> = { kind: 'items'; group: string; items: T[]; start: number }
export type Line<T> = HeadLine | ItemLine<T>

/** The items shown, in the order shown: the groups' items one after the other, folded groups left out. */
export function shownItems<T>(groups: readonly Group<T>[], folded: ReadonlySet<string>): T[] {
  const out: T[] = []
  for (const g of groups) if (!folded.has(g.id)) for (const e of g.items) out.push(e)
  return out
}

/**
 * Where everything stands. `lines`: a header, then (unfolded) the group's items cut into lines of `columns` (a group
 * starts a new line). `tops[i]` / `heights[i]`: line i's place from the top of the lines (the list's own padding not
 * counted). `lineOf[k]`: the line of the k-th shown item; `count`: the shown items.
 */
export type GroupLayout<T> = {
  lines: Line<T>[]
  tops: number[]
  heights: number[]
  lineOf: number[]
  columns: number
  count: number
  height: number
}

export function groupLayout<T>(
  groups: readonly Group<T>[],
  folded: ReadonlySet<string>,
  p: { columns: number; headPx: number; linePx: number }
): GroupLayout<T> {
  const columns = Math.max(1, Math.floor(p.columns))
  const lines: Line<T>[] = []
  const tops: number[] = []
  const heights: number[] = []
  const lineOf: number[] = []
  let y = 0
  let k = 0
  const push = (line: Line<T>, h: number): void => {
    lines.push(line)
    tops.push(y)
    heights.push(h)
    y += h
  }
  for (const g of groups) {
    const isFolded = folded.has(g.id)
    push({ kind: 'head', id: g.id, label: g.label, count: g.items.length, folded: isFolded }, p.headPx)
    if (isFolded) continue
    for (let i = 0; i < g.items.length; i += columns) {
      const items = g.items.slice(i, i + columns)
      for (let j = 0; j < items.length; j++) lineOf.push(lines.length)
      push({ kind: 'items', group: g.id, items, start: k }, p.linePx)
      k += items.length
    }
  }
  return { lines, tops, heights, lineOf, columns, count: k, height: y }
}

/**
 * v13.10 review S3: one layout for the list and everything that reads it (the rectangle each frame, the arrow keys, the
 * scrolling). The function keeps the last answer and gives it again while the groups, the folded set (both by identity)
 * and the numbers are the same, so the layout is made once per change, not once per frame or key.
 */
export function layoutMemo<T>(): (groups: readonly Group<T>[], folded: ReadonlySet<string>, p: { columns: number; headPx: number; linePx: number }) => GroupLayout<T> {
  let last: { groups: readonly Group<T>[]; folded: ReadonlySet<string>; key: string; layout: GroupLayout<T> } | null = null
  return (groups, folded, p) => {
    const key = `${Math.max(1, Math.floor(p.columns))}:${p.headPx}:${p.linePx}`
    if (last !== null && last.groups === groups && last.folded === folded && last.key === key) return last.layout
    const layout = groupLayout(groups, folded, p)
    last = { groups, folded, key, layout }
    return layout
  }
}

/** The items [first, last) of the shown order drawn by the lines [a, b). */
export function itemsInLines<T>(l: GroupLayout<T>, a: number, b: number): [number, number] {
  let first = -1
  let last = -1
  for (let i = Math.max(0, a); i < Math.min(b, l.lines.length); i++) {
    const line = l.lines[i]
    if (line.kind !== 'items') continue
    if (first < 0) first = line.start
    last = line.start + line.items.length
  }
  return first < 0 ? [0, 0] : [first, last]
}

/**
 * The band to scroll into view for the k-th shown item: its line, and the group's header with it when the item is on
 * the group's first line (so that going up to a group shows what group it is).
 */
export function itemBand<T>(l: GroupLayout<T>, k: number): { top: number; height: number } | null {
  const li = l.lineOf[k]
  if (li === undefined) return null
  const before = l.lines[li - 1]
  if (before !== undefined && before.kind === 'head') return { top: l.tops[li - 1], height: l.heights[li - 1] + l.heights[li] }
  return { top: l.tops[li], height: l.heights[li] }
}

/**
 * The item `lines` item lines away from the k-th (negative: up), headers skipped: in the same column, or the last item
 * of a shorter line (as Explorer). Held at the first and the last line.
 */
export function stepLines<T>(l: GroupLayout<T>, k: number, lines: number): number {
  if (l.count === 0) return 0
  const at = Math.min(l.count - 1, Math.max(0, k))
  const li = l.lineOf[at]
  const from = l.lines[li] as ItemLine<T>
  const col = at - from.start
  const dir = lines < 0 ? -1 : 1
  let left = Math.abs(lines)
  let target = li
  for (let i = li + dir; i >= 0 && i < l.lines.length && left > 0; i += dir) {
    if (l.lines[i].kind !== 'items') continue
    target = i
    left--
  }
  const to = l.lines[target] as ItemLine<T>
  return to.start + Math.min(col, to.items.length - 1)
}

type RectLine = { top: number; height: number; start: number; count: number }
const rectCache = new WeakMap<object, { padY: number; lines: RectLine[] }>()

/**
 * The item lines as the rectangle selection takes them: their band in the content (with `padY` above the first) and
 * their items. Kept per layout (review S3): the same layout asked again each frame gives the same array.
 */
export function rectLines<T>(l: GroupLayout<T>, padY: number): RectLine[] {
  const hit = rectCache.get(l)
  if (hit !== undefined && hit.padY === padY) return hit.lines
  const lines = makeRectLines(l, padY)
  rectCache.set(l, { padY, lines })
  return lines
}

function makeRectLines<T>(l: GroupLayout<T>, padY: number): RectLine[] {
  const out: { top: number; height: number; start: number; count: number }[] = []
  l.lines.forEach((line, i) => {
    if (line.kind === 'items') out.push({ top: padY + l.tops[i], height: l.heights[i], start: line.start, count: line.items.length })
  })
  return out
}

/** The folded groups after a press on a group's header: it folds, or unfolds. */
export function toggleFold(folded: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(folded)
  if (!next.delete(id)) next.add(id)
  return next
}

/**
 * v13.11: the folded groups once those holding any of `paths` are unfolded (an item to be selected must be shown); null
 * when none of them is in a folded group.
 */
export function unfoldFor<T extends { path: string }>(groups: readonly Group<T>[], folded: ReadonlySet<string>, paths: readonly string[]): Set<string> | null {
  if (folded.size === 0 || paths.length === 0) return null
  const wanted = new Set(paths)
  const open = groups.filter((g) => folded.has(g.id) && g.items.some((e) => wanted.has(e.path))).map((g) => g.id)
  if (open.length === 0) return null
  const next = new Set(folded)
  for (const id of open) next.delete(id)
  return next
}

/** The header's text for a screen reader and the tooltip: the label, the count, and what a press does. */
export function headTitle(h: HeadLine): string {
  return `${h.label} (${formatCount(h.count)}) — ${h.folded ? '펼치기' : '접기'}`
}
