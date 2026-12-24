// What the vault screen says about deleting (the question, the undo lines and their small print), which entries it
// hides while their delete is pending, and when it reads the folder on display again. Pure functions, so they can be
// tested without a window; VaultScreen.tsx draws them.
import { withEul } from '../../../shared/josa'
import type { PendingDelete, TransferState, TransferStatus, XDriveState } from '../../../shared/types'
import { formatBytes, formatCount } from '../format'
import { hiddenInsideLine } from './hiddenView'

/** What `vault:deleteInfo` answers: the count is left out when rclone could not give it in time. */
export type DeleteInfo = { files?: number; bytes?: number; trash: boolean }

export const TRASH_NOTE =
  'Google Drive 휴지통으로 옮겨집니다. 30일 뒤 완전히 지워지며, 그때까지는 저장 공간을 계속 차지합니다.'
export const NO_TRASH_NOTE = '완전히 지워지며 되살릴 수 없습니다.'
export const MEGA_NOTE = 'MEGA에 같은 파일이 남아 있으면, ‘새로 추가된 파일 다시 확인’을 할 때 다시 올라옵니다.'

/** The least time between two reads of the folder on display that the screen starts by itself. */
export const MIN_RELOAD_GAP_MS = 2000
/** After the window comes back to the front, the folder is read again only when the last read is older than this. */
const FOCUS_RELOAD_AFTER_MS = 30_000

const FINISHED: readonly TransferStatus[] = ['done', 'failed', 'cancelled']

/** `path` is `folder` or lies inside it, compared segment by segment ('a/b' is inside 'a', 'ab' is not); '' is the top. */
function isAtOrUnder(path: string, folder: string): boolean {
  return path === folder || folder === '' || path.startsWith(`${folder}/`)
}

/** The folder that holds `path` ('' = the top of the vault). */
function parentOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

/** A folder is always confirmed; a file only when deleted things do not go to the trash. */
export function needsConfirm(isDir: boolean, info: DeleteInfo | null): boolean {
  return isDir || info?.trash === false
}

/**
 * The question before a delete. `info` null: where deleted things go is not known yet, and no trash sentence is
 * shown (one shown now could flip when the answer comes). `counting`: a folder's count may still come; once it
 * can not (rclone did not give it in time, or failed), the folder line says it was not counted.
 * `hiddenInside`: how many hidden items the folder holds (they are not on display, so the question tells of them).
 */
export function deleteDialog(
  entry: { name: string; isDir: boolean; size: number },
  info: DeleteInfo | null,
  megaConnected: boolean,
  counting = true,
  hiddenInside = 0
): { title: string; lines: string[] } {
  const { name } = entry
  const notes = info ? deleteNotes(info.trash, megaConnected) : megaConnected ? [MEGA_NOTE] : []
  if (!entry.isDir) {
    return { title: `${withEul(name)} 지울까요?`, lines: [`크기 ${formatBytes(entry.size)}.`, ...notes] }
  }
  const what =
    info?.files !== undefined
      ? `이 폴더와 그 안의 모든 것이 지워집니다: 파일 ${formatCount(info.files)}개, 크기 ${formatBytes(info.bytes)}.`
      : counting
        ? '이 폴더와 그 안의 모든 것이 지워집니다: 세는 중…'
        : '이 폴더와 그 안의 모든 것이 지워집니다 (파일이 많아 개수는 세지 못했습니다).'
  return { title: `‘${name}’ 폴더를 지울까요?`, lines: [what, ...(hiddenInside > 0 ? [hiddenInsideLine(hiddenInside)] : []), ...notes] }
}

/** The small print under the undo lines. */
export function deleteNotes(trash: boolean, megaConnected: boolean): string[] {
  return megaConnected ? [trash ? TRASH_NOTE : NO_TRASH_NOTE, MEGA_NOTE] : [trash ? TRASH_NOTE : NO_TRASH_NOTE]
}

/** The question before deleting several selected items at once. */
export function manyDeleteDialog(
  count: number,
  trash: boolean,
  megaConnected: boolean,
  hiddenInside = 0
): { title: string; lines: string[] } {
  return {
    title: `${formatCount(count)}개 항목을 삭제할까요?`,
    lines: [...(hiddenInside > 0 ? [hiddenInsideLine(hiddenInside)] : []), ...deleteNotes(trash, megaConnected)]
  }
}

export function undoLine(p: PendingDelete, now: number): string {
  if (p.sending) return `‘${p.name}’ 지우는 중…`
  const seconds = Math.max(0, Math.ceil((p.commitAt - now) / 1000))
  return `‘${p.name}’ 삭제 예정 — ${seconds}초 뒤에 지워집니다.`
}

/** What to say when an undo came too late: the delete was already being sent. */
export function undoTooLateText(name: string): string {
  return `‘${name}’ — 이미 지우기 시작해서 되돌릴 수 없습니다.`
}

/** What a delete call added: the entries of the list it answered with that were not in the list from before the call. */
export function addedPending(before: Iterable<string>, list: readonly PendingDelete[]): PendingDelete[] {
  const known = new Set(before)
  return list.filter((p) => !known.has(p.id))
}

/** The latest delete as the screen keeps it: the ids and names it covers, and the toast text once an undo has answered. */
export type LatestDelete = { ids: string[]; names: string[]; result: string | null }

/** The latest delete without one id (an item its own line took back), so a later undo counts only what was pending. */
export function withoutId<T extends LatestDelete>(last: T | null, id: string): T | null {
  if (last === null) return null
  const at = last.ids.indexOf(id)
  if (at < 0) return last
  return { ...last, ids: last.ids.filter((_, i) => i !== at), names: last.names.filter((_, i) => i !== at) }
}

/** What of the latest delete can still be taken back: waiting, not being sent. One pass, with a Set of its ids. */
export function undoableIds(list: readonly PendingDelete[], last: LatestDelete | null): string[] {
  if (last === null || last.result !== null) return []
  const covered = new Set(last.ids)
  return list.filter((p) => !p.sending && covered.has(p.id)).map((p) => p.id)
}

/** The part of an element this needs (a DOM Element has it). */
export type TextTargetLike = { tagName: string; isContentEditable?: boolean; parentElement?: TextTargetLike | null }

/** Whether a key press lands in a text box (or editable content), where Ctrl+Z belongs to the box. */
export function isTextTarget(t: TextTargetLike | null): boolean {
  for (let e = t; e; e = e.parentElement ?? null) {
    const tag = e.tagName.toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.isContentEditable === true) return true
  }
  return false
}

/** The undo toast: what was deleted. */
export function deletedToastText(names: string[]): string {
  return names.length === 1 ? `${withEul(names[0])} 지웠습니다.` : `${formatCount(names.length)}개 항목을 지웠습니다.`
}

export function undoCountdown(seconds: number): string {
  return `${seconds}초 안에 되돌릴 수 있습니다`
}

/** The toast after an undo: how much of the action could be taken back. */
export function undoneText(total: number, undone: number): string {
  if (undone <= 0) return '이미 지워져 되돌리지 못했습니다.'
  return undone >= total ? '되돌렸습니다.' : `${formatCount(total)}개 중 ${formatCount(undone)}개를 되돌렸습니다. 나머지는 이미 지워졌습니다.`
}

export function deleteFailedText(o: { name: string; error?: string }): string {
  return o.error ? `${withEul(o.name)} 지우지 못했습니다: ${o.error}` : `${withEul(o.name)} 지우지 못했습니다.`
}

/**
 * The entries to show: those no pending delete covers (the path itself or a folder above it). Paths are compared
 * as they are (same case, same normalization): they come from the same listing. Linear: the exact paths are a Set,
 * and an entry is looked up under each folder above it only among the pending folders (`isDir: false` is a file).
 */
export function withoutPending<T extends { path: string }>(entries: T[], pending: readonly (Pick<PendingDelete, 'path'> & { isDir?: boolean })[]): T[] {
  if (pending.length === 0) return entries
  const exact = new Set<string>()
  const folders = new Set<string>()
  for (const p of pending) {
    // The top of the vault covers everything.
    if (p.path === '') return []
    exact.add(p.path)
    if (p.isDir !== false) folders.add(p.path)
  }
  const covered = (path: string): boolean => {
    if (exact.has(path)) return true
    if (folders.size === 0) return false
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) if (folders.has(path.slice(0, i))) return true
    return false
  }
  return entries.filter((e) => !covered(e.path))
}

type Seen = { transfers: TransferState | null; xdrive: XDriveState | null }

/**
 * Vault folders whose listing should be read again: what finished between two transfer states and two drive states.
 * Nothing counts as finished against a state that had not arrived yet (`null`): that is only the first answer.
 */
export function changedFolders(prev: Seen, next: Seen): string[] {
  const out = new Set<string>()
  if (prev.transfers && next.transfers) {
    const before = new Map(prev.transfers.batches.map((b) => [b.id, b.status]))
    for (const b of next.transfers.batches) {
      if (b.direction !== 'up' || !FINISHED.includes(b.status)) continue
      const was = before.get(b.id)
      if (was === undefined || !FINISHED.includes(was)) out.add(b.target)
    }
  }
  if (prev.xdrive && next.xdrive) {
    const key = (r: { path: string; at: number; result: string }): string => `${r.result}\n${r.at}\n${r.path}`
    const known = new Set(prev.xdrive.recent.map(key))
    for (const r of next.xdrive.recent) {
      if (r.result === 'uploaded' && !known.has(key(r))) out.add(parentOf(r.path))
    }
  }
  return [...out]
}

export function shouldReload(o: {
  path: string
  changed: string[]
  becameActive: boolean
  focusRegained: boolean
  lastLoadedAt: number
  now: number
}): boolean {
  const since = o.now - o.lastLoadedAt
  if (since < MIN_RELOAD_GAP_MS) return false
  if (o.becameActive) return true
  // An uploaded folder lands inside its target, so a change above the folder on display can change it too.
  if (o.changed.some((c) => isAtOrUnder(c, o.path) || isAtOrUnder(o.path, c))) return true
  return o.focusRegained && since > FOCUS_RELOAD_AFTER_MS
}
