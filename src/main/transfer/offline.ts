// A lost internet connection (spec 3.1): which rclone error texts mean it, how one question to Google Drive is read,
// and the rest the transfer queue takes while Google Drive can not be reached. The rest lives in memory only: after a
// restart the waiting batches simply run, and rest again if the connection is still gone.

/**
 * What rclone (Go's net package) says when the network is not there. Matched anywhere in the text, whatever the
 * letter case. A text that is not listed is the batch's own failure, as ever.
 */
const NETWORK_MARKERS = [
  'no such host',
  'dial tcp',
  'connection refused',
  'connection reset',
  'network is unreachable',
  'i/o timeout',
  'tls handshake timeout',
  'no route to host',
  'connectex:',
  'temporary failure in name resolution',
  'context deadline exceeded (client.timeout'
]

/**
 * The sure signs that the Google sign-in itself is gone. A token that could not be renewed because the network is down
 * also reads "couldn't fetch token", but carries none of these.
 */
const HARD_AUTH_MARKERS = ['invalid_grant', 'unauthorized_client', 'invalid_client', 'expired or revoked']

const holds = (text: string, markers: string[]): boolean => {
  const lower = text.toLowerCase()
  return markers.some((m) => lower.includes(m))
}

/** Whether an rclone error text says that the network could not be reached. */
export function isNetworkError(text: string): boolean {
  return holds(text, NETWORK_MARKERS)
}

/** Whether an rclone error text surely says that the Google sign-in has expired or was taken back. */
export function isHardAuthError(text: string): boolean {
  return holds(text, HARD_AUTH_MARKERS)
}

/** A network error that is not also a sure sign of an expired sign-in: the connection is what is missing. */
export function meansOffline(text: string): boolean {
  return isNetworkError(text) && !isHardAuthError(text)
}

/**
 * Whether Google Drive can be reached: 'yes' (it answered), 'no' (the network is not there), or another failure with
 * its text, which is then handled by that failure's own rule (an expired sign-in, for one).
 */
export type Reach = 'yes' | 'no' | { other: string }

const reachOfFailure = (e: unknown): Reach => {
  const text = String((e as { message?: unknown } | null | undefined)?.message ?? e)
  return meansOffline(text) ? 'no' : { other: text }
}

/** One question to Google Drive (`ask`: a call that needs it, such as reading its quota), read as a Reach. */
export async function reachOf(ask: () => Promise<unknown>): Promise<Reach> {
  try {
    await ask()
    return 'yes'
  } catch (e) {
    return reachOfFailure(e)
  }
}

/** How long the queue rests before it asks again. */
export const OFFLINE_WAIT_MS = 60_000
/** The same once more than OFFLINE_SHORT_RESTS rests have followed one another. */
export const OFFLINE_LONG_WAIT_MS = 300_000
export const OFFLINE_SHORT_RESTS = 5
/** A question that is not answered within this time counts as 'no'. */
export const PROBE_LIMIT_MS = 15_000

/**
 * The rest itself: while it lasts no batch starts. It asks again when its wait is over (and at once on retry()); as
 * long as the answer is 'no' it goes on resting, with a longer wait from the 6th rest in a row. Any other answer ends
 * it, and so does end() (a pause, a sign-in block, a batch that got through, the app closing).
 */
export class OfflineRest {
  private timer?: ReturnType<typeof setTimeout>
  /** Rests in a row; 0 while not resting. */
  private rests = 0
  private at?: number
  /** A question of this rest is out. */
  private asking = false
  /** Counts the rests that ended: an answer to a question of an earlier rest is not this one's. */
  private ended = 0

  constructor(
    private o: {
      reachable: () => Promise<Reach>
      waitMs?: number
      longWaitMs?: number
      limitMs?: number
      /** The rest began or its next question has a new time: show it. */
      onChange: () => void
      /** A question of the rest was answered otherwise than 'no': the rest is over (already ended when this is called). */
      onReachable: (r: Exclude<Reach, 'no'>) => void
    }
  ) {}

  get resting(): boolean {
    return this.rests > 0
  }

  /** When the next question is asked (epoch ms); undefined while not resting. */
  get retryAt(): number | undefined {
    return this.at
  }

  /** One question, answered within the limit or 'no'. Never rejects. */
  async ask(): Promise<Reach> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<Reach>((resolve) => (timer = setTimeout(() => resolve('no'), this.o.limitMs ?? PROBE_LIMIT_MS)))
    try {
      return await Promise.race([Promise.resolve().then(() => this.o.reachable()).catch(reachOfFailure), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Google Drive could not be reached: the rest begins. One that already lasts goes on as it is. */
  begin(): void {
    if (this.resting) return
    this.rests = 1
    this.arm()
    this.o.onChange()
  }

  /** Ends the rest without a word (the caller shows it); false when there was none. The next one starts from one wait. */
  end(): boolean {
    if (!this.resting) return false
    clearTimeout(this.timer)
    this.timer = undefined
    this.rests = 0
    this.at = undefined
    this.asking = false
    this.ended++
    return true
  }

  /** Asks now (the timer, or [지금 다시 확인]). Nothing while not resting or while a question is out. */
  async retry(): Promise<void> {
    if (!this.resting || this.asking) return
    const rest = this.ended
    clearTimeout(this.timer)
    this.timer = undefined
    this.asking = true
    const r = await this.ask()
    // The rest ended meanwhile (and another may have begun): the answer is not asked for any more.
    if (rest !== this.ended) return
    this.asking = false
    if (r === 'no') {
      this.rests++
      this.arm()
      this.o.onChange()
      return
    }
    this.end()
    this.o.onReachable(r)
  }

  private arm(): void {
    const ms = this.rests <= OFFLINE_SHORT_RESTS ? (this.o.waitMs ?? OFFLINE_WAIT_MS) : (this.o.longWaitMs ?? OFFLINE_LONG_WAIT_MS)
    this.at = Date.now() + ms
    this.timer = setTimeout(() => void this.retry(), ms)
  }
}
