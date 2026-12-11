// v13.9 review fixes M1, M2, S1, S2: the order of steps of a playback cache change (vault/cacheChange.ts) with fakes.
import { describe, expect, it } from 'vitest'
import { CHANGE_TEXT, CLEAR_TEXT, errorCode, runCacheChange, runCacheClear, safeError, type ChangeDeps, type ClearDeps } from '../src/main/vault/cacheChange'

const OLD = 'C:\\Users\\u\\AppData\\Local\\rclone'
const NEW = 'E:\\M\\CloudVault-cache'

/** A fake world: rclone's root, the drive, dirty counts per root, and every step recorded in order. */
function world(o: {
  dirty?: Record<string, number | 'throw'>
  restartRoots?: (string | Error)[]
  connect?: (Error | null)[]
  drivePath?: string | null
  running?: boolean
  dropResult?: boolean
  placeChange?: boolean
  newRoot?: string | null
  created?: boolean
  wanted?: boolean
  removeOld?: Error
}) {
  const steps: string[] = []
  const restarts = [...(o.restartRoots ?? [NEW])]
  const connects = [...(o.connect ?? [])]
  let root = OLD
  const d: ChangeDeps = {
    placeChange: o.placeChange ?? true,
    oldRoot: OLD,
    newRoot: o.newRoot === undefined ? NEW : o.newRoot,
    createdNewRoot: o.created ?? true,
    wanted: o.wanted ?? true,
    unmountAll: async () => void steps.push('unmount'),
    dirty: (r) => {
      steps.push(`dirty ${r}`)
      const v = o.dirty?.[r] ?? 0
      if (v === 'throw') throw new Error('EPERM')
      return v
    },
    apply: () => void steps.push('apply'),
    revert: () => void steps.push('revert'),
    restart: async () => {
      const next = restarts.shift() ?? OLD
      steps.push('restart')
      if (next instanceof Error) throw next
      root = next
      return next
    },
    connect: async () => {
      steps.push(`connect ${root}`)
      const e = connects.shift()
      if (e) throw e
    },
    drivePath: async () => (o.drivePath === undefined ? `\\\\?\\${root}\\vfs\\gcrypt` : o.drivePath),
    running: () => o.running ?? true,
    recover: () => void steps.push('recover'),
    save: () => void steps.push('save'),
    removeOld: (r) => {
      steps.push(`removeOld ${r}`)
      if (o.removeOld) throw o.removeOld
    },
    dropIfNoFiles: (r) => {
      steps.push(`drop ${r}`)
      return o.dropResult ?? true
    },
    log: (line) => void steps.push(`log ${line}`)
  }
  return { d, steps, did: () => steps.filter((s) => !s.startsWith('log ')) }
}

describe('a place change', () => {
  it('works: unmount, old place checked, new values, restart, drive back on the new place, saved, old part removed', async () => {
    const w = world({})
    expect(await runCacheChange(w.d)).toBeNull()
    expect(w.did()).toEqual(['unmount', `dirty ${OLD}`, 'apply', 'restart', `connect ${NEW}`, 'save', `dirty ${OLD}`, `removeOld ${OLD}`])
  })

  it('M2: something may still upload at the old place (seen after the unmount): drive back on the old place, nothing changes', async () => {
    for (const v of [2, 'throw'] as const) {
      const w = world({ dirty: { [OLD]: v } })
      await expect(runCacheChange(w.d)).rejects.toThrow(CHANGE_TEXT.dirtyOld)
      expect(w.did()).toEqual(['unmount', `dirty ${OLD}`, `connect ${OLD}`])
    }
  })

  it('M2: also when the drive was not connected (nothing is connected then)', async () => {
    const w = world({ dirty: { [OLD]: 1 }, wanted: false })
    await expect(runCacheChange(w.d)).rejects.toThrow(CHANGE_TEXT.dirtyOld)
    expect(w.did()).toEqual(['unmount', `dirty ${OLD}`])
  })

  it('M1: a failure after the drive wrote to the new place keeps the new place’s files', async () => {
    const w = world({ drivePath: 'Z:\\elsewhere', dropResult: false })
    await expect(runCacheChange(w.d)).rejects.toThrow(CHANGE_TEXT.leftAtNew.trim())
    expect(w.did()).toEqual([
      'unmount',
      `dirty ${OLD}`,
      'apply',
      'restart',
      `connect ${NEW}`,
      'revert',
      'restart',
      `connect ${OLD}`,
      `drop ${NEW}`
    ])
    // Never the recursive remove of the new place's parts.
    expect(w.steps.some((s) => s.startsWith('removeOld'))).toBe(false)
  })

  it('M1: a place that already held a cache before this attempt is never touched on the way back', async () => {
    const w = world({ restartRoots: [new Error('x'), OLD], created: false })
    await expect(runCacheChange(w.d)).rejects.toThrow()
    expect(w.steps.some((s) => s.startsWith('drop ') || s.startsWith('removeOld'))).toBe(false)
  })

  it('M1: a CloudVault-cache made for this attempt with no file in it goes again', async () => {
    const w = world({ restartRoots: [OLD.replace('rclone', 'other'), OLD] })
    await expect(runCacheChange(w.d)).rejects.toThrow('rclone 이 새 위치를 쓰지 않았습니다')
    expect(w.did().slice(-4)).toEqual(['revert', 'restart', `connect ${OLD}`, `drop ${NEW}`])
  })

  it('S1: when even the way back can not start rclone, the daemon’s recovery takes over', async () => {
    const w = world({ restartRoots: [new Error('a'), new Error('b')], running: false })
    await expect(runCacheChange(w.d)).rejects.toThrow(CHANGE_TEXT.recovering.trim())
    expect(w.did()).toContain('recover')
    // rclone runs (only the drive failed): no recovery is started beside it.
    const w2 = world({ connect: [new Error('c'), new Error('d')], running: true })
    await expect(runCacheChange(w2.d)).rejects.toThrow()
    expect(w2.did()).not.toContain('recover')
  })

  it('S2: rclone’s text never reaches the sentence or the log; a plain code does', async () => {
    const leak = Object.assign(new Error('failed to create cache dir: mkdir E:\\Secret Folder\\CloudVault-cache\\vfs'), { code: 'EACCES' })
    const w = world({ restartRoots: [leak, OLD] })
    const err = await runCacheChange(w.d).then(
      () => null,
      (e: Error) => e.message
    )
    expect(err).toContain('rclone 을 새 설정으로 시작하지 못했습니다 (EACCES)')
    expect(err).not.toContain('Secret')
    expect(w.steps.join('\n')).not.toContain('Secret')
    expect(errorCode(new Error('x'))).toBeNull()
    expect(errorCode({ code: 'not a code with spaces' })).toBeNull()
    expect(errorCode({ code: 'ENOENT' })).toBe('ENOENT')
  })

  it('the old place still holding something after the change: left, and said', async () => {
    let n = 0
    const w = world({})
    w.d.dirty = () => (n++ === 0 ? 0 : 1)
    expect(await runCacheChange(w.d)).toBe(CHANGE_TEXT.oldKept)
    expect(w.steps.some((s) => s.startsWith('removeOld'))).toBe(false)
  })

  it('a failed removal of the old place is said with its code only', async () => {
    const w = world({ removeOld: Object.assign(new Error('rm E:\\Secret'), { code: 'EBUSY' }) })
    const note = await runCacheChange(w.d)
    expect(note).toBe(CHANGE_TEXT.oldNotRemoved('EBUSY'))
    expect(w.steps.join('\n')).not.toContain('Secret')
  })

  it('back to the default place: the old chosen place is removed once rclone names another root', async () => {
    const w = world({ newRoot: null, restartRoots: ['C:\\def'] })
    w.d.oldRoot = NEW
    expect(await runCacheChange(w.d)).toBeNull()
    expect(w.did()).toContain(`removeOld ${NEW}`)
  })
})

describe('a limits change', () => {
  it('no look at the old place, no removal, and on failure nothing of the place is touched', async () => {
    const ok = world({ placeChange: false, newRoot: null, restartRoots: [OLD] })
    expect(await runCacheChange(ok.d)).toBeNull()
    expect(ok.did()).toEqual(['unmount', 'apply', 'restart', `connect ${OLD}`, 'save'])
    const bad = world({ placeChange: false, newRoot: null, restartRoots: [new Error('x'), OLD] })
    await expect(runCacheChange(bad.d)).rejects.toThrow()
    expect(bad.steps.some((s) => s.startsWith('drop ') || s.startsWith('removeOld') || s.startsWith('dirty'))).toBe(false)
  })
})

describe('[캐시 비우기] (sandbox pass 1, fault 1)', () => {
  function clearWorld(o: { dirty?: number | 'throw'; removeFails?: boolean; full?: (boolean | null)[]; startFails?: number; wanted?: boolean; running?: boolean; connectErr?: Error }) {
    const steps: string[] = []
    const fulls = [...(o.full ?? [true])]
    let startFails = o.startFails ?? 0
    const d: ClearDeps = {
      root: OLD,
      wanted: o.wanted ?? true,
      unmountAll: async () => void steps.push('unmount'),
      dirty: () => {
        steps.push('dirty')
        if (o.dirty === 'throw') throw new Error('x')
        return o.dirty ?? 0
      },
      stop: async () => void steps.push('stop'),
      start: async () => {
        steps.push('start')
        if (startFails-- > 0) throw new Error('no start')
        return OLD
      },
      remove: () => {
        steps.push('remove')
        if (o.removeFails) throw Object.assign(new Error('rm E:\\Secret\\file'), { code: 'EPERM' })
      },
      connect: async () => {
        steps.push('connect')
        if (o.connectErr) throw o.connectErr
      },
      cacheFull: async () => {
        steps.push('full?')
        return fulls.length ? fulls.shift()! : true
      },
      running: () => o.running ?? false,
      recover: () => void steps.push('recover'),
      log: (l) => void steps.push(`log ${l}`)
    }
    return { d, steps, did: () => steps.filter((s) => !s.startsWith('log ')) }
  }

  it('rclone is stopped before the remove (every handle on the cache goes), started again, drive back with its cache', async () => {
    const w = clearWorld({})
    expect(await runCacheClear(w.d)).toBeNull()
    expect(w.did()).toEqual(['unmount', 'dirty', 'stop', 'remove', 'start', 'connect', 'full?'])
  })

  it('something still in use: rclone and the drive come back anyway, then the partial sentence (no path)', async () => {
    const w = clearWorld({ removeFails: true })
    await expect(runCacheClear(w.d)).rejects.toThrow(CLEAR_TEXT.partial)
    expect(w.did()).toEqual(['unmount', 'dirty', 'stop', 'remove', 'start', 'connect', 'full?'])
    expect(w.steps.join('\n')).not.toContain('Secret')
    expect(w.steps.join('\n')).toContain('EPERM')
  })

  it('a drive that came back without its cache: rclone restarted once more; still without: told to restart rclone', async () => {
    const once = clearWorld({ full: [false, true] })
    expect(await runCacheClear(once.d)).toBeNull()
    expect(once.did()).toEqual(['unmount', 'dirty', 'stop', 'remove', 'start', 'connect', 'full?', 'unmount', 'stop', 'start', 'connect', 'full?'])
    const twice = clearWorld({ full: [false, false] })
    await expect(runCacheClear(twice.d)).rejects.toThrow(CLEAR_TEXT.noCache)
  })

  it('may still upload: nothing stopped or removed, the drive back as it was', async () => {
    for (const v of [1, 'throw'] as const) {
      const w = clearWorld({ dirty: v })
      expect(await runCacheClear(w.d)).toBe(CLEAR_TEXT.dirty)
      expect(w.did()).toEqual(['unmount', 'dirty', 'connect'])
    }
  })

  it('rclone does not start again: the recovery takes over and the user is told', async () => {
    const w = clearWorld({ startFails: 1, running: false })
    await expect(runCacheClear(w.d)).rejects.toThrow(CLEAR_TEXT.notStarted)
    expect(w.did()).toEqual(['unmount', 'dirty', 'stop', 'remove', 'start', 'recover'])
  })

  it('the drive not connected before: not connected after, no cache check', async () => {
    const w = clearWorld({ wanted: false })
    expect(await runCacheClear(w.d)).toBeNull()
    expect(w.did()).toEqual(['unmount', 'dirty', 'stop', 'remove', 'start'])
  })

  it('a reconnect refused for a taken letter says the app’s own sentence; another failure a fixed one', async () => {
    const taken = clearWorld({ connectErr: safeError('Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.') })
    await expect(runCacheClear(taken.d)).rejects.toThrow('Y: 를 다른 프로그램이')
    const other = clearWorld({ connectErr: new Error('mount failed: E:\\Secret') })
    const msg = await runCacheClear(other.d).then(
      () => '',
      (e: Error) => e.message
    )
    expect(msg).toBe(CLEAR_TEXT.notConnected)
  })

  it('a place change’s connect failure shows the safe sentence too', async () => {
    const w = world({ connect: [safeError('Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.'), null] })
    await expect(runCacheChange(w.d)).rejects.toThrow('원래대로 되돌렸습니다: Y: 를 다른 프로그램이 쓰고 있어 연결할 수 없습니다.')
  })
})
