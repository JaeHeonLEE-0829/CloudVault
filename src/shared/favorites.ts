// Favourites (v13 A6): vault items the user wants at hand, sorted into folders of their own. Kept in favorites.json on
// this PC only; nothing here ever changes the vault. The folders are virtual (they exist only in this file) and may
// nest. An item is registered once, by its vault path.
//
// Pure rules: every change takes the state and gives a new one (the same object when nothing changed), or throws one
// of FAV_TEXT. No text holds a name or a path: these errors reach app.log.

export type FavFolder = { id: string; name: string; parentId: string | null }
/** `at`: when it was registered (epoch ms). `folderId` null: at the top of the favourites. */
export type FavItem = { path: string; isDir: boolean; folderId: string | null; at: number }
/** The content of favorites.json. */
export type Favorites = { version: 1; folders: FavFolder[]; items: FavItem[] }

export const EMPTY_FAVORITES: Favorites = { version: 1, folders: [], items: [] }

/** How deep favourite folders nest (a folder of the top is at depth 1). */
export const FAV_MAX_DEPTH = 8
export const FAV_MAX_FOLDERS = 500
export const FAV_MAX_ITEMS = 5000
export const FAV_NAME_MAX = 60

export const FAV_TEXT = {
  nameEmpty: '폴더 이름을 입력해 주세요.',
  nameLong: `폴더 이름은 ${FAV_NAME_MAX}자를 넘을 수 없습니다.`,
  nameBad: '폴더 이름에 쓸 수 없는 문자가 있습니다.',
  sameName: '이 자리에 같은 이름의 즐겨찾기 폴더가 이미 있습니다.',
  tooDeep: `즐겨찾기 폴더는 ${FAV_MAX_DEPTH}단계까지만 만들 수 있습니다.`,
  intoItself: '폴더를 자기 자신이나 그 안의 폴더로 옮길 수 없습니다.',
  noFolder: '즐겨찾기 폴더를 찾지 못했습니다. 이미 지워졌을 수 있습니다.',
  badItem: '즐겨찾기에 넣을 수 없는 항목입니다.',
  tooMany: `즐겨찾기에는 ${FAV_MAX_ITEMS.toLocaleString('en-US')}개까지 넣을 수 있습니다.`,
  tooManyFolders: `즐겨찾기 폴더는 ${FAV_MAX_FOLDERS}개까지 만들 수 있습니다.`
} as const

/** Said wherever favourites are changed: they live on this PC and leave the vault as it is. */
export const FAV_LOCAL_NOTE = '즐겨찾기는 이 PC에만 저장되며, 보관함의 파일은 바뀌지 않습니다.'

const collator = new Intl.Collator('ko', { numeric: true })
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

function folderOf(f: Favorites, id: string): FavFolder | undefined {
  return f.folders.find((x) => x.id === id)
}

/** Throws unless `id` is the top (null) or a folder that is there. */
function mustBePlace(f: Favorites, id: string | null): void {
  if (id !== null && folderOf(f, id) === undefined) throw new Error(FAV_TEXT.noFolder)
}

/** The trimmed name, or throws why it can not be one. */
function checkedName(name: string): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (n === '') throw new Error(FAV_TEXT.nameEmpty)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) throw new Error(FAV_TEXT.nameBad)
  if ([...n].length > FAV_NAME_MAX) throw new Error(FAV_TEXT.nameLong)
  return n
}

/** How deep a place is: 0 for the top, 1 for a folder of the top. (A folder that is not there counts as the top.) */
export function depthOf(f: Favorites, id: string | null): number {
  let depth = 0
  // Never more steps than there are folders: a stored ring can not hold this up.
  for (let at = id, left = f.folders.length; at !== null && left >= 0; left--) {
    const folder = folderOf(f, at)
    if (folder === undefined) break
    depth++
    at = folder.parentId
  }
  return depth
}

/** How many levels of folders lie below a folder (0: it holds no folder). */
function heightOf(f: Favorites, id: string, left = f.folders.length): number {
  if (left <= 0) return 0
  let height = 0
  for (const child of f.folders) if (child.parentId === id) height = Math.max(height, 1 + heightOf(f, child.id, left - 1))
  return height
}

/** `id` and every folder below it. */
function withDescendants(f: Favorites, ids: readonly string[]): Set<string> {
  const out = new Set<string>(ids.filter((id) => folderOf(f, id) !== undefined))
  for (let grew = true; grew; ) {
    grew = false
    for (const folder of f.folders) {
      if (folder.parentId !== null && out.has(folder.parentId) && !out.has(folder.id)) {
        out.add(folder.id)
        grew = true
      }
    }
  }
  return out
}

/** The folders directly in a place, in the order they were made. */
export function childFolders(f: Favorites, parentId: string | null): FavFolder[] {
  return f.folders.filter((x) => x.parentId === parentId)
}

/** The registrations directly in a place, in the order they were added. */
export function itemsIn(f: Favorites, folderId: string | null): FavItem[] {
  return f.items.filter((i) => i.folderId === folderId)
}

/** Every registered vault path. */
export function registeredPaths(f: Favorites): Set<string> {
  return new Set(f.items.map((i) => i.path))
}

/** The folders from the top down to `id` (itself last); [] for the top; null when `id` is not there. */
export function folderTrail(f: Favorites, id: string | null): FavFolder[] | null {
  const trail: FavFolder[] = []
  for (let at = id, left = f.folders.length; at !== null; left--) {
    const folder = folderOf(f, at)
    if (folder === undefined || left < 0) return null
    trail.unshift(folder)
    at = folder.parentId
  }
  return trail
}

/**
 * Every folder, for a menu that asks where to put something: a folder before the folders in it, names in order, each
 * with the way to it ('여행 › 2024') and its depth.
 */
export function folderOptions(f: Favorites): { id: string; label: string; depth: number }[] {
  const out: { id: string; label: string; depth: number }[] = []
  const walk = (parentId: string | null, lead: string, depth: number): void => {
    if (depth > f.folders.length + 1) return
    for (const folder of childFolders(f, parentId).sort((a, b) => collator.compare(a.name, b.name))) {
      const label = lead === '' ? folder.name : `${lead} › ${folder.name}`
      out.push({ id: folder.id, label, depth })
      walk(folder.id, label, depth + 1)
    }
  }
  walk(null, '', 1)
  return out
}

/**
 * Registers items in a place (null: the top). One that is registered already moves there and keeps its time; when
 * nothing changes the same object comes back.
 */
export function addItems(f: Favorites, items: readonly { path: string; isDir: boolean }[], folderId: string | null, now: number): Favorites {
  mustBePlace(f, folderId)
  for (const i of items) if (typeof i.path !== 'string' || i.path === '' || typeof i.isDir !== 'boolean') throw new Error(FAV_TEXT.badItem)
  const known = new Map(f.items.map((i) => [i.path, i]))
  const wanted = new Map(items.map((i) => [i.path, i]))
  let fresh = 0
  for (const path of wanted.keys()) if (!known.has(path)) fresh++
  if (f.items.length + fresh > FAV_MAX_ITEMS) throw new Error(FAV_TEXT.tooMany)
  let changed = fresh > 0
  const next = f.items.map((i) => {
    if (!wanted.has(i.path) || i.folderId === folderId) return i
    changed = true
    return { ...i, folderId }
  })
  if (!changed) return f
  for (const [path, i] of wanted) if (!known.has(path)) next.push({ path, isDir: i.isDir, folderId, at: now })
  return { ...f, items: next }
}

/** Takes registrations away by their vault paths. */
export function removeItems(f: Favorites, paths: readonly string[]): Favorites {
  const gone = new Set(paths)
  const items = f.items.filter((i) => !gone.has(i.path))
  return items.length === f.items.length ? f : { ...f, items }
}

/** Throws when a folder named like `name` (letter case aside) is already directly in `parentId`; `except` is the folder itself. */
function mustBeFreeName(f: Favorites, parentId: string | null, name: string, except?: string): void {
  if (f.folders.some((x) => x.parentId === parentId && x.id !== except && sameName(x.name, name))) throw new Error(FAV_TEXT.sameName)
}

/** Makes a folder in a place. `id` is given by the caller (a new one, never one in use). */
export function newFolder(f: Favorites, parentId: string | null, name: string, id: string): Favorites {
  mustBePlace(f, parentId)
  if (typeof id !== 'string' || id === '' || folderOf(f, id) !== undefined) throw new Error(FAV_TEXT.noFolder)
  const n = checkedName(name)
  if (f.folders.length >= FAV_MAX_FOLDERS) throw new Error(FAV_TEXT.tooManyFolders)
  if (depthOf(f, parentId) + 1 > FAV_MAX_DEPTH) throw new Error(FAV_TEXT.tooDeep)
  mustBeFreeName(f, parentId, n)
  return { ...f, folders: [...f.folders, { id, name: n, parentId }] }
}

export function renameFolder(f: Favorites, id: string, name: string): Favorites {
  const folder = folderOf(f, id)
  if (folder === undefined) throw new Error(FAV_TEXT.noFolder)
  const n = checkedName(name)
  if (n === folder.name) return f
  mustBeFreeName(f, folder.parentId, n, id)
  return { ...f, folders: f.folders.map((x) => (x.id === id ? { ...x, name: n } : x)) }
}

/** Deletes folders with the folders in them and every registration in any of those. The vault is not touched. */
export function removeFolders(f: Favorites, ids: readonly string[]): Favorites {
  const gone = withDescendants(f, ids)
  if (gone.size === 0) return f
  return {
    ...f,
    folders: f.folders.filter((x) => !gone.has(x.id)),
    items: f.items.filter((i) => i.folderId === null || !gone.has(i.folderId))
  }
}

/**
 * Moves registrations (by path) and folders (by id) into a place (null: the top). A folder can not go into itself or
 * below itself, nor where a folder of its name is, nor where it would nest too deep. Nothing moves unless all can.
 */
export function moveEntries(f: Favorites, o: { paths: readonly string[]; folderIds: readonly string[]; to: string | null }): Favorites {
  mustBePlace(f, o.to)
  const moving = o.folderIds.map((id) => folderOf(f, id)).filter((x): x is FavFolder => x !== undefined)
  if (o.to !== null && withDescendants(f, moving.map((x) => x.id)).has(o.to)) throw new Error(FAV_TEXT.intoItself)
  const movingFolders = moving.filter((x) => x.parentId !== o.to)
  const base = depthOf(f, o.to)
  for (const folder of movingFolders) {
    if (base + 1 + heightOf(f, folder.id) > FAV_MAX_DEPTH) throw new Error(FAV_TEXT.tooDeep)
    mustBeFreeName(f, o.to, folder.name, folder.id)
  }
  // Two of the moved folders may bear one name, too.
  for (let i = 0; i < movingFolders.length; i++) {
    for (let j = i + 1; j < movingFolders.length; j++) if (sameName(movingFolders[i].name, movingFolders[j].name)) throw new Error(FAV_TEXT.sameName)
  }
  const paths = new Set(o.paths)
  const ids = new Set(movingFolders.map((x) => x.id))
  const itemMoves = f.items.some((i) => paths.has(i.path) && i.folderId !== o.to)
  if (!itemMoves && ids.size === 0) return f
  return {
    ...f,
    folders: ids.size === 0 ? f.folders : f.folders.map((x) => (ids.has(x.id) ? { ...x, parentId: o.to } : x)),
    items: itemMoves ? f.items.map((i) => (paths.has(i.path) && i.folderId !== o.to ? { ...i, folderId: o.to } : i)) : f.items
  }
}

/**
 * The app moved or renamed a vault item from `from` to `to`: its registration, and every registration under a moved
 * folder, follows. A registration already at a new path gives way to the one that moved there.
 */
export function applyVaultMove(f: Favorites, from: string, to: string): Favorites {
  if (from === to || from === '') return f
  const prefix = `${from}/`
  const moved = new Map<string, string>()
  for (const i of f.items) {
    if (i.path === from) moved.set(i.path, to)
    else if (i.path.startsWith(prefix)) moved.set(i.path, `${to}/${i.path.slice(prefix.length)}`)
  }
  if (moved.size === 0) return f
  const landed = new Set(moved.values())
  const items: FavItem[] = []
  for (const i of f.items) {
    const next = moved.get(i.path)
    if (next !== undefined) items.push({ ...i, path: next })
    else if (!landed.has(i.path)) items.push(i)
  }
  return { ...f, items }
}

/**
 * Reads the content of favorites.json. Anything that is not such a file is an empty one; a broken entry is dropped,
 * a second entry of one id or path too; what points at a folder that is not there comes to the top, and so does every
 * folder of a ring.
 */
export function parseFavorites(raw: unknown): Favorites {
  const r = raw as { version?: unknown; folders?: unknown; items?: unknown } | null | undefined
  if (!r || typeof r !== 'object' || r.version !== 1 || !Array.isArray(r.folders) || !Array.isArray(r.items)) return EMPTY_FAVORITES
  const folders: FavFolder[] = []
  const ids = new Set<string>()
  for (const x of r.folders as unknown[]) {
    const v = x as Partial<FavFolder> | null
    if (!v || typeof v !== 'object' || typeof v.id !== 'string' || v.id === '' || ids.has(v.id)) continue
    if (typeof v.name !== 'string' || v.name.trim() === '') continue
    ids.add(v.id)
    folders.push({ id: v.id, name: v.name.trim(), parentId: typeof v.parentId === 'string' ? v.parentId : null })
  }
  const parentOf = new Map(folders.map((x) => [x.id, x.parentId]))
  const inRing = (id: string): boolean => {
    let at = parentOf.get(id) ?? null
    for (let left = folders.length; at !== null && left > 0; left--) {
      if (at === id) return true
      at = parentOf.get(at) ?? null
    }
    return false
  }
  const ring = new Set(folders.filter((x) => inRing(x.id)).map((x) => x.id))
  for (const folder of folders) {
    if (folder.parentId !== null && (!ids.has(folder.parentId) || ring.has(folder.id))) folder.parentId = null
  }
  const items: FavItem[] = []
  const paths = new Set<string>()
  for (const x of r.items as unknown[]) {
    const v = x as Partial<FavItem> | null
    if (!v || typeof v !== 'object' || typeof v.path !== 'string' || v.path === '' || paths.has(v.path)) continue
    if (typeof v.isDir !== 'boolean') continue
    paths.add(v.path)
    items.push({
      path: v.path,
      isDir: v.isDir,
      folderId: typeof v.folderId === 'string' && ids.has(v.folderId) ? v.folderId : null,
      at: typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0
    })
  }
  return { version: 1, folders, items }
}
