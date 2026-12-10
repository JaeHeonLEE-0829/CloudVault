// v13.5 W2-W4: the scheduler that reads folders into the drive's cache (fake clock and timer, fake refresh).
import { describe, expect, it } from 'vitest'
import { WARM_DWELL_MS, WARM_KEEP_MS, WarmScheduler, refreshOutcome, refreshParams, type WarmOutcome } from '../src/main/vault/warm'

function setup() {
  let now = 0
  let nextId = 1
  const timers: { id: number; at: number; fn: () => void }[] = []
  const calls: string[] = []
  const pending: { dir: string; resolve: (o: WarmOutcome) => void }[] = []
  const log: string[] = []
  const state = { allowed: true }
  const w = new WarmScheduler({
    refresh: (dir) =>
      new Promise<WarmOutcome>((resolve) => {
        calls.push(dir)
        pending.push({ dir, resolve })
      }),
    allowed: () => state.allowed,
    log: (l) => void log.push(l),
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++
      timers.push({ id, at: now + ms, fn })
      return id
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id)
      if (i >= 0) timers.splice(i, 1)
    }
  })
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const advance = async (ms: number): Promise<void> => {
    now += ms
    for (;;) {
      const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers.splice(timers.indexOf(due), 1)
      due.fn()
    }
    await flush()
  }
  /** Answers the oldest refresh. */
  const finish = async (o: WarmOutcome = 'ok'): Promise<void> => {
    pending.shift()!.resolve(o)
    await flush()
  }
  return { w, calls, log, state, advance, finish, flush, pending }
}

describe('the folder on display', () => {
  it('is read once the user has stayed 1.5 s, and once only', async () => {
    const s = setup()
    s.w.shown('사진')
    await s.advance(WARM_DWELL_MS - 1)
    expect(s.calls).toEqual([])
    await s.advance(1)
    expect(s.calls).toEqual(['사진'])
    await s.finish()
    expect(s.w.state.marked).toEqual(['사진'])
    s.w.shown('사진')
    await s.advance(WARM_DWELL_MS)
    s.w.shown('기타')
    s.w.shown('사진')
    await s.advance(WARM_DWELL_MS)
    expect(s.calls).toEqual(['사진'])
    expect(s.log).toEqual([expect.stringMatching(/^드라이브 목록 미리 읽기 \(\d+ms\)$/)])
  })

  it('passing through folders quickly reads none of them, only the one the user stays in', async () => {
    const s = setup()
    for (const d of ['a', 'a/b', 'a/b/c', 'a/b/c/d']) {
      s.w.shown(d)
      await s.advance(400)
    }
    await s.advance(WARM_DWELL_MS)
    expect(s.calls).toEqual(['a/b/c/d'])
  })

  it('a listing again of the same folder does not restart the wait', async () => {
    const s = setup()
    s.w.shown('a')
    await s.advance(1000)
    s.w.shown('a')
    await s.advance(500)
    expect(s.calls).toEqual(['a'])
  })

  it('after the keep time it may be read again (as long as the mount keeps a listing)', async () => {
    const s = setup()
    s.w.intent('a')
    await s.finish()
    await s.advance(WARM_KEEP_MS - 1)
    s.w.intent('a')
    expect(s.calls).toEqual(['a'])
    await s.advance(1)
    s.w.intent('a')
    expect(s.calls).toEqual(['a', 'a'])
  })
})

describe('one at a time', () => {
  it('a newer folder replaces the one waiting; the running one finishes', async () => {
    const s = setup()
    s.w.intent('one')
    s.w.intent('two')
    s.w.intent('three')
    expect(s.w.state).toMatchObject({ running: 'one', waiting: 'three' })
    await s.finish()
    expect(s.calls).toEqual(['one', 'three'])
    await s.finish()
    expect(s.w.state.marked).toEqual(['one', 'three'])
  })

  it('the menu intent reads at once, with no dwell', async () => {
    const s = setup()
    s.w.intent('검색/결과')
    expect(s.calls).toEqual(['검색/결과'])
  })
})

describe('forgetting', () => {
  it('the app forgetting a folder (or one above it) lets it be read again at its next visit (W4)', async () => {
    const s = setup()
    for (const d of ['a', 'a/b', 'c']) {
      s.w.intent(d)
      await s.finish()
    }
    s.w.forgot('a')
    expect(s.w.state.marked).toEqual(['c'])
    s.w.changed(['c'])
    expect(s.w.state.marked).toEqual([])
    s.w.shown('a/b')
    await s.advance(WARM_DWELL_MS)
    expect(s.calls).toEqual(['a', 'a/b', 'c', 'a/b'])
  })

  it('forgetting the top forgets everything; so does a disconnect or a restart of rclone', async () => {
    const s = setup()
    for (const d of ['a', 'b']) {
      s.w.intent(d)
      await s.finish()
    }
    s.w.forgot('')
    expect(s.w.state.marked).toEqual([])
    s.w.intent('a')
    await s.finish()
    s.w.shown('x')
    s.w.reset()
    expect(s.w.state).toEqual({ marked: [], waiting: null, running: null, dwell: null })
    await s.advance(WARM_DWELL_MS)
    expect(s.calls).toEqual(['a', 'b', 'a'])
  })

  it('a folder forgotten while it was being read is not marked (the mount may not hold it)', async () => {
    const s = setup()
    s.w.intent('a')
    s.w.forgot('a')
    await s.finish()
    expect(s.w.state.marked).toEqual([])
    s.w.intent('b')
    s.w.reset()
    await s.finish()
    expect(s.w.state.marked).toEqual([])
  })
})

describe('when it does not read', () => {
  it('not while not allowed (the drive not connected or held by safe mode, quitting)', async () => {
    const s = setup()
    s.state.allowed = false
    s.w.shown('a')
    await s.advance(WARM_DWELL_MS)
    s.w.intent('b')
    expect(s.calls).toEqual([])
    s.state.allowed = true
    s.w.intent('b')
    expect(s.calls).toEqual(['b'])
  })

  it('a failure is logged once and the folder may be tried again; a missing folder is not marked and not logged', async () => {
    const s = setup()
    s.w.intent('a')
    await s.finish('failed')
    s.w.intent('a')
    await s.finish('failed')
    s.w.intent('gone')
    await s.finish('missing')
    expect(s.calls).toEqual(['a', 'a', 'gone'])
    expect(s.w.state.marked).toEqual([])
    expect(s.log).toEqual([expect.stringMatching(/^드라이브 목록 미리 읽기 실패 \(\d+ms\)$/)])
  })

  it('a refresh that throws is a failure, and the next one still runs', async () => {
    const s = setup()
    const w = new WarmScheduler({
      refresh: () => {
        throw new Error('rc')
      },
      allowed: () => true,
      log: () => undefined
    })
    w.intent('a')
    await s.flush()
    expect(w.state.running).toBeNull()
  })
})

describe('rc vfs/refresh', () => {
  it('reads its answer as rclone gives it (scratch rcd, rclone 1.76)', () => {
    expect(refreshOutcome({ result: { sub: 'OK' } })).toBe('ok')
    expect(refreshOutcome({ result: { '': 'OK' } })).toBe('ok')
    expect(refreshOutcome({ result: { 'nope/missing': 'file does not exist' } })).toBe('missing')
    expect(refreshOutcome({ result: { a: 'some error' } })).toBe('failed')
    expect(refreshOutcome(null)).toBe('failed')
  })
  it('asks the top of the vault without `dir` (dir "" is answered "file does not exist")', () => {
    expect(refreshParams('gcrypt:', '')).toEqual({ fs: 'gcrypt:' })
    expect(refreshParams('gcrypt:', '사진/2024')).toEqual({ fs: 'gcrypt:', dir: '사진/2024' })
  })
})
