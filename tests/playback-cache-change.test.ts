// v13.9 review fixes M1-M3, S1, S2, S7, N9, N11 and sandbox fault 1: the order of steps of a playback cache change and of
// [캐시 비우기] (vault/cacheChange.ts), with fakes.
import { describe, expect, it } from 'vitest'
import {
  CHANGE_TEXT,
  CLEAR_TEXT,
  QUIT_TEXT,
  errorCode,
  restartOnExit,
  runCacheChange,
  runCacheClear,
  safeError,
  type ChangeDeps,
  type ClearDeps
} from '../src/main/vault/cacheChange'

const OLD = 'C:\\Users\\u\\AppData\\Local\\rclone'
const NEW = 'E:\\M\\CloudVault-cache'

type Opts = {
  /** Dirty count per root, per look (the last value repeats). */
  dirty?: Record<string, (number | 'throw')[]>
  /** What each start does: the root it names, or an error. Default: the root of the values in memory. */
  starts?: (string | Error)[]
  connect?: (Error | null)[]
  drivePath?: string | null
  unmounted?: boolean[]
  saveFails?: boolean
  placeChange?: boolean
  newRoot?: string | null
  created?: boolean
  wanted?: boolean
  dropResult?: boolean
  removeOld?: Error
  removeFails?: boolean
  full?: (boolean | null)[]
  /** Review M4: the app starts quitting right after this step. */
  quitAfter?: string
}

/** A fake world: rclone running or not, the values in memory (old / new), and every step recorded in order. */
function world(o: Opts) {
  let quit = false
  const steps: string[] = []
  const push0 = steps.push.bind(steps)
  steps.push = (...xs: string[]): number => {
    const n = push0(...xs)
    if (o.quitAfter !== undefined && xs.includes(o.quitAfter)) quit = true
    return n
  }
  const starts = [...(o.starts ?? [])]
  const connects = [...(o.connect ?? [])]
  const unmounted = [...(o.unmounted ?? [true])]
  const fulls = [...(o.full ?? [true])]
  const looks: Record<string, number> = {}
  let running = true
  let applied = false
  const newRoot = o.newRoot === undefined ? NEW : o.newRoot
  const base = {
    wanted: o.wanted ?? true,
    unmountAll: async () => void steps.push('unmount'),
    unmounted: async () => {
      steps.push('gone?')
      return unmounted.length > 1 ? unmounted.shift()! : unmounted[0]
    },
    dirty: (r: string) => {
      const list = o.dirty?.[r] ?? [0]
      const i = Math.min(looks[r] ?? 0, list.length - 1)
      looks[r] = (looks[r] ?? 0) + 1
      steps.push(`dirty ${r === OLD ? 'old' : 'new'}`)
      const v = list[i]
      if (v === 'throw') throw new Error('x')
      return v
    },
    stop: async () => {
      steps.push('stop')
      running = false
    },
    start: async () => {
      const next = starts.shift()
      steps.push(`start ${applied ? 'new' : 'old'}`)
      if (next instanceof Error) throw next
      running = true
      return next ?? (applied && newRoot ? newRoot : applied && newRoot === null ? 'C:\\def' : OLD)
    },
    connect: async () => {
      steps.push('connect')
      const e = connects.shift()
      if (e) throw e
    },
    running: () => running,
    quitting: () => quit,
    recover: () => void steps.push('recover'),
    log: (line: string) => void steps.push(`log ${line}`)
  }
  const d: ChangeDeps = {
    ...base,
    placeChange: o.placeChange ?? true,
    oldRoot: OLD,
    newRoot,
    createdNewRoot: o.created ?? true,
    apply: () => {
      applied = true
      steps.push('apply')
    },
    revert: () => {
      applied = false
      steps.push('revert')
    },
    drivePath: async () => (o.drivePath === undefined ? null : o.drivePath),
    save: () => {
      steps.push('save')
      if (o.saveFails) throw Object.assign(new Error('EPERM: open E:\\Secret\\settings.json'), { code: 'EPERM' })
    },
    removeOld: (r) => {
      steps.push(`removeOld ${r === OLD ? 'old' : 'new'}`)
      if (o.removeOld) throw o.removeOld
    },
    dropIfNoFiles: (r) => {
      steps.push(`drop ${r === OLD ? 'old' : 'new'}`)
      return o.dropResult ?? true
    }
  }
  const c: ClearDeps = {
    ...base,
    root: OLD,
    remove: () => {
      steps.push('remove')
      if (o.removeFails) throw Object.assign(new Error('rm E:\\Secret\\file'), { code: 'EPERM' })
    },
    cacheFull: async () => {
      steps.push('full?')
      return fulls.length ? fulls.shift()! : true
    }
  }
  const did = (): string[] => steps.filter((s) => !s.startsWith('log '))
  return { d, c, steps, did, isRunning: () => running }
}

const message = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => '',
    (e: Error) => e.message
  )

describe('a place change', () => {
  it('works: let go (confirmed), old place looked at before and after the stop, new values, start, drive back, saved, old part removed', async () => {
    const w = world({})
    expect(await runCacheChange(w.d)).toBeNull()
    expect(w.did()).toEqual([
      'unmount',
      'gone?',
      'dirty old',
      'stop',
      'dirty old',
      'apply',
      'start new',
      'connect',
      'save',
      'dirty old',
      'removeOld old'
    ])
  })

  it('M3: a drive that did not go away: nothing else happens, nothing changes', async () => {
    const w = world({ unmounted: [false] })
    expect(await message(runCacheChange(w.d))).toBe(CHANGE_TEXT.stillMounted)
    expect(w.did()).toEqual(['unmount', 'gone?', 'connect'])
    expect(w.isRunning()).toBe(true)
  })

  it('M2: something may still upload at the old place before the stop: drive back on the old place, nothing changes', async () => {
    for (const v of [2, 'throw'] as const) {
      const w = world({ dirty: { [OLD]: [v] } })
      expect(await message(runCacheChange(w.d))).toBe(CHANGE_TEXT.dirtyOld)
      expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'connect'])
    }
  })

  it('M3: a record that appears between the first look and the stop: rclone back on the old place, nothing switched', async () => {
    const w = world({ dirty: { [OLD]: [0, 1] } })
    expect(await message(runCacheChange(w.d))).toBe(CHANGE_TEXT.dirtyOld)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'start old', 'connect'])
    expect(w.steps).not.toContain('apply')
    expect(w.isRunning()).toBe(true)
  })

  it('M2: also when the drive was not connected (nothing is connected then)', async () => {
    const w = world({ dirty: { [OLD]: [1] }, wanted: false })
    expect(await message(runCacheChange(w.d))).toBe(CHANGE_TEXT.dirtyOld)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old'])
  })

  it('M1/N9: a failure after the new mount took writes: let go, stopped, said; nothing of the new place removed', async () => {
    const w = world({ drivePath: 'Z:\\elsewhere', dirty: { [NEW]: [3] } })
    const msg = await message(runCacheChange(w.d))
    expect(msg).toContain(CHANGE_TEXT.dirtyAtNew.trim())
    expect(w.did()).toEqual([
      'unmount',
      'gone?',
      'dirty old',
      'stop',
      'dirty old',
      'apply',
      'start new',
      'connect',
      'unmount',
      'stop',
      'dirty new',
      'revert',
      'start old',
      'connect'
    ])
    expect(w.steps.some((s) => s.startsWith('removeOld') || s.startsWith('drop'))).toBe(false)
  })

  it('M1: a place that already held a cache before this attempt is never touched on the way back', async () => {
    const w = world({ starts: [new Error('x')], created: false })
    await expect(runCacheChange(w.d)).rejects.toThrow()
    expect(w.steps.some((s) => s.startsWith('drop ') || s.startsWith('removeOld'))).toBe(false)
  })

  it('M1: a CloudVault-cache made for this attempt goes only with no file in it; with files, said', async () => {
    const gone = world({ starts: ['C:\\other'] })
    expect(await message(runCacheChange(gone.d))).toContain('rclone 이 새 위치를 쓰지 않았습니다')
    expect(gone.did().slice(-4)).toEqual(['revert', 'start old', 'connect', 'drop new'])
    const kept = world({ starts: ['C:\\other'], dropResult: false })
    expect(await message(runCacheChange(kept.d))).toContain(CHANGE_TEXT.leftAtNew.trim())
  })

  it('S1: when even the way back can not start rclone, the daemon’s recovery takes over', async () => {
    const w = world({ starts: [new Error('a'), new Error('b')] })
    expect(await message(runCacheChange(w.d))).toContain(CHANGE_TEXT.recovering.trim())
    expect(w.did()).toContain('recover')
    // rclone back but the drive not: said, no recovery beside it.
    const w2 = world({ connect: [new Error('c'), new Error('d')] })
    const msg = await message(runCacheChange(w2.d))
    expect(msg).toContain(CHANGE_TEXT.driveOff.trim())
    expect(w2.did()).not.toContain('recover')
  })

  it('N11: a save that fails undoes the change in this run too (and says so, no path)', async () => {
    const w = world({ saveFails: true })
    const msg = await message(runCacheChange(w.d))
    expect(msg).toContain('설정을 저장하지 못했습니다 (EPERM)')
    expect(msg).not.toContain('Secret')
    expect(w.did().slice(-8)).toEqual(['save', 'unmount', 'stop', 'dirty new', 'revert', 'start old', 'connect', 'drop new'])
    expect(w.steps).not.toContain('removeOld old')
  })

  it('S2: rclone’s text never reaches the sentence or the log; a plain code does', async () => {
    const leak = Object.assign(new Error('failed to create cache dir: mkdir E:\\Secret Folder\\CloudVault-cache\\vfs'), { code: 'EACCES' })
    const w = world({ starts: [leak] })
    const err = await message(runCacheChange(w.d))
    expect(err).toContain('rclone 을 새 설정으로 시작하지 못했습니다 (EACCES)')
    expect(err).not.toContain('Secret')
    expect(w.steps.join('\n')).not.toContain('Secret')
    expect(errorCode(new Error('x'))).toBeNull()
    expect(errorCode({ code: 'not a code with spaces' })).toBeNull()
    expect(errorCode({ code: 'ENOENT' })).toBe('ENOENT')
  })

  it('a reconnect refused for a taken letter says the app’s own sentence', async () => {
    const w = world({ connect: [safeError('Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.')] })
    expect(await message(runCacheChange(w.d))).toContain('원래대로 되돌렸습니다: Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.')
  })

  it('the old place holding something after the change: left, and said', async () => {
    const w = world({ dirty: { [OLD]: [0, 0, 1] } })
    expect(await runCacheChange(w.d)).toBe(CHANGE_TEXT.oldKept)
    expect(w.steps.some((s) => s.startsWith('removeOld'))).toBe(false)
  })

  it('a failed removal of the old place is said with its code only', async () => {
    const w = world({ removeOld: Object.assign(new Error('rm E:\\Secret'), { code: 'EBUSY' }) })
    expect(await runCacheChange(w.d)).toBe(CHANGE_TEXT.oldNotRemoved('EBUSY'))
    expect(w.steps.join('\n')).not.toContain('Secret')
  })

  it('back to the default place: the old chosen place is removed once rclone names another root', async () => {
    const w = world({ newRoot: null })
    w.d.oldRoot = NEW
    expect(await runCacheChange(w.d)).toBeNull()
    expect(w.did()).toContain('removeOld new')
  })
})

describe('a limits change', () => {
  it('no look at any place, no removal; on failure nothing of a place is touched', async () => {
    const ok = world({ placeChange: false, newRoot: null, starts: [OLD] })
    expect(await runCacheChange(ok.d)).toBeNull()
    expect(ok.did()).toEqual(['unmount', 'gone?', 'stop', 'apply', 'start new', 'connect', 'save'])
    const bad = world({ placeChange: false, newRoot: null, starts: [new Error('x')] })
    await expect(runCacheChange(bad.d)).rejects.toThrow()
    expect(bad.steps.some((s) => s.startsWith('drop ') || s.startsWith('removeOld') || s.startsWith('dirty'))).toBe(false)
  })
})

describe('[캐시 비우기]', () => {
  it('stop before the remove (handles go), looked at before and after the stop, started again, drive back with its cache', async () => {
    const w = world({})
    expect(await runCacheClear(w.c)).toBeNull()
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'remove', 'start old', 'connect', 'full?'])
  })

  it('M3: a drive that did not go away: nothing removed, nothing stopped', async () => {
    const w = world({ unmounted: [false] })
    expect(await message(runCacheClear(w.c))).toBe(CLEAR_TEXT.stillMounted)
    expect(w.did()).toEqual(['unmount', 'gone?', 'connect'])
  })

  it('M3: a record that appears between the first look and the stop: nothing removed, rclone and the drive back', async () => {
    const w = world({ dirty: { [OLD]: [0, 1] } })
    expect(await runCacheClear(w.c)).toBe(CLEAR_TEXT.dirty)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'start old', 'connect', 'full?'])
    expect(w.steps).not.toContain('remove')
  })

  it('may still upload before the stop: nothing stopped or removed, the drive back as it was', async () => {
    for (const v of [1, 'throw'] as const) {
      const w = world({ dirty: { [OLD]: [v] } })
      expect(await runCacheClear(w.c)).toBe(CLEAR_TEXT.dirty)
      expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'connect'])
    }
  })

  it('fault 1: something still in use: rclone and the drive come back anyway, then the partial sentence (no path)', async () => {
    const w = world({ removeFails: true })
    expect(await message(runCacheClear(w.c))).toBe(CLEAR_TEXT.partial)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'remove', 'start old', 'connect', 'full?'])
    expect(w.steps.join('\n')).not.toContain('Secret')
    expect(w.steps.join('\n')).toContain('EPERM')
  })

  it('fault 1: a drive back without its cache: rclone restarted once more; still without: told to restart rclone', async () => {
    const once = world({ full: [false, true] })
    expect(await runCacheClear(once.c)).toBeNull()
    expect(once.did().slice(-6)).toEqual(['full?', 'unmount', 'stop', 'start old', 'connect', 'full?'])
    const twice = world({ full: [false, false] })
    expect(await message(runCacheClear(twice.c))).toBe(CLEAR_TEXT.noCache)
  })

  it('rclone does not start again: the recovery takes over and the user is told', async () => {
    const w = world({ starts: [new Error('no')] })
    expect(await message(runCacheClear(w.c))).toBe(CLEAR_TEXT.notStarted)
    expect(w.did().slice(-2)).toEqual(['start old', 'recover'])
  })

  it('the drive not connected before: not connected after, no cache check', async () => {
    const w = world({ wanted: false })
    expect(await runCacheClear(w.c)).toBeNull()
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'remove', 'start old'])
  })

  it('a reconnect refused for a taken letter says the app’s own sentence; another failure a fixed one', async () => {
    const taken = world({ connect: [safeError('Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.')] })
    expect(await message(runCacheClear(taken.c))).toContain('Y: 를 다른 프로그램이')
    const other = world({ connect: [new Error('mount failed: E:\\Secret')] })
    expect(await message(runCacheClear(other.c))).toBe(CLEAR_TEXT.notConnected)
  })
})

describe('review S7: rclone ending by itself', () => {
  it('is brought back by the daemon only when no cache action runs, not quitting, and no recovery is under way', () => {
    expect(restartOnExit({ quitting: false, cacheActing: false, recovering: false })).toBe(true)
    expect(restartOnExit({ quitting: false, cacheActing: true, recovering: false })).toBe(false)
    expect(restartOnExit({ quitting: true, cacheActing: false, recovering: false })).toBe(false)
    expect(restartOnExit({ quitting: false, cacheActing: false, recovering: true })).toBe(false)
  })

  it('rclone gone during an action (before its own stop): the action’s own start brings it back, no second start', async () => {
    const w = world({})
    const stop = w.c.stop
    // rclone ended by itself right after the first look: the stop finds it gone; the clear still starts it once.
    w.c.dirty = (() => {
      let n = 0
      return () => {
        w.steps.push('dirty old')
        if (n++ === 0) void stop()
        return 0
      }
    })()
    expect(await runCacheClear(w.c)).toBeNull()
    expect(w.did().filter((s) => s.startsWith('start')).length).toBe(1)
    expect(w.did()).not.toContain('recover')
    expect(w.isRunning()).toBe(true)
  })

  it('rclone gone and the action refused early: the action starts it before reconnecting', async () => {
    const w = world({ dirty: { [OLD]: [1] } })
    await w.c.stop()
    w.steps.length = 0
    expect(await runCacheClear(w.c)).toBe(CLEAR_TEXT.dirty)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'start old', 'connect'])
  })
})

describe('review M4: quitting during a cache action', () => {
  it('quit during a clear after the stop: rclone stays stopped, nothing removed, nothing started or mounted', async () => {
    const w = world({ quitAfter: 'stop' })
    expect(await message(runCacheClear(w.c))).toBe(QUIT_TEXT)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop'])
    expect(w.isRunning()).toBe(false)
  })

  it('quit during a clear while removing: rclone is not started again, the drive not mounted', async () => {
    const w = world({ quitAfter: 'remove' })
    expect(await message(runCacheClear(w.c))).toBe(QUIT_TEXT)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'remove'])
    expect(w.did()).not.toContain('recover')
    expect(w.isRunning()).toBe(false)
  })

  it('quit during a clear right after the unmount: it ends there (rclone left to shutdown)', async () => {
    const w = world({ quitAfter: 'gone?' })
    expect(await message(runCacheClear(w.c))).toBe(QUIT_TEXT)
    expect(w.did()).toEqual(['unmount', 'gone?'])
  })

  it('quit during a change after the stop: nothing applied, nothing started, rclone stays stopped', async () => {
    const w = world({ quitAfter: 'stop' })
    expect(await message(runCacheChange(w.d))).toBe(QUIT_TEXT)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop'])
    expect(w.isRunning()).toBe(false)
  })

  it('quit during a change after the new rclone started: old values back in memory, no mount, no rollback start, nothing removed', async () => {
    const w = world({ quitAfter: 'start new' })
    expect(await message(runCacheChange(w.d))).toBe(QUIT_TEXT)
    expect(w.did()).toEqual(['unmount', 'gone?', 'dirty old', 'stop', 'dirty old', 'apply', 'start new', 'revert'])
    expect(w.steps.some((x) => x.startsWith('drop') || x.startsWith('removeOld'))).toBe(false)
  })

  it('quit right after a successful save: the change stands, the old place is not removed', async () => {
    const w = world({ quitAfter: 'save' })
    expect(await runCacheChange(w.d)).toBeNull()
    expect(w.did().slice(-2)).toEqual(['connect', 'save'])
  })

  it('a failed revert to the default place: what the default place took and did not upload is said', async () => {
    const w = world({ newRoot: null, drivePath: 'Z:\\elsewhere', dirty: { 'C:\\def': [2] } })
    w.d.oldRoot = NEW
    const msg = await message(runCacheChange(w.d))
    expect(msg).toContain(CHANGE_TEXT.dirtyAtNew.trim())
    expect(w.steps.some((x) => x.startsWith('drop'))).toBe(false)
  })
})
