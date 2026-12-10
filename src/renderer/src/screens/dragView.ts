// Dragging items inside the vault browser to move them (v12.3), as pure functions: which drag is the app's own, what is
// dragged, where it may be dropped, the texts of the status line, and what [되돌리기] asks for. The move itself and
// every rule about it stay in the main process ('vault:move'): a verdict here only lights a folder up or shows the
// no-drop cursor, it never lets anything through.
import type { MoveResult, VaultItem } from '../../../shared/types'
import { formatCount } from '../format'
import { pickOnly, pickedInOrder, type Selection } from './selection'

/**
 * The data type that marks a drag started in the vault list. It carries no paths (what is dragged is kept by the
 * screen); a drag out of Explorer has 'Files' and never this.
 */
export const DRAG_TYPE = 'application/x-cloudvault-items'

/** How long [되돌리기] stays on the status line after a drag moved something. */
export const MOVED_UNDO_MS = 10_000
export const UNDO_BUTTON = '되돌리기'
export const UNDOING = '되돌리는 중…'

/** A drag started in the vault list (its type is readable while it is over the window; its data is not). */
export function isAppDrag(types: readonly string[]): boolean {
  return types.includes(DRAG_TYPE)
}

/** Files dragged in from outside (Explorer): the upload. Never the app's own drag, whatever else it carries. */
export function isFileDrag(types: readonly string[]): boolean {
  return types.includes('Files') && !isAppDrag(types)
}

/**
 * What a drag that starts on the row `path` takes: every picked row when it is one of them (the selection stays), else
 * that row alone, which becomes the selection. `listed` is the rows on display, and gives the order.
 */
export function draggedSet<T extends { path: string }>(sel: Selection, listed: readonly T[], path: string): { items: T[]; sel: Selection } {
  if (sel.picked.has(path)) {
    const items = pickedInOrder(sel, listed)
    if (items.some((i) => i.path === path)) return { items, sel }
  }
  const one = listed.find((e) => e.path === path)
  return one === undefined ? { items: [], sel } : { items: [one], sel: pickOnly(path) }
}

// ---- The drag ghost (v12.4): what follows the mouse, drawn in the page (DragGhost.tsx) so that it shows in a capture. ----

/** What the ghost shows: the first dragged item (its icon or thumbnail, its name); several are a stack with their count. */
export type GhostView = { name: string; isDir: boolean; path: string; stacked: boolean; badge: string | null }

export function ghostView(items: readonly { name: string; isDir: boolean; path: string }[]): GhostView | null {
  const first = items[0]
  if (first === undefined) return null
  const many = items.length >= 2
  return { name: first.name, isDir: first.isDir, path: first.path, stacked: many, badge: many ? formatCount(items.length) : null }
}

/** Under the ghost while it is over a folder it may go into (`target`: that folder, '' the top of the vault). */
export function dropHint(target: string | null): string | null {
  return target === null ? null : `→ ‘${folderShowName(target)}’ 으로 옮기기`
}

export const NO_DROP_MARK = '⊘'

/** On the ghost wherever a drop would do nothing: everywhere but over a lit folder. */
export function ghostMark(target: string | null): string | null {
  return target === null ? NO_DROP_MARK : null
}

/** The rows and tiles that fade while they are dragged. */
export function draggedPaths(items: readonly { path: string }[]): ReadonlySet<string> {
  return new Set(items.map((i) => i.path))
}

/** Where the ghost's top left corner is for a mouse at (x, y): beside the pointer, never under it. */
export const GHOST_OFFSET = { x: 14, y: 12 } as const
export function ghostPlace(x: number, y: number): { x: number; y: number } {
  return { x: x + GHOST_OFFSET.x, y: y + GHOST_OFFSET.y }
}

/** How long the ghost takes to shrink into the folder it was dropped on. */
export const GHOST_FLY_MS = 150
/** Where it shrinks to: the middle of that folder's row, tile or path piece. */
export function flightEnd(box: { left: number; top: number; width: number; height: number }): { x: number; y: number } {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

/**
 * Whether a `dragleave` means the drag left the window (the ghost hides until it is back): no element was entered
 * (`related` false), or the point is on or past an edge of the window.
 */
export function leftWindow(at: { related: boolean; x: number; y: number }, win: { width: number; height: number }): boolean {
  return !at.related || at.x <= 0 || at.y <= 0 || at.x >= win.width || at.y >= win.height
}

/** A search was closed: the line a drop left ('…옮겼습니다 [되돌리기]') and what an undo could not do go with it. */
export function searchClosed(was: boolean, now: boolean): boolean {
  return was && !now
}

const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const lastName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const join = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/**
 * Whether the dragged items may be dropped on `target`: not on a file, not on a dragged folder or inside one, not on
 * the folder they are already in. ('ok' promises nothing: the main process still checks every rule of a move.)
 */
export function dropVerdict(dragged: readonly VaultItem[], target: { path: string; isDir: boolean }): 'ok' | 'no' {
  if (dragged.length === 0 || !target.isDir) return 'no'
  for (const d of dragged) {
    if (parentOf(d.path) === target.path) return 'no'
    if (d.isDir && (target.path === d.path || target.path.startsWith(`${d.path}/`))) return 'no'
  }
  return 'ok'
}

/** Whether a drag may start: not while a move (or its undo) is running, nor while one of the screen's dialogs is open. */
export function dragAllowed(at: { moving: boolean; dialogOpen: boolean }): boolean {
  return !at.moving && !at.dialogOpen
}

/** A folder as the status line names it: its own name; the top of the vault is '보관함'. */
export function folderShowName(path: string): string {
  return path === '' ? '보관함' : lastName(path)
}

/** The status line while a drop is being moved: the count only when there are several. */
export function movingLine(done: number, total: number): string {
  return total >= 2 ? `옮기는 중… ${formatCount(Math.min(done, total))}/${formatCount(total)}` : '옮기는 중…'
}

export function movedLine(count: number, target: string): string {
  return `${formatCount(count)}개를 ‘${folderShowName(target)}’ 폴더로 옮겼습니다`
}

/**
 * The items a move took (review M-1). Files go several at once and in name order, so which items went is not 'the first
 * `moved` of them': the answer names them (`went`, the picked paths that went all the way). Without it: all of them
 * when `moved` is the whole count, else none - [되돌리기] is never offered for a guess.
 */
export function movedItems<T extends { path: string }>(items: readonly T[], r: MoveResult): T[] {
  if (r.went !== undefined) {
    const went = new Set(r.went)
    return items.filter((i) => went.has(i.path))
  }
  return r.moved === items.length ? [...items] : []
}

/** One 'vault:move' call. */
export type MoveCall = { items: VaultItem[]; target: string }

/**
 * What [되돌리기] asks for: the moved items, by the paths they have now (in `target`), back into the folder each came
 * from. One call for each such folder (a move takes the items of one folder), in the order the items were moved.
 */
export function undoPlan(moved: readonly VaultItem[], target: string): MoveCall[] {
  const calls = new Map<string, MoveCall>()
  for (const m of moved) {
    const from = parentOf(m.path)
    let call = calls.get(from)
    if (call === undefined) {
      call = { items: [], target: from }
      calls.set(from, call)
    }
    call.items.push({ path: join(target, lastName(m.path)), isDir: m.isDir })
  }
  return [...calls.values()]
}

export type UndoOutcome = { undone: number; total: number; failed: { name: string; error: string }[] }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * Carries an undo out through `move` (the same 'vault:move' as any move, so every rule holds). A call moves all of its
 * items or, when one of them may not go, none (it throws): then its items are asked for one by one, so that what can go
 * back does and each of the others says why. Never throws.
 */
export async function runUndo(plan: readonly MoveCall[], move: (call: MoveCall) => Promise<MoveResult>): Promise<UndoOutcome> {
  const out: UndoOutcome = { undone: 0, total: plan.reduce((n, c) => n + c.items.length, 0), failed: [] }
  const ask = async (call: MoveCall): Promise<boolean> => {
    try {
      const r = await move(call)
      out.undone += Math.max(0, Math.min(r.moved, call.items.length))
      if (r.failed) out.failed.push(r.failed)
      return true
    } catch (e) {
      if (call.items.length === 1) out.failed.push({ name: lastName(call.items[0].path), error: messageOf(e) })
      return false
    }
  }
  for (const call of plan) {
    if ((await ask(call)) || call.items.length === 1) continue
    for (const item of call.items) await ask({ items: [item], target: call.target })
  }
  return out
}

/** The status line after an undo. */
export function undoLine(o: UndoOutcome): string {
  if (o.failed.length === 0 && o.undone >= o.total) return `${formatCount(o.undone)}개를 원래 자리로 되돌렸습니다`
  const first = o.failed[0]
  const why = first === undefined ? '' : ` 되돌리지 못한 것: ${first.name} — ${first.error}${o.failed.length > 1 ? ` 외 ${formatCount(o.failed.length - 1)}개` : ''}`
  return `${formatCount(o.total)}개 중 ${formatCount(o.undone)}개를 되돌렸습니다.${why}`
}

/** How near (px) an edge of the list the mouse must be for the list to scroll while dragging, and the most it moves per event. */
const EDGE_ZONE_PX = 40
const EDGE_STEP_PX = 24

/**
 * How far (px, negative: up) the list scrolls for one drag-over event with the mouse at `y`, the list reaching from
 * `top` to `bottom`: nothing in the middle or outside it, more the nearer the mouse is to the edge.
 */
export function edgeScrollStep(y: number, top: number, bottom: number): number {
  if (y < top || y > bottom) return 0
  const step = (dist: number): number => (dist > EDGE_ZONE_PX ? 0 : Math.ceil(EDGE_STEP_PX * (1 - dist / EDGE_ZONE_PX)))
  const up = step(y - top)
  return up > 0 ? -up : step(bottom - y)
}
