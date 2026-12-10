// Renaming, moving and deleting several vault items: when a change is refused now, and the texts the screen shows
// for it (pure). Built on delete's rules (remove.ts); names are compared by the pairing rule (pairKey).
import { numbered, pairKey } from '../transfer/names'
import { isVaultPath } from '../transfer/paths'
import { DELETE_REFUSAL, overlapsAny, pendingIndex, refusal, refusalReason, refusalText, type DeleteContext, type PendingIndex } from './remove'
import { ALREADY_PENDING } from './pendingDeletes'
import type { MoveClash, VaultItem } from '../../shared/types'

export type ChangeContext = DeleteContext & { pendingDeletes: readonly { path: string }[] }
export type Problem = { name: string; reason: string }

export const sameNameText = (name: string): string => `같은 이름이 이미 있습니다: ${name}`

export const MOVE_TEXT = {
  selfInside: '자기 자신이나 그 안으로는 옮길 수 없습니다.',
  samePlace: '이미 그 폴더에 있습니다.',
  sameName: (name: string): string => `옮길 곳에 같은 이름이 있습니다: ${name}`,
  noServerMove: '이 보관함에서는 옮기기를 쓸 수 없습니다 (다시 올리게 되므로 하지 않습니다).',
  targetGone: '옮길 폴더를 찾지 못했습니다. 다시 골라 주세요.',
  itemGone: '보관함에서 찾지 못했습니다. 목록을 새로 고쳐 주세요.',
  // v13.1: a move with a choice.
  mergeGone: '합칠 폴더를 찾지 못했습니다. 목록을 새로 고쳐 주세요.',
  // Review S1: one move or rename of the vault at a time; a delete waits for it too.
  running: '옮기기나 이름 바꾸기가 진행 중입니다. 끝난 뒤에 다시 해 주세요.',
  noNumber: (why: string): string => `이름 뒤에 번호를 붙일 수 없습니다. ${why}`,
  // v13.6 M1: a plain move found the new name taken at the moment of the move (rclone left both files as they were).
  takenMeanwhile: '옮기는 사이에 같은 이름이 생겼습니다'
}

const lastName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/** Whether `inner` is `outer` or lies inside it (segment by segment, pairing rule). The root lies inside only the root. */
export function isInside(inner: string, outer: string): boolean {
  const segs = (p: string): string[] => pairKey(p).split('/').filter((s) => s !== '')
  const si = segs(inner)
  const so = segs(outer)
  return so.length <= si.length && so.every((s, i) => s === si[i])
}

/** `paths.some((p) => isInside(inner, p))` through the index: `inner` is, or lies inside, one of the indexed paths. */
function insideAny(index: PendingIndex, inner: string): boolean {
  // An indexed root contains everything (as isInside did: the root lies above every path).
  if (index.hasRoot) return true
  let prefix = ''
  for (const s of pairKey(inner).split('/').filter((x) => x !== '')) {
    prefix = prefix === '' ? s : `${prefix}/${s}`
    if (index.keys.has(prefix)) return true
  }
  return false
}

/** Why `path` may not be renamed or moved now, or null: delete's reasons in their order, then a pending delete. `pending`: the index of ctx.pendingDeletes when the caller checks many paths. */
export function changeRefusal(path: string, ctx: ChangeContext, verb: 'rename' | 'move', pending?: PendingIndex): string | null {
  const reason = refusalReason(path, ctx)
  if (reason !== null) {
    const text = refusalText(reason, ctx.xdrive.letter)
    return verb === 'rename' ? text.replace('지울', '바꿀').replace('지워', '바꿔') : text.replace('지울', '옮길').replace('지워', '옮겨')
  }
  if (overlapsAny(pending ?? pendingIndex(ctx.pendingDeletes.map((d) => d.path)), path)) {
    return `삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 ${verb === 'rename' ? '바꿔' : '옮겨'} 주세요.`
  }
  return null
}

/** Why nothing may be put into `folder` now (it is, or lies inside, a pending delete or a restore), or null. The root always passes. */
export function placeRefusal(folder: string, ctx: Pick<ChangeContext, 'pendingDeletes' | 'restoring'>, use: 'move' | 'mkdir'): string | null {
  if (folder === '') return null
  const where = use === 'move' ? '옮길 곳이 ' : ''
  const after = use === 'move' ? '옮겨' : '만들어'
  if (insideAny(pendingIndex(ctx.pendingDeletes.map((d) => d.path)), folder)) return `${where}삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 ${after} 주세요.`
  if (ctx.restoring != null && isInside(folder, ctx.restoring)) return `${where}휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 ${after} 주세요.`
  return null
}

/** The listed name that pairs (pairKey) with `name`, leaving out the entry named exactly `except`; null when none. */
export function sameNameTaken(entries: readonly { name: string }[], name: string, except?: string): string | null {
  const key = pairKey(name)
  return entries.find((e) => e.name !== except && pairKey(e.name) === key)?.name ?? null
}

/** A non-empty list, each a non-root vault path, all in one folder, duplicates dropped; isDir only when true. Else throws DELETE_REFUSAL.badPath. */
export function vaultItemsOf(raw: unknown): VaultItem[] {
  const bad = (): never => {
    throw new Error(DELETE_REFUSAL.badPath)
  }
  if (!Array.isArray(raw) || raw.length === 0) return bad()
  const items: VaultItem[] = []
  for (const r of raw as unknown[]) {
    const o = typeof r === 'object' && r !== null ? (r as { path?: unknown; isDir?: unknown }) : null
    if (!o || typeof o.path !== 'string' || o.path === '' || !isVaultPath(o.path)) return bad()
    if (items.some((i) => i.path === o.path)) continue
    items.push({ path: o.path, isDir: o.isDir === true })
  }
  const folder = parentOf(items[0].path)
  if (items.some((i) => parentOf(i.path) !== folder)) return bad()
  return items
}

/** Why the items may not go into `target` at all (before looking at each one), or null. */
export function moveTargetRefusal(paths: readonly string[], target: string, ctx: ChangeContext): string | null {
  if (!isVaultPath(target) || paths.length === 0 || paths.some((p) => p === '' || !isVaultPath(p))) return DELETE_REFUSAL.badPath
  const folder = parentOf(paths[0])
  if (paths.some((p) => parentOf(p) !== folder)) return DELETE_REFUSAL.badPath
  if (folder === target) return MOVE_TEXT.samePlace
  return placeRefusal(target, ctx, 'move')
}

/**
 * Items that can not go into `target`, each with its reason. `isDir` null: not found in the vault. `sameName: 'allow'`
 * (a move with a choice, v13.1): a name the target already has is no reason, every other one still is.
 */
export function moveProblems(o: {
  items: readonly { path: string; isDir: boolean | null }[]
  target: string
  targetEntries: readonly { name: string }[]
  ctx: ChangeContext
  sameName?: 'refuse' | 'allow'
}): Problem[] {
  const problems: Problem[] = []
  // Pair key -> the first name that has it, each key computed once (a big move must not be quadratic).
  const taken = new Map<string, string>()
  for (const e of o.targetEntries) {
    const key = pairKey(e.name)
    if (!taken.has(key)) taken.set(key, e.name)
  }
  const targetPieces = o.target.split('/')
  const pending = pendingIndex(o.ctx.pendingDeletes.map((d) => d.path))
  for (const item of o.items) {
    const name = lastName(item.path)
    const refuse = (reason: string): void => {
      problems.push({ name, reason })
    }
    const reason = changeRefusal(item.path, o.ctx, 'move', pending)
    if (reason !== null) {
      refuse(reason)
      continue
    }
    if (item.isDir === null) {
      refuse(MOVE_TEXT.itemGone)
      continue
    }
    if (item.isDir) {
      const pieces = item.path.split('/')
      if (pieces.length <= targetPieces.length && pieces.every((p, i) => p === targetPieces[i])) {
        refuse(MOVE_TEXT.selfInside)
        continue
      }
    }
    if (o.sameName === 'allow') continue
    const key = pairKey(name)
    const clash = taken.get(key)
    if (clash !== undefined) {
      refuse(MOVE_TEXT.sameName(clash))
      continue
    }
    taken.set(key, name)
  }
  return problems
}

/**
 * The picked items whose name (pairing rule) the target already has, or an earlier picked item takes there; each with
 * whether it and the one it meets are folders. Items not found (`isDir` null) are left out: the move refuses them.
 * What the screen asks about before a move (v13.1 B1); the move itself checks everything again.
 */
export function moveClashes(items: readonly { path: string; isDir: boolean | null }[], targetEntries: readonly { name: string; isDir: boolean }[]): MoveClash[] {
  const taken = new Map<string, boolean>()
  for (const e of targetEntries) {
    const key = pairKey(e.name)
    if (!taken.has(key)) taken.set(key, e.isDir)
  }
  const clashes: MoveClash[] = []
  for (const item of items) {
    if (item.isDir === null) continue
    const name = lastName(item.path)
    const key = pairKey(name)
    const takenIsDir = taken.get(key)
    if (takenIsDir === undefined) taken.set(key, item.isDir)
    else clashes.push({ name, isDir: item.isDir, takenIsDir })
  }
  return clashes
}

/** Explorer's way of keeping both: `이름 (n)` for a folder, `이름 (n).ext` for a file (a leading dot starts no extension). */
export function numberedName(name: string, isDir: boolean, n: number): string {
  return isDir ? `${name} (${n})` : numbered(name, n)
}

/** The first numberedName, n = 1, 2 ..., that `taken` (compared by the pairing rule there) does not have. */
export function keepBothName(name: string, isDir: boolean, taken: (name: string) => boolean): string {
  for (let n = 1; ; n++) {
    const next = numberedName(name, isDir, n)
    if (!taken(next)) return next
  }
}

const listed = (problems: readonly Problem[]): string => `${problems[0].name} — ${problems[0].reason}${problems.length > 1 ? ` 외 ${problems.length - 1}개` : ''}`

/** One item asked for: its reason alone; else which could not be moved and how many more. */
export function notMovedText(problems: readonly Problem[], total: number): string {
  if (total === 1) return problems[0].reason
  return notMovedListText(problems)
}

/** Which could not be moved and how many more, whatever was asked for (a problem inside a folder to merge, by its path). */
export function notMovedListText(problems: readonly Problem[]): string {
  return `옮기지 않았습니다. 옮길 수 없는 항목: ${listed(problems)}`
}

/** Items that can not be deleted with the others, each with its reason: delete's refusal, then a pending delete. */
export function manyDeleteProblems(items: readonly { path: string }[], ctx: ChangeContext): Problem[] {
  const problems: Problem[] = []
  const pending = pendingIndex(ctx.pendingDeletes.map((d) => d.path))
  for (const item of items) {
    const reason = refusal(item.path, ctx) ?? (overlapsAny(pending, item.path) ? ALREADY_PENDING : null)
    if (reason !== null) problems.push({ name: lastName(item.path), reason })
  }
  return problems
}

export function notDeletedText(problems: readonly Problem[]): string {
  return `삭제하지 않았습니다. 지울 수 없는 항목: ${listed(problems)}`
}
