// v13.20: the batch of lightweight copies over the vault — the scan plan, the runner (skip, convert, fail, stop),
// the listing of a scope through rclone's operations/list, and the card's words.
import { describe, expect, it } from 'vitest'
import {
  companionName,
  planLiteBatch,
  type LiteBatchState,
  type LiteQuality,
  type LiteScanEntry
} from '../src/shared/liteCopy'
import { LiteBatchRunner, listVaultForLite } from '../src/main/vault/liteBatch'
import { LITE_TEXT } from '../src/main/vault/liteCopy'
import {
  LITE_QUALITY_CHOICES,
  LITE_SCOPE_CHOICES,
  liteBatchActive,
  liteBatchCurrentLine,
  liteBatchFailureLines,
  liteBatchPercent,
  liteBatchStatusLine,
  liteFolderLine
} from '../src/renderer/src/screens/liteCopyView'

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
  })
  it('the same videos again with the quality they were copied at: all skipped', () => {
    const entries: LiteScanEntry[] = [
      file('a.mp4', 1000),
      file(companionName('a.mp4', '720p', 1000), 100, MOD + 60_000)
    ]
    expect(planLiteBatch(entries, '720p')).toEqual({ todo: [], skip: ['a.mp4'] })
    expect(planLiteBatch(entries, '480p').todo.map((t) => t.path)).toEqual(['a.mp4'])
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
    ...(o.progressMs !== undefined ? { progressMs: o.progressMs } : {})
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
    expect(calls.map((c) => c.path)).toEqual(['a.mp4'])
    const stopping = runner.stop()
    expect(stopping.phase).toBe('stopping')
    expect(runner.current.scope).toEqual({ kind: 'folder', path: '가족' })
    await runner.whenDone()
    expect(runner.current.phase).toBe('cancelled')
    expect(runner.current.current).toBeNull()
    expect(calls).toHaveLength(1)
    expect(states[states.length - 1].phase).toBe('cancelled')
    expect(runner.stop()).toBe(runner.current)
    void onCopy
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
})

describe('lite copy card texts', () => {
  const base: LiteBatchState = {
    phase: 'idle',
    scope: null,
    quality: null,
    total: 0,
    done: 0,
    skipped: 0,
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

  it('shows scanning, the counts with a percentage, ending, cancelling and a failed start', () => {
    expect(liteBatchActive({ ...base, phase: 'scanning' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'running' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'stopping' })).toBe(true)
    expect(liteBatchActive({ ...base, phase: 'done' })).toBe(false)
    expect(liteBatchActive(null)).toBe(false)

    expect(liteBatchPercent({ ...base, total: 4, handled: 1 })).toBe(25)
    expect(liteBatchPercent({ ...base, total: 0, handled: 0 })).toBe(0)

    expect(liteBatchStatusLine({ ...base, phase: 'scanning' })).toBe('보관함에서 영상을 찾는 중…')
    expect(liteBatchStatusLine({ ...base, phase: 'running', total: 4, handled: 1, skipped: 1 })).toBe(
      '1 / 4 (25%) · 완료 0 · 건너뜀 1 · 실패 0'
    )
    expect(liteBatchStatusLine({ ...base, phase: 'stopping', total: 4, handled: 2, done: 2 })).toContain('멈추는 중…')
    expect(liteBatchStatusLine({ ...base, phase: 'done', total: 3, done: 2, skipped: 1 })).toBe(
      '마쳤습니다. 완료 2 · 건너뜀 1 · 실패 0'
    )
    expect(liteBatchStatusLine({ ...base, phase: 'done', total: 0 })).toBe('경량 사본을 만들 영상이 없습니다.')
    expect(liteBatchStatusLine({ ...base, phase: 'cancelled', total: 3, done: 1 })).toBe('중지했습니다. 완료 1 · 건너뜀 0 · 실패 0')
    expect(liteBatchStatusLine({ ...base, phase: 'failed', error: 'rclone 이 없습니다.' })).toBe('시작하지 못했습니다: rclone 이 없습니다.')
    expect(liteBatchStatusLine(base)).toBe('')
  })

  it('names the video under way with the bytes of its copy so far, and the last failures', () => {
    expect(liteBatchCurrentLine({ ...base, phase: 'running', current: '가족/여행.mp4' })).toBe('지금 변환 중: 여행.mp4')
    expect(liteBatchCurrentLine({ ...base, phase: 'running', current: '가족/여행.mp4', currentBytes: 2 * 1024 * 1024 })).toBe(
      '지금 변환 중: 여행.mp4 · 2.00 MB'
    )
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
