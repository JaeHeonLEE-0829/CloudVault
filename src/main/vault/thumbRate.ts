// How fast thumbnails may read from Google Drive (v13.2 T1; pure, the clock is passed in): a token bucket shared by
// everything that fetches for thumbnails, and the back-off after Google refused. The 12-09 measurement: about 33 reads
// a second were refused after a minute, and then every Drive call of the account is refused for about a minute (the
// uploads, the bin and the drive of the running app too) - so the bucket stays well below that, and three refusals in
// a row stop all thumbnail reading for a minute.

/** A token bucket: `perSecond` tokens come in a second, at most `burst` are kept; one fetch takes one. */
export class TokenBucket {
  private tokens: number
  private at: number

  constructor(
    private perSecond: number,
    private burst: number,
    now: number
  ) {
    this.tokens = burst
    this.at = now
  }

  /** A new rate (the performance level changed): what is kept is cut to the new burst, nothing is added. */
  set(perSecond: number, burst: number, now: number): void {
    if (perSecond === this.perSecond && burst === this.burst) return
    this.refill(now)
    this.perSecond = perSecond
    this.burst = burst
    this.tokens = Math.min(this.tokens, burst)
  }

  /** Tokens there now (a fraction is a token on its way). */
  available(now: number): number {
    this.refill(now)
    return this.tokens
  }

  /** Takes one when at least `reserve` would be left after it. */
  take(now: number, reserve = 0): boolean {
    this.refill(now)
    if (this.tokens - 1 < reserve - 1e-9) return false
    this.tokens -= 1
    return true
  }

  /** How long until take(now, reserve) can succeed (0: now). Infinity when the bucket can never hold that many. */
  waitMs(now: number, reserve = 0): number {
    this.refill(now)
    const missing = reserve + 1 - this.tokens
    if (missing <= 1e-9) return 0
    if (this.perSecond <= 0 || reserve + 1 > this.burst) return Infinity
    return Math.ceil((missing * 1000) / this.perSecond)
  }

  private refill(now: number): void {
    const dt = Math.max(0, now - this.at)
    this.at = Math.max(this.at, now)
    this.tokens = Math.min(this.burst, this.tokens + (dt * this.perSecond) / 1000)
  }
}

export const REFUSALS_IN_A_ROW = 3
export const REFUSAL_PAUSE_MS = 60_000

/**
 * Counts fetches that looked like Google refusing (see looksRefused, and timeouts of a direct read). Three in a row
 * stop all thumbnail fetching for REFUSAL_PAUSE_MS; a fetch that went through ends the row. Other failures (a file not
 * found, a picture that could not be decoded) neither count nor end it.
 */
export class RefusalBackoff {
  private streak = 0
  private until = 0

  /** When the pause ends; null when there is none. */
  pausedUntil(now: number): number | null {
    return now < this.until ? this.until : null
  }

  ok(): void {
    this.streak = 0
  }

  /** One more refusal; true when it began a pause. During a pause they are not counted (they were asked before it). */
  refused(now: number): boolean {
    if (now < this.until) return false
    this.streak++
    if (this.streak < REFUSALS_IN_A_ROW) return false
    this.streak = 0
    this.until = now + REFUSAL_PAUSE_MS
    return true
  }
}
