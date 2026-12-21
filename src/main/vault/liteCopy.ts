// v13.19: lightweight copies of vault videos (name rules in src/shared/liteCopy.ts).
//
// No plaintext of the video or of the copy ever touches the disk:
//   - the original is read DECRYPTED IN MEMORY by main and handed to ffmpeg through a loopback HTTP server that
//     forwards ffmpeg's range requests to `rclone rcd --rc-serve` (the rc credentials stay in main, as for video
//     thumbnails); the rclone mount (X:) is not used, so the mount's VFS cache never holds a decrypted copy;
//   - ffmpeg writes a fragmented MP4 (moov at the front: `+frag_keyframe+empty_moov+default_base_moof`) to its
//     stdout, never to a file;
//   - main streams that stdout as a multipart part straight into `operations/uploadfile` of the same rclone rc
//     daemon, which encrypts name and bytes (rclone crypt) on the way to Google Drive. The part is only ended
//     when ffmpeg exited with 0 and the original did not change, so a failed encode never becomes an object.
// Nothing is written to Drive outside the vault's crypt remote: no appProperties, no description, no manifest.
import { spawn as nodeSpawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import type { Readable } from 'node:stream'
import type { RcCaller } from '../rclone/client'
import { servePath } from './thumbRules'
import { VIDEO_FFMPEG_SHA256 } from './videoThumb'
import {
  companionName,
  companionNamesOfSource,
  isLiteSourceName,
  makeCopyRefusal,
  renameCompanionPairs,
  staleCompanionNames,
  type LiteQuality
} from '../../shared/liteCopy'

export type SpawnLike = (cmd: string, args: readonly string[], o: { windowsHide: boolean }) => ChildProcessByStdio<null, Readable, Readable>

/** Text for the window (Korean, user-facing). */
export const LITE_TEXT = {
  busy: '이미 다른 영상을 경량 사본으로 만드는 중입니다. 끝난 뒤에 다시 시도하세요.',
  notReady: 'rclone 이 실행 중이 아니어서 지금은 만들 수 없습니다. 잠시 뒤 다시 시도하세요.',
  noFfmpeg: 'ffmpeg 를 찾을 수 없어 경량 사본을 만들 수 없습니다.',
  noEncoder: '이 ffmpeg 에 H.264 인코더(libx264 / libopenh264)가 없어 경량 사본을 만들 수 없습니다.',
  missing: '원본 영상을 보관함에서 찾지 못했습니다. 새로 고친 뒤 다시 시도하세요.',
  changed: '원본이 변환하는 동안 바뀌었습니다. 다시 시도하세요.',
  cancelled: '경량 사본 만들기를 취소했습니다.',
  failed: (why: string): string => `경량 사본을 만들지 못했습니다${why ? `: ${why}` : ''}.`,
  done: (quality: string): string => `${quality} 경량 사본을 만들었습니다.`
} as const

/** v13.21: text for the window (Korean, user-facing) of the lightweight copy cleanup. */
export const LITE_CLEAN_TEXT = {
  busy: '이미 다른 경량 사본 작업이 진행 중입니다. 끝난 뒤에 다시 시도하세요.',
  cancelled: '경량 사본 정리를 취소했습니다.',
  listFailed: '보관함에서 경량 사본을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'
} as const

// ---------------------------------------------------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------------------------------------------------

export type EncoderChoice = 'libx264' | 'libopenh264'

export const LITE_PROFILE: Record<
  LiteQuality,
  { maxW: number; maxH: number; kbps: number; maxKbps: number; bufKbps: number; audioKbps: number; crf: number }
> = {
  '480p': { maxW: 854, maxH: 480, kbps: 700, maxKbps: 900, bufKbps: 1400, audioKbps: 96, crf: 26 },
  '720p': { maxW: 1280, maxH: 720, kbps: 1800, maxKbps: 2200, bufKbps: 3600, audioKbps: 128, crf: 24 }
}

/** Which H.264 encoder this ffmpeg has: libx264 (better, GPL builds) first, then libopenh264 (the shipped LGPL build). */
export function chooseEncoder(encodersText: string): EncoderChoice | null {
  const found = new Set<string>()
  for (const line of encodersText.split(/\r?\n/)) {
    const m = /^\s*[VAS][.A-Z]{5}\s+(\S+)\s/.exec(line)
    if (m) found.add(m[1])
  }
  if (found.has('libx264')) return 'libx264'
  if (found.has('libopenh264')) return 'libopenh264'
  return null
}

/** Scale keeping the aspect ratio, never upscaling, even dimensions (yuv420p), square pixels. */
export function scaleFilter(q: LiteQuality): string {
  const p = LITE_PROFILE[q]
  return `scale=w=min(${p.maxW}\\,iw):h=min(${p.maxH}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
}

/**
 * ffmpeg arguments: the source from the loopback proxy as input, the copy to stdout as a fragmented MP4
 * (moov first, fragments at key frames: seekable while it downloads, what faststart gives on a file).
 * Source metadata (camera, GPS) is dropped: a copy carries picture and sound only.
 */
export function encodeArgs(o: { url: string; quality: LiteQuality; encoder: EncoderChoice }): string[] {
  const p = LITE_PROFILE[o.quality]
  const video =
    o.encoder === 'libx264'
      ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(p.crf), '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.bufKbps}k`, '-g', '60']
      : ['-c:v', 'libopenh264', '-profile:v', 'main', '-rc_mode', 'bitrate', '-b:v', `${p.kbps}k`, '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.bufKbps}k`, '-g', '60']
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-protocol_whitelist',
    'http,tcp',
    '-i',
    o.url,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-sn',
    '-dn',
    '-vf',
    scaleFilter(o.quality),
    ...video,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    `${p.audioKbps}k`,
    '-ac',
    '2',
    '-movflags',
    '+frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1'
  ]
}

// ---------------------------------------------------------------------------------------------------------------------
// Loopback input proxy: ffmpeg → main → rclone --rc-serve (decrypted in memory)
// ---------------------------------------------------------------------------------------------------------------------

export type ServeBase = { url: string; auth: string }

type ProxySession = {
  serve: ServeBase
  fs: string
  vaultPath: string
  size: number
  requests: number
  bytes: number
  failure: 'changed' | 'refused' | 'read' | null
  aborted: boolean
}

/** One loopback HTTP server per service: `/<token>` is one video, nothing else is served. */
export class LiteInputProxy {
  private server: http.Server | null = null
  private starting: Promise<number> | null = null
  private readonly sessions = new Map<string, ProxySession>()

  async add(o: { serve: ServeBase; fs: string; vaultPath: string; size: number }): Promise<{
    url: string
    session: { requests: number; bytes: number; failure: ProxySession['failure'] }
    remove: () => void
  }> {
    const port = await this.listen()
    const token = randomBytes(18).toString('hex')
    const session: ProxySession = { ...o, requests: 0, bytes: 0, failure: null, aborted: false }
    this.sessions.set(token, session)
    return {
      url: `http://127.0.0.1:${port}/${token}`,
      session,
      remove: () => {
        session.aborted = true
        this.sessions.delete(token)
      }
    }
  }

  close(): void {
    for (const s of this.sessions.values()) s.aborted = true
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
    const server = http.createServer((req, res) => this.serve(req, res))
    server.on('clientError', (_e, socket) => socket.destroy())
    this.server = server
    this.starting = new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
    })
    return this.starting
  }

  private serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    const token = req.url ? req.url.slice(1).split('?')[0] : ''
    const s = this.sessions.get(token)
    if (!s || (req.method !== 'GET' && req.method !== 'HEAD') || s.aborted) {
      res.statusCode = 404
      void res.end()
      return
    }
    if (s.failure !== null) {
      res.statusCode = s.failure === 'changed' ? 409 : 502
      void res.end()
      return
    }
    const range = typeof req.headers.range === 'string' ? req.headers.range : undefined
    s.requests++
    const headers: Record<string, string> = { Authorization: s.serve.auth }
    if (range !== undefined) headers.Range = range
    // ffmpeg treats every HTTP connection as disposable: to seek (e.g. to the `moov` atom at the end of an MP4) it
    // opens a new connection with another Range and closes the previous one, which may still be mid-download. That
    // client-side close is normal, not an upstream failure — the upstream request it cancels is ours to drop, and
    // the errors that dropping raises must NOT poison the session (v13.19 did, so the next Range request got 502
    // and ffmpeg failed with `stream 0, offset 0x20: partial file`).
    let clientGone = false
    const up = http.request(`${s.serve.url}${servePath(s.fs, s.vaultPath)}`, { method: req.method, headers }, (ur) => {
      if (s.aborted) {
        ur.resume()
        res.destroy()
        return
      }
      const status = ur.statusCode ?? 0
      if (status === 416) {
        // A range starting at or past the end of the file: an answer about the range, not a broken file.
        // Passed on as it is (with `Content-Range: bytes */<size>`) and the session stays usable.
        const crr = ur.headers['content-range']
        ur.resume()
        const o: Record<string, string | number> = { 'Accept-Ranges': 'bytes' }
        if (typeof crr === 'string') o['Content-Range'] = crr
        res.writeHead(416, o)
        res.end()
        return
      }
      if (status !== 200 && status !== 206) {
        ur.resume()
        if (!clientGone) s.failure ??= status === 403 || status === 429 ? 'refused' : 'read'
        res.statusCode = status === 404 ? 404 : 502
        void res.end()
        return
      }
      // The file must still be the one listed: its total size (Content-Range `/total`) must be `size`.
      const cr = ur.headers['content-range']
      if (typeof cr === 'string') {
        const total = /\/(\d+)$/.exec(cr)
        if (total && Number(total[1]) !== s.size) {
          ur.resume()
          s.failure ??= 'changed'
          res.statusCode = 409
          void res.end()
          return
        }
      } else if (status === 200) {
        const cl = ur.headers['content-length']
        if (cl !== undefined && /^\d+$/.test(cl) && Number(cl) !== s.size) {
          ur.resume()
          s.failure ??= 'changed'
          res.statusCode = 409
          void res.end()
          return
        }
      }
      const out: Record<string, string | number> = { 'Accept-Ranges': 'bytes' }
      if (typeof ur.headers['content-length'] === 'string') out['Content-Length'] = ur.headers['content-length']
      if (typeof cr === 'string') out['Content-Range'] = cr
      if (req.method === 'HEAD') {
        ur.resume()
        res.writeHead(status, out)
        res.end()
        return
      }
      res.writeHead(status, out)
      ur.on('data', (c: Buffer) => {
        s.bytes += c.length
      })
      // An upstream error only matters while the client is still waiting for this response; once ffmpeg closed
      // its connection (clientGone) the abort it caused says nothing about the file or the rest of the session.
      ur.on('error', () => {
        if (clientGone) return
        s.failure ??= 'read'
        res.destroy()
      })
      ur.on('aborted', () => {
        if (clientGone) return
        s.failure ??= 'read'
        res.destroy()
      })
      ur.pipe(res)
    })
    up.on('error', () => {
      if (clientGone) return
      s.failure ??= 'read'
      if (!res.headersSent) res.statusCode = 502
      res.destroy()
    })
    res.on('close', () => {
      if (!res.writableEnded) {
        clientGone = true
        up.destroy()
      }
    })
    up.end()
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Streaming upload into rclone rc `operations/uploadfile` (multipart part piped, no Content-Length)
// ---------------------------------------------------------------------------------------------------------------------

/** RFC 5987 value for `filename*` (Go's multipart.FileName reads it; Korean names survive). */
function rfc5987(text: string): string {
  return encodeURIComponent(text).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** An ASCII stand-in for `filename="…"`: Go ignores it when `filename*` is there, but it must stay valid. */
function asciiFallback(name: string): string {
  const out = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return out === '' ? 'copy.mp4' : out
}

export type UploadResult = { bytes: number }

/**
 * Streams `source` as one multipart part named `fileName` into `<base.url>/operations/uploadfile` with
 * `fs=<fs>` and `remote=<remoteDir>`. `beforeFinish` is asked once the source ended: null ends the part in
 * full (the object is written), any other answer destroys the request so nothing is written.
 */
export function uploadStream(o: {
  base: ServeBase
  fs: string
  remoteDir: string
  fileName: string
  mime: string
  source: Readable
  signal: AbortSignal
  beforeFinish: () => Promise<string | null>
  onBytes?: (bytes: number) => void
  timeoutMs?: number
}): Promise<UploadResult> {
  return new Promise<UploadResult>((resolve, reject) => {
    const boundary = `----cvLite${randomBytes(12).toString('hex')}`
    const q = new URLSearchParams({ fs: o.fs, remote: o.remoteDir })
    const head =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${asciiFallback(o.fileName)}"; filename*=UTF-8''${rfc5987(o.fileName)}\r\n` +
      `Content-Type: ${o.mime}\r\n\r\n`
    let settled = false
    let bytes = 0
    let responseDone: { status: number; text: string } | null = null
    let responseWaiters: (() => void) | null = null
    const req = http.request(`${o.base.url}/operations/uploadfile?${q.toString()}`, {
      method: 'POST',
      headers: {
        Authorization: o.base.auth,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Transfer-Encoding': 'chunked'
      }
    })
    const source = o.source
    const finish = (err: Error | null, value?: UploadResult): void => {
      if (settled) return
      settled = true
      o.signal.removeEventListener('abort', onAbort)
      source.off('data', onData)
      source.off('end', onEnd)
      source.off('error', onSourceError)
      if (err) {
        try {
          source.pause()
        } catch {
          /* already gone */
        }
        // Destroying a request emits 'error' (socket hang up) on the next tick: a quiet listener stays on it.
        req.off('error', onReqError)
        req.on('error', () => undefined)
        req.destroy()
        reject(err)
      } else {
        req.off('error', onReqError)
        resolve(value as UploadResult)
      }
    }
    const fail = (code: string): void => finish(Object.assign(new Error(code), { code }))
    function onAbort(): void {
      fail('aborted')
    }
    function onReqError(e: NodeJS.ErrnoException): void {
      fail(e?.code ?? 'upload-error')
    }
    function onSourceError(e: NodeJS.ErrnoException): void {
      fail(e?.code ?? 'source-error')
    }
    function onData(c: Buffer): void {
      bytes += c.length
      o.onBytes?.(bytes)
      if (!req.write(c)) source.pause()
    }
    function onEnd(): void {
      void (async () => {
        let why: string | null
        try {
          why = await o.beforeFinish()
        } catch (e) {
          why = String((e as Error)?.message ?? e)
        }
        if (settled) return
        if (why !== null) return fail(why)
        try {
          req.end(`\r\n--${boundary}--\r\n`)
        } catch {
          return fail('upload-error')
        }
      })()
    }
    req.on('drain', () => {
      if (!settled) source.resume()
    })
    req.on('error', onReqError)
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      let got = 0
      res.on('data', (c: Buffer) => {
        if (got < 16 * 1024) chunks.push(c)
        got += c.length
      })
      const done = (): void => {
        responseDone = { status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8').slice(0, 2048) }
        responseWaiters?.()
      }
      res.on('end', done)
      res.on('error', () => fail('upload-error'))
      res.on('aborted', () => fail('upload-error'))
    })
    o.signal.addEventListener('abort', onAbort, { once: true })
    if (o.signal.aborted) return fail('aborted')
    try {
      req.write(head)
    } catch {
      return fail('upload-error')
    }
    source.on('data', onData)
    source.on('end', onEnd)
    source.on('error', onSourceError)
    const waitResponse = (): Promise<{ status: number; text: string } | null> =>
      new Promise((resolve) => {
        if (responseDone !== null) return resolve(responseDone)
        const timer = setTimeout(() => resolve(null), o.timeoutMs ?? 600_000)
        responseWaiters = () => {
          clearTimeout(timer)
          resolve(responseDone)
        }
      })
    void waitResponse().then((r) => {
      if (settled) return
      if (r === null) return fail('no-answer')
      if (r.status < 200 || r.status >= 300) {
        let why = `HTTP ${r.status}`
        try {
          const j = JSON.parse(r.text) as { error?: unknown }
          if (typeof j?.error === 'string' && j.error !== '') why = j.error
        } catch {
          /* not JSON */
        }
        return finish(Object.assign(new Error(why), { code: 'upload-rejected' }))
      }
      finish(null, { bytes })
    })
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// The service: verify → proxy → ffmpeg → upload
// ---------------------------------------------------------------------------------------------------------------------

export type LiteCopyResult = {
  companionPath: string
  companionName: string
  sourcePath: string
  quality: LiteQuality
  bytes: number
  ms: number
}

export type LiteCopyDeps = {
  rc: RcCaller
  vaultRemote: string
  /** `daemon.serveBase()`-like: the rclone rc URL and auth while rclone is up, else null. */
  rcBase: () => ServeBase | null
  /** Where ffmpeg is; null when there is none. */
  ffmpeg: string | null
  /** Tests: another real ffmpeg without the hash check, or a fake spawn. */
  verify?: boolean
  spawn?: SpawnLike
  sha256?: string
  log?: (line: string) => void
  proxy?: LiteInputProxy
}

const strip = (text: string): string => text.replace(/[A-Za-z0-9_-]{25,}/g, '…').slice(0, 200)

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(file)
    s.on('data', (c) => h.update(c))
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}

export class LiteCopyService {
  private readonly proxy: LiteInputProxy
  private ownsProxy: boolean
  private encoder: Promise<EncoderChoice | null> | null = null
  private ffmpegOk: 'unchecked' | 'ok' | 'bad' = 'unchecked'
  private ffmpegChecking: Promise<void> | null = null
  private children = new Set<ChildProcessByStdio<null, Readable, Readable>>()
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0
  private closed = false

  constructor(private readonly deps: LiteCopyDeps) {
    this.ownsProxy = deps.proxy === undefined
    this.proxy = deps.proxy ?? new LiteInputProxy()
  }

  /** Jobs waiting or running. */
  get busy(): number {
    return this.queued
  }

  /**
   * Why no copy can be made right now (closing, rclone away, no ffmpeg, no H.264 encoder), or null when one can.
   * A batch asks this once before it starts, so that it does not fail on every video one by one.
   */
  async unavailable(): Promise<string | null> {
    if (this.closed) return LITE_TEXT.failed('closed')
    if (this.deps.rcBase() === null) return LITE_TEXT.notReady
    if (!(await this.checkFfmpeg())) return LITE_TEXT.noFfmpeg
    if ((await this.pickEncoder()) === null) return LITE_TEXT.noEncoder
    return null
  }

  close(): void {
    this.closed = true
    for (const c of this.children) {
      try {
        c.kill()
      } catch {
        /* gone already */
      }
    }
    this.children.clear()
    if (this.ownsProxy) this.proxy.close()
  }

  private spawn: SpawnLike = (cmd, args, o) =>
    (this.deps.spawn ?? ((c, a, opt) => nodeSpawn(c, [...a], { ...opt, stdio: ['ignore', 'pipe', 'pipe'] })))(cmd, args, o)

  private async checkFfmpeg(): Promise<boolean> {
    const path = this.deps.ffmpeg
    if (path === null || path === '') return false
    if (this.deps.verify === false) return true
    if (this.ffmpegOk === 'unchecked') {
      const checking = hashFile(path).then(
        (h) => void (this.ffmpegOk = h === (this.deps.sha256 ?? VIDEO_FFMPEG_SHA256) ? 'ok' : 'bad'),
        () => void (this.ffmpegOk = 'bad')
      )
      this.ffmpegChecking ??= checking
      await checking
    }
    return this.ffmpegOk === 'ok'
  }

  private pickEncoder(): Promise<EncoderChoice | null> {
    this.encoder ??= new Promise<EncoderChoice | null>((resolve) => {
      let done = false
      const end = (v: EncoderChoice | null): void => {
        if (done) return
        done = true
        resolve(v)
      }
      let child: ChildProcessByStdio<null, Readable, Readable>
      try {
        child = this.spawn(this.deps.ffmpeg as string, ['-hide_banner', '-encoders'], { windowsHide: true })
      } catch {
        return end(null)
      }
      let out = ''
      child.stdout.on('data', (c: Buffer) => {
        if (out.length < 256 * 1024) out += c.toString('utf8')
      })
      child.stderr.on('data', () => undefined)
      child.on('error', () => end(null))
      child.on('close', () => end(chooseEncoder(out)))
    })
    return this.encoder
  }

  /**
   * Makes a lightweight copy of the vault video at `o.path` at `o.quality`. Jobs run one at a time; the
   * returned promise settles when the encrypted copy is on Drive (or with the reason it is not).
   */
  start(o: {
    path: string
    quality: LiteQuality
    signal?: AbortSignal
    onProgress?: (bytes: number) => void
  }): Promise<LiteCopyResult> {
    if (this.closed) return Promise.reject(new Error(LITE_TEXT.failed('closed')))
    const signal = o.signal ?? new AbortController().signal
    this.queued++
    const run = this.queue.then(
      () => this.run({ ...o, signal }),
      () => this.run({ ...o, signal })
    )
    this.queue = run.catch(() => undefined).finally(() => {
      this.queued--
    })
    return run
  }

  private async run(o: {
    path: string
    quality: LiteQuality
    signal: AbortSignal
    onProgress?: (bytes: number) => void
  }): Promise<LiteCopyResult> {
    const base = this.deps.rcBase()
    if (base === null) throw new Error(LITE_TEXT.notReady)
    const { rc, vaultRemote } = this.deps
    const path = o.path
    const slash = path.lastIndexOf('/')
    const dir = slash < 0 ? '' : path.slice(0, slash)
    const sourceName = slash < 0 ? path : path.slice(slash + 1)
    if (path === '' || sourceName === '') throw new Error(LITE_TEXT.missing)

    // The listed file as Drive has it now (size, date) — the copy is named from these.
    const st = await rc<{ item?: { Size?: number; ModTime?: string; IsDir?: boolean } | null }>('operations/stat', {
      fs: `${vaultRemote}:`,
      remote: path
    })
    const item = st?.item
    if (!item || item.IsDir === true) throw new Error(LITE_TEXT.missing)
    const size = Number(item.Size ?? 0)
    const modTimeMs = item.ModTime ? Date.parse(item.ModTime) : NaN
    const refusal = makeCopyRefusal(sourceName, false, size, o.quality)
    if (refusal !== null) throw new Error(refusal)
    if (!(await this.checkFfmpeg())) throw new Error(LITE_TEXT.noFfmpeg)
    const encoder = await this.pickEncoder()
    if (encoder === null) throw new Error(LITE_TEXT.noEncoder)
    if (o.signal.aborted) throw new Error(LITE_TEXT.cancelled)

    const cName = companionName(sourceName, o.quality, size)
    const companionPath = dir === '' ? cName : `${dir}/${cName}`
    return this.transcode({ ...o, sourceName, dir, size, modTimeMs, companionName: cName, companionPath, encoder, base })
  }

  private async transcode(o: {
    path: string
    sourceName: string
    dir: string
    quality: LiteQuality
    size: number
    modTimeMs: number
    companionName: string
    companionPath: string
    encoder: EncoderChoice
    base: ServeBase
    signal: AbortSignal
    onProgress?: (bytes: number) => void
  }): Promise<LiteCopyResult> {
    const started = Date.now()
    const serve = await this.proxy.add({
      serve: o.base,
      fs: `${this.deps.vaultRemote}:`,
      vaultPath: o.path,
      size: o.size
    })
    const args = encodeArgs({ url: serve.url, quality: o.quality, encoder: o.encoder })
    let child: ChildProcessByStdio<null, Readable, Readable>
    try {
      child = this.spawn(this.deps.ffmpeg as string, args, { windowsHide: true })
    } catch (e) {
      serve.remove()
      throw new Error(LITE_TEXT.failed(strip(String((e as Error)?.message ?? e))))
    }
    this.children.add(child)
    try {
      if (child.pid) {
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
        } catch {
          /* only a courtesy to the rest of the PC */
        }
      }
      let err = ''
      child.stderr.on('data', (c: Buffer) => {
        if (err.length < 8 * 1024) err += c.toString('utf8')
      })
      const exit = new Promise<{ code: number | null; why: string }>((resolve) => {
        child.on('error', (e: NodeJS.ErrnoException) => resolve({ code: null, why: e.code ?? 'spawn' }))
        child.on('close', (code) => resolve({ code, why: '' }))
      })
      const kill = (): void => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      }
      o.signal.addEventListener('abort', kill, { once: true })
      try {
        const up = await uploadStream({
          base: o.base,
          fs: `${this.deps.vaultRemote}:`,
          remoteDir: o.dir,
          fileName: o.companionName,
          mime: 'video/mp4',
          source: child.stdout,
          signal: o.signal,
          onBytes: o.onProgress,
          beforeFinish: async () => {
            // The part is ended only for a clean ffmpeg run and an original that did not change under it.
            const r = await exit
            if (o.signal.aborted) return 'aborted'
            if (serve.session.failure === 'changed') return 'changed'
            if (r.code !== 0) return r.why !== '' ? r.why : `ffmpeg-exit-${r.code ?? 'null'}`
            return serve.session.failure === null ? null : serve.session.failure
          }
        })
        // rclone answered 2xx: the encrypted copy is on Drive. The file must be there now.
        if (o.signal.aborted) throw new Error('aborted')
        const after = await this.deps.rc<{ item?: { Size?: number } | null }>('operations/stat', {
          fs: `${this.deps.vaultRemote}:`,
          remote: o.companionPath
        }).catch(() => null)
        if (!after?.item || !(Number(after.item.Size) > 0)) throw new Error('missing-after-upload')
        this.deps.log?.(`경량 사본 생성: ${o.quality} ${up.bytes} bytes ${Date.now() - started} ms`)
        return {
          companionPath: o.companionPath,
          companionName: o.companionName,
          sourcePath: o.path,
          quality: o.quality,
          bytes: up.bytes,
          ms: Date.now() - started
        }
      } catch (e) {
        kill()
        const code = (e as { code?: string })?.code
        if (o.signal.aborted || code === 'aborted') throw new Error(LITE_TEXT.cancelled)
        if (code === 'changed' || serve.session.failure === 'changed') throw new Error(LITE_TEXT.changed)
        if (typeof code === 'string' && (code === 'ENOENT' || code === 'spawn')) throw new Error(LITE_TEXT.noFfmpeg)
        const why =
          code === 'upload-rejected' ? strip(String((e as Error)?.message ?? '')) : strip(err || String((e as Error)?.message ?? e))
        throw new Error(LITE_TEXT.failed(why))
      } finally {
        o.signal.removeEventListener('abort', kill)
        if (child.exitCode === null) kill()
      }
    } finally {
      this.children.delete(child)
      serve.remove()
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lifecycle: companions follow their original on delete / rename / move
// ---------------------------------------------------------------------------------------------------------------------

export type LiteFolderEntry = { name: string; isDir: boolean; size: number; modTimeMs?: number }

export type CompanionOps = {
  listFolder: (dir: string) => Promise<LiteFolderEntry[]>
  deleteFile: (path: string) => Promise<void>
  moveFile: (from: string, to: string) => Promise<void>
  onError?: (op: string, why: unknown) => void
}

const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const nameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const joinPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/**
 * The original at `deletedPath` is gone: deletes the copies that were made of it from the same folder.
 * A deleted folder carries its copies inside it (rclone purges the folder), so only a file needs this.
 * Never throws: returns what was removed, and reports single failures through `ops.onError`.
 */
export async function removeCompanionsAfterDelete(ops: CompanionOps, deletedPath: string, isDir: boolean): Promise<string[]> {
  if (isDir || deletedPath === '') return []
  const dir = parentOf(deletedPath)
  const source = nameOf(deletedPath)
  let entries: LiteFolderEntry[]
  try {
    entries = await ops.listFolder(dir)
  } catch (e) {
    ops.onError?.('list', e)
    return []
  }
  const gone: string[] = []
  for (const name of companionNamesOfSource(source, entries)) {
    const p = joinPath(dir, name)
    try {
      await ops.deleteFile(p)
      gone.push(p)
    } catch (e) {
      ops.onError?.('delete', e)
    }
  }
  return gone
}

/**
 * The original moved from `fromPath` to `toPath` (a rename, a move to another folder, or a keep-both name):
 * `before` is the listing of the folder it left, taken before the move. Each copy of it moves beside the new
 * path under the name that matches the new source name. A copy already at the destination is replaced.
 */
export async function moveCompanionsAfterMove(
  ops: CompanionOps,
  fromPath: string,
  toPath: string,
  before: readonly LiteFolderEntry[],
  isDir: boolean
): Promise<{ from: string; to: string }[]> {
  if (isDir || fromPath === '' || toPath === '') return []
  const fromDir = parentOf(fromPath)
  const toDir = parentOf(toPath)
  const pairs = renameCompanionPairs(nameOf(fromPath), nameOf(toPath), before)
  const moved: { from: string; to: string }[] = []
  for (const { fromName, toName } of pairs) {
    const from = joinPath(fromDir, fromName)
    const to = joinPath(toDir, toName)
    if (from === to) continue
    try {
      // A copy already at the destination is an older copy of the same source (the destination name
      // encodes the new source name and its size): it is replaced.
      let dest: LiteFolderEntry[] = []
      try {
        dest = await ops.listFolder(toDir)
      } catch {
        dest = []
      }
      if (dest.some((e) => !e.isDir && e.name === toName)) {
        await ops.deleteFile(to).catch((e) => ops.onError?.('delete-stale', e))
      }
      await ops.moveFile(from, to)
      moved.push({ from, to })
    } catch (e) {
      ops.onError?.('move', e)
    }
  }
  return moved
}

// ---------------------------------------------------------------------------------------------------------------------
// v13.21: removing the lightweight copies linked to picked videos (right-click menu · '경량 사본 지우기')
// ---------------------------------------------------------------------------------------------------------------------

export type LinkedCompanionScan = { paths: string[]; listErrors: number }

/**
 * The lightweight copies linked to the picked videos (`sourcePaths`, vault paths): only copies whose own name parses
 * to one of the picked source names in the same folder. An original, a copy of another video, a picture, or a name
 * that is itself a copy is never matched. Each folder is listed once. Never throws: a folder that can not be listed
 * is counted in `listErrors` and reported through `ops.onError`.
 */
export async function linkedCompanionPaths(
  ops: Pick<CompanionOps, 'listFolder' | 'onError'>,
  sourcePaths: readonly string[]
): Promise<LinkedCompanionScan> {
  const dirs = new Map<string, Set<string>>()
  for (const p of sourcePaths) {
    if (typeof p !== 'string' || p === '') continue
    const dir = parentOf(p)
    const name = nameOf(p)
    if (name === '' || !isLiteSourceName(name, false)) continue
    let set = dirs.get(dir)
    if (!set) {
      set = new Set()
      dirs.set(dir, set)
    }
    set.add(name)
  }
  const paths: string[] = []
  const seen = new Set<string>()
  let listErrors = 0
  for (const [dir, names] of dirs) {
    let entries: LiteFolderEntry[]
    try {
      entries = await ops.listFolder(dir)
    } catch (e) {
      listErrors++
      ops.onError?.('list', e)
      continue
    }
    for (const name of names) {
      for (const copy of companionNamesOfSource(name, entries)) {
        const p = joinPath(dir, copy)
        if (!seen.has(p)) {
          seen.add(p)
          paths.push(p)
        }
      }
    }
  }
  paths.sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }))
  return { paths, listErrors }
}

export type LinkedCompanionRemoval = {
  removed: string[]
  failed: { path: string; reason: string }[]
  listErrors: number
}

/**
 * Removes (to the Drive trash, through `ops.deleteFile` — the app's own vault delete) the lightweight copies linked
 * to the picked videos. Originals are never touched: only names `parseCompanionName` reads as a copy of a picked video
 * are given to `deleteFile`. Never throws; what could not be removed is in `failed`.
 */
export async function removeLinkedCompanions(
  ops: CompanionOps,
  sourcePaths: readonly string[]
): Promise<LinkedCompanionRemoval> {
  const scan = await linkedCompanionPaths(ops, sourcePaths)
  const removed: string[] = []
  const failed: { path: string; reason: string }[] = []
  for (const p of scan.paths) {
    try {
      await ops.deleteFile(p)
      removed.push(p)
    } catch (e) {
      ops.onError?.('delete', e)
      failed.push({ path: p, reason: String((e as { message?: unknown } | null)?.message ?? e) })
    }
  }
  return { removed, failed, listErrors: scan.listErrors }
}

export { staleCompanionNames }
