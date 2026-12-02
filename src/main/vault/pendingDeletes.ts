// Deletes the user asked for wait DELETE_DELAY_MS before they are sent, so they can be taken back: taking one back
// only cancels something that has not been sent yet. The list lives in memory only; quitting drops it.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { overlaps } from './remove'
import type { DeleteOutcome, PendingDelete } from '../../shared/types'

export const DELETE_DELAY_MS = 10_000
const ALREADY_PENDING = '이미 삭제 예정인 항목입니다.'

export type PendingDeletesDeps = {
  /** Sends the delete. Its error message (a refusal at the moment of sending, or rclone's reason) reaches the screen. */
  commit: (d: PendingDelete) => Promise<void>
  delayMs?: number
  now?: () => number
}

function messageOf(e: unknown): string {
  const m = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : e
  return typeof m === 'string' && m !== '' ? m : String(e)
}

/** Emits 'update' with { pending: PendingDelete[]; last?: DeleteOutcome } whenever the list changes or a sent delete ends. */
export class PendingDeletes extends EventEmitter {
  private entries = new Map<string, { d: PendingDelete; timer: ReturnType<typeof setTimeout> }>()
  private delayMs: number
  private now: () => number

  constructor(private deps: PendingDeletesDeps) {
    super()
    this.delayMs = deps.delayMs ?? DELETE_DELAY_MS
    this.now = deps.now ?? (() => Date.now())
  }

  /** Schedules the delete. Throws when the path overlaps one that is already pending. */
  add(o: { path: string; name: string; isDir: boolean }): PendingDelete {
    if ([...this.entries.values()].some((e) => overlaps(e.d.path, o.path))) throw new Error(ALREADY_PENDING)
    const d: PendingDelete = { id: randomUUID(), path: o.path, name: o.name, isDir: o.isDir, commitAt: this.now() + this.delayMs }
    const timer = setTimeout(() => void this.send(d.id), this.delayMs)
    this.entries.set(d.id, { d, timer })
    this.update()
    return { ...d }
  }

  /** Takes a pending delete back. False when there is none with that id (already sent, or never there). */
  undo(id: string): boolean {
    const e = this.entries.get(id)
    if (e) {
      clearTimeout(e.timer)
      this.entries.delete(id)
    }
    this.update()
    return !!e
  }

  list(): PendingDelete[] {
    return [...this.entries.values()].map((e) => ({ ...e.d }))
  }

  /** Drops every pending delete without sending it (the app is quitting). Returns how many. */
  cancelAll(): number {
    const n = this.entries.size
    for (const e of this.entries.values()) clearTimeout(e.timer)
    this.entries.clear()
    this.update()
    return n
  }

  /** The delete leaves the list as it is sent: from then on it can no longer be taken back. */
  private async send(id: string): Promise<void> {
    const e = this.entries.get(id)
    if (!e) return
    this.entries.delete(id)
    const { path, name } = e.d
    let last: DeleteOutcome
    try {
      await this.deps.commit({ ...e.d })
      last = { path, name, ok: true }
    } catch (err) {
      last = { path, name, ok: false, error: messageOf(err) }
    }
    this.update(last)
  }

  private update(last?: DeleteOutcome): void {
    this.emit('update', last ? { pending: this.list(), last } : { pending: this.list() })
  }
}
