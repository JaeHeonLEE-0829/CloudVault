import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LaneBlocks, blockerOf } from '../src/main/transfer/blocks'
import type { TransferState } from '../src/shared/types'

const EXPIRED = 'couldn\'t fetch token: invalid_grant: maybe token expired? - try refreshing with "rclone config reconnect gdrive:"'
const DAILY_LIMIT = 'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded'
const FULL = "googleapi: Error 403: The user's Drive storage quota has been exceeded., storageQuotaExceeded"
const PER_MINUTE = 'googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded'

describe('blockerOf', () => {
  it('names what an rclone error stops beyond its run', () => {
    expect(blockerOf('up', EXPIRED)).toBe('login')
    expect(blockerOf('down', EXPIRED)).toBe('login')
    expect(blockerOf('up', DAILY_LIMIT)).toBe('quota')
    expect(blockerOf('up', FULL)).toBe('full')
    // Google's per-minute limit passes by itself, and anything else is the batch's own failure.
    expect(blockerOf('up', PER_MINUTE)).toBeUndefined()
    expect(blockerOf('up', 'failed to open source object: The process cannot access the file')).toBeUndefined()
    expect(blockerOf('up', undefined)).toBeUndefined()
  })

  it("reads core/stats' lastError when the job's own error only says that it failed", () => {
    expect(blockerOf('up', 'failed to copy 2 files', FULL)).toBe('full')
    expect(blockerOf('up', DAILY_LIMIT, 'failed to open source object')).toBe('quota')
    expect(blockerOf('up', 'failed to copy 2 files', 'failed to open source object')).toBeUndefined()
  })

  it('a file whose name contains the words of a quota error does not block the upload lane', () => {
    // rclone's per-file errors carry the path, and these names hold the bare words the quota pattern knows.
    const locked = (name: string): string =>
      `failed to open source object: open C:\\Users\\me\\Pictures\\${name}: The process cannot access the file because it is being used by another process.`
    for (const name of ['MEGA over quota.png', 'upload limit.txt', 'bandwidth limit notes.docx', 'overquota.jpg']) {
      expect(blockerOf('up', locked(name))).toBeUndefined()
      expect(blockerOf('up', 'failed to copy 1 file', locked(name))).toBeUndefined()
    }
    // Google's own reason codes still block.
    expect(blockerOf('up', 'googleapi: Error 403: Daily Limit Exceeded, dailyLimitExceeded')).toBe('quota')
    expect(blockerOf('up', 'failed to copy 1 file', DAILY_LIMIT)).toBe('quota')
  })

  it('a daily limit met by a download does not stop the upload lane: it is the batch\'s own failure', () => {
    expect(blockerOf('down', DAILY_LIMIT)).toBeUndefined()
    expect(blockerOf('down', 'failed to copy 1 file', DAILY_LIMIT)).toBeUndefined()
  })

  const NO_HOST = 'Post "https://www.googleapis.com/upload/drive/v3/files": dial tcp: lookup www.googleapis.com: no such host'
  /** What rclone says when the token could not be renewed because the network is down. */
  const TOKEN_OFFLINE =
    'couldn\'t list directory: couldn\'t fetch token: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'

  it('a network error is offline, in both directions and from either text', () => {
    expect(blockerOf('up', NO_HOST)).toBe('offline')
    expect(blockerOf('down', NO_HOST)).toBe('offline')
    expect(blockerOf('up', 'failed to copy 2 files', NO_HOST)).toBe('offline')
    expect(blockerOf('down', 'read tcp 10.0.0.2:5000->142.250.76.138:443: i/o timeout', 'failed to copy')).toBe('offline')
  })

  it("Review Focus 1: a network error text that also matches the token pattern (couldn't fetch token: … no such host) rests as offline, not login expired", () => {
    expect(blockerOf('up', TOKEN_OFFLINE)).toBe('offline')
    expect(blockerOf('down', TOKEN_OFFLINE)).toBe('offline')
    expect(blockerOf('up', 'failed to copy 1 file', TOKEN_OFFLINE)).toBe('offline')
  })

  it('Review Focus 1: a text with invalid_grant and a network marker is login', () => {
    const both = 'couldn\'t fetch token: invalid_grant: maybe token expired? (dial tcp: lookup oauth2.googleapis.com: no such host)'
    expect(blockerOf('up', both)).toBe('login')
    expect(blockerOf('down', both)).toBe('login')
    for (const sure of ['unauthorized_client', 'invalid_client', 'Token has been expired or revoked']) {
      expect(blockerOf('up', `couldn't fetch token: ${sure}: dial tcp 1.2.3.4:443: i/o timeout`), sure).toBe('login')
    }
    // A sure sign in one text wins over a network marker in the other.
    expect(blockerOf('up', NO_HOST, EXPIRED)).toBe('login')
    expect(blockerOf('up', EXPIRED, NO_HOST)).toBe('login')
  })

  it('a full drive and the daily limit come before the network, as before', () => {
    expect(blockerOf('up', `${FULL} (dial tcp)`)).toBe('full')
    expect(blockerOf('up', `${DAILY_LIMIT} (connection reset by peer)`)).toBe('quota')
    expect(blockerOf('up', NO_HOST, FULL)).toBe('full')
    expect(blockerOf('up', FULL, NO_HOST)).toBe('full')
    expect(blockerOf('up', NO_HOST, DAILY_LIMIT)).toBe('quota')
    // The daily limit of a download is still nothing; with a network marker beside it, it is the network.
    expect(blockerOf('down', `${DAILY_LIMIT} (connection reset by peer)`)).toBe('offline')
  })

  it("the app's own rclone not answering is not the network", () => {
    expect(blockerOf('up', 'connect ECONNREFUSED 127.0.0.1:9')).toBeUndefined()
    expect(blockerOf('up', 'fetch failed')).toBeUndefined()
  })
})

describe('LaneBlocks', () => {
  const WAIT = 60_000
  function make(): { state: TransferState; blocks: LaneBlocks; lifted: ReturnType<typeof vi.fn>; interrupted: ReturnType<typeof vi.fn> } {
    const lifted = vi.fn()
    const interrupted = vi.fn()
    const s = { state: { batches: [], paused: false, blocked: {} } as unknown as TransferState } as {
      state: TransferState
      blocks: LaneBlocks
      lifted: ReturnType<typeof vi.fn>
      interrupted: ReturnType<typeof vi.fn>
    }
    s.lifted = lifted
    s.interrupted = interrupted
    s.blocks = new LaneBlocks({ state: () => s.state, quotaWaitMs: WAIT, onLifted: lifted, interrupt: interrupted })
    return s
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('quota sets waiting-quota and quotaRetryAt = now + quotaWaitMs, lifts after quotaWaitMs and calls onLifted', () => {
    const t = make()
    t.blocks.block('quota')
    expect(t.state.blocked.up).toBe('waiting-quota')
    expect(t.state.quotaRetryAt).toBe(1_000_000 + WAIT)
    expect(t.interrupted).toHaveBeenCalled()
    vi.advanceTimersByTime(WAIT - 1)
    expect(t.lifted).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(t.lifted).toHaveBeenCalledTimes(1)
    expect(t.state.blocked.up).toBeUndefined()
    expect(t.state.quotaRetryAt).toBeUndefined()
  })

  it('login sets both lanes needs-login and drops quotaRetryAt', () => {
    const t = make()
    t.state.quotaRetryAt = 5
    t.blocks.block('login')
    expect(t.state.blocked).toEqual({ up: 'needs-login', down: 'needs-login' })
    expect(t.state.quotaRetryAt).toBeUndefined()
    vi.advanceTimersByTime(WAIT * 2)
    expect(t.lifted).not.toHaveBeenCalled()
  })

  it('quota does not override needs-login', () => {
    const t = make()
    t.blocks.block('login')
    t.blocks.block('quota')
    expect(t.state.blocked.up).toBe('needs-login')
    expect(t.state.quotaRetryAt).toBeUndefined()
  })

  it('arm caps a far-future quotaRetryAt at one wait', () => {
    const t = make()
    t.state.blocked.up = 'waiting-quota'
    t.state.quotaRetryAt = 1_000_000 + WAIT * 10
    t.blocks.arm()
    vi.advanceTimersByTime(WAIT)
    expect(t.lifted).toHaveBeenCalledTimes(1)
  })

  it('clear stops the lift', () => {
    const t = make()
    t.blocks.block('quota')
    t.blocks.clear()
    vi.advanceTimersByTime(WAIT * 2)
    expect(t.lifted).not.toHaveBeenCalled()
    expect(t.state.blocked.up).toBe('waiting-quota')
  })

  it('reads the state through the function: a replaced state is the one lifted', () => {
    const t = make()
    t.blocks.block('quota')
    t.state = { batches: [], paused: false, blocked: { up: 'waiting-quota' }, quotaRetryAt: 1 } as unknown as TransferState
    vi.advanceTimersByTime(WAIT)
    expect(t.state.blocked.up).toBeUndefined()
  })
})
