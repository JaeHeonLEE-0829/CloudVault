// A lost internet connection (spec 3.1, D7): which error texts mean it, how one question to Google Drive is read, and
// the rest's clock: 60 s between questions, 300 s from the 6th rest in a row, [지금 다시 확인], the 15 s limit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFLINE_LONG_WAIT_MS,
  OFFLINE_SHORT_RESTS,
  OFFLINE_WAIT_MS,
  OfflineRest,
  PROBE_LIMIT_MS,
  isHardAuthError,
  isNetworkError,
  reachOf,
  type Reach
} from '../src/main/transfer/offline'

describe('isNetworkError', () => {
  it('knows each marker of the design, whatever the letter case', () => {
    const texts = [
      'Post "https://www.googleapis.com/upload/drive/v3/files": dial tcp: lookup www.googleapis.com: no such host',
      'dial tcp 142.250.76.138:443: connectex: A connection attempt failed because the connected party did not properly respond',
      'read tcp 192.168.0.5:51234->142.250.76.138:443: wsarecv: An existing connection was forcibly closed (connection reset by peer)',
      'dial tcp 142.250.76.138:443: connect: connection refused',
      'dial tcp 142.250.76.138:443: connect: network is unreachable',
      'read tcp 192.168.0.5:51234->142.250.76.138:443: i/o timeout',
      'net/http: TLS handshake timeout',
      'dial tcp 142.250.76.138:443: connect: no route to host',
      'connectex: No connection could be made because the target machine actively refused it.',
      'lookup www.googleapis.com: Temporary failure in name resolution',
      'Get "https://www.googleapis.com/drive/v3/about": context deadline exceeded (Client.Timeout exceeded while awaiting headers)'
    ]
    for (const t of texts) {
      expect(isNetworkError(t), t).toBe(true)
      expect(isNetworkError(t.toUpperCase()), t).toBe(true)
    }
    // One text per marker alone.
    for (const marker of [
      'no such host',
      'dial tcp',
      'connection refused',
      'connection reset',
      'network is unreachable',
      'i/o timeout',
      'TLS handshake timeout',
      'no route to host',
      'connectex:',
      'temporary failure in name resolution',
      'context deadline exceeded (Client.Timeout'
    ]) {
      expect(isNetworkError(`x ${marker} y`), marker).toBe(true)
    }
  })

  it('is false for everything else: a locked file, a limit, an expired sign-in, the app\'s own rclone not answering', () => {
    for (const t of [
      '',
      'failed to open source object: The process cannot access the file because it is being used by another process.',
      'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded',
      "couldn't fetch token: invalid_grant: maybe token expired?",
      'connect ECONNREFUSED 127.0.0.1:9',
      'context deadline exceeded',
      'directory not found'
    ]) {
      expect(isNetworkError(t), t).toBe(false)
    }
  })
})

describe('isHardAuthError', () => {
  it('knows the sure signs of an expired sign-in only', () => {
    for (const t of [
      "couldn't fetch token: invalid_grant: maybe token expired?",
      'oauth2: cannot fetch token: 401 Unauthorized Response: { "error": "unauthorized_client" }',
      'oauth2: "invalid_client" "The OAuth client was not found."',
      'Token has been expired or revoked.',
      'INVALID_GRANT'
    ]) {
      expect(isHardAuthError(t), t).toBe(true)
    }
    for (const t of ["couldn't fetch token: Post \"https://oauth2.googleapis.com/token\": dial tcp: lookup oauth2.googleapis.com: no such host", 'empty token found', '']) {
      expect(isHardAuthError(t), t).toBe(false)
    }
  })
})

describe('reachOf', () => {
  it('an answer is yes; a network failure is no; anything else is handed on with its text', async () => {
    expect(await reachOf(async () => ({ total: 1 }))).toBe('yes')
    expect(await reachOf(async () => Promise.reject(new Error('dial tcp: lookup www.googleapis.com: no such host')))).toBe('no')
    // Cut off while the token could not be renewed: still the connection, not the sign-in.
    expect(
      await reachOf(async () => Promise.reject(new Error("couldn't fetch token: Post \"https://oauth2.googleapis.com/token\": dial tcp: lookup oauth2.googleapis.com: no such host")))
    ).toBe('no')
    expect(await reachOf(async () => Promise.reject(new Error("couldn't fetch token: invalid_grant: maybe token expired?")))).toEqual({
      other: "couldn't fetch token: invalid_grant: maybe token expired?"
    })
    // A sure sign of an expired sign-in beside a network marker is the sign-in's.
    expect(await reachOf(async () => Promise.reject(new Error('invalid_grant ... dial tcp')))).toEqual({ other: 'invalid_grant ... dial tcp' })
    expect(await reachOf(async () => Promise.reject('plain text'))).toEqual({ other: 'plain text' })
  })
})

describe('OfflineRest', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A rest whose questions are answered from `answers` in turn (the last one again once they run out). */
  function make(answers: (Reach | Promise<Reach>)[]): {
    rest: OfflineRest
    asked: () => number
    changes: () => number
    reached: Reach[]
  } {
    let asked = 0
    let changes = 0
    const reached: Reach[] = []
    const rest = new OfflineRest({
      reachable: async () => answers[Math.min(asked++, answers.length - 1)],
      onChange: () => changes++,
      onReachable: (r) => reached.push(r)
    })
    return { rest, asked: () => asked, changes: () => changes, reached }
  }

  it('uses the values of the design', () => {
    expect([OFFLINE_WAIT_MS, OFFLINE_LONG_WAIT_MS, OFFLINE_SHORT_RESTS, PROBE_LIMIT_MS]).toEqual([60_000, 300_000, 5, 15_000])
  })

  it('rests 60 s, asks again, and ends the rest with the count at 0 once Google Drive answers', async () => {
    const t = make(['no', 'yes'])
    expect([t.rest.resting, t.rest.retryAt]).toEqual([false, undefined])

    t.rest.begin()

    expect([t.rest.resting, t.rest.retryAt, t.changes()]).toEqual([true, 1_000_000 + 60_000, 1])
    await vi.advanceTimersByTimeAsync(59_999)
    expect(t.asked()).toBe(0)
    // Still unreachable: it goes on resting, and asks again 60 s later.
    await vi.advanceTimersByTimeAsync(1)
    expect(t.asked()).toBe(1)
    expect([t.rest.resting, t.rest.retryAt]).toEqual([true, 1_000_000 + 120_000])
    expect(t.reached).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.asked()).toBe(2)
    expect([t.rest.resting, t.rest.retryAt, t.reached]).toEqual([false, undefined, ['yes']])
    // Nothing is left running.
    await vi.advanceTimersByTimeAsync(600_000)
    expect(t.asked()).toBe(2)
    // A new rest starts from 60 s again.
    t.rest.begin()
    expect(t.rest.retryAt).toBe(Date.now() + 60_000)
  })

  it('the first five rests in a row wait 60 s, the 6th and every later one 300 s', async () => {
    const t = make(['no'])
    t.rest.begin()
    const waits: number[] = []
    for (let i = 0; i < 8; i++) {
      const wait = t.rest.retryAt! - Date.now()
      waits.push(wait)
      await vi.advanceTimersByTimeAsync(wait)
    }
    expect(waits).toEqual([60_000, 60_000, 60_000, 60_000, 60_000, 300_000, 300_000, 300_000])
    expect(t.asked()).toBe(8)
    // Every new time was announced.
    expect(t.changes()).toBe(9)
  })

  it('[지금 다시 확인] asks at once: unreachable keeps resting with a new time, reachable ends the rest', async () => {
    const t = make(['no', 'yes'])
    t.rest.begin()
    await vi.advanceTimersByTimeAsync(10_000)

    await t.rest.retry()

    expect(t.asked()).toBe(1)
    expect([t.rest.resting, t.rest.retryAt]).toEqual([true, Date.now() + 60_000])
    // The old timer is gone: nothing is asked at the old time.
    await vi.advanceTimersByTimeAsync(50_000)
    expect(t.asked()).toBe(1)

    await t.rest.retry()

    expect([t.asked(), t.rest.resting, t.reached]).toEqual([2, false, ['yes']])
  })

  it('asks one question at a time, and nothing while it does not rest', async () => {
    let answer: (r: Reach) => void = () => undefined
    const t = make([new Promise<Reach>((resolve) => (answer = resolve))])
    await t.rest.retry()
    expect(t.asked()).toBe(0)
    t.rest.begin()

    const first = t.rest.retry()
    const second = t.rest.retry()
    await second
    expect(t.asked()).toBe(1)
    answer('yes')
    await first
    expect([t.rest.resting, t.reached]).toEqual([false, ['yes']])
  })

  it('a question that is not answered within 15 s counts as unreachable', async () => {
    const t = make([new Promise<Reach>(() => undefined)])
    let got: Reach | undefined
    void t.rest.ask().then((r) => (got = r))
    await vi.advanceTimersByTimeAsync(14_999)
    expect(got).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toBe('no')
  })

  it('a question whose asking itself fails is read like any failure', async () => {
    const rest = new OfflineRest({
      reachable: () => Promise.reject(new Error('dial tcp: i/o timeout')),
      onChange: () => undefined,
      onReachable: () => undefined
    })
    expect(await rest.ask()).toBe('no')
  })

  it('another failure than the connection ends the rest and is handed on', async () => {
    const t = make([{ other: 'invalid_grant' }])
    t.rest.begin()
    await vi.advanceTimersByTimeAsync(60_000)
    expect([t.rest.resting, t.reached]).toEqual([false, [{ other: 'invalid_grant' }]])
  })

  it('end() stops the clock and forgets the count; an answer that arrives after it changes nothing', async () => {
    let answer: (r: Reach) => void = () => undefined
    const t = make([new Promise<Reach>((resolve) => (answer = resolve)), 'no'])
    t.rest.begin()
    expect(t.rest.end()).toBe(true)
    expect(t.rest.end()).toBe(false)
    expect([t.rest.resting, t.rest.retryAt]).toEqual([false, undefined])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(t.asked()).toBe(0)

    // Ended while a question is out, and resting again before its answer: the late answer is not this rest's.
    t.rest.begin()
    const asking = t.rest.retry()
    t.rest.end()
    t.rest.begin()
    const at = t.rest.retryAt
    answer('yes')
    await asking
    expect([t.rest.resting, t.rest.retryAt, t.reached]).toEqual([true, at, []])
  })

  it('begin() while it already rests changes nothing', () => {
    const t = make(['no'])
    t.rest.begin()
    vi.advanceTimersByTime(30_000)
    t.rest.begin()
    expect([t.rest.retryAt, t.changes()]).toEqual([1_000_000 + 60_000, 1])
  })
})
