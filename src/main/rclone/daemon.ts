// Starts and stops `rclone rcd`, bound to localhost with per-launch credentials.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createClient, sleep, type RcCaller } from './client'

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

/** Ports tried in all when rcd exits right after starting (see start()). */
const START_ATTEMPTS = 3

export type DaemonOptions = {
  rclonePath?: string
  /** rclone.conf to use. Default: rclone's own default location. */
  configPath?: string
  logFile?: string
  env?: Record<string, string>
  onExit?: (code: number | null) => void
  /** Port of the first start attempt; tests use it to hand rclone a port that is already taken. Default: a free one. */
  firstPort?: number
}

export class RcloneDaemon {
  rc!: RcCaller
  rclonePath: string
  url = ''
  private child?: ChildProcess
  private stopping = false

  constructor(private opts: DaemonOptions = {}) {
    this.rclonePath = opts.rclonePath ?? findRclone()
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null
  }

  async start(): Promise<void> {
    if (this.running) return
    this.stopping = false
    // freePort() closes its port again before rclone binds it, so another process can take it in between;
    // rclone then exits at once. Another port is tried before giving up.
    for (let attempt = 1; ; attempt++) {
      const port = attempt === 1 && this.opts.firstPort !== undefined ? this.opts.firstPort : await freePort()
      const up = !this.stopping && (await this.launch(port))
      if (up && !this.stopping) return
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

  /** Starts rcd on `port` and waits until it answers. False when it exited before answering. */
  private async launch(port: number): Promise<boolean> {
    const user = 'cv'
    const pass = randomBytes(24).toString('hex')
    const args = ['rcd', '--rc-addr', `127.0.0.1:${port}`, '--log-level', 'INFO']
    if (this.opts.configPath) args.push('--config', this.opts.configPath)
    // Every copied file is one log line: 500k files would otherwise grow the log without bound.
    if (this.opts.logFile) {
      args.push('--log-file', this.opts.logFile, '--log-file-max-size', '20M', '--log-file-max-backups', '5')
    }
    this.child = spawn(this.rclonePath, args, {
      windowsHide: true,
      stdio: 'ignore',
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
        // rclone processes the daemon starts itself (core/command) do not inherit --config; without this they
        // would read rclone's default config, which may be the user's real one, while the daemon runs on another.
        ...(this.opts.configPath ? { RCLONE_CONFIG: this.opts.configPath } : {}),
        ...this.opts.env
      }
    })
    let waiting = true
    this.child.on('exit', (code) => {
      // An exit while start() still waits for the first answer is start()'s to handle: it tries another port.
      if (!waiting && !this.stopping) this.opts.onExit?.(code)
    })
    this.url = `http://127.0.0.1:${port}`
    this.rc = createClient({ url: this.url, user, pass })
    const deadline = Date.now() + 20000
    try {
      for (;;) {
        try {
          await this.rc('core/version')
          return true
        } catch {
          if (!this.running) return false
          if (Date.now() > deadline) throw new Error('rclone rcd 응답 대기 시간이 초과되었습니다.')
          await sleep(150)
        }
      }
    } finally {
      waiting = false
    }
  }

  async stop(): Promise<void> {
    // Also seen by a start() that has not launched rclone yet.
    this.stopping = true
    if (!this.child) return
    const child = this.child
    this.child = undefined
    if (child.exitCode !== null) return
    await this.rc('core/quit').catch(() => undefined)
    const deadline = Date.now() + 5000
    while (child.exitCode === null && Date.now() < deadline) await sleep(100)
    if (child.exitCode === null) child.kill()
  }

  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }
}
