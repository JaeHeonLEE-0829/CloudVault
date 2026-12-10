// v13.7: the 7-Zip command line tool shipped with the app (build/7zip → resources\7zip): list, test and extract an
// archive. Rules (design "The tool", anti-goals):
// - Before every run both binaries are hashed and compared with the SHA-256 recorded here (review note 6: no cache, it
//   is 2.4 MB), and the tool's folder may hold no other program or library and no `Codecs` / `Formats` folder (7-Zip
//   would load plugins from there); anything else refuses the run. 7-Zip runs with that folder as its working folder.
//   The app never starts another 7z.exe.
// - A password goes to 7-Zip ONLY on its standard input (`password\n`, then the input is closed). Without one the input
//   is closed at once, so 7-Zip never waits: it answers 255 ("Break signaled") when it needed one. A password never
//   goes into the arguments, the environment, a log line or an error text. `-sccUTF-8` makes 7-Zip read that line (and
//   write its output) as UTF-8, which a Korean password needs.
// - Exit codes: 0 ok, 1 warnings, 2 fatal, 7 command line, 8 memory, 255 stopped. stop() ends the process tree.
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { CUT_OFF, extractEnd, lastPercent, parseSlt, saysWrongPassword, sevenZipReason, type ArchiveEntry } from './archiveRules'

/** 7-Zip 26.06 x64 (build/7zip/README.txt). To update: the files, README.txt and these together. */
export const SEVEN_ZIP_SHA256: Readonly<Record<string, string>> = {
  '7z.exe': 'dc0493429fe28136fcb177a0e77c9875cbb3b0bff5f2f8eeba4df302e98cef76',
  '7z.dll': '500db9eb17f3c21b729ba41dd02ecfe1823da05028c7e4ba129084cc74cc364e'
}

export const TOOL_CHANGED = '압축 풀기 도구가 바뀌어 실행하지 않았습니다.'
export const TOOL_MISSING = '압축 풀기 도구를 찾지 못했습니다. 앱을 다시 설치해 주세요.'
export const BAD_PASSWORD_TEXT = '암호에는 줄바꿈을 쓸 수 없습니다.'

/** Where the tool is: `<resources>\7zip` in the installed app, `<project>\build\7zip` in development and tests. */
export function sevenZipDir(o: { packaged: boolean; resourcesPath: string; appPath: string }): string {
  return o.packaged ? path.join(o.resourcesPath, '7zip') : path.join(o.appPath, 'build', '7zip')
}

export type ToolVerdict = 'ok' | 'changed' | 'missing' | 'unchecked'

/** What one run of 7-Zip ended with. `stopped`: stop() ended it. Output is kept as text (UTF-8). */
export type RunOutcome = { code: number; stdout: string; stderr: string; stopped: boolean }

/** A run under way: its outcome, and a way to end it (the process tree) that resolves once it has ended. */
export type Handle<T> = { result: Promise<T>; stop: () => Promise<void> }

export type ListOutcome =
  | { kind: 'ok'; entries: ArchiveEntry[] }
  /** The archive's names are encrypted and no password was given. */
  | { kind: 'password' }
  /** The given password does not open it. */
  | { kind: 'wrong' }
  | { kind: 'failed'; reason: string }
  | { kind: 'stopped' }

export type TestOutcome = { kind: 'fits' } | { kind: 'wrong' } | { kind: 'failed'; reason: string } | { kind: 'stopped' }

export type ExtractOutcome =
  | { kind: 'ok'; warnings: boolean }
  | { kind: 'password' }
  | { kind: 'wrong' }
  | { kind: 'failed'; reason: string }
  | { kind: 'stopped' }

type SpawnLike = (cmd: string, args: readonly string[], o: { cwd?: string; windowsHide: boolean }) => ChildProcessWithoutNullStreams

/**
 * What every run may be given: the zip code page, the folders and temp names its reason hides or puts back, and
 * `onSpawn`, told the process id once 7-Zip has started (the job writes it down: an app that crashes leaves 7-Zip
 * running, and the next start ends it).
 */
export type RunOptions = {
  codepage?: number | null
  hide?: readonly string[]
  rename?: [string, string][]
  onSpawn?: (pid: number) => void
}

export type SevenZipOptions = {
  /** The folder holding 7z.exe and 7z.dll. */
  dir: string
  /** The recorded hashes (tests give others to see a mismatch refused). */
  hashes?: Readonly<Record<string, string>>
  spawn?: SpawnLike
  /** Ends a process and its children (taskkill /T /F on Windows). */
  killTree?: (pid: number) => Promise<void>
  /** Folders of this PC that never appear in a reason (the profile). */
  hide?: readonly string[]
}

/** How much of stderr is kept (its end): enough for every ERROR line of a failed run. */
const STDERR_KEEP = 64 * 1024
/** How much of an extraction's stdout is kept (its end): the summary and 7-Zip's warnings. */
const STDOUT_TAIL = 16 * 1024

/** A program of Windows' own folder by its full path (never looked up in the working folder or PATH). */
export function systemTool(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', name)
}

/** Ends `pid` and its children: taskkill /T /F; resolves when taskkill has ended (or could not start). */
export function killTreeWindows(pid: number): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (!Number.isInteger(pid) || pid <= 0) return resolve()
      const k = nodeSpawn(systemTool('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      k.on('error', () => resolve())
      k.on('close', () => resolve())
    } catch {
      resolve()
    }
  })
}

export class SevenZip {
  readonly dir: string
  private readonly hashes: Readonly<Record<string, string>>
  private readonly spawnFn: SpawnLike
  private readonly killTree: (pid: number) => Promise<void>
  private last: ToolVerdict = 'unchecked'

  constructor(private readonly o: SevenZipOptions) {
    this.dir = o.dir
    this.hashes = o.hashes ?? SEVEN_ZIP_SHA256
    this.spawnFn = o.spawn ?? ((cmd, args, opts) => nodeSpawn(cmd, args as string[], { ...opts, stdio: 'pipe' }) as ChildProcessWithoutNullStreams)
    this.killTree = o.killTree ?? killTreeWindows
  }

  /** The verdict of the last check (for the diagnostics): never a path. */
  get verdict(): ToolVerdict {
    return this.last
  }

  /**
   * Run before every start of 7-Zip: both binaries hashed and compared with the recorded SHA-256, and the folder
   * checked: no `Codecs` / `Formats` folder (7-Zip loads plugins from there) and no program or library but the two.
   * Throws TOOL_MISSING or TOOL_CHANGED.
   */
  async verify(): Promise<void> {
    let names: { name: string; dir: boolean }[]
    try {
      names = (await readdir(this.dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() }))
    } catch {
      this.last = 'missing'
      throw new Error(TOOL_MISSING)
    }
    const known = Object.keys(this.hashes).map((n) => n.toLowerCase())
    for (const e of names) {
      const lower = e.name.toLowerCase()
      const foreign = e.dir ? lower === 'codecs' || lower === 'formats' : /\.(dll|exe)$/.test(lower) && !known.includes(lower)
      if (foreign) {
        this.last = 'changed'
        throw new Error(TOOL_CHANGED)
      }
    }
    for (const [name, want] of Object.entries(this.hashes)) {
      let sum: string
      try {
        sum = createHash('sha256').update(await readFile(path.join(this.dir, name))).digest('hex')
      } catch {
        this.last = 'missing'
        throw new Error(TOOL_MISSING)
      }
      if (sum.toLowerCase() !== want.toLowerCase()) {
        this.last = 'changed'
        throw new Error(TOOL_CHANGED)
      }
    }
    this.last = 'ok'
  }

  /**
   * `7z l -slt -ba -sccUTF-8 [-mcp=N] -- <archive>`. 'password': the names are encrypted and no password was given;
   * 'wrong': the given one does not open it.
   */
  list(archive: string, o: RunOptions & { password?: string } = {}): Handle<ListOutcome> {
    const args = ['l', '-slt', '-ba', '-sccUTF-8', ...cp(o.codepage), '--', archive]
    return this.map(this.run(args, { password: o.password, keepStdout: true, onSpawn: o.onSpawn }), (r) => {
      if (r.stopped) return { kind: 'stopped' }
      if (r.code === 0) return { kind: 'ok', entries: parseSlt(r.stdout) }
      if (o.password === undefined && (r.code === 255 || /Enter password/i.test(r.stdout))) return { kind: 'password' }
      if (saysWrongPassword(r.stderr)) return o.password === undefined ? { kind: 'password' } : { kind: 'wrong' }
      return { kind: 'failed', reason: this.reason(r, o) }
    })
  }

  /**
   * Whether `password` fits: `7z t -bso1 -bsp0 -sccUTF-8 -i!<entry> -- <archive>` on one entry (the smallest encrypted
   * file), or the whole archive without `entry`. A run that tested nothing ("No files to process") is tried once more on
   * the whole archive, so that a missed entry never passes for a fitting password.
   */
  test(archive: string, o: RunOptions & { password: string; entry?: string | null }): Handle<TestOutcome> {
    let current: Handle<RunOutcome> | null = null
    let stopped = false
    const once = (entry: string | null | undefined): Handle<RunOutcome> => {
      const args = ['t', '-bso1', '-bsp0', '-sccUTF-8', ...cp(o.codepage), ...(entry ? [`-i!${entry}`] : []), '--', archive]
      return this.run(args, { password: o.password, keepStdout: true, onSpawn: o.onSpawn })
    }
    const judge = (r: RunOutcome): TestOutcome | 'nothing' => {
      if (r.stopped) return { kind: 'stopped' }
      if (saysWrongPassword(r.stderr)) return { kind: 'wrong' }
      if (r.code === 0) return /No files to process/i.test(r.stdout) ? 'nothing' : { kind: 'fits' }
      // Headers that no password opens yet are 'wrong' above; anything else is the archive's own problem.
      return { kind: 'failed', reason: this.reason(r, o) }
    }
    const result = (async (): Promise<TestOutcome> => {
      current = once(o.entry)
      let v = judge(await current.result)
      if (v === 'nothing' && o.entry && !stopped) {
        current = once(null)
        v = judge(await current.result)
      }
      if (stopped) return { kind: 'stopped' }
      // Nothing to test in the whole archive: no file needs the password.
      return v === 'nothing' ? { kind: 'fits' } : v
    })()
    return {
      result,
      stop: async () => {
        stopped = true
        await current?.stop()
      }
    }
  }

  /**
   * `7z x -y -bsp1 -bso1 -sccUTF-8 [-mcp=N] -o<out> -- <archive>`; `onPercent` hears each new percent. Review pass 2
   * (N4): `-bso1` so that 7-Zip's own warnings (printed to stdout: `WARNINGS: There are data after the end of archive`,
   * with exit 0) are seen; the end of stdout is kept (with `-bb0` it names no entry). Exit 0 = ok, with warnings when
   * 7-Zip told of any; exit 1 = ok with warnings when 7-Zip told of them, else 'failed' (ended from outside: CUT_OFF);
   * a wrong password is told as such; anything else fails with 7-Zip's reason.
   */
  extract(archive: string, out: string, o: RunOptions & { password?: string; onPercent?: (n: number) => void } = {}): Handle<ExtractOutcome> {
    const args = ['x', '-y', '-bsp1', '-bso1', '-bb0', '-sccUTF-8', ...cp(o.codepage), `-o${out}`, '--', archive]
    let shown = -1
    let tail = ''
    const onStdout = (chunk: string): void => {
      tail = (tail + chunk).slice(-STDOUT_TAIL)
      const n = lastPercent(chunk)
      if (n !== null && n !== shown) {
        shown = n
        try {
          o.onPercent?.(n)
        } catch {
          /* a listener's failure is not the extraction's */
        }
      }
    }
    return this.map(this.run(args, { password: o.password, onStdout, onSpawn: o.onSpawn }), (r) => {
      if (r.stopped) return { kind: 'stopped' }
      if (r.code === 0 || r.code === 1) {
        const end = extractEnd(r.code, tail, r.stderr)
        if (end === 'cut') return { kind: 'failed', reason: CUT_OFF }
        return { kind: 'ok', warnings: end === 'warnings' }
      }
      if (o.password === undefined && r.code === 255) return { kind: 'password' }
      if (saysWrongPassword(r.stderr)) return o.password === undefined ? { kind: 'password' } : { kind: 'wrong' }
      // Sandbox pass 3: ended from outside with another code than 7-Zip's own (2, 7, 8, 255) and nothing said — e.g.
      // 4294967295 from a forced end. The same sentence as the exit-1 kind, not a bare number.
      if (![2, 7, 8, 255].includes(r.code) && r.stderr.trim() === '') return { kind: 'failed', reason: CUT_OFF }
      return { kind: 'failed', reason: this.reason(r, o) }
    })
  }

  private reason(r: RunOutcome, o: { password?: string; hide?: readonly string[]; rename?: [string, string][] }): string {
    return sevenZipReason(r.stderr, { code: r.code, hide: [...(o.hide ?? []), ...(this.o.hide ?? [])], rename: o.rename, password: o.password })
  }

  private map<A, B>(h: Handle<A>, f: (a: A) => B): Handle<B> {
    return { result: h.result.then(f), stop: h.stop }
  }

  /**
   * One run: the hash check first, then 7z.exe with `args`, the password (if any) on its input, which is then closed.
   * `keepStdout`: the whole output is kept (a listing); else only what `onStdout` hears. Rejects only before 7-Zip starts:
   * with TOOL_MISSING / TOOL_CHANGED (the check) or BAD_PASSWORD_TEXT; a failure to start is a run with code -1.
   */
  private run(
    args: string[],
    o: { password?: string; keepStdout?: boolean; onStdout?: (chunk: string) => void; onSpawn?: (pid: number) => void }
  ): Handle<RunOutcome> {
    let child: ChildProcessWithoutNullStreams | null = null
    let stopAsked = false
    let ended: Promise<void> = Promise.resolve()
    const result = (async (): Promise<RunOutcome> => {
      if (o.password !== undefined && /[\r\n]/.test(o.password)) throw new Error(BAD_PASSWORD_TEXT)
      await this.verify()
      if (stopAsked) return { code: 255, stdout: '', stderr: '', stopped: true }
      return await new Promise<RunOutcome>((resolve) => {
        let c: ChildProcessWithoutNullStreams
        try {
          // The tool's own folder as the working folder (review note 6): it holds the two checked files only.
          c = this.spawnFn(path.join(this.dir, '7z.exe'), args, { cwd: this.dir, windowsHide: true })
        } catch (e) {
          resolve({ code: -1, stdout: '', stderr: `ERROR: ${String((e as Error)?.message ?? e)}`, stopped: false })
          return
        }
        child = c
        if (typeof c.pid === 'number') {
          try {
            o.onSpawn?.(c.pid)
          } catch {
            /* a listener's failure is not the run's */
          }
        }
        let closed!: () => void
        ended = new Promise<void>((r) => (closed = r))
        const out: Buffer[] = []
        const outText = new StringDecoder('utf8')
        let err = ''
        c.stdout.on('data', (d: Buffer) => {
          if (o.keepStdout) out.push(d)
          if (o.onStdout) o.onStdout(outText.write(d))
        })
        c.stderr.on('data', (d: Buffer) => {
          err += d.toString('utf8')
          if (err.length > STDERR_KEEP * 2) err = err.slice(-STDERR_KEEP)
        })
        // 7-Zip may end before it reads its input: a broken pipe there is nothing.
        c.stdin.on('error', () => undefined)
        let settled = false
        const finish = (code: number): void => {
          if (settled) return
          settled = true
          closed()
          resolve({ code, stdout: o.keepStdout ? Buffer.concat(out).toString('utf8') : '', stderr: err.slice(-STDERR_KEEP), stopped: stopAsked })
        }
        c.on('error', (e) => {
          err += `\nERROR: ${String((e as Error)?.message ?? e)}`
          finish(-1)
        })
        c.on('close', (code) => finish(typeof code === 'number' ? code : 255))
        try {
          if (o.password !== undefined) c.stdin.end(`${o.password}\n`, 'utf8')
          else c.stdin.end()
        } catch {
          /* the process is gone already: its close tells */
        }
        if (stopAsked) void this.end(c)
      })
    })()
    return {
      result,
      stop: async () => {
        stopAsked = true
        if (child) await this.end(child)
        await ended
        await result.catch(() => undefined)
      }
    }
  }

  private async end(c: ChildProcessWithoutNullStreams): Promise<void> {
    if (c.exitCode !== null || c.signalCode !== null) return
    if (typeof c.pid === 'number') await this.killTree(c.pid)
    if (c.exitCode === null && c.signalCode === null) {
      try {
        c.kill()
      } catch {
        /* gone already */
      }
    }
  }
}

const cp = (codepage: number | null | undefined): string[] => (typeof codepage === 'number' && codepage > 0 ? [`-mcp=${codepage}`] : [])
