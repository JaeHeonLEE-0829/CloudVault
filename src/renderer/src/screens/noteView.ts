// v13.11: the notes under the vault list that say something went into the transfer list ('… 전송 목록에 넣었습니다'):
// their × and the time after which they close by themselves (no countdown is shown). Pure; VaultBars draws them.

/** The ×'s name and tooltip. */
export const NOTE_CLOSE = '알림 닫기'

/** Which notes have the × and close by themselves: those that only tell what was done (not one still under way, nor an error). */
export function noteClosable(phase: 'busy' | 'queued' | 'cancelled' | 'error'): boolean {
  return phase === 'queued' || phase === 'cancelled'
}

/**
 * The time a note has left: `left` ms, running since `since` (epoch ms), or paused (`since` null) while the mouse is
 * over it. A new note gets a new clock (its time starts again).
 */
export type NoteClock = { left: number; since: number | null }

/** The clock of a note just shown; null when notes do not close by themselves (설정: 전송 알림 자동으로 닫기 off). */
export function noteClock(p: { noteAutoHide: boolean; noteSeconds: number }, now: number): NoteClock | null {
  if (!p.noteAutoHide) return null
  return { left: Math.max(0, p.noteSeconds) * 1000, since: now }
}

/** The mouse came onto the note: the time stops where it is. */
export function pauseClock(c: NoteClock, now: number): NoteClock {
  if (c.since === null) return c
  return { left: Math.max(0, c.left - Math.max(0, now - c.since)), since: null }
}

/** The mouse left the note: the time goes on from where it stopped. */
export function resumeClock(c: NoteClock, now: number): NoteClock {
  return c.since === null ? { left: c.left, since: now } : c
}

/** How long until the note closes (0: now); null while paused. */
export function dueIn(c: NoteClock, now: number): number | null {
  if (c.since === null) return null
  return Math.max(0, c.left - Math.max(0, now - c.since))
}
