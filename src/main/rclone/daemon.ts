// Starts and stops `rclone rcd`, bound to localhost with per-launch credentials.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { appendBounded } from '../safety/crashLog'
import { atMost, createClient, sleep, type RcCaller } from './client'

export function findRclone(): string {
  const candidates = [
    process.env.CLOUDVAULT_RCLONE,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'rclone.exe')
  ].filter(Boolean) as string[]
  for (const c of candidates) if (existsSync(c)) return c
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const found = execFileSync(cmd, ['rclone'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()
    if (found) return found
  } catch {
    /* not on PATH */
  }
  throw new Error('rclone 실행 파일을 찾을 수 없습니다. `winget install Rclone.Rclone` 으로 설치하세요.')
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port
      srv.close(() => resolve(port))
    })
  })
}

/** The sentence for an rclone that could not be run: the code only, as the error's text names the path. */
function notRunMessage(e: NodeJS.ErrnoException): string {
  return `rclone 을 실행하지 못했습니다: ${typeof e.code === 'string' ? e.code : '알 수 없는 오류'}`
}

/** Ports tried in all when rcd exits right after starting (see start()). */
const START_ATTEMPTS = 3

/**
 * A start is judged by the process, not by the clock alone: one that ended has failed at once, one still running is
 * waited for. After `slowMs` the caller is told (onSlow), after `mostMs` it counts as hung and is ended: just after
 * Windows started, a loaded disk or a virus scan of rclone.exe can hold a sound start well over 20 s.
 */
const START_WAITS = { slowMs: 20_000, mostMs: 120_000 }
/** One look at a starting rclone; one that took the connection and does not answer is asked again. */
const START_LOOK_MS = 5000

/** How long stop() waits for rclone's answer to `core/quit` before it goes on to wait for the exit and to kill. */
export const QUIT_CALL_MS = 5000

/** How much of the end of rclone's stderr is kept, for the log, in case it ends before it has answered. */
export const STDERR_KEEP = 4000

/**
 * What of rclone's stderr may be written to app.log: its lines without the empty ones and without any line that
 * names a secret (`client_secret`, `token`, `pass`). '' when nothing is left. A `cut` tail starts inside a line, whose
 * key word may be gone with the cut part: that first line is dropped whole, as the filter could not judge it.
 */
export function stderrForLog(tail: string, cut = false): string {
  return (cut ? tail.split(/\r?\n/).slice(1) : tail.split(/\r?\n/))
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '' && !/client_secret|token|pass/i.test(line))
    .join('\n')
}

const RCLONE_LOG_MAX = 20 * 1024 * 1024

export type DaemonOptions = {
  rclonePath?: string
  /** rclone.conf to use. Default: rclone's own default location. */
  configPath?: string
  logFile?: string
  /**
   * More environment for rclone. A function is called at every launch (v13.9: the playback cache's place and limits are
   * read anew when rclone is restarted).
   */
  env?: Record<string, string> | (() => Record<string, string>)
  onExit?: (code: number | null) => void
  /** rclone runs but has not answered for 20 s: it is still waited for. `over` is aborted when that wait ends. */
  onSlow?: (over: AbortSignal) => void
  /** For tests: START_WAITS in their place. */
  waits?: { slowMs: number; mostMs: number }
  /** Port of the first start attempt; tests use it to hand rclone a port that is already taken. Default: a free one. */
  firstPort?: number
  /**
   * A line for app.log: the end of rclone's stderr when it ended before it answered (it never got to its own log).
   * Not for the screen: it may name files or folders.
   */
  log?: (line: string) => void
}

export class RcloneDaemon {
  rc!: RcCaller
  rclonePath: string
  url = ''
  /** The Authorization header of this run's rc credentials. Main-process only: never sent to a window. */
  private auth = ''
  private child?: ChildProcess
  /** `child` has answered a call: only then is there something to ask it before it is ended. */
  private answered = false
  /** The start under way: a second start() joins it, so two never run beside each other. */
  private starting?: Promise<void>
  private stopping = false
  /** v13.9 review M4: stop({ final: true }) (quitting): no start may launch rclone again in this run. */
  private finished = false
  /** The stderr of an rclone that never answered was logged, and none has come up since (see logStderr). */
  private stderrLogged = false

  constructor(private opts: DaemonOptions = {}) {
    this.rclonePath = opts.rclonePath ?? findRclone()
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null
  }

  /**
   * Where rclone serves the remotes' files (v13.2, `--rc-serve`: GET `<url>/[remote:]/path`) and the Authorization
   * header it wants; null while rclone is not running. For the thumbnail reads of the main process only.
   */
  serveBase(): { url: string; auth: string } | null {
    return this.running && this.url !== '' && this.auth !== '' ? { url: this.url, auth: this.auth } : null
  }

  async start(): Promise<void> {
    while (this.starting) {
      if (!this.stopping) return this.starting
      // stop() cut that one short: it ends first.
      await this.starting.catch(() => undefined)
    }
    if (this.running) return
    // A start after the final stop (a cache action or a recovery still under way while the app quits) launches nothing,
    // and never clears the stop flag the final stop set.
    if (this.finished) throw new Error('앱을 끄는 중이라 rclone 을 시작하지 않습니다.')
    this.starting = this.startNow().finally(() => {
      this.starting = undefined
    })
    return this.starting
  }

  private async startNow(): Promise<void> {
    this.stopping = false
    // freePort() closes its port again before rclone binds it, so another process can take it in between;
    // rclone then exits at once. Another port is tried before giving up.
    for (let attempt = 1; ; attempt++) {
      const port = attempt === 1 && this.opts.firstPort !== undefined ? this.opts.firstPort : await freePort()
      const up = !this.stopping && (await this.launch(port))
      if (up && !this.stopping) return
      // v13.9 review M4: the final stop came while this one was coming up: it is not left running behind the app.
      if (up && this.finished && this.child && this.child.exitCode === null) this.child.kill()
      // Given up, or stop() was called meanwhile: no further rclone is launched.
      if (this.stopping || attempt >= START_ATTEMPTS) throw new Error('rclone rcd 가 시작 직후 종료되었습니다.')
    }
  }

  /**
   * Brings rclone back after it went away: start(), and after a failure again every `delayMs`, until it is up
   * (true) or `giveUp()` says to stop (false). start() alone gives up after a few quick attempts.
   */
  async keepStarting(giveUp: () => boolean, delayMs = 5000): Promise<boolean> {
    for (;;) {
      if (giveUp()) return false
      try {
        await this.start()
        return true
      } catch {
        if (giveUp()) return false
        await sleep(delayMs)
      }
    }
  }

  /**
   * Starts rcd on `port` and waits until it answers. False when it exited before answering (the end of what it wrote
   * to stderr then goes to the log). Throws when rclone could not be run at all (another port would not help), or when it
   * ran but gave no answer for START_WAITS.mostMs; that one is ended first, so that a later start does not run beside it.
   */
  private async launch(port: number): Promise<boolean> {
    const user = 'cv'
    const pass = randomBytes(24).toString('hex')
    // --rc-serve (v13.2): the files of the remotes are served too (GET, behind the same credentials), so that a
    // thumbnail can be read without the drive letter.
    const args = ['rcd', '--rc-addr', `127.0.0.1:${port}`, '--rc-serve', '--log-level', 'INFO']
    if (this.opts.configPath) args.push('--config', this.opts.configPath)
    let child: ChildProcess
    try {
      child = spawn(this.rclonePath, args, {
        windowsHide: true,
        // stderr is read (and always drained): an rclone that dies at once says why only there.
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          ...process.env,
          // Credentials go through the environment so they do not show up in the process list.
          RCLONE_RC_USER: user,
          RCLONE_RC_PASS: pass,
          RCLONE_DRIVE_CHUNK_SIZE: '128M',
          RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT: 'true',
          // Keep logged-in backends alive while idle: a MEGA account with 2FA can
          // not log in again without a fresh one-time code.
          RCLONE_FS_CACHE_EXPIRE_DURATION: '720h',
          // v13.5 W1: the drive letter's directory cache lasts 1 h (default 5 min), and Drive's changes are polled every
          // minute (through crypt too), so a folder the drive has listed stays listed: Explorer opens it at once.
          // The mount is made through rc with flat options and no vfsOpt (vault/mount.ts); such a mount takes these
          // from the environment — checked on a scratch rcd + Q: mount (rclone 1.76): options/get and the mount's
          // vfs/stats both showed the env value, and a file made behind the mount appeared only after it.
          // 1 h, not longer (review, 12-10): a change that polling can not see (or made while polling failed) stays
          // wrong on the drive for as long as this; the app warms the folder on display anyway (vault/warm.ts).
          RCLONE_DIR_CACHE_TIME: '1h',
          RCLONE_POLL_INTERVAL: '1m',
          // rclone processes the daemon starts itself (core/command) do not inherit --config; without this they
          // would read rclone's default config, which may be the user's real one, while the daemon runs on another.
          ...(this.opts.configPath ? { RCLONE_CONFIG: this.opts.configPath } : {}),
          ...(typeof this.opts.env === 'function' ? this.opts.env() : this.opts.env)
        }
      })
    } catch (e) {
      // A file that is not a program makes spawn() throw at once (Windows: "spawn UNKNOWN") instead of raising 'error'.
      throw new Error(notRunMessage(e as NodeJS.ErrnoException))
    }
    this.child = child
    this.answered = false
    let waiting = true
    let tail = ''
    // The kept tail started inside a line (see stderrForLog).
    let cut = false
    // v13.15: rclone's log comes through here instead of --log-file, so that no picture's name reaches the disk
    // (appendBounded hides them). Whole lines only: a name cut in two would not be recognised. Every copied file is one
    // line: the file is cut back at 20 MB.
    let line = ''
    const writeLog = (chunk: string): void => {
      if (!this.opts.logFile) return
      const all = line + chunk
      const end = all.lastIndexOf('\n') + 1
      line = all.slice(end)
      if (all.slice(0, end).trim() !== '') appendBounded(this.opts.logFile, all.slice(0, end), RCLONE_LOG_MAX, RCLONE_LOG_MAX / 2)
    }
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      const all = tail + chunk
      if (all.length > STDERR_KEEP) cut = true
      tail = all.slice(-STDERR_KEEP)
      writeLog(chunk)
    })
    child.stderr?.on('end', () => writeLog('\n'))
    child.stderr?.on('error', () => undefined)
    // Without a listener a failed spawn (the file is gone, no permission) would be an uncaught exception.
    const failed: { error: NodeJS.ErrnoException | null } = { error: null }
    child.on('error', (e: NodeJS.ErrnoException) => {
      failed.error ??= e
    })
    // 'close' comes once stderr has been read to its end.
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
    let ended = false
    const exited = new Promise<void>((resolve) => {
      child.once('error', () => resolve())
      child.once('exit', () => {
        ended = true
        resolve()
      })
    })
    child.on('exit', (code) => {
      // An exit while start() still waits for the first answer is start()'s to handle: it tries another port.
      if (!waiting && !this.stopping) this.opts.onExit?.(code)
    })
    this.url = `http://127.0.0.1:${port}`
    const rc = createClient({ url: this.url, user, pass })
    this.rc = rc
    this.auth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
    const waits = this.opts.waits ?? START_WAITS
    const started = Date.now()
    const over = new AbortController()
    let slowTold = false
    try {
      for (;;) {
        let up = false
        const asked = rc('core/version').then(() => {
          up = true
        })
        await atMost(Promise.race([asked, exited]), START_LOOK_MS)
        if (failed.error !== null) {
          if (this.child === child) this.child = undefined
          throw new Error(notRunMessage(failed.error))
        }
        // stop() was called meanwhile.
        if (this.child !== child) return false
        if (ended) {
          await Promise.race([closed, sleep(500)])
          this.logStderr(tail, cut)
          return false
        }
        if (up) {
          this.answered = true
          this.stderrLogged = false
          return true
        }
        const waited = Date.now() - started
        if (waited >= waits.mostMs) {
          this.child = undefined
          child.kill()
          await Promise.race([closed, sleep(5000)])
          this.logStderr(tail, cut)
          throw new Error('rclone 이 켜졌지만 2분 동안 응답하지 않아 시작을 멈췄습니다. 잠시 뒤 다시 시도하고, 계속되면 PC 를 다시 시작해 주세요.')
        }
        if (waited >= waits.slowMs && !slowTold) {
          slowTold = true
          this.opts.onSlow?.(over.signal)
        }
        await sleep(150)
      }
    } finally {
      waiting = false
      over.abort()
    }
  }

  /**
   * The end of what an rclone that never answered wrote to stderr, for app.log; lines naming a secret are left out.
   * Once only until an rclone has come up again: keepStarting() tries every few seconds for as long as it takes, and
   * app.log is never cut short.
   */
  private logStderr(tail: string, cut: boolean): void {
    if (this.stderrLogged) return
    const text = stderrForLog(tail, cut)
    if (text === '') return
    this.stderrLogged = true
    try {
      this.opts.log?.(`rclone 이 시작 확인 전에 끝남. 오류 출력의 끝:\n${text}`)
    } catch {
      /* the log is not there: starting goes on as it would */
    }
  }

  async stop(o: { final?: boolean } = {}): Promise<void> {
    if (o.final === true) this.finished = true
    // Also seen by a start() that has not launched rclone yet.
    this.stopping = true
    if (!this.child) return
    const child = this.child
    this.child = undefined
    if (child.exitCode !== null) return
    // One that never answered did nothing yet that a kill could cut short.
    if (this.answered) {
      // An rclone that hangs does not answer this either: 5 s at most, then the wait below and, in the end, the kill.
      await atMost(this.rc('core/quit'), QUIT_CALL_MS)
      const deadline = Date.now() + 5000
      while (child.exitCode === null && Date.now() < deadline) await sleep(100)
    }
    if (child.exitCode === null) child.kill()
  }

  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }
}
