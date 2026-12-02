// Deletes the user asked for wait DELETE_DELAY_MS before they are sent, so they can be taken back: taking one back
// only cancels something that has not been sent yet. Once sent, a delete stays in the list, marked `sending`, until
// its outcome, so the screen never offers to take back what can no longer be taken back. The list lives in memory
// only; quitting drops what has not been sent.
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

type Entry = { d: PendingDelete; timer: ReturnType<typeof setTimeout>; sending: boolean }

function messageOf(e: unknown): string {
  const m = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : e
  return typeof m === 'string' && m !== '' ? m : String(e)
}

/** Emits 'update' with { pending: PendingDelete[]; last?: DeleteOutcome } whenever the list changes or a sent delete ends. */
export class PendingDeletes extends EventEmitter {
  private entries = new Map<string, Entry>()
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
    this.entries.set(d.id, { d, timer, sending: false })
    this.update()
    return { ...d }
  }

  /** Takes a pending delete back. False, and nothing changes, when it is already being sent or when there is none with that id. */
  undo(id: string): boolean {
    const e = this.entries.get(id)
    if (!e || e.sending) return false
    clearTimeout(e.timer)
    this.entries.delete(id)
    this.update()
    return true
  }

  /** Every delete that waits or is being sent (the latter with `sending: true`). */
  list(): PendingDelete[] {
    return [...this.entries.values()].map((e) => (e.sending ? { ...e.d, sending: true } : { ...e.d }))
  }

  /** Drops every delete that has not been sent yet (the app is quitting). Returns how many. One that is being sent stays until its outcome. */
  cancelAll(): number {
    let n = 0
    for (const [id, e] of this.entries) {
      if (e.sending) continue
      clearTimeout(e.timer)
      this.entries.delete(id)
      n++
    }
    this.update()
    return n
  }

  /** From the moment it is sent the delete can no longer be taken back; it leaves the list with its outcome. */
  private async send(id: string): Promise<void> {
    const e = this.entries.get(id)
    if (!e) return
    e.sending = true
    this.update()
    const { path, name } = e.d
    let last: DeleteOutcome
    try {
      // As add() returned it, without `sending`.
      await this.deps.commit({ ...e.d })
      last = { path, name, ok: true }
    } catch (err) {
      last = { path, name, ok: false, error: messageOf(err) }
    }
    this.entries.delete(id)
    this.update(last)
  }

  /**
   * Calls each listener on its own. One that throws (a window that is gone) must not make add(), undo() or
   * cancelAll() look failed after the list has changed, keep the other listeners from hearing, or leave an
   * unhandled rejection behind in send().
   */
  private update(last?: DeleteOutcome): void {
    const payload = last ? { pending: this.list(), last } : { pending: this.list() }
    for (const listener of this.rawListeners('update')) {
      try {
        Reflect.apply(listener, this, [payload])
      } catch {
        // The list is what it is; a listener's failure changes nothing about it.
      }
    }
  }
}
