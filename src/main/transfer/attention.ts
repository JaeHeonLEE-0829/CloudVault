// Making sure the user sees that a transfer needs them (v12.3 A). Each time a batch asks about files with the same
// name: the transfer window is put on screen (without the keyboard focus), its taskbar button flashes, and the
// notification is shown; a question left unanswered for five minutes is told once more. A check that took thirty
// seconds or more tells when sending starts. This file decides when; the main process does the showing (index.ts).
// Nothing here throws: a window or a notification that can not be shown is not the transfer's failure.
import type { TransferBatch, TransferDirection, TransferState } from '../../shared/types'
import { noticeText } from './notice'

/** How long a batch asks before the user is told once more. */
export const REMIND_MS = 5 * 60_000
/** A check that took at least this long tells when it is over. */
export const LONG_CHECK_MS = 30_000

export type NoticeText = { title: string; body: string }

/** The reminder: the same notification, with the words that it is still waiting before its body. */
export function remindText(first: NoticeText): NoticeText {
  return { title: first.title, body: `아직 답을 기다립니다 — ${first.body}` }
}

const STARTS = { up: '올리기', down: '내려받기' } as const

export function checkDoneText(direction: TransferDirection, toSend: number): NoticeText {
  return { title: '확인이 끝났습니다', body: `${toSend}개를 ${STARTS[direction]} 시작합니다` }
}

/** What a check that just ended took, and how many files are sent now. */
export type CheckInfo = { checkMs: number; toSend: number }

/**
 * The notification for a check that ended with sending about to start, or null: a short check tells nothing, and one
 * that found nothing to send does not either (the batch ends at once and says so itself).
 */
export function longCheckNotice(direction: TransferDirection, info: CheckInfo): NoticeText | null {
  if (!(info.checkMs >= LONG_CHECK_MS) || !(info.toSend > 0)) return null
  return checkDoneText(direction, info.toSend)
}

export type AttentionDeps = {
  /** The app is being closed: nothing is shown any more. */
  quitting: () => boolean
  /** The batch as the queue holds it now (undefined: no longer on the list). */
  batch: (id: string) => TransferBatch | undefined
  /** Shows a notification that opens the transfer window when clicked. */
  toast: (text: NoticeText) => void
  /** Puts the transfer window on screen, in front, without giving it the keyboard focus. */
  showWindow: () => void
  /** Starts or stops the flashing of the transfer window's taskbar button. */
  flash: (on: boolean) => void
}

export class Attention {
  /** The batches that ask now, each with the timer of its one reminder (null once it was given). */
  private asking = new Map<string, ReturnType<typeof setTimeout> | null>()
  private flashing = false

  constructor(private deps: AttentionDeps) {}

  /** The queue's notify for a batch that became 'asking' (each time it does). */
  asked(b: TransferBatch): void {
    try {
      if (this.quitting() || typeof b?.id !== 'string') return
      const id = b.id
      this.attempt(() => this.deps.showWindow())
      this.flash(true)
      this.attempt(() => this.deps.toast(noticeText(b)))
      // One reminder for this question; a question asked again starts its five minutes anew.
      this.forget(id)
      const timer = setTimeout(() => this.remind(id), REMIND_MS)
      timer.unref?.()
      this.asking.set(id, timer)
    } catch {
      /* not told this time */
    }
  }

  /** A check ended and sending starts: told when the check was a long one. Neither the window nor the flashing. */
  checked(b: TransferBatch, info: CheckInfo): void {
    try {
      if (this.quitting()) return
      const text = longCheckNotice(b.direction, info)
      if (text !== null) this.attempt(() => this.deps.toast(text))
    } catch {
      /* not told this time */
    }
  }

  /** Every update of the queue: a batch that no longer asks is not reminded, and with none asking the flashing stops. */
  update(state: TransferState): void {
    try {
      if (this.quitting()) return
      const now = new Set(state.batches.filter((b) => b.status === 'asking').map((b) => b.id))
      for (const id of [...this.asking.keys()]) if (!now.has(id)) this.forget(id)
      if (now.size === 0) this.flash(false)
    } catch {
      /* the next update looks again */
    }
  }

  /** The user gave the transfer window the focus: they have seen it. */
  focused(): void {
    try {
      this.flash(false)
    } catch {
      /* it stops with the answer */
    }
  }

  /** The app closes: no reminder is given any more. */
  stop(): void {
    for (const id of [...this.asking.keys()]) this.forget(id)
  }

  private remind(id: string): void {
    try {
      if (!this.asking.has(id)) return
      // Given or not, this question has had its reminder.
      this.asking.set(id, null)
      if (this.quitting()) return
      const b = this.deps.batch(id)
      if (b?.status !== 'asking') return
      this.attempt(() => this.deps.toast(remindText(noticeText(b))))
      this.flash(true)
    } catch {
      /* not reminded */
    }
  }

  private forget(id: string): void {
    const timer = this.asking.get(id)
    if (timer != null) clearTimeout(timer)
    this.asking.delete(id)
  }

  /** Only a change is passed on: stopping what does not flash is nothing to do. */
  private flash(on: boolean): void {
    if (!on && !this.flashing) return
    this.flashing = on
    this.attempt(() => this.deps.flash(on))
  }

  /** What can not be asked counts as quitting. */
  private quitting(): boolean {
    try {
      return this.deps.quitting()
    } catch {
      return true
    }
  }

  private attempt(fn: () => void): void {
    try {
      fn()
    } catch {
      /* this one did not happen; the others still do */
    }
  }
}
