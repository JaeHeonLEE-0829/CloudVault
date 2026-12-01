// MEGA's own command-line client (MEGAcmd). Used only to download: it fetches big files many times
// faster than rclone's MEGA reader and checks every finished file against MEGA's checksum.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Downloader } from './migration/fast'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** `out` is everything the client printed (for messages); `stdout` only its normal output (for parsing). */
export type CmdResult = { code: number | null; out: string; stdout: string }

/** A file as MEGA's own client reports it: path relative to the listed folder, exact size, original date. */
export type SourceFile = { path: string; size: number; modTime: number }

const BOM_AT_START = new RegExp('^' + String.fromCharCode(0xfeff))
/** What a client shows in place of bytes that are not valid text. */
const REPLACEMENT_CHAR = String.fromCharCode(0xfffd)

// "----    1    104857600 2025-08-05T00:08:33 name" (flags, versions, size, local date, name)
const ENTRY = /^(\S{4})\s+(\S+)\s+(\d+|-)\s+(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d) (.*)$/

/**
 * Reads the output of `ls -l[r] --time-format=ISO6081_WITH_TIME <root>`.
 * A recursive listing is a series of blocks, each headed by its folder ("야겜:" first, then "/야겜/sub:")
 * and ended by a blank line. Dates are the files' original modification times in local time.
 * Anything not understood is skipped (and counted) rather than guessed: the caller only uses this to
 * speed things up, and the ordinary copy still moves whatever is left out here.
 */
export function parseLongListing(
  text: string,
  root: string,
  recursive: boolean,
  minSize = 0
): { files: SourceFile[]; skipped: number; entries: number; headers: number } {
  const prefix = root.replace(/^\/+|\/+$/g, '')
  const files: SourceFile[] = []
  let skipped = 0
  let entries = 0
  let headers = 0
  // Folder of the current block, relative to `root`; undefined while inside a block that is not ours.
  let dir: string | undefined = ''
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').replace(BOM_AT_START, '')
    if (!line.trim()) continue
    const m = ENTRY.exec(line)
    if (m) {
      entries++
      if (dir === undefined) {
        skipped++
        continue
      }
      if (m[1][0] === 'd' || m[3] === '-') continue
      const size = Number(m[3])
      if (size < minSize) continue
      const path = dir ? `${dir}/${m[10]}` : m[10]
      // The name holds bytes that are not valid text; the client shows them as U+FFFD, so this is not the
      // real name and could not be matched against the vault.
      if (path.includes(REPLACEMENT_CHAR)) {
        skipped++
        continue
      }
      const modTime = new Date(+m[4], +m[5] - 1, +m[6], +m[7], +m[8], +m[9]).getTime()
      files.push({ path, size, modTime })
      continue
    }
    if (/^FLAGS\s+VERS\s+SIZE\s+DATE\s+NAME/.test(line)) continue
    if (recursive && line.endsWith(':')) {
      const p = line.slice(0, -1).replace(/^\/+/, '')
      if (p === prefix) dir = ''
      else if (prefix === '') dir = p
      else if (p.startsWith(prefix + '/')) dir = p.slice(prefix.length + 1)
      else dir = undefined // its entries are counted as skipped below
      if (dir !== undefined) headers++
      continue
    }
    skipped++
  }
  return { files, skipped, entries, headers }
}

/** Column separator asked of `transfers`; long enough never to occur in a file name. */
const TRANSFER_SEP = '|~|'

export type TransferState = { tag: string; state: string }

/**
 * Reads `transfers ... --col-separator=|~|`: TYPE, TAG, SOURCEPATH, DESTINYPATH, PROGRESS, STATE per line.
 * Keyed by source path; when a path was transferred more than once, the newest transfer (highest tag) wins.
 */
export function parseTransfers(text: string): Map<string, TransferState> {
  const out = new Map<string, TransferState>()
  for (const raw of text.split('\n')) {
    const f = raw.replace(/\r$/, '').split(TRANSFER_SEP)
    if (f.length !== 6 || !/^\d+$/.test(f[1].trim())) continue
    const tag = f[1].trim()
    const prev = out.get(f[2])
    if (prev && Number(prev.tag) > Number(tag)) continue
    out.set(f[2], { tag, state: f[5].trim().toUpperCase() })
  }
  return out
}

export type ListOptions = {
  timeoutMs?: number
  /** Waits between attempts when the client is not ready yet (it reloads a big account for minutes). */
  retryDelaysMs?: number[]
}

export class MegaCmd implements Downloader {
  constructor(private dir = path.join(process.env.LOCALAPPDATA ?? '', 'MEGAcmd')) {}

  private get client(): string {
    return path.join(this.dir, 'MEGAclient.exe')
  }

  private get server(): string {
    return path.join(this.dir, 'MEGAcmdServer.exe')
  }

  get installed(): boolean {
    return existsSync(this.client) && existsSync(this.server)
  }

  private serverRunning(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile('tasklist', ['/FI', 'IMAGENAME eq MEGAcmdServer.exe', '/NH'], { windowsHide: true }, (_e, stdout) =>
        resolve(/MEGAcmdServer\.exe/i.test(String(stdout)))
      )
    })
  }

  /**
   * The client starts the server by itself when it is missing, but the server then inherits the
   * client's output pipe and keeps it open for good. So the server is always started here, detached
   * and without any pipe.
   */
  private async ensureServer(shouldStop?: () => boolean): Promise<void> {
    if (await this.serverRunning()) return
    spawn(this.server, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    }).unref()
    for (let i = 0; i < 40 && !shouldStop?.(); i++) {
      await sleep(500)
      if (await this.serverRunning()) break
    }
    // Give it a moment to open its command channel and restore the saved session.
    for (let i = 0; i < 6 && !shouldStop?.(); i++) await sleep(500)
  }

  /**
   * Never log `args`: a login carries the password.
   * `shouldStop` is polled while the command runs; when it turns true the client is ended (code null).
   */
  async run(args: string[], timeoutMs = 60000, shouldStop?: () => boolean): Promise<CmdResult> {
    if (!this.installed) throw new Error('MEGA 공식 도구(MEGAcmd)가 설치되어 있지 않습니다.')
    await this.ensureServer(shouldStop)
    if (shouldStop?.()) return { code: null, out: '', stdout: '' }
    return new Promise((resolve) => {
      const p = spawn(this.client, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let out = ''
      let stdout = ''
      let settled = false
      const done = (code: number | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearInterval(watch)
        resolve({ code, out, stdout })
      }
      const timer = setTimeout(() => {
        p.kill()
        done(null)
      }, timeoutMs)
      const watch = setInterval(() => {
        if (shouldStop?.()) {
          p.kill()
          done(null)
        }
      }, 500)
      // Decoded as a stream: a long listing arrives in chunks that can split a multi-byte character.
      p.stdout.setEncoding('utf8')
      p.stderr.setEncoding('utf8')
      p.stdout.on('data', (d: string) => {
        out += d
        stdout += d
      })
      p.stderr.on('data', (d: string) => (out += d))
      // 'exit', not 'close': a pipe held open by another process must not keep us waiting.
      p.on('exit', (code) => setTimeout(() => done(code), 50))
      p.on('error', () => done(-1))
    })
  }

  async loggedIn(shouldStop?: () => boolean): Promise<boolean> {
    const r = await this.run(['whoami'], 30000, shouldStop)
    return r.code === 0 && !/not logged in/i.test(r.out)
  }

  /** Logging in reads the whole file list: minutes on a large account. */
  async login(user: string, password: string, shouldStop?: () => boolean): Promise<void> {
    const r = await this.run(['login', user, password], 15 * 60000, shouldStop)
    if (shouldStop?.()) throw new Error('MEGA 공식 도구 로그인을 기다리다 멈췄습니다.')
    if (r.code !== 0 && !(await this.loggedIn())) {
      const last = r.out.trim().split(/\r?\n/).pop() ?? ''
      throw new Error(
        'MEGA 공식 도구 로그인에 실패했습니다. ' + last.replace(user, '').replace(password, '').slice(0, 200)
      )
    }
  }

  /** Queues one download and returns at once; the finished file appears in `localDir` under its own name. */
  async start(remotePath: string, localDir: string, shouldStop?: () => boolean): Promise<void> {
    const r = await this.run(
      ['get', '-q', remotePath, localDir.endsWith(path.sep) ? localDir : localDir + path.sep],
      60000,
      shouldStop
    )
    if (r.code !== 0) throw new Error(r.out.trim().split(/\r?\n/).pop()?.slice(0, 200) || `MEGAcmd get: ${r.code}`)
  }

  /**
   * Files of a folder with their exact sizes and original dates, read from the client's own copy of the
   * account (no transfer). 265,000 files take about two and a half minutes; the local WebDAV view that was
   * used before needed hours for the same folder and timed out.
   */
  async listFiles(
    remoteRoot: string,
    recursive: boolean,
    minSize = 0,
    shouldStop?: () => boolean,
    o: ListOptions = {}
  ): Promise<SourceFile[]> {
    const root = '/' + remoteRoot.replace(/^\/+/, '')
    const delays = o.retryDelaysMs ?? [15000, 30000, 60000, 120000, 240000]
    let timeouts = 0
    for (let attempt = 0; ; attempt++) {
      if (shouldStop?.()) throw new Error('MEGA 공식 도구의 목록 읽기를 멈췄습니다.')
      const r = await this.run(
        ['ls', recursive ? '-lr' : '-l', '--time-format=ISO6081_WITH_TIME', root],
        o.timeoutMs ?? 10 * 60000,
        shouldStop
      )
      if (shouldStop?.()) throw new Error('MEGA 공식 도구의 목록 읽기를 멈췄습니다.')
      if (r.code === 0) {
        const parsed = parseLongListing(r.stdout, root, recursive, minSize)
        // A changed layout must show up as a problem, not as an empty or a flat folder.
        const tooManySkipped = parsed.skipped > Math.max(20, parsed.entries * 0.01)
        if ((recursive && parsed.entries > 0 && parsed.headers === 0) || tooManySkipped) {
          throw new Error(
            `MEGA 공식 도구의 목록 형식을 알아볼 수 없습니다 (항목 ${parsed.entries}줄, 폴더 ${parsed.headers}개, 건너뜀 ${parsed.skipped}줄). 일반 방식으로 옮깁니다.`
          )
        }
        return parsed.files
      }
      const why =
        r.code === null ? '응답이 없어 시간이 초과되었습니다' : r.out.trim().split(/\r?\n/).pop()?.slice(0, 200)
      // Not there at all: asking again will not help.
      const final = r.code === 53 || /couldn't find|not found/i.test(r.out)
      if (r.code === null) timeouts++
      if (final || attempt >= delays.length || timeouts > 1) {
        throw new Error(`MEGA 공식 도구로 파일 목록을 읽지 못했습니다: ${why}`)
      }
      // Typically "Not logged in." while the client is still reloading the account after a restart.
      const until = Date.now() + delays[attempt]
      while (Date.now() < until && !shouldStop?.()) await sleep(Math.min(500, delays[attempt]))
    }
  }

  /**
   * Turns off the client's local WebDAV server. An earlier version of this app switched it on for the
   * whole account to list files; it is not needed any more, and anything on this PC could write through it.
   */
  async disableWebdav(shouldStop?: () => boolean): Promise<string> {
    if (!this.installed || !(await this.serverRunning())) return 'MEGAcmd not running'
    const listed = await this.run(['webdav'], 30000, shouldStop)
    if (listed.code === null) return 'not checked (stopped)'
    if (!/https?:\/\/127\.0\.0\.1/.test(listed.out)) return 'already off'
    const r = await this.run(['webdav', '-d', '--all'], 60000, shouldStop)
    return r.code === 0 ? 'turned off' : `could not turn off (${r.code})`
  }

  /** The client's own view of its downloads (queued, active, completed, failed), by source path. */
  async status(shouldStop?: () => boolean): Promise<Map<string, TransferState> | undefined> {
    if (!this.installed || !(await this.serverRunning())) return undefined
    const r = await this.run(
      [
        'transfers',
        '--only-downloads',
        '--show-completed',
        '--limit=100000',
        '--path-display-size=100000',
        `--col-separator=${TRANSFER_SEP}`
      ],
      60000,
      shouldStop
    )
    return r.code === 0 ? parseTransfers(r.stdout) : undefined
  }

  /** Cancels one transfer by the tag `status` reported. */
  async cancel(tag: string): Promise<void> {
    if (!/^\d+$/.test(tag)) return
    await this.run(['transfers', '-c', tag], 60000)
  }

  async cancelAll(): Promise<void> {
    if (!this.installed || !(await this.serverRunning())) return
    await this.run(['transfers', '-c', '-a'], 60000)
  }
}
