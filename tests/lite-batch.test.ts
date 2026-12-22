// v13.20: the batch of lightweight copies over the vault — the scan plan, the runner (skip, convert, fail, stop),
// the listing of a scope through rclone's operations/list, and the card's words.
import { describe, expect, it } from 'vitest'
import {
  IDLE_LITE_CLEANUP,
  companionName,
  planLiteBatch,
  planLiteCleanup,
  type LiteBatchState,
  type LiteCleanupState,
  type LiteQuality,
  type LiteScanEntry
} from '../src/shared/liteCopy'
import { LiteBatchRunner, LiteCleanupRunner, LiteRunLock, listVaultForLite } from '../src/main/vault/liteBatch'
import { LITE_CLEAN_TEXT, LITE_TEXT } from '../src/main/vault/liteCopy'
import {
  LITE_CLEAN_BUTTON,
  LITE_CLEAN_HELP,
  LITE_QUALITY_CHOICES,
  LITE_SCOPE_CHOICES,
  liteBatchActive,
  liteBatchCurrentLine,
  liteBatchFailureLines,
  liteBatchPercent,
  liteBatchRemaining,
  liteBatchStatusLine,
  liteCleanConfirm,
  liteCleanupActive,
  liteCleanupCurrentLine,
  liteCleanupFailureLines,
  liteCleanupPercent,
  liteCleanupRemaining,
  liteCleanupStatusLine,
  liteFolderLine,
  LITE_PAUSE_BUTTON,
  LITE_PAUSED_NOTE,
  LITE_RESUME_BUTTON
} from '../src/renderer/src/screens/liteCopyView'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

const MOD = Date.parse('2026-01-01T00:00:00Z')
const file = (path: string, size: number, modTimeMs = MOD): LiteScanEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  isDir: false,
  size,
  modTimeMs
})
const dir = (path: string): LiteScanEntry => ({ name: path.slice(path.lastIndexOf('/') + 1), path, isDir: true, size: 0 })

describe('planLiteBatch', () => {
  it('picks the videos without a current copy and skips the ones that already have one', () => {
    const entries: LiteScanEntry[] = [
      dir('가족'),
      file('가족/a.mp4', 1000),
      file(`가족/${companionName('a.mp4', '480p', 1000)}`, 300, MOD + 60_000),
      file('가족/b.mp4', 2000),
      // a stale copy: the original changed after this copy was made
      file(`가족/${companionName('b.mp4', '480p', 2000)}`, 400, MOD - 10 * 60_000),
      file('가족/c.mov', 500),
      // only a 720p copy: no 480p copy yet
      file(`가족/${companionName('c.mov', '720p', 500)}`, 100, MOD + 60_000),
      file('가족/사진.jpg', 100),
      dir('가족/밤'),
      file('가족/밤/night.mp4', 700),
      file(`가족/밤/${companionName('night.mp4', '480p', 700)}`, 200, MOD + 60_000),
      file('root.mp4', 900)
    ]
    const plan = planLiteBatch(entries, '480p')
    expect(plan.todo.map((t) => t.path)).toEqual(['가족/b.mp4', '가족/c.mov', 'root.mp4'])
    expect(plan.todo.find((t) => t.path === '가족/b.mp4')).toEqual({ path: '가족/b.mp4', name: 'b.mp4', size: 2000 })
    expect([...plan.skip].sort()).toEqual(['가족/a.mp4', '가족/밤/night.mp4'].sort())
    // v13.24: the two skipped videos both already had a current copy
    expect(plan).toMatchObject({ skippedExisting: 2, skippedTooLong: 0, skippedEmpty: 0 })
  })

  it('skips names that can not hold a copy name, empty files and copies themselves', () => {
    const long = `${'가'.repeat(45)}.mp4`
    const copy = companionName('x.mp4', '480p', 100)
    const entries: LiteScanEntry[] = [
      file(long, 100),
      file('empty.mp4', 0),
      file('x.mp4', 100),
      // copies are never videos, wherever they lie; one in another folder says nothing about x.mp4
      file(`가족/${copy}`, 50)
    ]
    const plan = planLiteBatch(entries, '480p')
    expect(plan.todo.map((t) => t.path)).toEqual(['x.mp4'])
    expect(plan.skip).toEqual([long, 'empty.mp4'])
    // v13.24: each skipped video is counted under its own reason
    expect(plan).toMatchObject({ skippedExisting: 0, skippedTooLong: 1, skippedEmpty: 1 })
  })
  it('the same videos again with the quality they were copied at: all skipped', () => {
    const entries: LiteScanEntry[] = [
      file('a.mp4', 1000),
      file(companionName('a.mp4', '720p', 1000), 100, MOD + 60_000)
    ]
    expect(planLiteBatch(entries, '720p')).toEqual({ todo: [], skip: ['a.mp4'], skippedExisting: 1, skippedTooLong: 0, skippedEmpty: 0 })
    expect(planLiteBatch(entries, '480p').todo.map((t) => t.path)).toEqual(['a.mp4'])
  })

  it('counts every skipped reason together (v13.24)', () => {
    const long = `${'가'.repeat(45)}.mp4`
    const entries: LiteScanEntry[] = [
      file('a.mp4', 1000),
      file(companionName('a.mp4', '480p', 1000), 100, MOD + 60_000),
      file('b.mp4', 2000),
      file(companionName('b.mp4', '480p', 2000), 100, MOD + 60_000),
      file(long, 100),
      file('empty.mp4', 0)
    ]
    expect(planLiteBatch(entries, '480p')).toMatchObject({
      todo: [],
      skippedExisting: 2,
      skippedTooLong: 1,
      skippedEmpty: 1
    })
    expect(planLiteBatch(entries, '480p').skip).toHaveLength(4)
  })

  it('plans only the picked videos and the videos below the picked folders (v13.24)', () => {
    const entries: LiteScanEntry[] = [
      dir('가족'),
      file('가족/a.mp4', 1000),
      file(`가족/${companionName('a.mp4', '480p', 1000)}`, 100, MOD + 60_000),
      file('가족/b.mp4', 2000),
      dir('가족/밤'),
      file('가족/밤/night.mp4', 700),
      file('가족/밤/night2.mp4', 800),
      file('root.mp4', 900),
      file('other/root2.mp4', 500)
    ]
    // only b.mp4 and the videos below 가족/밤: a.mp4 (already has a copy) and root.mp4 stay out of the plan
    const picked = planLiteBatch(entries, '480p', { paths: ['가족/b.mp4'], folders: ['가족/밤'] })
    expect(picked.todo.map((t) => t.path)).toEqual(['가족/밤/night.mp4', '가족/밤/night2.mp4', '가족/b.mp4'])
    expect(picked).toMatchObject({ skippedExisting: 0, skippedTooLong: 0, skippedEmpty: 0 })
    // a picked video that already has a copy is counted as skipped (이미 있음), and nothing else is touched
    const one = planLiteBatch(entries, '480p', { paths: ['가족/a.mp4'] })
    expect(one.todo).toEqual([])
    expect(one.skip).toEqual(['가족/a.mp4'])
    expect(one).toMatchObject({ skippedExisting: 1, skippedTooLong: 0, skippedEmpty: 0 })
    // nothing picked: nothing planned
    expect(planLiteBatch(entries, '480p', { paths: [], folders: [] })).toMatchObject({ todo: [], skip: [], skippedExisting: 0 })
  })
})

describe('LiteRunLock.single (right-click copy)', () => {
  it('is refused with the reason while a batch or a cleanup runs, and holds both off while it runs', async () => {
    const lock = new LiteRunLock()
    lock.tryAcquire('copy')
    await expect(lock.single(async () => 1)).rejects.toThrow(LITE_TEXT.busy)
    lock.release('copy')
    lock.tryAcquire('cleanup')
    await expect(lock.single(async () => 1)).rejects.toThrow(LITE_CLEAN_TEXT.busy)
    expect(lock.by).toBe('cleanup')
    lock.release('cleanup')
    let end!: () => void
    const one = lock.single(() => new Promise<void>((r) => (end = r)))
    expect([lock.tryAcquire('copy'), lock.tryAcquire('cleanup')]).toEqual([false, false])
    // A second single copy may overlap; one that fails or is cancelled does not free the lock under the other.
    await expect(lock.single(() => Promise.reject(new Error(LITE_TEXT.cancelled)))).rejects.toThrow(LITE_TEXT.cancelled)
    expect(lock.busy).toBe(true)
    end()
    await one
    expect(lock.busy).toBe(false)
    await expect(lock.single(() => Promise.reject(new Error('x')))).rejects.toThrow('x')
    expect(lock.busy).toBe(false)
  })
})

describe('the question before a cleanup', () => {
  it('says how many copies go and their size, that the originals stay, and warns of copies without an original', () => {
    const name = companionName('a.mp4', '480p', 100)
    const plan = planLiteCleanup([file('a.mp4', 100), file(name, 1024), file(`b/${name}`, 1024)])
    expect([plan.todo.length, plan.bytes, plan.orphan]).toEqual([2, 2048, 1])
    const t = liteCleanConfirm({ count: 2, bytes: 2048, orphan: 1 })
    expect(t.lines[0]).toBe('경량 사본 2개(합계 2.00 KB)를 Google Drive 휴지통으로 보냅니다.')
    expect(t.lines[1]).toContain('원본 동영상은 지우지 않습니다')
    expect(t.warning).toContain('1개는 같은 폴더에 원본이 없습니다')
    expect(liteCleanConfirm({ count: 2, bytes: 2048, orphan: 0 }).warning).toBeNull()
    expect(liteCleanConfirm({ count: 0, bytes: 0, orphan: 0 }).lines).toEqual(['정리할 경량 사본이 없습니다.'])
  })
})

describe('planLiteCleanup (v13.21)', () => {
  it('lists every valid copy in path order with its standing (current, stale, orphan)', () => {
    const a480 = companionName('a.mp4', '480p', 1000)
    const a720 = companionName('a.mp4', '720p', 1000)
    const b480 = companionName('b.mp4', '480p', 2000)
    const gone = companionName('gone.mp4', '480p', 500)
    const night = companionName('night.mp4', '480p', 700)
    const root = companionName('root.mp4', '480p', 900)
    const entries: LiteScanEntry[] = [
      dir('가족'),
      file('가족/a.mp4', 1000),
      file(`가족/${a480}`, 300, MOD + 60_000),
      file(`가족/${a720}`, 500, MOD + 60_000),
      file('가족/b.mp4', 2000),
      // stale: the original was written after this copy was made
      file(`가족/${b480}`, 400, MOD - 10 * 60_000),
      // orphan: its original is not in the folder
      file(`가족/${gone}`, 100, MOD),
      file('가족/사진.jpg', 100),
      // carries the marker but is not a copy parseCompanionName reads: never taken
      file('가족/notes.__cv480p.mp4', 10),
      dir('가족/밤'),
      file('가족/밤/night.mp4', 700),
      file(`가족/밤/${night}`, 200, MOD + 60_000),
      file(root, 150, MOD + 60_000)
    ]
    const plan = planLiteCleanup(entries)
    const want = [
      [`가족/${a480}`, 'a.mp4', 'current'],
      [`가족/${a720}`, 'a.mp4', 'current'],
      [`가족/${b480}`, 'b.mp4', 'stale'],
      [`가족/${gone}`, 'gone.mp4', 'orphan'],
      [`가족/밤/${night}`, 'night.mp4', 'current'],
      [root, 'root.mp4', 'orphan']
    ] as [string, string, string][]
    want.sort((x, y) => x[0].localeCompare(y[0], 'ko', { numeric: true }))
    expect(plan.todo.map((t) => [t.path, t.sourceName, t.standing])).toEqual(want)
    expect(plan.orphan).toBe(2)
    expect(plan.todo.some((t) => t.name === '가족/notes.__cv480p.mp4' || t.path.endsWith('notes.__cv480p.mp4'))).toBe(false)
    expect(plan.todo.some((t) => t.path.endsWith('a.mp4') || t.path.endsWith('사진.jpg'))).toBe(false)
  })

  it('finds nothing in a folder of originals and other files', () => {
    const plan = planLiteCleanup([dir('가족'), file('가족/a.mp4', 100), file('가족/사진.jpg', 100)])
    expect(plan).toEqual({ todo: [], orphan: 0, bytes: 0 })
  })
})

type CopyCall = { path: string; quality: LiteQuality; signal: AbortSignal; onProgress?: (bytes: number) => void }

function makeRunner(o: {
  entries: LiteScanEntry[] | (() => LiteScanEntry[])
  copy?: (c: CopyCall) => Promise<void>
  quality?: LiteQuality
  now?: () => number
  progressMs?: number
  listError?: string
  lock?: LiteRunLock
  concurrency?: number
}) {
  const states: LiteBatchState[] = []
  const calls: CopyCall[] = []
  const runner = new LiteBatchRunner({
    list: async () => (typeof o.entries === 'function' ? o.entries() : o.entries),
    copy: async (c) => {
      calls.push(c)
      if (o.copy) return o.copy(c)
    },
    onState: (s) => states.push(s),
    ...(o.now ? { now: o.now } : {}),
    ...(o.progressMs !== undefined ? { progressMs: o.progressMs } : {}),
    ...(o.lock ? { lock: o.lock } : {}),
    ...(o.concurrency !== undefined ? { concurrency: o.concurrency } : {})
  })
  return { runner, states, calls }
}

describe('LiteBatchRunner', () => {
  it('converts the videos without a copy, skips the rest, counts a failure and pushes every state', async () => {
    const entries: LiteScanEntry[] = [
      file('가족/v1.mp4', 1000),
      file('가족/v2.mp4', 2000),
      file(`가족/${companionName('v2.mp4', '480p', 2000)}`, 100, MOD + 60_000),
      file('가족/v3.mp4', 3000),
      file('가족/v4.mp4', 4000)
    ]
    const { runner, states, calls } = makeRunner({
      entries,
      now: () => MOD,
      copy: async (c) => {
        c.onProgress?.(1000)
        if (c.path === '가족/v3.mp4') throw new Error('경량 사본을 만들지 못했습니다: boom.')
        c.onProgress?.(500_000)
      }
    })
    const started = runner.start({ scope: { kind: 'all' }, quality: '480p' })
    expect(started.phase).toBe('scanning')
    await runner.whenDone()
    expect(calls.map((c) => c.path)).toEqual(['가족/v1.mp4', '가족/v3.mp4', '가족/v4.mp4'])
    expect(calls.every((c) => c.quality === '480p')).toBe(true)
    expect(runner.active).toBe(false)
    const end = runner.current
    expect(end).toMatchObject({
      phase: 'done',
      scope: { kind: 'all' },
      quality: '480p',
      total: 4,
      done: 2,
      skipped: 1,
      skippedExisting: 1,
      skippedTooLong: 0,
      skippedEmpty: 0,
      failed: 1,
      handled: 4,
      current: null,
      currentBytes: 0,
      error: null,
      startedAt: MOD,
      endedAt: MOD
    })
    expect(end.failures).toEqual([{ path: '가족/v3.mp4', reason: '경량 사본을 만들지 못했습니다: boom.' }])
    // the states went through scanning → running (with the current file) → done
    expect(states[0].phase).toBe('scanning')
    expect(states.some((s) => s.phase === 'running' && s.current === '가족/v1.mp4')).toBe(true)
    expect(states.some((s) => s.phase === 'running' && s.currentBytes === 1000)).toBe(true)
    expect(states[states.length - 1]).toBe(end)
    expect(states.every((s) => !Number.isNaN(s.handled))).toBe(true)
  })

  it('does nothing (and says so) when every video already has a copy', async () => {
    const entries: LiteScanEntry[] = [
      file('a.mp4', 100),
      file(companionName('a.mp4', '480p', 100), 20, MOD + 60_000)
    ]
    const { runner, calls } = makeRunner({ entries })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await runner.whenDone()
    expect(calls).toHaveLength(0)
    expect(runner.current).toMatchObject({ phase: 'done', total: 1, skipped: 1, done: 0, failed: 0, handled: 1 })
    expect(runner.current).toMatchObject({ skippedExisting: 1, skippedTooLong: 0, skippedEmpty: 0 })
  })

  it('converts only the picked videos and the videos below the picked folders, counting skip reasons (v13.24)', async () => {
    const long = `${'가'.repeat(45)}.mp4`
    const entries: LiteScanEntry[] = [
      dir('가족'),
      file('가족/a.mp4', 1000),
      file(`가족/${companionName('a.mp4', '480p', 1000)}`, 100, MOD + 60_000),
      file('가족/b.mp4', 2000),
      file(long, 100),
      file('가족/empty.mp4', 0),
      dir('가족/밤'),
      file('가족/밤/night.mp4', 700),
      file('root.mp4', 900)
    ]
    const { runner, calls } = makeRunner({ entries, now: () => MOD })
    runner.start({
      scope: { kind: 'pick', paths: ['가족/a.mp4', long, '가족/empty.mp4'], folders: ['가족/밤'] },
      quality: '480p'
    })
    await runner.whenDone()
    // root.mp4 was not picked and 가족/ is not a picked folder: not converted, not counted
    expect(calls.map((c) => c.path)).toEqual(['가족/밤/night.mp4'])
    expect(runner.current).toMatchObject({
      phase: 'done',
      scope: { kind: 'pick', paths: ['가족/a.mp4', long, '가족/empty.mp4'], folders: ['가족/밤'] },
      total: 4,
      done: 1,
      skipped: 3,
      skippedExisting: 1,
      skippedTooLong: 1,
      skippedEmpty: 1,
      failed: 0,
      handled: 4
    })
  })

  it('throttles the byte progress it tells', async () => {
    let clock = 1000
    const { runner, states } = makeRunner({
      entries: [file('a.mp4', 100)],
      now: () => clock,
      progressMs: 100,
      copy: async (c) => {
        c.onProgress?.(10) // told at once (1000)
        clock = 1050
        c.onProgress?.(20) // too soon: not told
        clock = 1150
        c.onProgress?.(30) // told
        clock = 1160
        c.onProgress?.(40) // too soon
      }
    })
    runner.start({ scope: { kind: 'all' }, quality: '720p' })
    await runner.whenDone()
    expect(states.map((s) => s.currentBytes)).toContain(10)
    expect(states.map((s) => s.currentBytes)).toContain(30)
    expect(states.map((s) => s.currentBytes)).not.toContain(20)
  })

  it('stops: the video under way is cancelled and no further one starts', async () => {
    const entries: LiteScanEntry[] = [file('a.mp4', 100), file('b.mp4', 200), file('c.mp4', 300)]
    let onCopy: (() => void) | null = null
    const { runner, calls, states } = makeRunner({
      entries,
      copy: (c) =>
        new Promise<void>((_resolve, reject) => {
          onCopy = () => reject(new Error(LITE_TEXT.cancelled))
          c.signal.addEventListener('abort', () => reject(new Error(LITE_TEXT.cancelled)), { once: true })
        })
    })
    runner.start({ scope: { kind: 'folder', path: '가족' }, quality: '480p' })
    await new Promise((r) => setTimeout(r, 0))
    // v13.22: two videos are converted at once, so both under way are cancelled and neither is counted as failed
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4'])
    const stopping = runner.stop()
    expect(stopping.phase).toBe('stopping')
    expect(runner.current.scope).toEqual({ kind: 'folder', path: '가족' })
    await runner.whenDone()
    expect(runner.current.phase).toBe('cancelled')
    expect(runner.current).toMatchObject({ current: null, done: 0, failed: 0, handled: 0, total: 3 })
    expect(calls).toHaveLength(2)
    expect(states[states.length - 1].phase).toBe('cancelled')
    expect(runner.stop()).toBe(runner.current)
    void onCopy
  })

  it('converts up to two videos at once and shows both as active (v13.22)', async () => {
    const entries: LiteScanEntry[] = [file('a.mp4', 100), file('b.mp4', 200), file('c.mp4', 300)]
    const releases: (() => void)[] = []
    const { runner, calls } = makeRunner({
      entries,
      copy: () =>
        new Promise<void>((resolve) => {
          releases.push(resolve)
        })
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await tick()
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4'])
    expect(runner.current.active?.map((a) => a.path)).toEqual(['a.mp4', 'b.mp4'])
    expect(runner.current.current).toBe('a.mp4')
    expect(liteBatchCurrentLine(runner.current)).toBe('지금 변환 중: a.mp4 · b.mp4')
    releases.shift()?.()
    await tick()
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4', 'c.mp4'])
    expect(runner.current).toMatchObject({ phase: 'running', done: 1, handled: 1, total: 3 })
    while (releases.length > 0) releases.shift()?.()
    await tick()
    while (releases.length > 0) releases.shift()?.()
    await runner.whenDone()
    expect(runner.current).toMatchObject({ phase: 'done', done: 3, failed: 0, handled: 3, total: 3 })
    expect(runner.current.active).toEqual([])
    expect(runner.current.current).toBeNull()
  })

  it('pauses: the videos being converted are cancelled (not failed), the queue and counts stay, and resume continues (v13.22)', async () => {
    const entries: LiteScanEntry[] = [file('a.mp4', 100), file('b.mp4', 200), file('c.mp4', 300), file('d.mp4', 400)]
    const held = new Map<string, () => void>()
    let afterPause = false
    const { runner, calls } = makeRunner({
      entries,
      now: () => MOD,
      copy: (c) =>
        new Promise<void>((resolve, reject) => {
          if (afterPause) return resolve()
          c.signal.addEventListener('abort', () => reject(new Error(LITE_TEXT.cancelled)), { once: true })
          held.set(c.path, resolve)
        })
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await tick()
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4'])
    held.get('a.mp4')?.()
    await tick()
    // a is done and its worker took c; b and c are under way
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4', 'c.mp4'])
    expect(runner.current).toMatchObject({ phase: 'running', done: 1, failed: 0, handled: 1, total: 4 })
    expect(runner.pause().phase).toBe('pausing')
    expect(runner.pause().phase).toBe('pausing')
    await tick()
    expect(runner.current.phase).toBe('paused')
    expect(runner.current).toMatchObject({ done: 1, skipped: 0, failed: 0, handled: 1, total: 4, current: null, currentBytes: 0 })
    expect(runner.current.active).toEqual([])
    expect(runner.active).toBe(true)
    expect(() => runner.start({ scope: { kind: 'all' }, quality: '480p' })).toThrow(LITE_TEXT.busy)
    expect(liteBatchRemaining(runner.current)).toBe(3)
    expect(liteBatchStatusLine(runner.current)).toBe('일시정지됨 · 이미 만든 1개는 Drive에 저장됨 · 남은 3개 대기 중')
    expect(runner.pause().phase).toBe('paused')
    afterPause = true
    expect(runner.resume().phase).toBe('running')
    await runner.whenDone()
    expect(runner.current).toMatchObject({ phase: 'done', done: 4, skipped: 0, failed: 0, handled: 4, total: 4 })
    // b and c were cancelled by the pause and go back to the front of the queue in path order
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4', 'c.mp4', 'b.mp4', 'c.mp4', 'd.mp4'])
  })

  it('pausing while scanning keeps the plan as the queue and waits for resume (v13.22)', async () => {
    let releaseList: (() => void) | null = null
    const calls: string[] = []
    const runner = new LiteBatchRunner({
      list: () =>
        new Promise<LiteScanEntry[]>((resolve) => {
          releaseList = () => resolve([file('a.mp4', 100), file('b.mp4', 200)])
        }),
      copy: async (c) => {
        calls.push(c.path)
      },
      onState: () => undefined
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    expect(runner.pause().phase).toBe('pausing')
    ;(releaseList as (() => void) | null)?.()
    await tick()
    expect(runner.current.phase).toBe('paused')
    expect(runner.current).toMatchObject({ total: 2, done: 0, handled: 0, skipped: 0, failed: 0 })
    expect(calls).toEqual([])
    expect(runner.active).toBe(true)
    runner.resume()
    await runner.whenDone()
    expect(runner.current).toMatchObject({ phase: 'done', done: 2, handled: 2, total: 2 })
    expect(calls).toEqual(['a.mp4', 'b.mp4'])
  })

  it('stopping while paused keeps what was made and starts nothing more (v13.22)', async () => {
    const entries: LiteScanEntry[] = [file('a.mp4', 100), file('b.mp4', 200)]
    const held = new Map<string, () => void>()
    const { runner, calls } = makeRunner({
      entries,
      copy: (c) =>
        new Promise<void>((resolve, reject) => {
          c.signal.addEventListener('abort', () => reject(new Error(LITE_TEXT.cancelled)), { once: true })
          held.set(c.path, resolve)
        })
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await tick()
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4'])
    held.get('a.mp4')?.()
    await tick()
    runner.pause()
    await tick()
    expect(runner.current.phase).toBe('paused')
    expect(runner.current).toMatchObject({ done: 1, handled: 1, total: 2, current: null })
    expect(runner.stop().phase).toBe('cancelled')
    await runner.whenDone()
    expect(runner.current.phase).toBe('cancelled')
    expect(runner.current).toMatchObject({ done: 1, failed: 0, handled: 1, total: 2 })
    expect(calls.map((c) => c.path)).toEqual(['a.mp4', 'b.mp4'])
    expect(runner.active).toBe(false)
    expect(liteBatchStatusLine(runner.current)).toContain('완료된 1개는 Drive에 그대로 유지')
    expect(liteBatchStatusLine(runner.current)).toContain('남은 1개는 시작하지 않았습니다')
  })

  it('refuses a second run while one is under way', async () => {
    const hold: { release?: () => void } = {}
    const { runner } = makeRunner({
      entries: [file('a.mp4', 100)],
      copy: () =>
        new Promise<void>((resolve) => {
          hold.release = resolve
        })
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await new Promise((r) => setTimeout(r, 0))
    expect(runner.active).toBe(true)
    expect(() => runner.start({ scope: { kind: 'all' }, quality: '480p' })).toThrow(LITE_TEXT.busy)
    hold.release?.()
    await runner.whenDone()
    expect(runner.current.phase).toBe('done')
  })

  it('ends in failed with the reason when the vault can not be listed', async () => {
    const runner = new LiteBatchRunner({
      list: async () => {
        throw new Error('보관함에서 영상 목록을 읽지 못했습니다: boom')
      },
      copy: async () => undefined,
      onState: () => undefined
    })
    runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await runner.whenDone()
    expect(runner.current.phase).toBe('failed')
    expect(runner.current.error).toBe('보관함에서 영상 목록을 읽지 못했습니다: boom')
    expect(runner.active).toBe(false)
  })
})

type CleanupCall = { path: string; sourceName: string; orphan: boolean; signal: AbortSignal }

function makeCleanupRunner(o: {
  entries: LiteScanEntry[] | (() => LiteScanEntry[])
  remove?: (c: CleanupCall) => Promise<void>
  now?: () => number
  lock?: LiteRunLock
  listError?: string
}) {
  const states: LiteCleanupState[] = []
  const calls: CleanupCall[] = []
  const runner = new LiteCleanupRunner({
    list: async () => {
      if (o.listError) throw new Error(o.listError)
      return typeof o.entries === 'function' ? o.entries() : o.entries
    },
    remove: async (c) => {
      calls.push(c)
      if (o.remove) return o.remove(c)
    },
    onState: (s) => states.push(s),
    ...(o.now ? { now: o.now } : {}),
    ...(o.lock ? { lock: o.lock } : {})
  })
  return { runner, states, calls }
}

describe('LiteCleanupRunner (v13.21)', () => {
  const a480 = companionName('a.mp4', '480p', 1000)
  const gone480 = companionName('gone.mp4', '480p', 500)
  const c480 = companionName('c.mp4', '480p', 300)

  it('removes every copy in path order, counts deleted and orphan copies, and pushes every state', async () => {
    const entries: LiteScanEntry[] = [
      file('가족/a.mp4', 1000),
      file(`가족/${a480}`, 300, MOD + 60_000),
      file(`가족/${gone480}`, 100, MOD),
      file('가족/c.mp4', 300),
      file(`가족/${c480}`, 90, MOD + 60_000),
      file('가족/사진.jpg', 100)
    ]
    const { runner, states, calls } = makeCleanupRunner({
      entries,
      now: () => MOD,
      remove: async (c) => {
        if (c.path.endsWith(c480)) throw new Error('지우지 못했습니다: boom')
      }
    })
    const started = runner.start({ scope: { kind: 'all' } })
    expect(started.phase).toBe('scanning')
    await runner.whenDone()
    expect(calls.map((c) => c.path)).toEqual([`가족/${a480}`, `가족/${c480}`, `가족/${gone480}`])
    expect(calls.find((c) => c.path.endsWith(a480))?.sourceName).toBe('a.mp4')
    expect(calls.find((c) => c.path.endsWith(gone480))?.orphan).toBe(true)
    expect(runner.active).toBe(false)
    const end = runner.current
    expect(end).toMatchObject({
      phase: 'done',
      scope: { kind: 'all' },
      total: 3,
      deleted: 2,
      orphan: 1,
      failed: 1,
      handled: 3,
      current: null,
      error: null,
      startedAt: MOD,
      endedAt: MOD
    })
    expect(end.failures).toEqual([{ path: `가족/${c480}`, reason: '지우지 못했습니다: boom' }])
    expect(states[0].phase).toBe('scanning')
    expect(states.some((s) => s.phase === 'running' && s.current === `가족/${a480}`)).toBe(true)
    expect(states[states.length - 1]).toBe(end)
  })

  it('does nothing (and says so) when the scope has no copies', async () => {
    const { runner, calls } = makeCleanupRunner({ entries: [file('a.mp4', 100), file('사진.jpg', 10)] })
    runner.start({ scope: { kind: 'all' } })
    await runner.whenDone()
    expect(calls).toHaveLength(0)
    expect(runner.current).toMatchObject({ phase: 'done', total: 0, deleted: 0, orphan: 0, failed: 0, handled: 0 })
  })

  it('stops: no further copy starts and the state ends cancelled', async () => {
    const entries: LiteScanEntry[] = [
      file('a.mp4', 100),
      file('b.mp4', 200),
      file(companionName('a.mp4', '480p', 100), 20, MOD + 60_000),
      file(companionName('b.mp4', '480p', 200), 20, MOD + 60_000)
    ]
    const { runner, calls, states } = makeCleanupRunner({
      entries,
      remove: (c) =>
        new Promise<void>((_resolve, reject) => {
          c.signal.addEventListener('abort', () => reject(new Error(LITE_CLEAN_TEXT.cancelled)), { once: true })
        })
    })
    runner.start({ scope: { kind: 'folder', path: '' } })
    await new Promise((r) => setTimeout(r, 0))
    expect(calls).toHaveLength(1)
    const stopping = runner.stop()
    expect(stopping.phase).toBe('stopping')
    await runner.whenDone()
    expect(runner.current.phase).toBe('cancelled')
    expect(runner.current.current).toBeNull()
    expect(calls).toHaveLength(1)
    expect(states[states.length - 1].phase).toBe('cancelled')
  })

  it('pauses after the copy under way and resumes from its queue with counts kept (v13.22)', async () => {
    const entries: LiteScanEntry[] = ['a', 'b', 'c', 'd'].flatMap((n) => [
      file(`가족/${n}.mp4`, 1000),
      file(`가족/${companionName(`${n}.mp4`, '480p', 1000)}`, 100, MOD + 60_000)
    ])
    const plan = planLiteCleanup(entries)
    const order = plan.todo.map((t) => t.path)
    let afterPause = false
    const held = new Map<string, () => void>()
    const { runner, calls } = makeCleanupRunner({
      entries,
      now: () => MOD,
      remove: (c) =>
        new Promise<void>((resolve, reject) => {
          if (afterPause) return resolve()
          c.signal.addEventListener('abort', () => reject(new Error(LITE_CLEAN_TEXT.cancelled)), { once: true })
          held.set(c.path, resolve)
        })
    })
    runner.start({ scope: { kind: 'all' } })
    await tick()
    expect(calls.map((c) => c.path)).toEqual([order[0]])
    held.get(order[0])?.()
    await tick()
    expect(calls.map((c) => c.path)).toEqual([order[0], order[1]])
    expect(runner.pause().phase).toBe('pausing')
    await tick()
    expect(runner.current.phase).toBe('paused')
    expect(runner.current).toMatchObject({ total: 4, deleted: 1, handled: 1, failed: 0, orphan: 0, current: null })
    expect(runner.active).toBe(true)
    expect(liteCleanupRemaining(runner.current)).toBe(3)
    expect(liteCleanupStatusLine(runner.current)).toBe('일시정지됨 · 지운 1개는 Drive 휴지통으로 옮김 · 남은 3개 대기 중')
    expect(liteCleanupCurrentLine(runner.current)).toBe('')
    afterPause = true
    expect(runner.resume().phase).toBe('running')
    await runner.whenDone()
    expect(runner.current).toMatchObject({ phase: 'done', total: 4, deleted: 4, handled: 4, failed: 0, orphan: 0 })
    expect(calls.map((c) => c.path)).toEqual([order[0], order[1], order[1], order[2], order[3]])
  })

  it('stopping while paused keeps the deleted count and removes nothing more (v13.22)', async () => {
    const entries: LiteScanEntry[] = ['a', 'b'].flatMap((n) => [
      file(`가족/${n}.mp4`, 1000),
      file(`가족/${companionName(`${n}.mp4`, '480p', 1000)}`, 100, MOD + 60_000)
    ])
    const plan = planLiteCleanup(entries)
    const order = plan.todo.map((t) => t.path)
    const held = new Map<string, () => void>()
    const { runner, calls } = makeCleanupRunner({
      entries,
      remove: (c) =>
        new Promise<void>((resolve, reject) => {
          c.signal.addEventListener('abort', () => reject(new Error(LITE_CLEAN_TEXT.cancelled)), { once: true })
          held.set(c.path, resolve)
        })
    })
    runner.start({ scope: { kind: 'all' } })
    await tick()
    held.get(order[0])?.()
    await tick()
    runner.pause()
    await tick()
    expect(runner.current.phase).toBe('paused')
    expect(runner.current).toMatchObject({ total: 2, deleted: 1, handled: 1 })
    expect(runner.stop().phase).toBe('cancelled')
    await runner.whenDone()
    expect(runner.current.phase).toBe('cancelled')
    expect(runner.current).toMatchObject({ deleted: 1, failed: 0, handled: 1, total: 2 })
    expect(calls.map((c) => c.path)).toEqual([order[0], order[1]])
    expect(runner.active).toBe(false)
  })

  it('refuses a second run while one is under way', async () => {
    const hold: { release?: () => void } = {}
    const { runner } = makeCleanupRunner({
      entries: [file('a.mp4', 100), file(companionName('a.mp4', '480p', 100), 20, MOD + 60_000)],
      remove: () =>
        new Promise<void>((resolve) => {
          hold.release = resolve
        })
    })
    runner.start({ scope: { kind: 'all' } })
    await new Promise((r) => setTimeout(r, 0))
    expect(runner.active).toBe(true)
    expect(() => runner.start({ scope: { kind: 'all' } })).toThrow(LITE_CLEAN_TEXT.busy)
    hold.release?.()
    await runner.whenDone()
    expect(runner.current.phase).toBe('done')
  })

  it('shares one lock with the copy batch: neither starts while the other runs', async () => {
    const lock = new LiteRunLock()
    const copyHold: { release?: () => void } = {}
    const cleanHold: { release?: () => void } = {}
    const copy = makeRunner({
      entries: [file('a.mp4', 100)],
      lock,
      copy: () =>
        new Promise<void>((resolve) => {
          copyHold.release = resolve
        })
    })
    const clean = makeCleanupRunner({
      entries: [file('a.mp4', 100), file(companionName('a.mp4', '480p', 100), 20, MOD + 60_000)],
      lock,
      remove: () =>
        new Promise<void>((resolve) => {
          cleanHold.release = resolve
        })
    })
    copy.runner.start({ scope: { kind: 'all' }, quality: '480p' })
    await new Promise((r) => setTimeout(r, 0))
    expect(lock.by).toBe('copy')
    expect(() => clean.runner.start({ scope: { kind: 'all' } })).toThrow(LITE_CLEAN_TEXT.busy)
    copyHold.release?.()
    await copy.runner.whenDone()
    expect(lock.busy).toBe(false)

    clean.runner.start({ scope: { kind: 'all' } })
    await new Promise((r) => setTimeout(r, 0))
    expect(lock.by).toBe('cleanup')
    expect(() => copy.runner.start({ scope: { kind: 'all' }, quality: '480p' })).toThrow(LITE_TEXT.busy)
    cleanHold.release?.()
    await clean.runner.whenDone()
    expect(lock.busy).toBe(false)
    expect(clean.runner.current.phase).toBe('done')
    expect(copy.runner.current.phase).toBe('done')
  })

  it('ends in failed with the reason when the vault can not be listed', async () => {
    const { runner } = makeCleanupRunner({ entries: [], listError: '보관함에서 영상 목록을 읽지 못했습니다: boom' })
    runner.start({ scope: { kind: 'all' } })
    await runner.whenDone()
    expect(runner.current.phase).toBe('failed')
    expect(runner.current.error).toBe('보관함에서 영상 목록을 읽지 못했습니다: boom')
    expect(runner.active).toBe(false)
  })
})

describe('listVaultForLite', () => {
  const item = (Path: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    Path,
    Name: Path.slice(Path.lastIndexOf('/') + 1),
    Size: 10,
    ModTime: new Date(MOD).toISOString(),
    IsDir: false,
    ...extra
  })

  it('lists the whole vault: the top, then one recursive listing per top folder', async () => {
    const calls: { remote: string; recurse: boolean }[] = []
    const rc = (async (_endpoint: string, params: Record<string, any>) => {
      const recursive = params.opt?.recurse === true
      calls.push({ remote: params.remote, recurse: recursive })
      if (params.remote === '') {
        return {
          list: [
            item('가족', { IsDir: true, Size: 0 }),
            item('루트.mp4'),
            item('메모.txt')
          ]
        }
      }
      if (params.remote === '가족') {
        return {
          list: [
            item('가족/a.mp4'),
            item('가족/밤', { IsDir: true, Size: 0 }),
            item('가족/밤/b.mp4', { Size: 20 })
          ]
        }
      }
      return { list: [] }
    }) as never
    const entries = await listVaultForLite(rc, 'gcrypt', { kind: 'all' })
    expect(calls).toEqual([
      { remote: '', recurse: false },
      { remote: '가족', recurse: true }
    ])
    expect(entries.map((e) => e.path)).toEqual(['가족', '루트.mp4', '메모.txt', '가족/a.mp4', '가족/밤', '가족/밤/b.mp4'])
    expect(entries.find((e) => e.path === '가족/밤/b.mp4')).toMatchObject({ name: 'b.mp4', isDir: false, size: 20, modTimeMs: MOD })
  })

  it('lists one folder and everything below it with one recursive call', async () => {
    const calls: { remote: string; recurse: boolean }[] = []
    const rc = (async (_endpoint: string, params: Record<string, any>) => {
      calls.push({ remote: params.remote, recurse: params.opt?.recurse === true })
      return { list: [item('가족/밤/b.mp4')] }
    }) as never
    const entries = await listVaultForLite(rc, 'gcrypt', { kind: 'folder', path: '가족/밤' })
    expect(calls).toEqual([{ remote: '가족/밤', recurse: true }])
    expect(entries).toEqual([{ name: 'b.mp4', path: '가족/밤/b.mp4', isDir: false, size: 10, modTimeMs: MOD }])
  })

  it('says in Korean when the listing fails', async () => {
    const rc = (async () => {
      throw new Error('directory not found [id=abc123]')
    }) as never
    await expect(listVaultForLite(rc, 'gcrypt', { kind: 'all' })).rejects.toThrow('보관함에서 영상 목록을 읽지 못했습니다')
  })

  it('lists the picked videos by their folders one level deep and the picked folders recursively (v13.24)', async () => {
    const calls: { remote: string; recurse: boolean }[] = []
    const rc = (async (_endpoint: string, params: Record<string, any>) => {
      const recursive = params.opt?.recurse === true
      calls.push({ remote: params.remote, recurse: recursive })
      if (params.remote === '가족') return { list: [item('가족/a.mp4'), item('가족/b.mp4'), item('가족/밤', { IsDir: true, Size: 0 })] }
      if (params.remote === '가족/밤') {
        return { list: [item('가족/밤/night.mp4'), item('가족/밤/deep', { IsDir: true, Size: 0 }), item('가족/밤/deep/d.mp4')] }
      }
      if (params.remote === '다른') return { list: [item('다른/c.mp4')] }
      if (params.remote === '') return { list: [item('root.mp4')] }
      return { list: [] }
    }) as never
    // 가족/밤 and a folder inside another picked folder (가족/밤/deep) are listed once; the root video's folder is ''
    const entries = await listVaultForLite(rc, 'gcrypt', {
      kind: 'pick',
      paths: ['가족/a.mp4', 'root.mp4'],
      folders: ['가족/밤', '가족/밤/deep', '다른']
    })
    expect(calls).toEqual([
      { remote: '가족/밤', recurse: true },
      { remote: '다른', recurse: true },
      { remote: '가족', recurse: false },
      { remote: '', recurse: false }
    ])
    expect(entries.map((e) => e.path)).toEqual([
      '가족/밤/night.mp4',
      '가족/밤/deep',
      '가족/밤/deep/d.mp4',
      '다른/c.mp4',
      '가족/a.mp4',
      '가족/b.mp4',
      '가족/밤',
      'root.mp4'
    ])
  })
})

describe('lite copy card texts', () => {
  const base: LiteBatchState = {
    phase: 'idle',
    scope: null,
    quality: null,
    total: 0,
    done: 0,
    skipped: 0,
    skippedExisting: 0,
    skippedTooLong: 0,
    skippedEmpty: 0,
    failed: 0,
    handled: 0,
    current: null,
    currentBytes: 0,
    error: null,
    failures: [],
    startedAt: null,
    endedAt: null
  }

  it('offers the two scopes and the two qualities', () => {
    expect(LITE_SCOPE_CHOICES.map((c) => c.label)).toEqual(['보관함 전체', '폴더별 선택'])
    expect(LITE_SCOPE_CHOICES.map((c) => c.value)).toEqual(['all', 'folder'])
    expect(LITE_QUALITY_CHOICES.map((c) => c.label)).toEqual(['480p — 가볍게', '720p — 더 선명하게'])
    expect(LITE_QUALITY_CHOICES.map((c) => c.value)).toEqual(['480p', '720p'])
  })

  it('names the folder, or says it still has to be picked', () => {
    expect(liteFolderLine(null)).toBe('고른 폴더가 없습니다')
    expect(liteFolderLine('')).toBe('보관함 맨 위 (전체)')
    expect(liteFolderLine('가족/여행')).toBe('가족/여행')
    const long = `가족/${'아주 긴 폴더 이름/'.repeat(10)}끝`
    expect(liteFolderLine(long)).toContain('…')
    expect(liteFolderLine(long).length).toBeLessThan(long.length)
  })

  it('shows scanning, the counts with a percentage, pausing, ending, cancelling and a failed start', () => {
    expect(liteBatchActive({ ...base, phase: 'scanning' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'running' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'pausing' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'paused' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'stopping' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'done' })).toBe(false)
    expect(liteBatchActive(null)).toBe(false)

    expect(LITE_PAUSE_BUTTON).toBe('일시정지')
    expect(LITE_RESUME_BUTTON).toBe('계속')
    expect(LITE_PAUSED_NOTE).toContain('계속')

    expect(liteBatchPercent({ ...base, total: 4, handled: 1 })).toBe(25)
    expect(liteBatchPercent({ ...base, total: 0, handled: 0 })).toBe(0)

    expect(liteBatchStatusLine({ ...base, phase: 'scanning' })).toBe('보관함에서 영상을 찾는 중…')
    expect(liteBatchStatusLine({ ...base, phase: 'running', total: 4, handled: 1, skipped: 1 })).toBe(
      '1 / 4 (25%) · 완료 0 · 건너뜀 1 · 실패 0'
    )
    expect(liteBatchStatusLine({ ...base, phase: 'pausing', total: 4, handled: 1, skipped: 1 })).toBe(
      '일시정지하는 중… 1 / 4 · 완료 0 · 건너뜀 1 · 실패 0'
    )
    // v13.22: a pause says what is already on Drive and what is waiting
    expect(liteBatchStatusLine({ ...base, phase: 'paused', total: 4, handled: 2, done: 1, skipped: 1 })).toBe(
      '일시정지됨 · 이미 만든 1개는 Drive에 저장됨 · 남은 2개 대기 중'
    )
    expect(liteBatchRemaining({ ...base, total: 4, handled: 2 })).toBe(2)
    expect(liteBatchStatusLine({ ...base, phase: 'stopping', total: 4, handled: 2, done: 2 })).toContain('멈추는 중…')
    expect(liteBatchStatusLine({ ...base, phase: 'done', total: 3, done: 2, skipped: 1 })).toBe(
      '마쳤습니다. 완료 2 · 건너뜀 1 · 실패 0'
    )
    // v13.24: the skipped reasons are named beside the total (only the reasons that were counted)
    expect(
      liteBatchStatusLine({ ...base, phase: 'done', total: 15, done: 3, skipped: 12, skippedExisting: 9, skippedTooLong: 3 })
    ).toBe('마쳤습니다. 완료 3 · 건너뜀 12 (이미 있음 9 · 이름 너무 김 3) · 실패 0')
    expect(
      liteBatchStatusLine({
        ...base,
        phase: 'running',
        total: 6,
        handled: 2,
        done: 1,
        skipped: 1,
        skippedEmpty: 1,
        failed: 0
      })
    ).toBe('2 / 6 (33%) · 완료 1 · 건너뜀 1 (빈 파일 1) · 실패 0')
    expect(
      liteBatchStatusLine({ ...base, phase: 'done', total: 5, done: 0, skipped: 5, skippedExisting: 3, skippedTooLong: 1, skippedEmpty: 1 })
    ).toBe('마쳤습니다. 완료 0 · 건너뜀 5 (이미 있음 3 · 이름 너무 김 1 · 빈 파일 1) · 실패 0')
    expect(liteBatchStatusLine({ ...base, phase: 'done', total: 0 })).toBe('경량 사본을 만들 영상이 없습니다.')
    // v13.22: what a stop left behind — the made copies stay on Drive, the one under way was not saved, the rest did not start
    expect(liteBatchStatusLine({ ...base, phase: 'cancelled', total: 3, handled: 1, done: 1 })).toBe(
      '중지했습니다. 완료된 1개는 Drive에 그대로 유지되고, 지금 변환 중이던 파일은 저장되지 않았으며, 남은 2개는 시작하지 않았습니다. (완료 1 · 건너뜀 0 · 실패 0)'
    )
    expect(
      liteBatchStatusLine({ ...base, phase: 'cancelled', total: 5, handled: 2, done: 1, skipped: 1, skippedExisting: 1 })
    ).toContain('(완료 1 · 건너뜀 1 (이미 있음 1) · 실패 0)')
    // stopped while still looking for videos: nothing was being converted
    expect(liteBatchStatusLine({ ...base, phase: 'cancelled' })).toBe('중지했습니다. 영상을 찾는 중이어서 변환은 시작하지 않았습니다.')
    expect(liteBatchStatusLine({ ...base, phase: 'failed', error: 'rclone 이 없습니다.' })).toBe('시작하지 못했습니다: rclone 이 없습니다.')
    expect(liteBatchStatusLine(base)).toBe('')
  })

  it('names the video under way with the bytes of its copy so far, and the last failures', () => {
    expect(liteBatchCurrentLine({ ...base, phase: 'running', current: '가족/여행.mp4' })).toBe('지금 변환 중: 여행.mp4')
    expect(liteBatchCurrentLine({ ...base, phase: 'running', current: '가족/여행.mp4', currentBytes: 2 * 1024 * 1024 })).toBe(
      '지금 변환 중: 여행.mp4 · 2.00 MB'
    )
    expect(
      liteBatchCurrentLine({
        ...base,
        phase: 'running',
        active: [
          { path: '가족/a.mp4', bytes: 2 * 1024 * 1024 },
          { path: '가족/b.mp4', bytes: 0 }
        ]
      })
    ).toBe('지금 변환 중: a.mp4 · 2.00 MB · b.mp4')
    expect(liteBatchCurrentLine({ ...base, phase: 'pausing', current: '가족/여행.mp4' })).toBe('변환을 일시정지하는 중…')
    expect(liteBatchCurrentLine({ ...base, phase: 'paused', current: '가족/여행.mp4' })).toBe('')
    expect(liteBatchCurrentLine({ ...base, phase: 'stopping', current: '가족/여행.mp4' })).toBe('변환을 멈추는 중…')
    expect(liteBatchCurrentLine({ ...base, phase: 'done', current: '가족/여행.mp4' })).toBe('')
    expect(liteBatchCurrentLine({ ...base, phase: 'running' })).toBe('')

    const failures = [1, 2, 3, 4, 5].map((n) => ({ path: `가족/f${n}.mp4`, reason: `why ${n}` }))
    expect(liteBatchFailureLines({ ...base, phase: 'done', failures })).toEqual([
      'f3.mp4 — why 3',
      'f4.mp4 — why 4',
      'f5.mp4 — why 5'
    ])
  })
})

describe('lite cleanup card texts (v13.21)', () => {
  const base: LiteCleanupState = { ...IDLE_LITE_CLEANUP }
  const copy = `가족/${companionName('여행.mp4', '480p', 100)}`

  it('offers the cleanup for the chosen scope and says the originals stay', () => {
    expect(LITE_CLEAN_BUTTON).toBe('경량 사본 정리')
    expect(LITE_CLEAN_HELP).toContain('원본 동영상은 그대로')
    expect(LITE_CLEAN_HELP).toContain('휴지통')
  })

  it('shows scanning, deleted / 원본 없음 / failed counts with a percentage, pausing, ending, cancelling and a failed start', () => {
    expect(liteCleanupActive({ ...base, phase: 'scanning' })).toBe(true)
    expect(liteCleanupActive({ ...base, phase: 'running' })).toBe(true)
    expect(liteCleanupActive({ ...base, phase: 'pausing' })).toBe(true)
    expect(liteCleanupActive({ ...base, phase: 'paused' })).toBe(true)
    expect(liteCleanupActive({ ...base, phase: 'stopping' })).toBe(true)
    expect(liteCleanupActive({ ...base, phase: 'done' })).toBe(false)
    expect(liteCleanupActive(null)).toBe(false)

    expect(liteCleanupPercent({ ...base, total: 4, handled: 1 })).toBe(25)
    expect(liteCleanupPercent({ ...base, total: 0, handled: 0 })).toBe(0)

    expect(liteCleanupStatusLine({ ...base, phase: 'scanning' })).toBe('보관함에서 경량 사본을 찾는 중…')
    expect(liteCleanupStatusLine({ ...base, phase: 'running', total: 4, handled: 2, deleted: 2, orphan: 1 })).toBe(
      '2 / 4 (50%) · 삭제됨 2 · 원본 없음 1 · 실패 0'
    )
    expect(liteCleanupStatusLine({ ...base, phase: 'pausing', total: 4, handled: 2, deleted: 2, orphan: 1 })).toBe(
      '일시정지하는 중… 2 / 4 · 삭제됨 2 · 원본 없음 1 · 실패 0'
    )
    expect(liteCleanupStatusLine({ ...base, phase: 'paused', total: 4, handled: 1, deleted: 1 })).toBe(
      '일시정지됨 · 지운 1개는 Drive 휴지통으로 옮김 · 남은 3개 대기 중'
    )
    expect(liteCleanupRemaining({ ...base, total: 4, handled: 1 })).toBe(3)
    expect(liteCleanupStatusLine({ ...base, phase: 'stopping', total: 4, handled: 2, deleted: 2 })).toContain('멈추는 중…')
    expect(liteCleanupStatusLine({ ...base, phase: 'done', total: 3, deleted: 2, orphan: 1 })).toBe(
      '정리 완료. 삭제됨 2 · 원본 없음 1 · 실패 0'
    )
    expect(liteCleanupStatusLine({ ...base, phase: 'done', total: 0 })).toBe('정리할 경량 사본이 없습니다.')
    expect(liteCleanupStatusLine({ ...base, phase: 'cancelled', total: 3, handled: 1, deleted: 1 })).toBe(
      '중지했습니다. 지운 1개는 Drive 휴지통으로 옮겨졌고, 남은 2개는 지우지 않았습니다. (삭제됨 1 · 원본 없음 0 · 실패 0)'
    )
    expect(liteCleanupStatusLine({ ...base, phase: 'failed', error: 'rclone 이 없습니다.' })).toBe('시작하지 못했습니다: rclone 이 없습니다.')
    expect(liteCleanupStatusLine(base)).toBe('')
  })

  it('names the original of the copy being removed, and the last failures', () => {
    expect(liteCleanupCurrentLine({ ...base, phase: 'running', current: copy })).toBe('지우는 중: 여행.mp4의 경량 사본')
    expect(liteCleanupCurrentLine({ ...base, phase: 'pausing', current: copy })).toBe('정리를 일시정지하는 중…')
    expect(liteCleanupCurrentLine({ ...base, phase: 'paused', current: copy })).toBe('')
    expect(liteCleanupCurrentLine({ ...base, phase: 'stopping', current: copy })).toBe('정리를 멈추는 중…')
    expect(liteCleanupCurrentLine({ ...base, phase: 'done', current: copy })).toBe('')
    expect(liteCleanupCurrentLine({ ...base, phase: 'running' })).toBe('')

    const failures = [1, 2, 3, 4, 5].map((n) => ({
      path: `가족/${companionName(`f${n}.mp4`, '480p', 100)}`,
      reason: `why ${n}`
    }))
    expect(liteCleanupFailureLines({ ...base, phase: 'done', failures })).toEqual([
      'f3.mp4 — why 3',
      'f4.mp4 — why 4',
      'f5.mp4 — why 5'
    ])
  })
})
