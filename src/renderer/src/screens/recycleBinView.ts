// What the 휴지통 screen (v13 bundle C) shows: one flat list like the Windows Recycle Bin. Pure rules; the screen itself
// and its wiring come with part 2.
import { KIND_LABEL, entryKind } from '../../../shared/fileKinds'
import { withEul } from '../../../shared/josa'
import type { BinDeleteResult, BinLine, BinRestoreResult, BinRunning } from '../../../shared/recycleBin'
import { formatBytes, formatCount, formatDateTime } from '../format'

export const BIN_TITLE = '휴지통'
export const BIN_RESTORE = '복원'
export const BIN_PURGE = '완전히 삭제'
export const BIN_EMPTY = '휴지통 비우기'
export const BIN_REFRESH = '새로 고침'
export const BIN_CANCEL = '취소'
export const BIN_NOTHING = '휴지통이 비어 있습니다.'
/** Google Drive gives no time of deletion: only what the app itself deleted has one. */
export const BIN_NO_DATE = ''
/** Shown under the list. */
export const BIN_NOTE = 'Google Drive는 휴지통에 넣은 지 30일이 지난 것을 자동으로 완전히 삭제합니다.'
/** `letter` is the drive as connected ('X:'); null while it is not known. */
export function binDateNote(letter: string | null): string {
  const explorer = letter === null ? '탐색기' : `탐색기(${letter})`
  return `삭제한 날짜는 이 앱에서 지운 것에만 나옵니다. ${explorer}나 Google Drive에서 지운 것은 날짜가 비어 있습니다.`
}
export const BIN_STOP = '멈추기'

export type BinColumn = 'name' | 'folder' | 'deletedAt' | 'size' | 'kind'
export const BIN_COLUMNS: readonly { id: BinColumn; label: string }[] = [
  { id: 'name', label: '이름' },
  { id: 'folder', label: '원래 위치' },
  { id: 'deletedAt', label: '삭제한 날짜' },
  { id: 'size', label: '크기' },
  { id: 'kind', label: '종류' }
]

export type BinSort = { column: BinColumn; dir: 'asc' | 'desc' }
/** The newest delete first. */
export const BIN_DEFAULT_SORT: BinSort = { column: 'deletedAt', dir: 'desc' }

/** The folder a line was deleted from, with the top of the vault shown as 보관함. */
export function binLocation(folder: string): string {
  return folder === '' ? '보관함' : `보관함/${folder}`
}

const kindOf = (l: BinLine): string => KIND_LABEL[entryKind(l)]

export function binCells(l: BinLine): Record<BinColumn, string> {
  return {
    name: l.name,
    folder: binLocation(l.folder),
    deletedAt: l.deletedAt === null ? BIN_NO_DATE : formatDateTime(l.deletedAt),
    size: l.isDir || l.size === null ? '' : formatBytes(l.size),
    kind: kindOf(l)
  }
}

const text = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** A new list in the asked order. A line without the asked value (no date, no size) comes last in either direction; equal ones by name. */
export function binSorted(lines: readonly BinLine[], sort: BinSort): BinLine[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const num = (a: number | null, b: number | null): number => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : sign * (a - b))
  const by: Record<BinColumn, (a: BinLine, b: BinLine) => number> = {
    name: (a, b) => sign * text.compare(a.name, b.name),
    folder: (a, b) => sign * text.compare(a.folder, b.folder),
    deletedAt: (a, b) => num(a.deletedAt, b.deletedAt),
    size: (a, b) => num(a.isDir ? null : a.size, b.isDir ? null : b.size),
    kind: (a, b) => sign * (Number(b.isDir) - Number(a.isDir) || text.compare(kindOf(a), kindOf(b)))
  }
  return [...lines].sort((a, b) => by[sort.column](a, b) || text.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export type BinState = { lines: number; selected: number; loading: boolean; running: boolean }

/** Which buttons can be pressed. */
export function binButtons(s: BinState): { restore: boolean; purge: boolean; empty: boolean; refresh: boolean } {
  const quiet = !s.loading && !s.running
  return { restore: quiet && s.selected > 0, purge: quiet && s.selected > 0, empty: quiet && s.lines > 0, refresh: quiet }
}

/** The Delete key is 완전히 삭제 (it asks first, as the button does); F5 reads the bin again. */
export function binKeyAction(key: string, s: BinState): 'purge' | 'refresh' | null {
  const can = binButtons(s)
  if (key === 'Delete') return can.purge ? 'purge' : null
  if (key === 'F5') return can.refresh ? 'refresh' : null
  return null
}

/** A question before something that can not be undone: the focus rests on 취소. */
export type BinDialog = { title: string; body: string; notes: string[]; confirm: string; cancel: string; focus: 'cancel' | 'confirm' }

/** Said before a folder is restored: Google Drive brings back everything under it. */
export const BIN_FOLDER_RESTORE_NOTE = '폴더는 안에 있던 것이 모두 함께 돌아옵니다. 그 폴더 안에서 따로 지웠던 것도 함께 복원됩니다.'

/** The question before a restore that holds a folder; null when only files are restored (they come back without a question). */
export function binRestoreDialog(items: readonly { name: string; isDir: boolean }[]): BinDialog | null {
  if (!items.some((i) => i.isDir)) return null
  const what = items.length === 1 ? withEul(items[0].name) : `${formatCount(items.length)}개를`
  return { title: BIN_RESTORE, body: `${what} 복원합니다.`, notes: [BIN_FOLDER_RESTORE_NOTE], confirm: BIN_RESTORE, cancel: BIN_CANCEL, focus: 'confirm' }
}

/** The context menu: the same four commands as the row of buttons. */
export function binMenu(s: BinState): { id: 'restore' | 'purge' | 'empty' | 'refresh'; label: string; enabled: boolean }[] {
  const can = binButtons(s)
  return [
    { id: 'restore', label: BIN_RESTORE, enabled: can.restore },
    { id: 'purge', label: BIN_PURGE, enabled: can.purge },
    { id: 'empty', label: BIN_EMPTY, enabled: can.empty },
    { id: 'refresh', label: BIN_REFRESH, enabled: can.refresh }
  ]
}

export function binDeleteDialog(items: readonly { name: string; isDir: boolean }[]): BinDialog {
  const what = items.length === 1 ? withEul(items[0].name) : `${formatCount(items.length)}개를`
  const notes = items.some((i) => i.isDir) ? ['폴더는 안에 든 것도 모두 삭제합니다.'] : []
  return { title: BIN_PURGE, body: `${what} 완전히 삭제합니다. 복원할 수 없습니다.`, notes, confirm: BIN_PURGE, cancel: BIN_CANCEL, focus: 'cancel' }
}

export function binEmptyDialog(lines: number): BinDialog {
  return {
    title: BIN_EMPTY,
    body: `휴지통의 ${formatCount(lines)}개를 모두 완전히 삭제합니다. 복원할 수 없습니다.`,
    notes: ['이 화면에 보이는 것만 삭제합니다. 보관함 밖의 Google Drive 휴지통은 건드리지 않습니다.'],
    confirm: BIN_EMPTY,
    cancel: BIN_CANCEL,
    focus: 'cancel'
  }
}

/** `scanned`: entries read so far. */
export function binLoadingText(scanned: number): string {
  return scanned > 0 ? `휴지통을 읽는 중… ${formatCount(scanned)}개` : '휴지통을 읽는 중…'
}

export function binRunningText(r: BinRunning): string {
  const what = r.kind === 'restore' ? '복원하는 중…' : r.kind === 'delete' ? '완전히 삭제하는 중…' : '휴지통을 비우는 중…'
  return `${what} ${formatCount(r.done)} / ${formatCount(r.total)}`
}

export type BinNotice = { tone: 'ok' | 'warn' | 'error'; text: string }

export function binRestoreText(r: BinRestoreResult): BinNotice {
  const n = r.restored.length
  if (n === 0) return { tone: 'error', text: r.stopped > 0 && r.failed === 0 ? '멈춰서 복원하지 않았습니다.' : `복원하지 못했습니다: ${r.reason ?? ''}`.replace(/: $/, '.') }
  let text: string
  if (n === 1) {
    const one = r.restored[0]
    text = one.renamed ? `같은 이름이 있어 ‘${one.name}’ 이름으로 복원했습니다.` : `${withEul(one.name)} 복원했습니다.`
  } else text = `${formatCount(n)}개를 복원했습니다.`
  const left = r.restored.reduce((sum, x) => sum + x.left, 0)
  if (left > 0) text += ` 그 안에 있던 ${formatCount(left)}개는 아직 휴지통에 있습니다.`
  const doubled = r.restored.reduce((sum, x) => sum + x.renamedUnder, 0)
  if (doubled > 0) text += ` 이름이 겹친 ${formatCount(doubled)}개에는 ‘(복원)’을 붙였습니다.`
  if (r.failed > 0) text += ` ${formatCount(r.failed)}개는 복원하지 못했습니다${r.reason ? `: ${r.reason}` : '.'}`
  if (r.stopped > 0) text += ` 멈춰서 ${formatCount(r.stopped)}개는 그대로 있습니다.`
  return { tone: r.failed > 0 || r.stopped > 0 ? 'warn' : 'ok', text }
}

export function binDeleteText(r: BinDeleteResult): BinNotice {
  const n = r.doneIds.length + r.goneIds.length
  if (n === 0) return { tone: 'error', text: r.stopped > 0 && r.failed === 0 ? '멈춰서 삭제하지 않았습니다.' : `삭제하지 못했습니다: ${r.reason ?? ''}`.replace(/: $/, '.') }
  let text = `${formatCount(n)}개를 완전히 삭제했습니다.`
  if (r.failed > 0) text += ` ${formatCount(r.failed)}개는 삭제하지 못했습니다${r.reason ? `: ${r.reason}` : '.'}`
  if (r.stopped > 0) text += ` 멈춰서 ${formatCount(r.stopped)}개는 그대로 있습니다.`
  return { tone: r.failed > 0 || r.stopped > 0 ? 'warn' : 'ok', text }
}
