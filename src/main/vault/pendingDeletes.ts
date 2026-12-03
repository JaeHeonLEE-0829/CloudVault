// Deletes the user asked for wait DELETE_DELAY_MS before they are sent, so they can be taken back: taking one back
// only cancels something that has not been sent yet. Once sent, a delete stays in the list, marked `sending`, until
// its outcome, so the screen never offers to take back what can no longer be taken back. The list lives in memory
// only; quitting drops what has not been sent. Changes that happen close together reach the listeners as ONE update
// (see COALESCE_MS), so a big batch does not make the main process and the windows work in proportion to its square.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { overlapsAny, pendingIndex } from './remove'
import type { DeleteOutcome, PendingDelete } from '../../shared/types'

export const DELETE_DELAY_MS = 10_000
export const ALREADY_PENDING = '이미 삭제 예정인 항목입니다.'
/** Changes of the list that happen within this time of the first one go out as one update. */
export const COALESCE_MS = 50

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

/**
 * Emits 'update' with { pending: PendingDelete[]; outcomes?: DeleteOutcome[] } after the list changed or a sent delete
 * ended: COALESCE_MS after the first change, as one event whose list is built when it goes out (the latest state) and
 * whose outcomes are every one that ended since the previous event, in order. The answers of add(), addMany(), undo()
 * and list() are not delayed.
 */
export class PendingDeletes extends EventEmitter {
  private entries = new Map<string, Entry>()
  private delayMs: number
  private now: () => number
  /** Set from hold() until release(): no delete is sent meanwhile. */
  private held = false
  /** Sends that have not ended yet. */
  private inFlight = new Set<Promise<void>>()
  /** Outcomes not told yet, and the timer of the event that will tell them. */
  private outcomes: DeleteOutcome[] = []
  private flushTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private deps: PendingDeletesDeps) {
    super()
    this.delayMs = deps.delayMs ?? DELETE_DELAY_MS
    this.now = deps.now ?? (() => Date.now())
  }

  /** Schedules the delete. Throws when the path overlaps one that is already pending. */
  add(o: { path: string; name: string; isDir: boolean }, delayMs?: number): PendingDelete {
    return this.addMany([o], delayMs)[0]
  }

  /**
   * Schedules all the deletes at once (one commitAt, one update). Throws, and adds nothing, when any path overlaps one
   * that is already pending, or when one item lies inside another of the batch. Paths that are not exactly equal are
   * kept apart even when they differ only in letter case; an exact duplicate counts once.
   * `callDelayMs` is the wait of this call (default: the constructor's).
   */
  addMany(items: { path: string; name: string; isDir: boolean }[], callDelayMs?: number): PendingDelete[] {
    const delayMs = callDelayMs ?? this.delayMs
    const batch = new Map<string, { path: string; name: string; isDir: boolean }>()
    for (const o of items) if (!batch.has(o.path)) batch.set(o.path, o)
    for (const path of batch.keys()) {
      // Inside another item of the batch: some folder above it (exact spelling) is in the batch too.
      for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) if (batch.has(path.slice(0, i))) throw new Error(ALREADY_PENDING)
    }
    if (this.entries.size > 0) {
      const pending = pendingIndex([...this.entries.values()].map((e) => e.d.path))
      for (const path of batch.keys()) if (overlapsAny(pending, path)) throw new Error(ALREADY_PENDING)
    }
    const commitAt = this.now() + delayMs
    const added: PendingDelete[] = []
    for (const o of batch.values()) {
      const d: PendingDelete = { id: randomUUID(), path: o.path, name: o.name, isDir: o.isDir, commitAt }
      const entry: Entry = { d, sending: false }
      // Asked for while held (not expected: the quit question is open): it waits for the release like the others.
      if (this.held) entry.remaining = delayMs
      else entry.timer = this.schedule(d.id, delayMs)
      this.entries.set(d.id, entry)
      added.push({ ...d })
    }
    this.update()
    return added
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

  /** Takes back every listed delete that has not been sent yet, with ONE update. Returns the ids undone, in order; unknown or sending ids are skipped. */
  undoMany(ids: readonly string[]): string[] {
    const undone: string[] = []
    for (const id of ids) {
      const e = this.entries.get(id)
      if (!e || e.sending) continue
      clearTimeout(e.timer)
      this.entries.delete(id)
      undone.push(id)
    }
    if (undone.length > 0) this.update()
    return undone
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
    let outcome: DeleteOutcome
    try {
      // As add() returned it, without `sending`.
      await this.deps.commit({ ...e.d })
      outcome = { path, name, ok: true }
    } catch (err) {
      outcome = { path, name, ok: false, error: messageOf(err) }
    }
    this.entries.delete(id)
    this.update(outcome)
  }

  /** Asks for an event; the one that goes out COALESCE_MS later carries this outcome and everything that happens meanwhile. */
  private update(outcome?: DeleteOutcome): void {
    if (outcome) this.outcomes.push(outcome)
    if (this.flushTimer !== undefined) return
    this.flushTimer = setTimeout(() => this.flush(), COALESCE_MS)
  }

  /**
   * Calls each listener on its own. One that throws (a window that is gone) must not make add(), undo() or
   * cancelAll() look failed after the list has changed, keep the other listeners from hearing, or leave an
   * unhandled rejection behind in send().
   */
  private flush(): void {
    this.flushTimer = undefined
    const outcomes = this.outcomes
    this.outcomes = []
    const payload = outcomes.length > 0 ? { pending: this.list(), outcomes } : { pending: this.list() }
    for (const listener of this.rawListeners('update')) {
      try {
        Reflect.apply(listener, this, [payload])
      } catch {
        // The list is what it is; a listener's failure changes nothing about it.
      }
    }
  }
}
