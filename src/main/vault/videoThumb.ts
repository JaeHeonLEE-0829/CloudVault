// v13.12: video thumbnails made by ffmpeg from the parts of the video that matter, read straight from rclone. Windows'
// shell thumbnail (the old and only way) failed a third of the files under four at a time ("Failed to get thumbnail from
// local thumbnail cache reference") and no more than ~0.6 a second came through; this way every file of a 22-file sample
// worked, 1.3-1.9 a second at 8 at a time (measured 12-12 on the real vault).
//
// How: ffmpeg is given a URL of a small server on 127.0.0.1 (one unguessable path per file, nothing else is served). The
// server answers ffmpeg's range requests from 1 MB blocks that it reads from rclone (`read`, which the thumbnail service
// holds to its Drive token bucket and refusal pause): the start of the file and its end are asked for at once (a video's
// index is at one of them), the rest only where ffmpeg looks, 2 blocks per call. So one video costs about 3-4 Drive calls
// and 4-6 MB (v13.13; 13 MB in v13.12), whatever its size. The rc credentials stay in main: ffmpeg only knows the local URL.
// Two runs per file, the second finding everything in the blocks the first read: one to learn the length (the frame is
// taken at about 10 %: the key frame there), one to take the frame (a PNG on stdout, at most `maxPx` on the long side,
// never scaled up).
import { spawn as nodeSpawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { ThumbItem } from '../../shared/types'
import { extensionOf, ffmpegImage, thumbKind } from '../../shared/vaultNames'

/** ffmpeg n8.1.4 LGPL x64 (build/ffmpeg/README.txt). To update: the file, README.txt, scripts/fetch-ffmpeg.mjs and this together. */
export const VIDEO_FFMPEG_SHA256 = '493e84486fe255ab55fa7e853dc2c78390a870f34ee1586e416ca6f6f54763ea'

const MB = 1024 * 1024
export const VIDEO_BLOCK = 1 * MB
/**
 * Blocks read at the start and at the end of the file as soon as it is asked for (its index is in one of them). v13.13:
 * 2/1/2 instead of 4/2/4: ffmpeg asks for bounded ranges now (`-request_size`), so a block is read only where it really
 * reads; what it used was 2.5-5 MB a file, and the line's ~20 MB/s was the limit at 13 MB a file.
 */
export const VIDEO_HEAD_BLOCKS = 2
export const VIDEO_TAIL_BLOCKS = 1
/** Blocks read in one call where ffmpeg looks beyond them. */
export const VIDEO_SPAN_BLOCKS = 2
/** More than this read for one thumbnail ends it (a file whose frame lies far in; the Windows way may still make it). */
export const VIDEO_MAX_BYTES = 64 * MB
/** The frame is taken this far into the video. */
export const VIDEO_FRAME_AT = 0.1
/** One ffmpeg run is ended after this long. */
export const VIDEO_RUN_MS = 40_000

/** Where ffmpeg.exe is: `<resources>\ffmpeg` in the installed app, `<project>\build\ffmpeg` in development and tests. */
export function ffmpegPath(o: { packaged: boolean; resourcesPath: string; appPath: string }): string {
  return o.packaged ? path.join(o.resourcesPath, 'ffmpeg', 'ffmpeg.exe') : path.join(o.appPath, 'build', 'ffmpeg', 'ffmpeg.exe')
}

/** One ranged read of `path` (a vault path): the answer of Fetcher.range, held to the token bucket and the refusal pause. */
export type RangeRead = (path: string, start: number, endInclusive: number, signal: AbortSignal, background: boolean) => Promise<RangeAnswer>
export type RangeAnswer = { ok: true; bytes: Uint8Array; length: number | null } | { ok: false; refused: boolean; why: string }

export type VideoFailure = 'refused' | 'changed' | 'big' | 'read'

/** Thrown by a block that could not be read; `failure` says why (the session keeps the first). */
class BlockError extends Error {
  constructor(readonly failure: VideoFailure) {
    super(failure)
  }
}

/**
 * The blocks of one file, read through `read` as asked for. A block is a promise (an unread one is started by `block`);
 * `prefetch` asks for the start and the end at once. After the first failure every block fails.
 */
export class RangeSession {
  private readonly blocks = new Map<number, Promise<Buffer>>()
  failure: VideoFailure | null = null
  requests = 0
  bytes = 0

  constructor(
    readonly path: string,
    readonly size: number,
    private readonly read: RangeRead,
    private readonly signal: AbortSignal,
    private readonly background = false,
    private readonly maxBytes: number = VIDEO_MAX_BYTES
  ) {}

  get blockCount(): number {
    return Math.ceil(this.size / VIDEO_BLOCK)
  }

  prefetch(): void {
    const n = this.blockCount
    this.fetch(0, VIDEO_HEAD_BLOCKS)
    if (n > VIDEO_HEAD_BLOCKS) this.fetch(Math.max(VIDEO_HEAD_BLOCKS, n - VIDEO_TAIL_BLOCKS), VIDEO_TAIL_BLOCKS)
  }

  /** Block `i`; one that is not there yet is read together with the VIDEO_SPAN_BLOCKS - 1 after it. */
  block(i: number): Promise<Buffer> {
    if (this.failure !== null) return Promise.reject(new BlockError(this.failure))
    if (!this.blocks.has(i)) this.fetch(i, VIDEO_SPAN_BLOCKS)
    return this.blocks.get(i) as Promise<Buffer>
  }

  /** The thumbnail is done (or given up): what is held goes, and a late request of ffmpeg's reads nothing more. */
  dispose(): void {
    this.failure ??= 'read'
    this.blocks.clear()
  }

  private fail(f: VideoFailure): BlockError {
    this.failure ??= f
    return new BlockError(this.failure)
  }

  /** Reads the blocks of `first`…`first + count - 1` that are not there, in as few calls as there are runs of them. */
  private fetch(first: number, count: number): void {
    const last = Math.min(this.blockCount - 1, first + count - 1)
    let a = first
    while (a <= last) {
      if (this.blocks.has(a)) {
        a++
        continue
      }
      let b = a
      while (b + 1 <= last && !this.blocks.has(b + 1)) b++
      const from = a
      const to = b
      const run = this.readRun(from, to)
      for (let i = from; i <= to; i++) {
        const p = run.then((buf) => buf.subarray((i - from) * VIDEO_BLOCK, (i - from + 1) * VIDEO_BLOCK))
        // A block nobody asks for (the other end of a file that failed) must not be an unhandled rejection.
        p.catch(() => undefined)
        this.blocks.set(i, p)
      }
      a = b + 1
    }
  }

  private async readRun(from: number, to: number): Promise<Buffer> {
    if (this.failure !== null) throw new BlockError(this.failure)
    if (this.signal.aborted) throw this.fail('read')
    if (this.bytes >= this.maxBytes) throw this.fail('big')
    const start = from * VIDEO_BLOCK
    const end = Math.min(this.size, (to + 1) * VIDEO_BLOCK) - 1
    this.requests++
    let ans: RangeAnswer
    try {
      ans = await this.read(this.path, start, end, this.signal, this.background)
    } catch {
      throw this.fail('read')
    }
    if (!ans.ok) throw this.fail(ans.refused ? 'refused' : 'read')
    // The size the drive gives now is not the one listed: the file changed, nothing is made under the old key.
    if (ans.length !== null && ans.length !== this.size) throw this.fail('changed')
    if (ans.bytes.length !== end - start + 1) throw this.fail('read')
    this.bytes += ans.bytes.length
    return Buffer.from(ans.bytes.buffer, ans.bytes.byteOffset, ans.bytes.byteLength)
  }
}

/** The server on 127.0.0.1 that ffmpeg reads from: `/<token>` is one session; nothing else is served. */
export class VideoProxy {
  private server: http.Server | null = null
  private starting: Promise<number> | null = null
  private readonly sessions = new Map<string, RangeSession>()

  /**
   * The URL ffmpeg reads `session` from (the server is started with the first). `ext` (v13.16) ends the URL as a file
   * name would: a picture without a signature of its own (tga) is known to ffmpeg by that alone.
   */
  async add(session: RangeSession, ext = ''): Promise<{ url: string; remove: () => void }> {
    const port = await this.listen()
    const token = randomBytes(18).toString('hex')
    this.sessions.set(token, session)
    return { url: `http://127.0.0.1:${port}/${token}${ext === '' ? '' : `.${ext}`}`, remove: () => void this.sessions.delete(token) }
  }

  close(): void {
    this.sessions.clear()
    const s = this.server
    this.server = null
    this.starting = null
    try {
      s?.close()
      s?.closeAllConnections()
    } catch {
      /* going away anyway */
    }
  }

  private listen(): Promise<number> {
    if (this.starting) return this.starting
    const server = http.createServer((req, res) => void this.serve(req, res))
    server.on('clientError', (_e, socket) => socket.destroy())
    this.server = server
    this.starting = new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
    })
    return this.starting
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const session = req.url ? this.sessions.get(req.url.slice(1).split('.')[0]) : undefined
    if (!session || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.statusCode = 404
      return void res.end()
    }
    const size = session.size
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const a = m ? Number(m[1]) : 0
    const b = Math.min(size - 1, m && m[2] !== '' ? Number(m[2]) : size - 1)
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Length': size, 'Accept-Ranges': 'bytes' })
      return void res.end()
    }
    if (a >= size || b < a) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` })
      return void res.end()
    }
    res.writeHead(m ? 206 : 200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': b - a + 1,
      ...(m ? { 'Content-Range': `bytes ${a}-${b}/${size}` } : {})
    })
    let closed = false
    let wake: (() => void) | null = null
    res.on('close', () => {
      closed = true
      wake?.()
    })
    try {
      let pos = a
      while (pos <= b && !closed) {
        const i = Math.floor(pos / VIDEO_BLOCK)
        const buf = await session.block(i)
        const from = pos - i * VIDEO_BLOCK
        const to = Math.min(buf.length, b - i * VIDEO_BLOCK + 1)
        if (to <= from) throw new Error('short block')
        if (!res.write(buf.subarray(from, to))) {
          // Backed up: wait until it drains (or the client went away: the close above wakes this too).
          await new Promise<void>((r) => {
            wake = r
            res.once('drain', r)
          })
          wake = null
        }
        pos = i * VIDEO_BLOCK + to
      }
      if (!closed) res.end()
    } catch {
      res.destroy()
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------------------------------------------------

/** What the probe run's text says: the length in seconds (0: not told), and whether there is a picture stream. */
export function parseProbe(text: string): { duration: number; hasVideo: boolean } {
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  const duration = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
  const hasVideo = /Stream #\d+:\d+.*: Video:(?!.*\(attached pic\))/.test(text)
  return { duration, hasVideo }
}

/** Where in the video the frame is taken: VIDEO_FRAME_AT of its length (0 when the length is not known). */
export const frameAt = (duration: number): number => (duration > 0 && Number.isFinite(duration) ? Math.round(duration * VIDEO_FRAME_AT * 100) / 100 : 0)

const COMMON = ['-hide_banner', '-nostdin', '-protocol_whitelist', 'http,tcp']
/**
 * v13.13: bounded range requests on one connection (without them ffmpeg asks for "the rest of the file" and the server,
 * filling the socket ahead of it, read blocks nobody needed: 13 MB a file instead of 5), a short probe (a mkv with
 * subtitles and FLAC read its 5 MB default) and one decoder thread.
 */
const QUICK = ['-multiple_requests', '1', '-request_size', '262144', '-probesize', '1000000', '-analyzeduration', '1000000', '-threads', '1']

export const probeArgs = (url: string): string[] => [...COMMON, ...QUICK, '-i', url]

/**
 * One PNG on stdout: the frame at `at` seconds, 8 bit, square pixels, its long side at most `maxPx` (never scaled up).
 * Quick (v13.13): the key frame at or before `at` (`-noaccurate_seek`) with its own time (`-fps_mode passthrough`: else
 * a key frame before 0 after the seek is dropped and ffmpeg decodes on to `at`: 3-4 s of CPU on a 1080p HEVC instead of
 * 0.1). `quick: false` is the v13.12 run (the default probe, the exact frame), for a file the quick one could not do.
 */
export function frameArgs(url: string, at: number, maxPx: number, quick = true): string[] {
  const m = Math.max(16, Math.round(maxPx))
  return [
    ...COMMON,
    ...(quick ? [...QUICK, '-noaccurate_seek'] : []),
    '-loglevel',
    'error',
    // No seek to the start: the image demuxer (a tga, v13.16) gives nothing after one.
    ...(at > 0 ? ['-ss', at.toFixed(2)] : []),
    '-i',
    url,
    '-an',
    '-sn',
    '-dn',
    '-frames:v',
    '1',
    ...(quick ? ['-fps_mode', 'passthrough'] : []),
    '-vf',
    `scale=iw*sar:ih,setsar=1,scale=w=min(iw\\,${m}):h=min(ih\\,${m}):force_original_aspect_ratio=decrease,format=rgb24`,
    '-f',
    'image2pipe',
    '-c:v',
    'png',
    '-'
  ]
}

export type VideoChild = ChildProcessByStdio<null, Readable, Readable>
export type SpawnLike = (cmd: string, args: readonly string[], o: { windowsHide: boolean }) => VideoChild

export type VideoMakeResult =
  | { ok: true; png: Uint8Array }
  /**
   * `refused`: Google refused (the read is tried again later); `changed`: the file is not the one listed; `novideo`: it
   * has no picture stream; `noframe`: no frame could be taken; `error`: ffmpeg could not run; `aborted`: told to stop.
   */
  | { ok: false; kind: 'refused' | 'changed' | 'novideo' | 'noframe' | 'error' | 'aborted'; why: string }

export type VideoMaker = {
  /** ffmpeg is there and is the one shipped (false after a hash that does not match, or one that would not start). */
  ready(): boolean
  /** ackground: for the background list (its reads take tokens from the background's half). */
  make(item: ThumbItem, o: { maxPx: number; signal: AbortSignal; background?: boolean }): Promise<VideoMakeResult>
  close(): void
}

type RunOutcome = { code: number | null; out: Buffer; err: string; timedOut: boolean }

/** The SHA-256 of a file, streamed. */
function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(file)
    s.on('data', (c) => h.update(c))
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}

export function createVideoMaker(o: {
  /** Where ffmpeg.exe is; null: there is none (nothing is made). */
  ffmpeg: string | null
  read: RangeRead
  /** Tests: another program, no hash check. */
  spawn?: SpawnLike
  verify?: boolean
  runMs?: number
  sha256?: string
}): VideoMaker {
  const spawn: SpawnLike = o.spawn ?? ((cmd, args, opt) => nodeSpawn(cmd, [...args], { ...opt, stdio: ['ignore', 'pipe', 'pipe'] }))
  const runMs = o.runMs ?? VIDEO_RUN_MS
  const proxy = new VideoProxy()
  const children = new Set<VideoChild>()
  let state: 'unchecked' | 'ok' | 'bad' = o.ffmpeg === null ? 'bad' : o.verify === false ? 'ok' : 'unchecked'
  let checking: Promise<void> | null = null
  const bad = (): boolean => state === 'bad'

  /** Hashed once before the first run (128 MB: not before every one, as 7-Zip is). */
  function check(): Promise<void> {
    if (state !== 'unchecked') return Promise.resolve()
    checking ??= hashFile(o.ffmpeg as string).then(
      (h) => void (state = h === (o.sha256 ?? VIDEO_FFMPEG_SHA256) ? 'ok' : 'bad'),
      () => void (state = 'bad')
    )
    return checking
  }

  function run(args: string[], signal: AbortSignal): Promise<RunOutcome> {
    return new Promise<RunOutcome>((resolve) => {
      let child: VideoChild
      try {
        child = spawn(o.ffmpeg as string, args, { windowsHide: true })
      } catch (e) {
        state = 'bad'
        return resolve({ code: null, out: Buffer.alloc(0), err: String((e as Error)?.message ?? e), timedOut: false })
      }
      children.add(child)
      try {
        if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        /* the priority is only a courtesy to the rest of the PC */
      }
      const out: Buffer[] = []
      let err = ''
      let timedOut = false
      const stop = (): void => void child.kill()
      const timer = setTimeout(() => {
        timedOut = true
        stop()
      }, runMs)
      signal.addEventListener('abort', stop, { once: true })
      child.stdout.on('data', (c: Buffer) => out.push(c))
      child.stderr.on('data', (c: Buffer) => {
        if (err.length < 64 * 1024) err += c.toString('utf8')
      })
      const end = (code: number | null, why = ''): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        children.delete(child)
        resolve({ code, out: Buffer.concat(out), err: err + why, timedOut })
      }
      child.on('error', (e: NodeJS.ErrnoException) => {
        // ffmpeg that can not start (missing, blocked) will not start the next time either.
        state = 'bad'
        end(null, e.code ?? 'spawn')
      })
      child.on('close', (code) => end(code))
    })
  }

  return {
    ready: () => state !== 'bad',
    close() {
      for (const c of children) {
        try {
          c.kill()
        } catch {
          /* gone already */
        }
      }
      children.clear()
      proxy.close()
    },
    async make(item, opt) {
      if (opt.signal.aborted) return { ok: false, kind: 'aborted', why: 'aborted' }
      await check()
      if (bad()) return { ok: false, kind: 'error', why: 'ffmpeg is not usable' }
      if (!(item.size > 0)) return { ok: false, kind: 'noframe', why: 'empty file' }
      const session = new RangeSession(item.path, item.size, o.read, opt.signal, opt.background === true)
      const audio = thumbKind(item.path) === 'audio'
      const served = await proxy.add(session, audio || ffmpegImage(item.path) ? extensionOf(item.path) : '')
      const why = (kind: 'noframe' | 'error', text: string): VideoMakeResult => {
        if (opt.signal.aborted) return { ok: false, kind: 'aborted', why: 'aborted' }
        // A failed read is the reason, whatever ffmpeg then said.
        if (session.failure === 'refused') return { ok: false, kind: 'refused', why: 'refused' }
        if (session.failure === 'changed') return { ok: false, kind: 'changed', why: 'the file changed' }
        // A read that failed some other way (rclone going away, a cut connection) says nothing about the file.
        if (session.failure === 'read') return { ok: false, kind: 'error', why: 'a read failed' }
        return { ok: false, kind, why: session.failure === 'big' ? 'read too much' : text.slice(0, 160) }
      }
      try {
        session.prefetch()
        const probe = await run(probeArgs(served.url), opt.signal)
        if (bad()) return why('error', probe.err)
        const info = parseProbe(probe.err)
        if (session.failure === null && !opt.signal.aborted && !probe.timedOut && !info.hasVideo && info.duration > 0 && !(audio && /\(attached pic\)/.test(probe.err))) {
          return { ok: false, kind: 'novideo', why: 'no picture stream' }
        }
        // v13.18: music's cover is its one picture, at the start whatever the length.
        const at = audio ? 0 : frameAt(info.duration)
        const again = (r: RunOutcome): boolean => r.out.length < 100 && !r.timedOut && session.failure === null && !opt.signal.aborted && !bad()
        let frame = await run(frameArgs(served.url, at, opt.maxPx), opt.signal)
        // The quick run could not (a stream the short probe did not learn): the full one, as v13.12 ran it.
        if (again(frame)) frame = await run(frameArgs(served.url, at, opt.maxPx, false), opt.signal)
        // A video shorter than the frame's place gives nothing: its first picture then.
        if (again(frame) && at > 0) frame = await run(frameArgs(served.url, 0, opt.maxPx, false), opt.signal)
        if (frame.out.length < 100) return why(frame.timedOut ? 'error' : 'noframe', frame.timedOut ? 'ffmpeg took too long' : frame.err || probe.err)
        if (session.failure !== null) return why('noframe', '')
        return { ok: true, png: new Uint8Array(frame.out.buffer, frame.out.byteOffset, frame.out.byteLength) }
      } finally {
        served.remove()
        session.dispose()
      }
    }
  }
}
