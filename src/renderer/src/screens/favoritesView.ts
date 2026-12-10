// What the favourites view of the vault screen shows and says (v13 A6), as pure functions. The favourites live on
// this PC only (favorites.json); nothing here changes the vault.
import { childFolders, folderOptions, folderTrail, itemsIn, type Favorites } from '../../../shared/favorites'
import { menuLabel } from '../../../shared/menuChoices'
import type { FavoriteInfo, SearchHit, ThumbItem, VaultItem } from '../../../shared/types'
import { thumbKind } from '../../../shared/vaultNames'
import { formatCount } from '../format'

export const FAV_ROOT_NAME = '즐겨찾기'
export const FAV_MISSING = '찾을 수 없음'
export const FAV_ADD = '즐겨찾기에 추가'
export const FAV_REMOVE = '즐겨찾기에서 빼기'
export const FAV_TOP = '맨 위'
export const FAV_EMPTY = '즐겨찾기가 비어 있습니다. 보관함에서 항목을 고르고 ☆ 단추나 오른쪽 단추 메뉴의 ‘즐겨찾기에 추가’를 눌러 주세요.'
export const FAV_FOLDER_EMPTY = '이 즐겨찾기 폴더는 비어 있습니다. 항목을 끌어다 놓거나 보관함에서 ‘즐겨찾기에 추가’로 넣을 수 있습니다.'
export const FAV_NEW_FOLDER_TITLE = '새 즐겨찾기 폴더'
export const FAV_RENAME_TITLE = '즐겨찾기 폴더 이름 바꾸기'
export const FAV_DELETE_FOLDER = '즐겨찾기 폴더 지우기'
export const FAV_MOVE_TO = '다른 즐겨찾기 폴더로'
export const FAV_ORIGIN = '원래 위치로 가기'

/** A favourite folder is listed under a path no vault item can have (a vault path never holds a backslash). */
const FAV_PATH = '\\fav\\'
export const favFolderPath = (id: string): string => `${FAV_PATH}${id}`
export const favFolderId = (path: string): string | null => (path.startsWith(FAV_PATH) ? path.slice(FAV_PATH.length) : null)

/**
 * One line of the favourites view, shaped like a search result (it has the folder it is in). `fav`: a folder of the
 * favourites, or a registered vault item. `missing`: the name index holds no such item (it can only be taken out).
 * `known`: its size and date are known (a thumbnail can be asked for).
 */
export type FavRow = SearchHit & { fav: 'folder' | 'item'; missing: boolean; known: boolean }

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

/** The lines of one place of the favourites: its folders, then its registered items (the screen puts them in order). */
export function favRows(f: Favorites, folderId: string | null, info: FavoriteInfo | null): FavRow[] {
  const rows: FavRow[] = childFolders(f, folderId).map((x) => ({
    name: x.name,
    path: favFolderPath(x.id),
    isDir: true,
    size: 0,
    modTime: '',
    folder: '',
    fav: 'folder',
    missing: false,
    known: true
  }))
  for (const i of itemsIn(f, folderId)) {
    const got = info?.items[i.path]
    rows.push({
      name: lastPiece(i.path),
      path: i.path,
      isDir: i.isDir,
      size: got?.size ?? 0,
      modTime: got?.modTime ?? '',
      folder: parentOf(i.path),
      fav: 'item',
      // Without an index nothing is called missing.
      missing: info?.known === true && got === null,
      known: got != null
    })
  }
  return rows
}

/** The vault paths of the registered items in one place (what the index is asked about). */
export function favPaths(f: Favorites, folderId: string | null): string[] {
  return itemsIn(f, folderId).map((i) => i.path)
}

/** The way to a place of the favourites, from their top; null when the folder is gone. */
export function favCrumbs(f: Favorites, folderId: string | null): { id: string | null; name: string }[] | null {
  const trail = folderTrail(f, folderId)
  if (trail === null) return null
  return [{ id: null, name: FAV_ROOT_NAME }, ...trail.map((x) => ({ id: x.id, name: x.name }))]
}

/** The folder above a place of the favourites; undefined at their top (or when the folder is gone). */
export function favParent(f: Favorites, folderId: string | null): string | null | undefined {
  if (folderId === null) return undefined
  return f.folders.find((x) => x.id === folderId)?.parentId
}

/** What picked lines of the favourites view are: its folders (ids), registered paths, and the vault items that can be used. */
export function favPicked(rows: readonly FavRow[]): { folderIds: string[]; paths: string[]; items: VaultItem[]; missing: number } {
  const folderIds: string[] = []
  const paths: string[] = []
  const items: VaultItem[] = []
  let missing = 0
  for (const r of rows) {
    if (r.fav === 'folder') {
      const id = favFolderId(r.path)
      if (id !== null) folderIds.push(id)
      continue
    }
    paths.push(r.path)
    if (r.missing) missing++
    else items.push({ path: r.path, isDir: r.isDir })
  }
  return { folderIds, paths, items, missing }
}

/** Whether the picked vault items are registered: all of them, some, or none. */
export function starState(paths: readonly string[], registered: ReadonlySet<string>): 'all' | 'some' | 'none' {
  let n = 0
  for (const p of paths) if (registered.has(p)) n++
  return n === 0 ? 'none' : n === paths.length ? 'all' : 'some'
}

/** The star button of the command row: what a press does, and what it says. */
export function starButton(paths: readonly string[], registered: ReadonlySet<string>): { remove: boolean; label: string; title: string } {
  const remove = paths.length > 0 && starState(paths, registered) === 'all'
  return remove
    ? { remove, label: FAV_REMOVE, title: `${FAV_REMOVE} (이 PC의 즐겨찾기에서만 빠지고 보관함의 파일은 그대로입니다)` }
    : { remove, label: FAV_ADD, title: `${FAV_ADD} (이 PC에만 저장되고 보관함의 파일은 바뀌지 않습니다)` }
}

/** Where a registration can be put: the top, then every folder of the favourites (without `except` and what is in them). */
export function favTargets(f: Favorites, except: readonly string[] = []): { id: string; label: string }[] {
  const out = [{ id: 'top', label: FAV_TOP }]
  const hidden = new Set(except)
  for (const o of folderOptions(f)) {
    const folder = f.folders.find((x) => x.id === o.id)
    // Listed parents first: a folder under a hidden one is hidden with it.
    if (hidden.has(o.id) || (folder?.parentId != null && hidden.has(folder.parentId))) {
      hidden.add(o.id)
      continue
    }
    out.push({ id: o.id, label: menuLabel(o.label) })
  }
  return out
}

/** The folder id a menu target stands for ('top' is the top: null). */
export const targetFolder = (id: string): string | null => (id === 'top' ? null : id)

/**
 * What deleting folders of the favourites asks first: null when they hold nothing (they go at once). Counts every
 * folder and registration inside them.
 */
export function removeQuestion(f: Favorites, folderIds: readonly string[]): { title: string; lines: string[] } | null {
  const gone = new Set(folderIds)
  for (let grew = true; grew; ) {
    grew = false
    for (const x of f.folders) {
      if (x.parentId !== null && gone.has(x.parentId) && !gone.has(x.id)) {
        gone.add(x.id)
        grew = true
      }
    }
  }
  const inner = gone.size - folderIds.length
  const items = f.items.filter((i) => i.folderId !== null && gone.has(i.folderId)).length
  if (inner === 0 && items === 0) return null
  const holds = [inner > 0 ? `폴더 ${formatCount(inner)}개` : '', items > 0 ? `항목 ${formatCount(items)}개` : ''].filter(Boolean).join('와 ')
  return {
    title: FAV_DELETE_FOLDER,
    lines: [
      `고른 즐겨찾기 폴더 ${formatCount(folderIds.length)}개와 그 안의 ${holds}가 즐겨찾기에서 빠집니다.`,
      '보관함의 파일과 폴더는 지워지지 않고 그대로 있습니다.'
    ]
  }
}

/** The status line of the favourites view. */
export function favCountLine(count: number): string {
  return `즐겨찾기 ${formatCount(count)}개 항목`
}

/** Under the drag ghost while it is over a folder of the favourites it may go into (`dropAt`: that folder's list path). */
export function favDropHint(f: Favorites, dropAt: string | null): string | null {
  const id = dropAt === null ? null : favFolderId(dropAt)
  if (id === null) return null
  const name = id === '' ? FAV_ROOT_NAME : f.folders.find((x) => x.id === id)?.name
  return name === undefined ? null : `→ ‘${name}’ 즐겨찾기 폴더로 옮기기`
}

// ---------------------------------------------------------------------------
// v13.5 F1: the pictures on the tile of a favourites folder
// ---------------------------------------------------------------------------

/** How many pictures a folder's tile shows. */
export const FAV_TILE_MAX = 4
/** How many levels of favourites folders below a folder its tile looks into. */
export const FAV_TILE_LEVELS = 2

const nameOrder = new Intl.Collator('ko', { numeric: true })

/**
 * Where the tile of a favourites folder takes its pictures from, found without asking anyone: `pictures`, the registered
 * files that have a thumbnail (a picture or a video), at most FAV_TILE_MAX of them, and `folders`, registered vault
 * folders (at most FAV_TILE_MAX) whose own first pictures may fill what is left. Its own items come first, then those
 * of its folders (nearest first, FAV_TILE_LEVELS levels, each level's folders and items in name order).
 */
export function favTileSources(f: Favorites, folderId: string): { pictures: string[]; folders: string[] } {
  const pictures: string[] = []
  const folders: string[] = []
  let level: string[] = [folderId]
  for (let depth = 0; depth <= FAV_TILE_LEVELS && level.length > 0; depth++) {
    for (const id of level) {
      const here = itemsIn(f, id)
        .map((i) => ({ i, name: lastPiece(i.path) }))
        .sort((a, b) => nameOrder.compare(a.name, b.name))
      for (const { i, name } of here) {
        if (i.isDir) {
          if (folders.length < FAV_TILE_MAX && !folders.includes(i.path)) folders.push(i.path)
        } else if (pictures.length < FAV_TILE_MAX && thumbKind(name) !== null && !pictures.includes(i.path)) {
          pictures.push(i.path)
        }
      }
    }
    level = level.flatMap((id) => childFolders(f, id).sort((a, b) => nameOrder.compare(a.name, b.name)).map((x) => x.id))
  }
  return { pictures, folders }
}

/** The ids of the favourites folders among the entries (their lines in the list). */
export const favFolderIds = (entries: readonly { path: string }[]): string[] =>
  entries.map((e) => favFolderId(e.path)).filter((id): id is string => id !== null)

/**
 * What the tiles of the favourites folders in view need to know beyond the place's own items: the registered picture
 * files (their size and date, from favorites:info) and the real folders whose previews fill the rest. At most
 * FAV_TILE_MAX of each per folder; nothing already in `have`.
 */
export function favTileNeeds(f: Favorites, folderIds: readonly string[], have: ReadonlySet<string> = new Set()): { paths: string[]; folders: string[] } {
  const paths = new Set<string>()
  const folders = new Set<string>()
  for (const id of folderIds) {
    const s = favTileSources(f, id)
    for (const p of s.pictures) if (!have.has(p)) paths.add(p)
    for (const p of s.folders) folders.add(p)
  }
  return { paths: [...paths], folders: [...folders] }
}

/**
 * The pictures of one favourites folder's tile: its registered picture files that the index knows (an item it knows
 * nothing of is skipped), then the first pictures of its registered real folders (`real`: vault:folderPreviews's
 * answers), at most FAV_TILE_MAX in all, each once. Empty when it holds nothing with a picture.
 */
export function favTilePictures(
  src: { pictures: readonly string[]; folders: readonly string[] },
  info: FavoriteInfo | null,
  real: ReadonlyMap<string, readonly ThumbItem[]>
): ThumbItem[] {
  const out: ThumbItem[] = []
  const seen = new Set<string>()
  const add = (t: ThumbItem): void => {
    if (out.length < FAV_TILE_MAX && !seen.has(t.path)) {
      seen.add(t.path)
      out.push(t)
    }
  }
  for (const p of src.pictures) {
    const got = info?.items[p]
    if (got) add({ path: p, size: got.size, modTime: got.modTime })
  }
  for (const folder of src.folders) for (const t of real.get(folder) ?? []) add(t)
  return out
}

// ---------------------------------------------------------------------------
// v13.5 F2: [옮기기] of the toolbar in the favourites view
// ---------------------------------------------------------------------------

export const FAV_MOVE_TIP = '고른 항목을 다른 즐겨찾기 폴더로 옮깁니다 (보관함의 파일은 그대로입니다)'
export const FAV_MOVE_PICK_FIRST = '옮길 항목을 먼저 고르세요'
export const FAV_MOVE_NO_FOLDER = '옮겨 갈 다른 즐겨찾기 폴더가 없습니다. 먼저 ‘새 폴더’로 만들어 주세요.'

/**
 * The toolbar's [옮기기] in the favourites view: on when something is picked and there is a place to put it (the top or
 * a folder other than the one on display, never a picked folder or one inside it); off with the reason as its title.
 * `targets` are what its menu lists.
 */
export function favMoveButton(
  f: Favorites,
  o: { picked: number; pickedFolderIds: readonly string[]; place: string | null }
): { enabled: boolean; title: string; targets: { id: string; label: string }[] } {
  const targets = favTargets(f, o.pickedFolderIds).filter((t) => targetFolder(t.id) !== o.place)
  if (o.picked === 0) return { enabled: false, title: FAV_MOVE_PICK_FIRST, targets }
  if (targets.length === 0) return { enabled: false, title: FAV_MOVE_NO_FOLDER, targets }
  return { enabled: true, title: FAV_MOVE_TIP, targets }
}
