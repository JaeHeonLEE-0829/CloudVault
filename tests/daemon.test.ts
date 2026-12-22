// v12 (D39, D40): an rclone that cannot be run says so instead of crashing the app, and one that ends before it has
// answered leaves the end of its stderr for app.log, without the lines that name a secret. No real rclone runs here:
// the "rclone" is Node itself with a script that writes to stderr and exits. Every value is made up.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { atMost } from '../src/main/rclone/client'
import { QUIT_CALL_MS, RcloneDaemon, STDERR_KEEP, stderrForLog, type DaemonOptions } from '../src/main/rclone/daemon'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-daemon-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** A daemon whose "rclone" is Node running `script` before anything else (so it never looks at rclone's arguments). */
function fakeRclone(script: string, log: (line: string) => void, more: DaemonOptions = {}): RcloneDaemon {
  const file = path.join(tmp, `fake-${Math.random().toString(36).slice(2)}.cjs`)
  fs.writeFileSync(file, script)
  return new RcloneDaemon({ rclonePath: process.execPath, env: { NODE_OPTIONS: `--require "${file.replace(/\\/g, '/')}"` }, log, ...more })
}

describe('stderrForLog', () => {
  it('drops the lines that name a secret and the empty ones, keeping the rest in order', () => {
    const tail = [
      'Failed to start remote control: listen tcp 127.0.0.1:5572: bind: address already in use',
      '',
      'config: client_secret=MADE-UP-1',
      'drive: Token expired: MADE-UP-2',
      'RCLONE_RC_PASS=MADE-UP-3',
      'password2 = MADE-UP-4',
      '   ',
      'Fatal error: made-up last line  '
    ].join('\r\n')
    expect(stderrForLog(tail)).toBe(
      'Failed to start remote control: listen tcp 127.0.0.1:5572: bind: address already in use\nFatal error: made-up last line'
    )
    expect(stderrForLog(tail)).not.toMatch(/MADE-UP/)
  })

  it('V2: a tail that was cut loses its first, partial line (its key word may be gone); an uncut tail keeps it', () => {
    // The cut fell inside a line: what is left of it names no secret word, but it is the end of a secret value.
    const tail = ['ABCDEF-MADE-UP-SECRET-VALUE-TAIL"}', 'Fatal error: made-up last line'].join('\n')
    expect(stderrForLog(tail, true)).toBe('Fatal error: made-up last line')
    expect(stderrForLog(tail, true)).not.toMatch(/MADE-UP/)
    expect(stderrForLog(tail)).toBe(tail)
    expect(stderrForLog(tail, false)).toBe(tail)
  })

  it('is empty when nothing is left', () => {
    expect(stderrForLog('')).toBe('')
    expect(stderrForLog('\n\n  \n')).toBe('')
    expect(stderrForLog('access_token: MADE-UP\nPASS')).toBe('')
  })
})

describe('RcloneDaemon start', () => {
  it('says that rclone could not be run, by its code only, when the file is not there', async () => {
    const gone = path.join(tmp, 'no-such-folder', 'rclone.exe')
    const lines: string[] = []
    const d = new RcloneDaemon({ rclonePath: gone, log: (l) => lines.push(l) })
    const started = Date.now()
    const e = await d.start().catch((x: Error) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toBe('rclone 을 실행하지 못했습니다: ENOENT')
    expect((e as Error).message).not.toContain('no-such-folder')
    // No other port is tried, nothing is left running, and nothing was written to the log.
    expect(Date.now() - started).toBeLessThan(5000)
    expect(d.running).toBe(false)
    expect(lines).toEqual([])
    await expect(d.stop()).resolves.toBeUndefined()
  }, 20_000)

  it('F7: a file that is not a program (spawn throws at once) is reported as the error event is, by its code only', async () => {
    const notExe = path.join(tmp, 'not-a-program-folder')
    fs.mkdirSync(notExe)
    const file = path.join(notExe, 'rclone.exe')
    fs.writeFileSync(file, 'this is text, not a program')
    const lines: string[] = []
    const d = new RcloneDaemon({ rclonePath: file, log: (l) => lines.push(l) })
    const e = await d.start().catch((x: Error) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toMatch(/^rclone 을 실행하지 못했습니다: /)
    expect((e as Error).message).not.toContain(notExe)
    expect((e as Error).message).not.toContain('rclone.exe')
    expect(d.running).toBe(false)
    expect(lines).toEqual([])
    await expect(d.stop()).resolves.toBeUndefined()
  }, 20_000)

  it('logs the end of the stderr of an rclone that ended before it answered, without the secret lines', async () => {
    const lines: string[] = []
    const d = fakeRclone(
      [
        "process.stderr.write('Failed to start remote control: made-up reason\\n')",
        "process.stderr.write('using client_secret=MADE-UP-1\\n')",
        "process.stderr.write('couldn\\'t fetch token: MADE-UP-2\\n')",
        "process.stderr.write('RCLONE_RC_PASS is MADE-UP-3\\n')",
        "process.stderr.write('made-up last line\\n')",
        'process.exit(3)'
      ].join('\n'),
      (l) => lines.push(l)
    )
    await expect(d.start()).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
    // Three ports were tried; the log has it once.
    expect(lines).toEqual(['rclone 이 시작 확인 전에 끝남. 오류 출력의 끝:\nFailed to start remote control: made-up reason\nmade-up last line'])
    expect(lines[0]).not.toMatch(/MADE-UP|client_secret|token|PASS/)
    expect(d.running).toBe(false)
    // Trying again (as keepStarting does, every few seconds, for as long as it takes) adds nothing: app.log has no end.
    await expect(d.start()).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
    expect(lines).toHaveLength(1)
  }, 60_000)

  it('logs it again once an rclone has come up in between', async () => {
    // Ends with a line on stderr when its marker file is not there (and makes it); otherwise answers every call and
    // goes when asked to quit.
    const marker = path.join(tmp, `marker-${Math.random().toString(36).slice(2)}`)
    const lines: string[] = []
    const d = fakeRclone(
      [
        "const fs = require('node:fs')",
        `const marker = ${JSON.stringify(marker)}`,
        'if (!fs.existsSync(marker)) {',
        "  fs.writeFileSync(marker, '')",
        "  fs.writeSync(2, 'made-up reason for ending\\n')",
        '  process.exit(1)',
        '} else {',
        "  process.on('uncaughtException', () => undefined)",
        "  const http = require('node:http')",
        "  const addr = process.argv[process.argv.indexOf('--rc-addr') + 1]",
        '  http',
        '    .createServer((req, res) => {',
        '      req.resume()',
        "      res.setHeader('Content-Type', 'application/json')",
        "      res.end('{}', () => {",
        "        if (req.url === '/core/quit') process.exit(0)",
        '      })',
        '    })',
        "    .listen(Number(addr.split(':')[1]), '127.0.0.1')",
        '}'
      ].join('\n'),
      (l) => lines.push(l)
    )
    const line = 'rclone 이 시작 확인 전에 끝남. 오류 출력의 끝:\nmade-up reason for ending'
    // The first port's rclone ends, the second one answers.
    await d.start()
    expect(d.running).toBe(true)
    expect(lines).toEqual([line])
    await d.stop()
    fs.rmSync(marker)
    await d.start()
    expect(lines).toEqual([line, line])
    await d.stop()
    expect(d.running).toBe(false)
  }, 60_000)

  it('keeps only the last 4,000 characters of it', async () => {
    const lines: string[] = []
    const d = fakeRclone(
      ["for (let i = 0; i < 400; i++) process.stderr.write('line ' + String(i).padStart(4, '0') + ' ' + 'x'.repeat(40) + '\\n')", "process.stderr.write('END-MARK\\n')", 'process.exit(1)'].join('\n'),
      (l) => lines.push(l)
    )
    await expect(d.start()).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
    expect(lines.length).toBeGreaterThan(0)
    const body = lines[0].slice(lines[0].indexOf('\n') + 1)
    expect(body.length).toBeLessThanOrEqual(STDERR_KEEP)
    expect(body.endsWith('END-MARK')).toBe(true)
    expect(body).toContain('line 0399')
    expect(body).not.toContain('line 0000')
    expect(STDERR_KEEP).toBe(4000)
  }, 60_000)

  it('writes nothing when that rclone said nothing', async () => {
    const lines: string[] = []
    const d = fakeRclone('process.exit(2)', (l) => lines.push(l))
    await expect(d.start()).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
    expect(lines).toEqual([])
  }, 60_000)
})

// A start is judged by the process: one that still runs is waited for, one that hangs is ended, never two at a time.
describe('RcloneDaemon slow start', () => {
  /** Writes its pid to `pids`, and answers every call from `afterMs` on (null: never listens). */
  const slowScript = (pids: string, afterMs: number | null): string =>
    [
      `require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')`,
      "process.on('uncaughtException', () => undefined)",
      'setInterval(() => undefined, 1000)',
      "const addr = process.argv[process.argv.indexOf('--rc-addr') + 1]",
      "const server = require('node:http').createServer((req, res) => {",
      '  req.resume()',
      "  res.setHeader('Content-Type', 'application/json')",
      "  res.end('{}', () => req.url === '/core/quit' && process.exit(0))",
      '})',
      ...(afterMs === null ? [] : [`setTimeout(() => server.listen(Number(addr.split(':')[1]), '127.0.0.1'), ${afterMs})`])
    ].join('\n')
  const pidFile = (): string => path.join(tmp, `pids-${Math.random().toString(36).slice(2)}`)
  const pidsOf = (file: string): number[] => fs.readFileSync(file, 'utf8').trim().split('\n').map(Number)
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('waits on for one that runs but answers late, tells it once, and a second start() joins the first', async () => {
    const pids = pidFile()
    const slow: AbortSignal[] = []
    const d = fakeRclone(slowScript(pids, 3000), () => undefined, { waits: { slowMs: 200, mostMs: 50_000 }, onSlow: (over) => slow.push(over) })
    await Promise.all([d.start(), d.start()])
    expect(d.running).toBe(true)
    expect(pidsOf(pids)).toHaveLength(1)
    expect(slow).toHaveLength(1)
    expect(slow[0].aborted).toBe(true)
    await d.stop()
  }, 60_000)

  it('ends one that never answers, so that the next start is not beside it', async () => {
    const pids = pidFile()
    const d = fakeRclone(slowScript(pids, null), () => undefined, { waits: { slowMs: 100, mostMs: 1500 } })
    await expect(d.start()).rejects.toThrow('응답하지 않아 시작을 멈췄습니다')
    expect(d.running).toBe(false)
    expect(pidsOf(pids).map(alive)).toEqual([false])
    await expect(d.start()).rejects.toThrow('응답하지 않아 시작을 멈췄습니다')
    expect(pidsOf(pids).map(alive)).toEqual([false, false])
  }, 60_000)

  it('stop() ends the wait at once, and a start() right after it launches a new one', async () => {
    const pids = pidFile()
    const d = fakeRclone(slowScript(pids, 3000), () => undefined, { waits: { slowMs: 50_000, mostMs: 50_000 } })
    const first = d.start().catch((e: Error) => e.message)
    await vi.waitFor(() => expect(fs.existsSync(pids)).toBe(true), { timeout: 20_000 })
    const asked = Date.now()
    await d.stop()
    const second = d.start()
    expect(await first).toBe('rclone rcd 가 시작 직후 종료되었습니다.')
    expect(Date.now() - asked).toBeLessThan(4000)
    await second
    expect(d.running).toBe(true)
    const all = pidsOf(pids)
    expect(all).toHaveLength(2)
    await vi.waitFor(() => expect(alive(all[0])).toBe(false), { timeout: 10_000 })
    await d.stop()
  }, 60_000)
})

// v12 (D47): a step of quitting waits 5 s at most for an rc call that has no time limit of its own.
describe('atMost', () => {
  afterEach(() => vi.useRealTimers())

  it('gives up on work that never ends, at the time given and not before', async () => {
    vi.useFakeTimers()
    let got: boolean | undefined
    void atMost(new Promise(() => undefined), 5000).then((v) => (got = v))
    await vi.advanceTimersByTimeAsync(4999)
    expect(got).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends with the work, whether it went well or not, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    expect(await atMost(Promise.resolve('done'), 5000)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(await atMost(Promise.reject(new Error('made-up failure')), 5000)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    // A step there is nothing to do for (no queue, no daemon yet).
    expect(await atMost(undefined, 5000)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays quiet when the work fails after the time ran out', async () => {
    vi.useFakeTimers()
    let fail!: (e: Error) => void
    const late = new Promise<void>((_, reject) => (fail = reject))
    const waited = atMost(late, 5000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await waited).toBe(false)
    // The rejection is taken by atMost itself: nothing is left unhandled.
    fail(new Error('made-up late failure'))
    await vi.advanceTimersByTimeAsync(0)
  })
})

describe('RcloneDaemon stop', () => {
  afterEach(() => vi.useRealTimers())

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('does not wait for ever on an rclone that never answers core/quit: 5 s for the call, 5 s for the exit, then the kill', async () => {
    // Answers core/version (so start() sees it up) and leaves every other call, core/quit among them, unanswered.
    // Node cannot load "rcd" as its main script; the listener keeps that from ending the process.
    const d = fakeRclone(
      [
        "process.on('uncaughtException', () => undefined)",
        "const http = require('node:http')",
        "const addr = process.argv[process.argv.indexOf('--rc-addr') + 1]",
        'http',
        '  .createServer((req, res) => {',
        '    req.resume()',
        "    if (req.url === '/core/version') {",
        "      res.setHeader('Content-Type', 'application/json')",
        '      res.end(JSON.stringify({ pid: process.pid }))',
        '    }',
        '  })',
        "  .listen(Number(addr.split(':')[1]), '127.0.0.1')"
      ].join('\n'),
      () => undefined
    )
    await d.start()
    const { pid } = await d.rc<{ pid: number }>('core/version')
    expect(alive(pid)).toBe(true)
    try {
      expect(QUIT_CALL_MS).toBe(5000)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      let stopped = false
      const stopping = d.stop().then(() => (stopped = true))
      // The call's 5 s, then nearly all of the 5 s for the exit: still waiting, still running.
      await vi.advanceTimersByTimeAsync(QUIT_CALL_MS + 4000)
      expect(stopped).toBe(false)
      expect(alive(pid)).toBe(true)
      await vi.advanceTimersByTimeAsync(1500)
      await stopping
      expect(stopped).toBe(true)
      vi.useRealTimers()
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 100 })
    } finally {
      vi.useRealTimers()
      if (alive(pid)) process.kill(pid)
    }
  }, 60_000)
})

describe('v13.9 review M4: the final stop', () => {
  it('no start after it launches anything, and it is not undone by a start', async () => {
    let launched = false
    const d = new RcloneDaemon({ rclonePath: process.execPath, firstPort: 1, log: () => (launched = true) })
    await d.stop({ final: true })
    await expect(d.start()).rejects.toThrow('앱을 끄는 중')
    await expect(d.start()).rejects.toThrow('앱을 끄는 중')
    expect(d.running).toBe(false)
    expect(launched).toBe(false)
  })
})
