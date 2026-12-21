// v13.25: 종료 정리 단계 격리(shutdown.ts) — v13.23 의 [지금 다시 시작해 업데이트] 가 정리 단계의 예외로
// spawnInstaller()/app.exit(0) 에 이르지 못하던 문제를 막는다. 격리 도우미의 동작과, index.ts 의 shutdown() 이
// 실제로 모든 정리 단계를 격리하고 마지막의 도우미 넘기기·앱 끝내기까지 가는지(소스 계약)를 본다.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FAILURE_TEXT_MAX, attemptSync, failureText, runStep, runSteps } from '../src/main/shutdown'
import { psExecutableOf } from '../src/main/update/install'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('failureText: 실패의 한 줄 이유', () => {
  it('reads message from an Error', () => {
    expect(failureText(new Error('boom'))).toBe('boom')
    expect(failureText(Object.assign(new Error('denied'), { code: 'EACCES' }))).toBe('denied')
  })

  it('never returns an empty text for an Error without a message (v13.23 logged no reason at all)', () => {
    const t = failureText(new Error(''))
    expect(t.length).toBeGreaterThan(0)
    expect(t).toContain('Error')
    expect(failureText({ message: '', code: 'EWOULDBLOCK' })).toBe('EWOULDBLOCK')
    expect(failureText({ message: '   ', name: 'TypeError' })).toBe('TypeError')
    expect(failureText({ message: '', name: 'TypeError', code: 'ERR_X' })).toBe('TypeError (ERR_X)')
  })

  it('handles non-Error values without throwing', () => {
    expect(failureText('plain text')).toBe('plain text')
    expect(failureText('')).toBe('알 수 없는 오류')
    expect(failureText('   ')).toBe('알 수 없는 오류')
    expect(failureText(null)).toBe('알 수 없는 오류')
    expect(failureText(undefined)).toBe('알 수 없는 오류')
    expect(failureText(42)).toBe('42')
    // a null-prototype object has no String() and no message
    expect(failureText(Object.create(null))).toBe('알 수 없는 오류')
  })

  it('keeps one line, redacts token shapes and truncates long text', () => {
    expect(failureText(new Error('line one\n  line two'))).toBe('line one line two')
    const pat = `github_pat_${'A'.repeat(30)}`
    const ghp = `ghp_${'b'.repeat(36)}`
    const t = failureText(new Error(`failed with ${pat} and ${ghp}`))
    expect(t).not.toContain(pat)
    expect(t).not.toContain(ghp)
    expect(t).toContain('‹지움›')
    const long = failureText(new Error('x'.repeat(FAILURE_TEXT_MAX + 50)))
    expect(long.length).toBe(FAILURE_TEXT_MAX + 1)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('runStep: 한 단계가 실패해도 밖으로 던지지 않는다', () => {
  it('passes a sync step and an async step (no log)', async () => {
    const logs: string[] = []
    const log = (l: string): void => void logs.push(l)
    expect(await runStep('sync', () => 1, { log })).toBe(true)
    expect(await runStep('async', () => Promise.resolve(1), { log })).toBe(true)
    expect(await runStep('void', () => undefined, { log })).toBe(true)
    expect(logs).toEqual([])
  })

  it('catches a synchronous throw and names the step and reason', async () => {
    const logs: string[] = []
    const ok = await runStep(
      'warm.reset',
      () => {
        throw new Error('sync boom')
      },
      { log: (l) => logs.push(l) }
    )
    expect(ok).toBe(false)
    expect(logs).toEqual(['종료 정리 실패 (warm.reset): sync boom'])
  })

  it('catches an asynchronous rejection', async () => {
    const logs: string[] = []
    const ok = await runStep('daemon.unmountAll', () => Promise.reject(new Error('rc refused')), { log: (l) => logs.push(l) })
    expect(ok).toBe(false)
    expect(logs).toEqual(['종료 정리 실패 (daemon.unmountAll): rc refused'])
  })

  it('logs an Error with an empty message with a reason (never a bare step failure)', async () => {
    const logs: string[] = []
    await runStep('empty', () => Promise.reject(new Error('')), { log: (l) => logs.push(l) })
    expect(logs[0]).toMatch(/^종료 정리 실패 \(empty\): .+/)
  })

  it('stops waiting after ms, logs the timeout, and leaves no unhandled rejection behind', async () => {
    const logs: string[] = []
    let rejectedLate: Promise<never>
    const ok = await runStep(
      'bin.stop',
      () => {
        rejectedLate = sleep(40).then(() => Promise.reject(new Error('late')))
        return new Promise<void>(() => undefined) // never settles
      },
      { log: (l) => logs.push(l), ms: 15 }
    )
    expect(ok).toBe(false)
    expect(logs).toEqual(['종료 정리 시간 초과 (bin.stop, 15ms): 다음 단계로 계속'])
    // a rejection that arrives after the timeout does not crash the process
    await expect(rejectedLate!).rejects.toThrow('late')
    await sleep(10)
  })

  it('a throwing log function does not escape', async () => {
    const ok = await runStep(
      'x',
      () => {
        throw new Error('inner')
      },
      {
        log: () => {
          throw new Error('log broken')
        }
      }
    )
    expect(ok).toBe(false)
  })

  it('a thenable that throws from then is reported as a failed step', async () => {
    const logs: string[] = []
    const bad = {
      then() {
        throw new Error('bad then')
      }
    }
    const ok = await runStep('thenable', () => bad, { log: (l) => logs.push(l) })
    expect(ok).toBe(false)
    expect(logs[0]).toContain('종료 정리 실패 (thenable):')
  })
})

describe('runSteps: shutdown sequence reaches the update handoff and exit whatever fails before', () => {
  it('runs every step in order even when each fails, then the final spawn and exit still run', async () => {
    const events: string[] = []
    const logs: string[] = []
    const steps = [
      {
        name: 'warm.reset',
        run: () => {
          events.push('warm')
          throw new Error('warm failed')
        }
      },
      {
        name: 'thumbWorkers.closeAll',
        run: () => {
          events.push('workers')
          throw new Error('')
        }
      },
      { name: 'daemon.unmountAll', run: () => Promise.reject(new Error('rclone gone')).then(() => events.push('never')) },
      {
        name: 'bin.stop',
        run: () => {
          events.push('bin')
          return new Promise<void>(() => undefined)
        },
        ms: 10
      },
      {
        name: 'safety.marker.ended',
        run: () => {
          events.push('marker')
        }
      }
    ]
    await runSteps(steps, (l) => logs.push(l))

    // v13.23's bug: a throw here ended shutdown() before this part. It is reached and guarded now.
    let spawned = false
    attemptSync(
      'update.spawnInstaller',
      () => {
        spawned = true
      },
      (l) => logs.push(l)
    )
    let exitCalled = false
    attemptSync(
      'app.exit',
      () => {
        exitCalled = true
      },
      (l) => logs.push(l)
    )
    expect(events).toEqual(['warm', 'workers', 'bin', 'marker'])
    expect(spawned).toBe(true)
    expect(exitCalled).toBe(true)
    // one line for each failed step, each with its name and a reason
    expect(logs.filter((l) => l.startsWith('종료 정리 실패 (warm.reset): warm failed'))).toHaveLength(1)
    expect(logs.filter((l) => l.startsWith('종료 정리 실패 (thumbWorkers.closeAll):'))).toHaveLength(1)
    expect(logs.filter((l) => l.startsWith('종료 정리 실패 (daemon.unmountAll): rclone gone'))).toHaveLength(1)
    expect(logs.filter((l) => l.startsWith('종료 정리 시간 초과 (bin.stop, 10ms)'))).toHaveLength(1)
  })

  it('attemptSync isolates a final action that throws and returns false', () => {
    const logs: string[] = []
    let after = false
    const ok = attemptSync(
      'update.spawnInstaller',
      () => {
        throw new Error('spawn exploded')
      },
      (l) => logs.push(l)
    )
    after = true
    expect(ok).toBe(false)
    expect(after).toBe(true)
    expect(logs).toEqual(['종료 정리 실패 (update.spawnInstaller): spawn exploded'])
  })
})

describe('install.ts: find PowerShell even when PATH does not', () => {
  it('prefers %SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe when present', () => {
    const root = 'C:\\Windows'
    const expected = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    expect(psExecutableOf({ SystemRoot: root }, (p) => p === expected)).toBe(expected)
    expect(psExecutableOf({ windir: root }, (p) => p === expected)).toBe(expected)
  })

  it('falls back to powershell.exe from PATH when the absolute path is not there', () => {
    expect(psExecutableOf({ SystemRoot: 'C:\\Windows' }, () => false)).toBe('powershell.exe')
    expect(psExecutableOf({}, () => true)).toBe('powershell.exe')
  })
})

describe('source contract: index.ts shutdown() isolates every cleanup and always reaches spawnInstaller/app.exit', () => {
  const src = readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8')

  function functionBody(name: string): string {
    const start = src.indexOf(`async function ${name}(`)
    expect(start).toBeGreaterThan(-1)
    const open = src.indexOf('{', start)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0) return src.slice(open, i + 1)
      }
    }
    throw new Error(`no end for ${name}`)
  }

  const body = functionBody('shutdown')

  it('registers every cleanup from v13.23 as an isolated step (same order)', () => {
    const names = [
      'warm.reset',
      'thumbs.dropAll',
      'thumbWorkers.closeAll',
      'thumbDecoder.closeAll',
      'thumbVideo.close',
      'liteBatch.stop',
      'liteCleanup.stop',
      'liteCopyService.close',
      'dropMotion',
      'motionProxy.close',
      'thumbFetcher.close',
      'pickers.close',
      'requests.dropAll',
      'pendingDeletes.cancelAll',
      'extractJobs.shutdown',
      'attention.stop',
      'xdrive.stop',
      'binListStop.abort',
      'bin.stop',
      'pendingDeletes.idle',
      'indexService.stop',
      'transferQueue.stop',
      'daemon.unmountAll',
      'daemon.stop',
      'diskGuard.stop',
      'safety.marker.ended'
    ]
    let last = -1
    for (const n of names) {
      const at = body.indexOf(`name: '${n}'`)
      expect(at, `step ${n} missing`).toBeGreaterThan(-1)
      expect(at, `step ${n} out of order`).toBeGreaterThan(last)
      last = at
    }
    // the two conditional steps are registered too
    for (const n of ['cacheRun', 'queue.pause', 'megacmd.cancelAll']) expect(body).toContain(`name: '${n}'`)
  })

  it('runs the steps through runSteps and leaves no bare await that could end shutdown early', () => {
    expect(body).toContain('await runSteps(steps, log)')
    expect(body).not.toMatch(/await\s+atMost\(/)
    expect(body).not.toMatch(/await\s+Promise\.race\(/)
    expect(body).not.toMatch(/await\s+daemon\?\.stop/)
    expect(body).not.toMatch(/await\s+megacmd/)
    // no `await` at all outside runSteps: every wait is inside a step thunk
    const awaits = body.match(/\bawait\s+[^\n]+/g) ?? []
    expect(awaits).toEqual(['await runSteps(steps, log)'])
  })

  it('guards the installer handoff and reaches it after the steps, whether or not a step failed', () => {
    const runAt = body.indexOf('await runSteps(steps, log)')
    const spawnAt = body.indexOf("attemptSync(\n      'update.spawnInstaller'")
    const exitAt = body.indexOf("attemptSync(\n    'app.exit'")
    expect(runAt).toBeGreaterThan(-1)
    expect(spawnAt).toBeGreaterThan(runAt)
    expect(exitAt).toBeGreaterThan(spawnAt)
    expect(body).toContain('spawnInstaller({')
    expect(body).toContain('app.exit(0)')
    // the choosing of the installer file is guarded as well (updater.state()/updaterDir() may not throw out of here)
    expect(body).toContain("attemptSync(\n    'update.chooseInstaller'")
    // and if app.exit itself throws or fails to end the process, a hard exit/watchdog remains
    expect(body).toContain('forceExit(0)')
    expect(body).toContain('EXIT_WATCHDOG_MS')
  })

  it('installUpdateAndRestart guards markInstalling/latest tag so shutdown() is still called', () => {
    const up = functionBody('installUpdateAndRestart')
    expect(up).toContain("attemptSync('update.markInstalling'")
    expect(up).toContain("attemptSync('update.latestTag'")
    expect(up.indexOf('await shutdown()')).toBeGreaterThan(up.indexOf("attemptSync('update.latestTag'"))
    expect(up).toContain('failureText(e)')
  })

  it('handle() logs the reason through failureText (non-secret channels), never an empty message', () => {
    const h = src.slice(src.indexOf('function handle<K extends keyof Api>('))
    const catchPart = h.slice(h.indexOf('} catch (e: any) {'), h.indexOf('}\n}') + 3)
    expect(catchPart).toContain('const error = failureText(e)')
    expect(catchPart).toContain('${SECRET_CHANNELS.includes(channel) ? \'\' : `: ${error}`}')
  })
})
