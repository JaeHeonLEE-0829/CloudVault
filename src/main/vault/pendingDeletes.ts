// Deletes the user asked for wait DELETE_DELAY_MS before they are sent, so they can be taken back: taking one back
// only cancels something that has not been sent yet. Once sent, a delete stays in the list, marked `sending`, until
// its outcome, so the screen never offers to take back what can no longer be taken back. The list lives in memory
// only; quitting drops what has not been sent.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { overlaps } from './remove'
import type { DeleteOutcome, PendingDelete } from '../../shared/types'

export const DELETE_DELAY_MS = 10_000
export const ALREADY_PENDING = '이미 삭제 예정인 항목입니다.'

export type PendingDeletesDeps = {
  /** Sends the delete. Its error message (a refusal at the moment of sending, or rclone's reason) reaches the screen. */
  commit: (d: PendingDelete) => Promise<void>
  delayMs?: number
  now?: () => number
}

/** `timer` is unset while held; `remaining` is then the time it still had to wait. */
type Entry = { d: PendingDelete; timer?: ReturnType<typeof setTimeout>; remaining?: number; sending: boolean }

function messageOf(e: unknown): string {
  const m = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : e
  return typeof m === 'string' && m !== '' ? m : String(e)
}

/** Emits 'update' with { pending: PendingDelete[]; last?: DeleteOutcome } whenever the list changes or a sent delete ends. */
export class PendingDeletes extends EventEmitter {
  private entries = new Map<string, Entry>()
  private delayMs: number
  private now: () => number
  /** Set from hold() until release(): no delete is sent meanwhile. */
  private held = false
  /** Sends that have not ended yet. */
  private inFlight = new Set<Promise<void>>()

  constructor(private deps: PendingDeletesDeps) {
    super()
    this.delayMs = deps.delayMs ?? DELETE_DELAY_MS
    this.now = deps.now ?? (() => Date.now())
  }

  /** Schedules the delete. Throws when the path overlaps one that is already pending. */
  add(o: { path: string; name: string; isDir: boolean }): PendingDelete {
    if ([...this.entries.values()].some((e) => overlaps(e.d.path, o.path))) throw new Error(ALREADY_PENDING)
    const d: PendingDelete = { id: randomUUID(), path: o.path, name: o.name, isDir: o.isDir, commitAt: this.now() + this.delayMs }
    const entry: Entry = { d, sending: false }
    // Asked for while held (not expected: the quit question is open): it waits for the release like the others.
    if (this.held) entry.remaining = this.delayMs
    else entry.timer = this.schedule(d.id, this.delayMs)
    this.entries.set(d.id, entry)
    this.update()
    return { ...d }
  }

  /**
   * Stops the clock of every delete that is not being sent yet, keeping the time each one has left (while the app
   * asks whether to quit, none may be sent behind the promise that they will be dropped). A delete being sent is
   * not touched. A second hold changes nothing.
   */
  hold(): void {
    if (this.held) return
    this.held = true
    const now = this.now()
    for (const e of this.entries.values()) {
      if (e.sending) continue
      clearTimeout(e.timer)
      e.timer = undefined
      e.remaining = Math.max(0, e.d.commitAt - now)
    }
  }

  /** Starts the held deletes again, each with the time it had left (its commitAt moves accordingly). Nothing without a hold. */
  release(): void {
    if (!this.held) return
    this.held = false
    const now = this.now()
    for (const e of this.entries.values()) {
      if (e.remaining === undefined) continue
      e.d.commitAt = now + e.remaining
      e.timer = this.schedule(e.d.id, e.remaining)
      e.remaining = undefined
    }
    this.update()
  }

  /** Resolves once no delete is being sent (at once when none is). Deletes that only wait do not count. */
  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight])
  }

  private schedule(id: string, ms: number): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      const sent: Promise<void> = this.send(id).finally(() => this.inFlight.delete(sent))
      this.inFlight.add(sent)
    }, ms)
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
