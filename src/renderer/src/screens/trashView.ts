// What the trash view says (its fixed sentences, the progress and result lines, the question before a restore beside a
// file of the same name) and where its crumbs lead. Pure functions, so they can be tested without a window;
// TrashBrowser.tsx draws them.
import type { DeletedItem, PurgeRequest, PurgeResult, PurgeRunning, RestoreMarker, RestoreResult, TrashCrumb, TrashEntry, TrashRunning } from '../../../shared/types'
import { withEul } from '../../../shared/josa'
import { formatBytes, formatCount, formatDateTime } from '../format'

export const TRASH_BUTTON = '휴지통 보기'
export const TRASH_TITLE = '휴지통 보기'
export const TRASH_BACK = '보관함으로 돌아가기'
export const TRASH_BADGE = '휴지통'
export const RESTORE_BUTTON = '되살리기'
export const RESTORED_MARK = '되살렸습니다'
export const TRASH_LOADING = '휴지통을 읽는 중…'
export const TRASH_EMPTY = '이 폴더에는 휴지통에 있는 파일이 없습니다.'
export const TRASH_NO_DROP = '휴지통 보기에서는 올릴 수 없습니다. ‘보관함으로 돌아가기’를 누른 뒤 올려 주세요.'
export const TRASH_NOTES = [
  'Google Drive 휴지통에 있는 것입니다. 지운 지 30일이 지나면 Google 이 완전히 지웁니다. 언제 지웠는지는 Google 이 알려 주지 않아, 날짜는 파일을 마지막으로 고친 날짜입니다.',
  '되살리면 원래 자리에 사본이 생깁니다. 휴지통의 것은 30일이 될 때까지 남아 저장 공간을 차지합니다.',
  '[완전히 삭제] 로 지운 것은 되살릴 수 없습니다.'
] as const
export const PURGE_BUTTON = '완전히 삭제'
export const RECENT_TITLE = '최근에 앱에서 지운 것'
/** `letter`: the vault's drive as the user knows it ('X:'). */
export const recentNote = (letter: string): string => `탐색기(${letter})에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.`
/** How many lines of what the app deleted lately are shown before [더 보기]. */
export const RECENT_FIRST = 10

export function trashLoadError(reason: string): string {
  return `휴지통을 읽지 못했습니다: ${reason}`
}

/** The vault path of the place the crumbs lead to ('' at the top). The first crumb is the vault itself. */
export function crumbPath(crumbs: TrashCrumb[]): string {
  return crumbs
    .slice(1)
    .map((c) => c.name)
    .join('/')
}

/**
 * The deepest folder on the way that is in the vault now: where the ordinary view goes back to. Everything from the
 * first folder in the trash on is left out (a folder under one in the trash is not in the vault either).
 */
export function liveReturnPath(crumbs: TrashCrumb[]): string {
  const gone = crumbs.findIndex((c) => !c.live)
  return crumbPath(gone < 0 ? crumbs : crumbs.slice(0, gone))
}

/** Every file; a folder only when it is in the trash (a live folder can only be entered). */
export function canRestore(e: TrashEntry): boolean {
  return !e.isDir || !e.live
}

/** The date column: the last change of a file or of a folder in the trash (two trashed folders of one name are told apart by it); a live folder shows none. */
export function entryDate(e: TrashEntry): string {
  return e.isDir && e.live ? '' : formatDateTime(e.modTime)
}

/** The folder that holds `path` ('' = the top of the vault). */
export function parentOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

const placeLabel = (folder: string): string => (folder === '' ? '보관함 맨 위' : folder)

export function recentLine(d: DeletedItem): string {
  return `${d.name} — ${placeLabel(parentOf(d.path))} — ${formatDateTime(d.at)}`
}

/** The first RECENT_FIRST lines (they come newest first) until all are asked for; `more` counts the rest. */
export function recentShown(items: DeletedItem[], all: boolean): { shown: DeletedItem[]; more: number } {
  if (all || items.length <= RECENT_FIRST) return { shown: items, more: 0 }
  return { shown: items.slice(0, RECENT_FIRST), more: items.length - RECENT_FIRST }
}

/** While a folder is restored the count never shows more than the total (the trash can still name new files meanwhile). */
export function runningText(r: TrashRunning): string {
  if (!r.isDir) return `‘${r.name}’ 되살리는 중…`
  const count = r.total !== undefined ? Math.min(r.done ?? 0, r.total) : (r.done ?? 0)
  const done = `‘${r.name}’ 폴더 되살리는 중… 파일 ${formatCount(count)}개`
  return r.total !== undefined ? `${done} / 총 ${formatCount(r.total)}개` : done
}

/**
 * How a restore ended. `o`: what was asked to be restored. `exists` is asked about in a dialog, so it has no line. A
 * 'partial' result that brought back every file it knew of (n of n) reads as done, not as '일부만'.
 */
export function resultText(r: RestoreResult, o: { name: string; isDir: boolean }): string {
  if (r.result === 'exists') return ''
  if (r.result === 'partial') {
    if (r.done >= r.total) return `‘${o.name}’ 폴더를 되살렸습니다 (파일 ${formatCount(r.total)}개).`
    return `‘${o.name}’ 폴더를 일부만 되살렸습니다: 파일 ${formatCount(r.total)}개 중 ${formatCount(r.done)}개.`
  }
  if (o.isDir) return `‘${o.name}’ 폴더를 되살렸습니다 (파일 ${formatCount(r.files)}개).`
  return r.name === o.name ? `${withEul(o.name)} 되살렸습니다.` : `‘${r.name}’ 이름으로 되살렸습니다.`
}

export function failedText(name: string, reason: string): string {
  return `${withEul(name)} 되살리지 못했습니다: ${reason}`
}

export function existsDialog(name: string, suggested: string): { title: string; body: string } {
  return {
    title: `‘${name}’이 이미 있습니다.`,
    body: `같은 이름의 파일이 그 자리에 있습니다. 덮어쓰지 않고 ‘${suggested}’ 이름으로 되살릴 수 있습니다.`
  }
}

export function markerText(m: RestoreMarker): string {
  return `‘${m.name}’ 폴더를 되살리다 멈췄습니다.`
}

// ---- deleting for good (v12.4) ----

/** What can be deleted for good: what can be restored (every file, a folder only when it is in the trash). */
export function canPurge(e: TrashEntry): boolean {
  return canRestore(e)
}

/** The ids a click, a Shift range or a right-click can pick, in the order of the list: a live folder is never one. */
export function purgeOrder(entries: readonly TrashEntry[]): string[] {
  return entries.filter(canPurge).map((e) => e.id)
}

/** The picked lines that are on display and can be deleted for good, in the order of the list. */
export function purgePicked(entries: readonly TrashEntry[], picked: ReadonlySet<string>): TrashEntry[] {
  return entries.filter((e) => picked.has(e.id) && canPurge(e))
}

/** The right-click menu of the trash list. `count`: the lines the delete would take; `locked`: something runs. */
export function trashMenu(count: number, locked: boolean): { id: 'purge'; label: string; enabled: boolean }[] {
  return [{ id: 'purge', label: PURGE_BUTTON, enabled: count > 0 && !locked }]
}

/** The question before a delete for good. `notes`: that folders go with what is in them, or (files alone) how much it is. */
export function purgeDialog(items: readonly { name: string; isDir: boolean; size: number }[]): { title: string; body: string; notes: string[] } {
  const what = items.length === 1 ? withEul(items[0].name) : `${formatCount(items.length)}개를`
  const notes: string[] = []
  if (items.some((i) => i.isDir)) notes.push('폴더는 안에 든 것도 모두 지웁니다.')
  else notes.push(`${items.length === 1 ? '크기' : '크기 합'}: ${formatBytes(items.reduce((sum, i) => sum + i.size, 0))}`)
  return { title: PURGE_BUTTON, body: `${what} 완전히 지웁니다. 되살릴 수 없습니다.`, notes }
}

export function purgingText(r: PurgeRunning): string {
  return r.total > 1 ? `완전히 지우는 중… ${formatCount(Math.min(r.done, r.total))}/${formatCount(r.total)}` : '완전히 지우는 중…'
}

/** The status line after a delete for good: all gone, some gone (with the first reason), none gone. */
export function purgeResult(r: PurgeResult): { tone: 'ok' | 'warn' | 'error'; text: string } {
  const why = r.reason !== undefined ? `: ${r.reason}` : ''
  if (r.failed === 0) return { tone: 'ok', text: `${formatCount(r.done)}개를 완전히 지웠습니다${r.bytes !== undefined ? ` · ${formatBytes(r.bytes)}` : ''}` }
  if (r.done === 0) return { tone: 'error', text: `완전히 지우지 못했습니다${why}` }
  return { tone: 'warn', text: `${formatCount(r.done)}개를 완전히 지웠고 ${formatCount(r.failed)}개는 지우지 못했습니다${why}` }
}

/** What is sent: the folder on display (the last crumb's id, the crumbs' vault path) and its chosen lines. null when there is nothing to send. */
export function purgeRequest(crumbs: readonly TrashCrumb[], items: readonly TrashEntry[]): PurgeRequest | null {
  const here = crumbs[crumbs.length - 1]
  if (!here || items.length === 0) return null
  return { parentId: here.id, dir: crumbPath([...crumbs]), items: items.map((e) => ({ id: e.id, isDir: e.isDir, name: e.name })) }
}
