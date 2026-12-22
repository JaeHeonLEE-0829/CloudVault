// v13.5 P: the properties window (속성), as pure functions: what the window is about (one item, several, the folder on
// display, a favourites folder, a favourite that is gone), what main is asked for it, and the lines it shows. Lines
// appear only when known; nothing here waits on anything. PropertiesDialog.tsx draws it.
import { childFolders, folderTrail, itemsIn, type Favorites } from '../../../shared/favorites'
import { KIND_LABEL, type FileKind } from '../../../shared/fileKinds'
import { formatBytes } from '../../../shared/formatBytes'
import { ffmpegImage, thumbKind, xPathOf, xRootOf } from '../../../shared/vaultNames'
import type { IndexStatus, PropertiesTotals, PropertiesView, ThumbItem } from '../../../shared/types'
import { formatCount, formatDateTime } from '../format'
import { typeLabel } from './sortView'

export const PROPS_TITLE = '속성'
export const PROPS_CLOSE = '닫기'
export const PROPS_COPY = '경로 복사'
export const PROPS_COPIED = '복사했습니다'
export const PROPS_REVEAL = '탐색기에서 보기'
export const PROPS_RECEIVED = '받은 폴더 열기'
export const PLACE_TOP = '보관함 맨 위'
export const VAULT_NAME = '보관함'
export const COUNTING = '세는 중…'
export const COUNT_FAILED = '개수를 알아내지 못했습니다'
export const INDEX_BUILDING = '색인을 만드는 중이라 아직 셀 수 없습니다'
export const INDEX_NONE = '색인이 없어 셀 수 없습니다'
export const INDEX_FAILED = '색인을 만들지 못해 셀 수 없습니다'
export const NOT_INDEXED = '색인에 아직 없어 셀 수 없습니다'
export const FAV_NOT_IN_VAULT = '보관함에 없습니다'
export const FAV_LOCAL = '이 PC의 즐겨찾기에만 있는 폴더입니다. 보관함은 바뀌지 않습니다.'

const BACKSLASH = String.fromCharCode(92)

/** One thing the window can be about, as the list showed it (a vault item, with where it is). */
export type PropEntry = {
  path: string
  name: string
  isDir: boolean
  size: number
  modTime: string
  /** The list knows its size and date (a registered favourite the index has not answered for does not). */
  known: boolean
}

/**
 * What the window is about: `item` one vault item (a registered favourite too), `missing` a favourite the vault no longer
 * holds, `favFolder` a folder of the favourites (`id` null: their top), `here` the vault folder on display ('' = the
 * top), `many` several lines of any of these.
 */
export type PropsSubject =
  | { kind: 'item'; entry: PropEntry; starred: boolean; received: string | null }
  | { kind: 'missing'; name: string; path: string }
  | { kind: 'favFolder'; id: string | null; name: string }
  | { kind: 'here'; path: string }
  | { kind: 'many'; entries: PropEntry[]; favFolderIds: string[]; missing: number }

/** A line of the list as far as this module needs it (DirEntry, SearchHit and FavRow all fit). */
export type PropsRow = {
  name: string
  path: string
  isDir: boolean
  size: number
  modTime: string
  fav?: 'folder' | 'item'
  missing?: boolean
  known?: boolean
}

const FAV_PATH = BACKSLASH + 'fav' + BACKSLASH
const favIdOf = (path: string): string | null => (path.startsWith(FAV_PATH) ? path.slice(FAV_PATH.length) : null)
const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}
export const placeLabel = (path: string): string => (path === '' ? PLACE_TOP : path)

/** The name of a place of the favourites ('즐겨찾기' at their top). */
export function favPlaceName(f: Favorites, id: string | null): string {
  if (id === null) return '즐겨찾기'
  return f.folders.find((x) => x.id === id)?.name ?? '즐겨찾기 폴더'
}

/**
 * What the window is about. `rows`: the picked lines (none = the place on display: the folder, or in the favourites their
 * current place). `searching`/`fav`: where the list is. `starred`: the registered vault paths, `receivedOf`: the PC
 * folder an item was downloaded to (null: no record).
 */
export function makeSubject(o: {
  rows: readonly PropsRow[]
  fav: boolean
  searching: boolean
  /** The vault folder on display (the one a search started from). */
  path: string
  favFolder: string | null
  favorites: Favorites
  registered: ReadonlySet<string>
  receivedOf: (path: string) => string | null
}): PropsSubject {
  const { rows } = o
  if (rows.length === 0) return o.fav ? { kind: 'favFolder', id: o.favFolder, name: favPlaceName(o.favorites, o.favFolder) } : { kind: 'here', path: o.path }
  const entryOf = (r: PropsRow): PropEntry => ({
    path: r.path,
    name: r.name,
    isDir: r.isDir,
    size: r.size,
    modTime: r.modTime,
    known: r.known !== false
  })
  if (rows.length === 1) {
    const r = rows[0]
    const id = favIdOf(r.path)
    if (id !== null) return { kind: 'favFolder', id, name: r.name }
    if (r.missing === true) return { kind: 'missing', name: r.name, path: r.path }
    return { kind: 'item', entry: entryOf(r), starred: o.fav || o.registered.has(r.path), received: o.receivedOf(r.path) }
  }
  const entries: PropEntry[] = []
  const favFolderIds: string[] = []
  let missing = 0
  for (const r of rows) {
    const id = favIdOf(r.path)
    if (id !== null) favFolderIds.push(id)
    else if (r.missing === true) missing++
    else entries.push(entryOf(r))
  }
  return { kind: 'many', entries, favFolderIds, missing }
}

// ---------------------------------------------------------------------------
// what is asked
// ---------------------------------------------------------------------------

/** How many paths main takes in one question (it drops the rest). */
// As many as main takes (PROPERTIES_MAX_PATHS in main/index.ts): more than the largest folder of the vault holds, so
// that a "select all" there is counted whole (review S2: 5,000 counted only the first 5,000 and did not say so).
export const PROPS_ASK_MAX = 50000

/** Every registered vault path inside a favourites folder, in it and in the folders below it. */
export function favSubtreeItems(f: Favorites, id: string | null): { path: string; isDir: boolean }[] {
  const out: { path: string; isDir: boolean }[] = []
  const seen = new Set<string | null>()
  const walk = (at: string | null): void => {
    if (seen.has(at)) return
    seen.add(at)
    for (const i of itemsIn(f, at)) out.push({ path: i.path, isDir: i.isDir })
    for (const c of childFolders(f, at)) walk(c.id)
  }
  walk(id)
  return out
}

/** How many folders of the favourites lie below one (all levels). */
export function favSubfolderCount(f: Favorites, id: string | null): number {
  let n = 0
  const walk = (at: string | null, depth: number): void => {
    if (depth > f.folders.length) return
    for (const c of childFolders(f, at)) {
      n++
      walk(c.id, depth + 1)
    }
  }
  walk(id, 0)
  return n
}

/**
 * The vault paths to ask main's `vault:properties` about, or null when nothing needs asking (a file the list already
 * knows; a favourites folder, which the favourites answer by themselves; a missing favourite).
 */
export function mainAsk(s: PropsSubject, f: Favorites): string[] | null {
  switch (s.kind) {
    case 'item':
      return s.entry.isDir || !s.entry.known ? [s.entry.path] : null
    case 'here':
      return [s.path]
    case 'many': {
      const paths = new Set<string>(s.entries.map((e) => e.path))
      for (const id of s.favFolderIds) for (const i of favSubtreeItems(f, id)) paths.add(i.path)
      return paths.size === 0 ? null : [...paths].slice(0, PROPS_ASK_MAX)
    }
    default:
      return null
  }
}

/** The picture whose pixel size is asked: one picture the list knows by size and date; never a video or anything else. */
export function pictureAsk(s: PropsSubject): ThumbItem | null {
  if (s.kind !== 'item') return null
  const e = s.entry
  if (e.isDir || !e.known || e.modTime === '' || thumbKind(e.name) !== 'image' || ffmpegImage(e.name)) return null
  return { path: e.path, size: e.size, modTime: e.modTime }
}

/** What [탐색기에서 보기] does for this window: the item shown in its folder, or the folder opened; null: it has none. */
export function revealAsk(s: PropsSubject): { path: string; open: boolean } | null {
  if (s.kind === 'item') return { path: s.entry.path, open: false }
  if (s.kind === 'here') return { path: s.path, open: true }
  return null
}

/** The title shown over the rows, and which icon goes beside it. */
export function headOf(s: PropsSubject): { name: string; icon: { name: string; isDir: boolean } | null } {
  switch (s.kind) {
    case 'item':
      return { name: s.entry.name, icon: { name: s.entry.name, isDir: s.entry.isDir } }
    case 'missing':
      return { name: s.name, icon: { name: s.name, isDir: false } }
    case 'favFolder':
      return { name: s.name, icon: { name: s.name, isDir: true } }
    case 'here':
      return { name: s.path === '' ? VAULT_NAME : lastPiece(s.path), icon: { name: '', isDir: true } }
    case 'many': {
      const n = s.entries.length + s.favFolderIds.length + s.missing
      return { name: `고른 항목 ${formatCount(n)}개`, icon: null }
    }
  }
}

// ---------------------------------------------------------------------------
// the lines
// ---------------------------------------------------------------------------

export type PropRow = {
  id: string
  label: string
  value: string
  /** A small button beside the value: copies `copy` / opens the folder it was downloaded to. */
  copy?: string
  received?: string
  /** A quieter line under the value. */
  note?: string
}

/** What main said (or has not yet) for the numbers. */
export type MainAnswer = { state: 'idle' } | { state: 'loading' } | { state: 'error' } | { state: 'done'; view: PropertiesView }

export type PropsData = {
  favorites: Favorites
  /** The vault's drive as the user knows it ('X:'), null while not known. */
  letter: string | null
  mounted: boolean
  main: MainAnswer
  /** The pixel size of the one picture, once main answered; null: none (not asked, not known, or not a picture). */
  size: { width: number; height: number } | null
}

export const exactBytes = (n: number): string => `${formatBytes(n)} (${formatCount(n)} 바이트)`

/** The path of an item on the drive ('X:\사진\a.jpg') when the drive is connected and shows it, else its vault path. */
export function pathLine(letter: string | null, mounted: boolean, vaultPath: string): { label: string; value: string } {
  if (mounted && letter !== null) {
    const x = vaultPath === '' ? xRootOf(letter) : xPathOf(letter, vaultPath)
    if (x !== null) return { label: '드라이브 경로', value: x }
  }
  return { label: '보관함 경로', value: vaultPath === '' ? VAULT_NAME : vaultPath }
}

const KIND_ORDER: readonly FileKind[] = ['image', 'video', 'audio', 'document', 'text', 'archive', 'app', 'unknown']

/** '사진 12 · 동영상 3': only the kinds that occur; '' when no file is counted. */
export function kindsText(kinds: Partial<Record<FileKind, number>>): string {
  return KIND_ORDER.filter((k) => (kinds[k] ?? 0) > 0)
    .map((k) => `${k === 'unknown' ? '기타' : KIND_LABEL[k]} ${formatCount(kinds[k])}`)
    .join(' · ')
}

/** 'when the numbers rest on': the index's build time, null while there is none to name. */
export function indexBasis(index: IndexStatus): string | null {
  const at = index.state === 'ready' ? index.builtAt : index.state === 'building' || index.state === 'failed' ? (index.has?.builtAt ?? null) : null
  if (at === null) return null
  const when = formatDateTime(at)
  if (when === '') return null
  if (index.state === 'ready') return `색인 기준 · ${when}`
  return `색인 기준 · ${when} (${index.state === 'failed' ? '색인을 다시 만들지 못했습니다' : '색인을 다시 만드는 중'})`
}

/** Why there are no numbers: the index is being built, is missing or failed (null when there is one to count from). */
function whyNoCount(v: PropertiesView): string | null {
  if (v.totals !== null) return null
  return v.index.state === 'building' ? INDEX_BUILDING : v.index.state === 'failed' ? INDEX_FAILED : INDEX_NONE
}

/** '파일 12개 · 폴더 3개'. */
export const countsText = (files: number, folders: number): string => `파일 ${formatCount(files)}개 · 폴더 ${formatCount(folders)}개`

/** The lines about what is inside (a folder, a folder on display): counts, total size and kinds from the index. */
function insideRows(d: PropsData, empty: string): PropRow[] {
  if (d.main.state === 'idle') return []
  if (d.main.state === 'loading') return [{ id: 'inside', label: '들어 있는 것', value: COUNTING }]
  if (d.main.state === 'error') return [{ id: 'inside', label: '들어 있는 것', value: COUNT_FAILED }]
  const v = d.main.view
  const why = whyNoCount(v)
  if (why !== null) return [{ id: 'inside', label: '들어 있는 것', value: why }]
  const t = v.totals as PropertiesTotals
  if (t.unknown > 0) return [{ id: 'inside', label: '들어 있는 것', value: NOT_INDEXED }]
  const basis = indexBasis(v.index)
  const rows: PropRow[] = [{ id: 'inside', label: '들어 있는 것', value: t.files + t.folders === 0 ? empty : countsText(t.files, t.folders), ...(basis ? { note: basis } : {}) }]
  if (t.files > 0) rows.push({ id: 'total', label: '합계 크기', value: exactBytes(t.bytes) })
  const kinds = kindsText(t.kinds)
  if (kinds !== '') rows.push({ id: 'kinds', label: '종류별', value: kinds })
  return rows
}

/** What the registrations of a favourites folder come to, for its lines. */
export function favCounts(f: Favorites, id: string | null): { files: number; folders: number; subfolders: number } {
  const items = favSubtreeItems(f, id)
  return { files: items.filter((i) => !i.isDir).length, folders: items.filter((i) => i.isDir).length, subfolders: favSubfolderCount(f, id) }
}

/** The lines under the title. */
export function propertiesRows(s: PropsSubject, d: PropsData): PropRow[] {
  switch (s.kind) {
    case 'item':
      return itemRows(s, d)
    case 'missing':
      return [
        { id: 'type', label: '종류', value: '즐겨찾기 항목' },
        { id: 'path', label: '등록된 경로', value: s.path, copy: s.path },
        { id: 'state', label: '상태', value: FAV_NOT_IN_VAULT }
      ]
    case 'favFolder': {
      const c = favCounts(d.favorites, s.id)
      const trail = s.id === null ? null : folderTrail(d.favorites, s.id)
      const rows: PropRow[] = [{ id: 'type', label: '종류', value: s.id === null ? '즐겨찾기 맨 위' : '즐겨찾기 폴더' }]
      if (trail !== null && trail.length > 0) {
        const up = trail.slice(0, -1).map((x) => x.name)
        rows.push({ id: 'place', label: '위치', value: ['즐겨찾기', ...up].join(' › ') })
      }
      const holds = c.files + c.folders === 0 ? '아직 비어 있습니다' : countsText(c.files, c.folders)
      rows.push({ id: 'inside', label: '등록된 것', value: holds, ...(c.subfolders > 0 ? { note: `안쪽 즐겨찾기 폴더 ${formatCount(c.subfolders)}개의 것도 합했습니다` } : {}) })
      rows.push({ id: 'note', label: '', value: FAV_LOCAL })
      return rows
    }
    case 'here': {
      const p = pathLine(d.letter, d.mounted, s.path)
      const rows: PropRow[] = [{ id: 'type', label: '종류', value: '폴더' }]
      if (s.path !== '') rows.push({ id: 'place', label: '위치', value: placeLabel(parentOf(s.path)) })
      rows.push({ id: 'path', label: p.label, value: p.value, copy: p.value })
      return [...rows, ...insideRows(d, '비어 있습니다')]
    }
    case 'many':
      return manyRows(s, d)
  }
}

function itemRows(s: Extract<PropsSubject, { kind: 'item' }>, d: PropsData): PropRow[] {
  const e = s.entry
  const rows: PropRow[] = [{ id: 'type', label: '종류', value: typeLabel(e) }]
  rows.push({ id: 'place', label: '위치', value: placeLabel(parentOf(e.path)) })
  const p = pathLine(d.letter, d.mounted, e.path)
  rows.push({ id: 'path', label: p.label, value: p.value, copy: p.value })
  // The list's own numbers; a favourite it knows nothing of takes them from the index when main has answered.
  let size = e.known ? e.size : null
  let when = e.known ? e.modTime : ''
  if (!e.known && d.main.state === 'done') {
    const got = d.main.view.items[e.path]
    if (got) {
      size = got.size
      when = got.modTime
    }
  }
  if (!e.isDir && size !== null) rows.push({ id: 'size', label: '크기', value: exactBytes(size) })
  const date = formatDateTime(when)
  if (date !== '') rows.push({ id: 'date', label: '수정한 날짜', value: date })
  if (d.size !== null) rows.push({ id: 'pixels', label: '해상도', value: `${formatCount(d.size.width)} × ${formatCount(d.size.height)} 픽셀` })
  if (e.isDir) rows.push(...insideRows(d, '비어 있습니다'))
  rows.push({ id: 'star', label: '즐겨찾기', value: s.starred ? '있음' : '없음' })
  if (s.received !== null) rows.push({ id: 'received', label: '받은 곳', value: s.received, received: e.path })
  return rows
}

function manyRows(s: Extract<PropsSubject, { kind: 'many' }>, d: PropsData): PropRow[] {
  const files = s.entries.filter((e) => !e.isDir).length
  const folders = s.entries.filter((e) => e.isDir).length
  const parts = [countsText(files, folders)]
  if (s.favFolderIds.length > 0) parts.push(`즐겨찾기 폴더 ${formatCount(s.favFolderIds.length)}개`)
  if (s.missing > 0) parts.push(`보관함에 없는 것 ${formatCount(s.missing)}개`)
  const rows: PropRow[] = [{ id: 'picked', label: '고른 것', value: parts.join(' · ') }]
  // The common place of the vault items among them.
  if (s.entries.length > 0) {
    const places = [...new Set(s.entries.map((e) => parentOf(e.path)))]
    const value = places.length === 1 ? placeLabel(places[0]) : `여러 위치 (${formatCount(places.length)}곳)`
    rows.push({ id: 'place', label: '위치', value })
  }
  if (d.main.state === 'idle') return rows
  if (d.main.state === 'loading') return [...rows, { id: 'total', label: '합계 크기', value: COUNTING }]
  if (d.main.state === 'error') return [...rows, { id: 'total', label: '합계 크기', value: COUNT_FAILED }]
  const v = d.main.view
  const why = whyNoCount(v)
  if (why !== null) return [...rows, { id: 'total', label: '합계 크기', value: why }]
  const t = v.totals as PropertiesTotals
  const basis = indexBasis(v.index)
  rows.push({ id: 'total', label: '합계 크기', value: `${exactBytes(t.bytes)} · 폴더 안의 것 포함`, ...(basis ? { note: basis } : {}) })
  // With a folder among them the whole is more than the picks: said apart.
  if (t.picked.folders > 0 || s.favFolderIds.length > 0) {
    rows.push({ id: 'inside', label: '폴더 안 포함', value: countsText(t.files, t.folders + t.picked.folders) })
  }
  const kinds = kindsText(t.kinds)
  if (kinds !== '') rows.push({ id: 'kinds', label: '종류별', value: kinds })
  if (t.unknown > 0) rows.push({ id: 'unknown', label: '', value: `색인에 아직 없는 ${formatCount(t.unknown)}개는 세지 못했습니다` })
  return rows
}
