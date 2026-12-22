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
  noEncoder: '이 ffmpeg 에 쓸 수 있는 H.264 인코더(GPU 또는 libx264 / libopenh264)가 없어 경량 사본을 만들 수 없습니다.',
  missing: '원본 영상을 보관함에서 찾지 못했습니다. 새로 고친 뒤 다시 시도하세요.',
  changed: '원본이 변환하는 동안 바뀌었습니다. 다시 시도하세요.',
  cancelled: '경량 사본 만들기를 취소했습니다.',
  failed: (why: string): string => `경량 사본을 만들지 못했습니다${why ? `: ${why}` : ''}.`,
  why: {
    read: '원본을 끝까지 읽지 못했습니다',
    refused: 'Google Drive가 요청을 잠시 거절했습니다',
    'no-answer': '업로드가 끝났다는 답을 받지 못했습니다',
    'missing-after-upload': '올린 사본을 보관함에서 확인하지 못했습니다'
  } as Record<string, string>,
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

export type EncoderChoice = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'libx264' | 'libopenh264'

/** v13.22: H.264 encoders tried in this order: GPU encoders first, then software. */
export const ENCODER_PRIORITY: readonly EncoderChoice[] = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264', 'libopenh264']

/** Encoders that need a GPU and its driver (a listed encoder may still fail to open at run time). */
export const HARDWARE_ENCODERS: readonly EncoderChoice[] = ['h264_nvenc', 'h264_qsv', 'h264_amf']

export function isHardwareEncoder(encoder: EncoderChoice): boolean {
  return HARDWARE_ENCODERS.includes(encoder)
}

export const LITE_PROFILE: Record<
  LiteQuality,
  { maxW: number; maxH: number; kbps: number; maxKbps: number; bufKbps: number; audioKbps: number; crf: number }
> = {
  '480p': { maxW: 854, maxH: 480, kbps: 700, maxKbps: 900, bufKbps: 1400, audioKbps: 96, crf: 26 },
  '720p': { maxW: 1280, maxH: 720, kbps: 1800, maxKbps: 2200, bufKbps: 3600, audioKbps: 128, crf: 24 }
}

/** Every H.264 encoder this ffmpeg lists, in preference order (GPU first, then software). */
export function encoderCandidates(encodersText: string): EncoderChoice[] {
  const found = new Set<string>()
  for (const line of encodersText.split(/\r?\n/)) {
    const m = /^\s*[VAS][.A-Z]{5}\s+(\S+)\s/.exec(line)
    if (m) found.add(m[1])
  }
  return ENCODER_PRIORITY.filter((e) => found.has(e))
}

/** Which H.264 encoder this ffmpeg lists first: GPU encoders (nvenc → qsv → amf), then libx264, then libopenh264. */
export function chooseEncoder(encodersText: string): EncoderChoice | null {
  return encoderCandidates(encodersText)[0] ?? null
}

/** Scale keeping the aspect ratio, never upscaling, even dimensions (yuv420p), square pixels. */
export function scaleFilter(q: LiteQuality): string {
  const p = LITE_PROFILE[q]
  return `scale=w=min(${p.maxW}\\,iw):h=min(${p.maxH}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
}

/** The encoder-specific part of the video stream (rate control and speed). */
export function videoEncoderArgs(encoder: EncoderChoice, q: LiteQuality): string[] {
  const p = LITE_PROFILE[q]
  const rate = ['-b:v', `${p.kbps}k`, '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.bufKbps}k`, '-g', '60']
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-profile:v', 'main', ...rate, '-bf', '2']
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-profile:v', 'main', ...rate]
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'speed', '-profile:v', 'main', ...rate]
    case 'libx264':
      // `-threads 0`: every core, the faster software fallback.
      return [
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(p.crf),
        '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.bufKbps}k`, '-g', '60', '-threads', '0'
      ]
    case 'libopenh264':
      return [
        '-c:v', 'libopenh264', '-profile:v', 'main', '-rc_mode', 'bitrate',
        '-b:v', `${p.kbps}k`, '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.bufKbps}k`, '-g', '60', '-threads', '0'
      ]
  }
}

/**
 * ffmpeg arguments: the source from the loopback proxy as input, the copy to stdout as a fragmented MP4
 * (moov first, fragments at key frames: seekable while it downloads, what faststart gives on a file).
 * Source metadata (camera, GPS) is dropped: a copy carries picture and sound only.
 */
export function encodeArgs(o: { url: string; quality: LiteQuality; encoder: EncoderChoice }): string[] {
  const p = LITE_PROFILE[o.quality]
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
    ...videoEncoderArgs(o.encoder, o.quality),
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

/**
 * v13.22: one tiny synthetic frame encoded to nowhere (`-f null -`). Tells whether an encoder really works on this
 * PC — its driver / GPU is there — before the batch spends a video on it. Nothing is read or written on disk.
 */
export function probeArgs(encoder: EncoderChoice): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=256x144:r=24:d=0.2',
    '-frames:v',
    '1',
    ...videoEncoderArgs(encoder, '480p'),
    '-pix_fmt',
    'yuv420p',
    '-an',
    '-f',
    'null',
    '-'
  ]
}

// ---------------------------------------------------------------------------------------------------------------------
// Loopback input proxy: ffmpeg → main → rclone --rc-serve (decrypted in memory)
// ---------------------------------------------------------------------------------------------------------------------

export type ServeBase = { url: string; auth: string }

/** v13.22: blocks the loopback proxy reads from rclone and keeps in memory (sequential encoding reads 2 MB at a time). */
export const LITE_PROXY_BLOCK = 2 * 1024 * 1024
/** v13.22: blocks read ahead of the one being read — one rclone range request covers the run. */
export const LITE_PROXY_AHEAD = 2
/** v13.22: the most blocks kept per copy (16 MB): the least recently read fall out, so memory stays bounded. */
export const LITE_PROXY_MAX_BLOCKS = 8

type BlockRecord = {
  index: number
  length: number
  buf: Buffer
  filled: number
  value: Buffer | null
  settled: boolean
  used: number
  resolve: (b: Buffer) => void
  reject: (e: Error) => void
  promise: Promise<Buffer>
}

type ProxySession = {
  serve: ServeBase
  fs: string
  vaultPath: string
  size: number
  requests: number
  bytes: number
  failure: 'changed' | 'refused' | 'read' | null
  aborted: boolean
  blocks: Map<number, BlockRecord>
  inFlight: Set<http.ClientRequest>
  usedSeq: number
}

/** The byte range a client `Range` header asks for; null when there is none, 'invalid' when it can not be satisfied. */
export function parseRangeHeader(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (header === undefined) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid'
  if (m[1] === '') {
    const n = Number(m[2])
    if (!Number.isFinite(n) || n <= 0) return 'invalid'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]))
  if (!Number.isFinite(start) || start >= size || end < start) return 'invalid'
  return { start, end }
}

/**
 * One loopback HTTP server per service: `/<token>` is one video, nothing else is served.
 *
 * v13.22: the source is read from rclone in LITE_PROXY_BLOCK blocks and cached in memory (bounded:
 * LITE_PROXY_MAX_BLOCKS per copy, least recently read evicted). A missing block starts one rclone Range request
 * covering it and up to LITE_PROXY_AHEAD blocks after it, and the blocks are handed to ffmpeg as they arrive: the
 * Drive download stays ahead of the encoder instead of waiting for ffmpeg's small reads, and ffmpeg's seeks (the moov
 * atom at the end of an MP4, a jump back to the first sample) are answered from blocks already in memory where they
 * can be. Nothing is written to disk; the original must still have the listed total size (a changed source fails the
 * session with 409 and nothing is uploaded).
 */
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
    const session: ProxySession = {
      ...o,
      requests: 0,
      bytes: 0,
      failure: null,
      aborted: false,
      blocks: new Map(),
      inFlight: new Set(),
      usedSeq: 0
    }
    this.sessions.set(token, session)
    return {
      url: `http://127.0.0.1:${port}/${token}`,
      session,
      remove: () => {
        session.aborted = true
        this.sessions.delete(token)
        for (const req of session.inFlight) {
          try {
            req.destroy()
          } catch {
            /* already gone */
          }
        }
        session.inFlight.clear()
        const err = new Error('aborted')
        for (const rec of session.blocks.values()) if (!rec.settled) this.settle(rec, false, err)
        session.blocks.clear()
      }
    }
  }

  close(): void {
    for (const s of this.sessions.values()) {
      s.aborted = true
      for (const req of s.inFlight) {
        try {
          req.destroy()
        } catch {
          /* already gone */
        }
      }
      const err = new Error('aborted')
      for (const rec of s.blocks.values()) if (!rec.settled) this.settle(rec, false, err)
      s.blocks.clear()
    }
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

  private blockLength(s: ProxySession, index: number): number {
    return Math.max(0, Math.min(LITE_PROXY_BLOCK, s.size - index * LITE_PROXY_BLOCK))
  }

  private lastBlock(s: ProxySession): number {
    return Math.max(0, Math.ceil(s.size / LITE_PROXY_BLOCK) - 1)
  }

  private makeRecord(s: ProxySession, index: number): BlockRecord {
    const length = this.blockLength(s, index)
    let resolve: (b: Buffer) => void = () => undefined
    let reject: (e: Error) => void = () => undefined
    const promise = new Promise<Buffer>((res, rej) => {
      resolve = res
      reject = rej
    })
    // A block whose answer nobody waits for any more (client gone, read ahead) must not become an unhandled rejection.
    promise.catch(() => undefined)
    const rec: BlockRecord = {
      index,
      length,
      buf: Buffer.allocUnsafe(length),
      filled: 0,
      value: null,
      settled: false,
      used: ++s.usedSeq,
      resolve,
      reject,
      promise
    }
    s.blocks.set(index, rec)
    return rec
  }

  private settle(rec: BlockRecord, ok: boolean, value: Buffer | Error): void {
    if (rec.settled) return
    rec.settled = true
    if (ok) {
      rec.value = value as Buffer
      rec.resolve(rec.value)
    } else {
      rec.reject(value as Error)
    }
  }

  /** Keeps at most LITE_PROXY_MAX_BLOCKS resolved blocks; the least recently read fall out. */
  private evict(s: ProxySession): void {
    const resolved = [...s.blocks.values()].filter((r) => r.settled && r.value !== null)
    if (resolved.length <= LITE_PROXY_MAX_BLOCKS) return
    resolved.sort((a, b) => a.used - b.used)
    for (const r of resolved.slice(0, resolved.length - LITE_PROXY_MAX_BLOCKS)) s.blocks.delete(r.index)
  }

  private failSession(s: ProxySession, failure: 'changed' | 'refused' | 'read'): void {
    if (s.aborted) return
    s.failure ??= failure
    const err = new Error(s.failure)
    for (const rec of s.blocks.values()) if (!rec.settled) this.settle(rec, false, err)
    s.blocks.clear()
    for (const req of s.inFlight) {
      try {
        req.destroy()
      } catch {
        /* already gone */
      }
    }
    s.inFlight.clear()
  }

  /** Block `index`, read together with the next blocks that are not there yet when it is missing. */
  private ensureBlock(s: ProxySession, index: number): Promise<Buffer> {
    if (s.aborted) return Promise.reject(new Error('aborted'))
    if (s.failure !== null) return Promise.reject(new Error(s.failure))
    const have = s.blocks.get(index)
    if (have) {
      have.used = ++s.usedSeq
      return have.promise
    }
    const last = this.lastBlock(s)
    const runEnd = Math.min(last, index + LITE_PROXY_AHEAD)
    let end = index
    while (end < runEnd && !s.blocks.has(end + 1)) end++
    const records: BlockRecord[] = []
    for (let k = index; k <= end; k++) records.push(this.makeRecord(s, k))
    this.fetchRun(s, index, end, records)
    return records[0].promise
  }

  /** Reads blocks `fromBlock`…`toBlock` (one range request to rclone) and fills their records as the data arrives. */
  private fetchRun(s: ProxySession, fromBlock: number, toBlock: number, records: BlockRecord[]): void {
    const from = fromBlock * LITE_PROXY_BLOCK
    const to = Math.min(s.size, (toBlock + 1) * LITE_PROXY_BLOCK) - 1
    let req: http.ClientRequest
    try {
      req = http.request(
        `${s.serve.url}${servePath(s.fs, s.vaultPath)}`,
        { method: 'GET', headers: { Authorization: s.serve.auth, Range: `bytes=${from}-${to}` } },
        (ur) => {
          if (s.aborted) {
            ur.resume()
            return
          }
          const status = ur.statusCode ?? 0
          if (status === 416) {
            ur.resume()
            const m = /^\s*bytes\s+\*\/(\d+)\s*$/.exec(String(ur.headers['content-range'] ?? ''))
            this.failSession(s, m && Number(m[1]) !== s.size ? 'changed' : 'read')
            return
          }
          if (status !== 200 && status !== 206) {
            ur.resume()
            this.failSession(s, status === 403 || status === 429 ? 'refused' : 'read')
            return
          }
          // The file must still be the one listed: its total size must be `size`.
          const cr = ur.headers['content-range']
          if (typeof cr === 'string') {
            const m = /^bytes\s+(\d+)-(\d+)\/(\d+)\s*$/.exec(cr)
            if (!m || Number(m[3]) !== s.size || Number(m[1]) !== from) {
              ur.resume()
              this.failSession(s, m && Number(m[3]) !== s.size ? 'changed' : 'read')
              return
            }
          } else if (status === 200) {
            const cl = ur.headers['content-length']
            const badLength = cl !== undefined && /^\d+$/.test(cl) && Number(cl) !== s.size
            if (from !== 0 || badLength) {
              ur.resume()
              this.failSession(s, badLength ? 'changed' : 'read')
              return
            }
          } else {
            ur.resume()
            this.failSession(s, 'read')
            return
          }
          let ri = 0
          ur.on('data', (c: Buffer) => {
            if (s.aborted || s.failure !== null) return
            s.bytes += c.length
            let off = 0
            while (off < c.length && ri < records.length) {
              const rec = records[ri]
              const take = Math.min(c.length - off, rec.length - rec.filled)
              c.copy(rec.buf, rec.filled, off, off + take)
              rec.filled += take
              off += take
              if (rec.filled === rec.length) {
                this.settle(rec, true, rec.buf)
                this.evict(s)
                ri++
              }
            }
          })
          ur.on('error', () => {
            s.inFlight.delete(req)
            if (!s.aborted) this.failSession(s, 'read')
          })
          ur.on('aborted', () => {
            s.inFlight.delete(req)
            if (!s.aborted) this.failSession(s, 'read')
          })
          ur.on('end', () => {
            s.inFlight.delete(req)
            if (s.aborted) return
            if (ri < records.length) this.failSession(s, 'read')
          })
        }
      )
    } catch {
      this.failSession(s, 'read')
      return
    }
    s.inFlight.add(req)
    req.on('error', () => {
      s.inFlight.delete(req)
      if (!s.aborted && s.failure === null) this.failSession(s, 'read')
    })
    req.end()
  }

  private async writeChunk(s: ProxySession, res: http.ServerResponse, chunk: Buffer): Promise<boolean> {
    if (res.destroyed || s.aborted || res.writableEnded) return false
    if (res.write(chunk)) return true
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        res.off('drain', wake)
        res.off('close', wake)
        resolve()
      }
      res.once('drain', wake)
      res.once('close', wake)
    })
    return !res.destroyed && !s.aborted && !res.writableEnded
  }

  /**
   * An answer for a read that failed before its headers went out. A changed source is a plain 409 (the listed size
   * no longer matches); any other failure breaks the connection, as before (the client sees a failed read, and the
   * next request gets 502 from the session's failure).
   */
  private failResponse(s: ProxySession, res: http.ServerResponse): void {
    if (res.headersSent) {
      res.destroy()
      return
    }
    if (s.failure === 'changed') {
      res.writeHead(409, { 'Accept-Ranges': 'bytes' })
      res.end()
    } else {
      res.statusCode = 502
      res.destroy()
    }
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
    s.requests++
    const range = parseRangeHeader(typeof req.headers.range === 'string' ? req.headers.range : undefined, s.size)
    if (range === 'invalid') {
      res.writeHead(416, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${s.size}` })
      res.end()
      return
    }
    const start = range ? range.start : 0
    const end = range ? range.end : s.size - 1
    const headers: Record<string, string | number> = {
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${s.size}` } : {})
    }
    if (req.method === 'HEAD') {
      res.writeHead(range ? 206 : 200, headers)
      res.end()
      return
    }
    const first = Math.floor(start / LITE_PROXY_BLOCK)
    // The first block is waited for before the headers are sent, so a changed or unreadable source is answered
    // with 409 / a broken connection instead of a half-sent 206.
    this.ensureBlock(s, first).then(
      () => {
        if (s.aborted || s.failure !== null) {
          this.failResponse(s, res)
          return
        }
        res.writeHead(range ? 206 : 200, headers)
        void (async () => {
          let pos = start
          try {
            while (pos <= end) {
              const bi = Math.floor(pos / LITE_PROXY_BLOCK)
              const buf = await this.ensureBlock(s, bi)
              const off = pos - bi * LITE_PROXY_BLOCK
              const take = Math.min(buf.length - off, end - bi * LITE_PROXY_BLOCK + 1)
              if (take <= 0) break
              const ok = await this.writeChunk(s, res, buf.subarray(off, off + take))
              if (!ok) return
              pos += take
            }
            if (!res.destroyed && !res.writableEnded) res.end()
          } catch {
            if (!res.destroyed) res.destroy()
          }
        })()
      },
      () => {
        this.failResponse(s, res)
      }
    )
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
  /** How long rclone may take to answer once the whole part was sent (the encoding itself has no limit). */
  timeoutMs?: number
}): Promise<UploadResult> {
  return new Promise<UploadResult>((resolve, reject) => {
    const boundary = `----cvLite${randomBytes(12).toString('hex')}`
    // Without a cutoff of 0 rclone stores a part cut off below 100 KiB as a whole small file: a broken copy.
    const q = new URLSearchParams({ fs: o.fs, remote: o.remoteDir, _config: '{"StreamingUploadCutoff":"0"}' })
    const head =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${asciiFallback(o.fileName)}"; filename*=UTF-8''${rfc5987(o.fileName)}\r\n` +
      `Content-Type: ${o.mime}\r\n\r\n`
    let settled = false
    let bytes = 0
    let answerTimer: NodeJS.Timeout | undefined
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
      clearTimeout(answerTimer)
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
        answerTimer = setTimeout(() => fail('no-answer'), o.timeoutMs ?? 600_000)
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
      res.on('end', () => {
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300) return finish(null, { bytes })
        let why = `HTTP ${status}`
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8').slice(0, 2048)) as { error?: unknown }
          if (typeof j?.error === 'string' && j.error !== '') why = j.error
        } catch {
          /* not JSON */
        }
        finish(Object.assign(new Error(why), { code: 'upload-rejected' }))
      })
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
  /** v13.22: how many copies to encode at once (default LITE_COPY_CONCURRENCY = 2). */
  concurrency?: number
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

/** v13.22: how many copies one service encodes at once (a batch runs up to this many videos in parallel). */
export const LITE_COPY_CONCURRENCY = 2

type SlotWaiter = { grant: () => void; cancel: (e: Error) => void; onAbort: () => void }

export class LiteCopyService {
  private readonly proxy: LiteInputProxy
  private ownsProxy: boolean
  private encoderList: Promise<EncoderChoice[]> | null = null
  private workingEncoders: Promise<EncoderChoice[]> | null = null
  private failedEncoders = new Set<EncoderChoice>()
  private ffmpegOk: 'unchecked' | 'ok' | 'bad' = 'unchecked'
  private ffmpegChecking: Promise<void> | null = null
  private children = new Set<ChildProcessByStdio<null, Readable, Readable>>()
  private queued = 0
  private closed = false
  private slots = 0
  private readonly maxJobs: number
  private waiters: SlotWaiter[] = []

  constructor(private readonly deps: LiteCopyDeps) {
    this.ownsProxy = deps.proxy === undefined
    this.proxy = deps.proxy ?? new LiteInputProxy()
    this.maxJobs = Math.max(1, Math.floor(deps.concurrency ?? LITE_COPY_CONCURRENCY))
  }

  /** Jobs waiting or running. */
  get busy(): number {
    return this.queued
  }

  /**
   * Why no copy can be made right now (closing, rclone away, no ffmpeg, no working H.264 encoder), or null when one
   * can. A batch asks this once before it starts, so that it does not fail on every video one by one.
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
    for (const w of this.waiters.splice(0)) w.cancel(new Error(LITE_TEXT.failed('closed')))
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
      this.ffmpegChecking ??= hashFile(path).then(
        (h) => void (this.ffmpegOk = h === (this.deps.sha256 ?? VIDEO_FFMPEG_SHA256) ? 'ok' : 'bad'),
        () => void (this.ffmpegOk = 'bad')
      )
      await this.ffmpegChecking
    }
    return this.ffmpegOk === 'ok'
  }

  /** The H.264 encoders this ffmpeg lists, in preference order (GPU encoders first, then software). */
  private listedEncoders(): Promise<EncoderChoice[]> {
    this.encoderList ??= new Promise<EncoderChoice[]>((resolve) => {
      let done = false
      const end = (v: EncoderChoice[]): void => {
        if (done) return
        done = true
        resolve(v)
      }
      let child: ChildProcessByStdio<null, Readable, Readable>
      try {
        child = this.spawn(this.deps.ffmpeg as string, ['-hide_banner', '-encoders'], { windowsHide: true })
      } catch {
        return end([])
      }
      let out = ''
      child.stdout.on('data', (c: Buffer) => {
        if (out.length < 256 * 1024) out += c.toString('utf8')
      })
      child.stderr.on('data', () => undefined)
      child.on('error', () => end([]))
      child.on('close', () => end(encoderCandidates(out)))
    })
    return this.encoderList
  }

  /**
   * Whether this encoder really opens on this PC (a listed GPU encoder still fails without its driver/GPU): one tiny
   * synthetic frame encoded to nowhere. Never touches the vault or the disk.
   */
  private probeEncoder(encoder: EncoderChoice): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let child: ChildProcessByStdio<null, Readable, Readable>
      try {
        child = this.spawn(this.deps.ffmpeg as string, probeArgs(encoder), { windowsHide: true })
      } catch {
        return resolve(false)
      }
      let done = false
      let timer: NodeJS.Timeout | undefined
      const end = (ok: boolean): void => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        resolve(ok)
      }
      timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
        end(false)
      }, 15_000)
      child.stdout.on('data', () => undefined)
      child.stderr.on('data', () => undefined)
      child.on('error', () => end(false))
      child.on('close', (code) => end(code === 0))
    })
  }

  /** The encoders that work on this PC, probed in preference order (kept once one works; none is asked again). */
  private workingEncoderList(): Promise<EncoderChoice[]> {
    this.workingEncoders ??= (async () => {
      const ok: EncoderChoice[] = []
      for (const enc of await this.listedEncoders()) {
        if (await this.probeEncoder(enc)) ok.push(enc)
      }
      if (ok.length === 0) this.workingEncoders = this.encoderList = null
      return ok
    })()
    return this.workingEncoders
  }

  /** The best encoder that works, has not failed at run time and was not `tried` on this video yet, or null. */
  private async pickEncoder(tried?: ReadonlySet<EncoderChoice>): Promise<EncoderChoice | null> {
    const list = await this.workingEncoderList()
    return list.find((e) => !this.failedEncoders.has(e) && tried?.has(e) !== true) ?? null
  }

  private async acquireSlot(signal: AbortSignal): Promise<void> {
    if (this.closed) throw new Error(LITE_TEXT.failed('closed'))
    if (signal.aborted) throw new Error(LITE_TEXT.cancelled)
    if (this.slots < this.maxJobs) {
      this.slots++
      return
    }
    await new Promise<void>((resolve, reject) => {
      let onAbort: () => void = () => undefined
      const waiter: SlotWaiter = {
        grant: () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        cancel: (e) => {
          signal.removeEventListener('abort', onAbort)
          reject(e)
        },
        onAbort: () => {
          const at = this.waiters.indexOf(waiter)
          if (at >= 0) this.waiters.splice(at, 1)
          reject(new Error(LITE_TEXT.cancelled))
        }
      }
      onAbort = (): void => waiter.onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
    if (this.closed) {
      this.releaseSlot()
      throw new Error(LITE_TEXT.failed('closed'))
    }
    if (signal.aborted) {
      this.releaseSlot()
      throw new Error(LITE_TEXT.cancelled)
    }
  }

  private releaseSlot(): void {
    const next = this.waiters.shift()
    if (next) next.grant()
    else this.slots = Math.max(0, this.slots - 1)
  }

  /**
   * Makes a lightweight copy of the vault video at `o.path` at `o.quality`. Up to `concurrency` (default 2) copies are
   * encoded at once; the returned promise settles when the encrypted copy is on Drive (or with the reason it is not).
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
    const run = (async () => {
      await this.acquireSlot(signal)
      try {
        return await this.run({ ...o, signal })
      } finally {
        this.releaseSlot()
      }
    })()
    return run.finally(() => {
      this.queued--
    })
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
    if ((await this.pickEncoder()) === null) throw new Error(LITE_TEXT.noEncoder)
    if (o.signal.aborted) throw new Error(LITE_TEXT.cancelled)

    const cName = companionName(sourceName, o.quality, size)
    const companionPath = dir === '' ? cName : `${dir}/${cName}`
    let last: unknown = null
    const tried = new Set<EncoderChoice>()
    for (;;) {
      if (this.closed) throw new Error(LITE_TEXT.failed('closed'))
      const encoder = await this.pickEncoder(tried)
      if (encoder === null) throw last ?? new Error(LITE_TEXT.noEncoder)
      if (o.signal.aborted) throw new Error(LITE_TEXT.cancelled)
      try {
        const made = await this.transcode({
          ...o,
          sourceName,
          dir,
          size,
          modTimeMs,
          companionName: cName,
          companionPath,
          encoder,
          base
        })
        // Another encoder made this very video: the ones before it are at fault. When none can, the video is, and
        // no encoder may be given up for the videos after it.
        for (const failed of tried) this.failedEncoders.add(failed)
        return made
      } catch (e) {
        // A GPU encoder that passed the probe can still fail on a real video (driver reset, unsupported size): the
        // next encoder (software at the end) is tried. A failed attempt uploads nothing.
        if ((e as { encoderFailed?: boolean } | null)?.encoderFailed === true && !o.signal.aborted) {
          tried.add(encoder)
          this.deps.log?.(`경량 사본: ${encoder} 인코더로 변환하지 못해 다른 인코더로 다시 시도`)
          last = e
          continue
        }
        throw e
      }
    }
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
      const exitBox: { result: { code: number | null; why: string } | null } = { result: null }
      void exit.then((r) => {
        exitBox.result = r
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
        const message = String((e as Error)?.message ?? e)
        const why =
          LITE_TEXT.why[serve.session.failure ?? message] ?? strip(code === 'upload-rejected' ? message : err || message)
        // The encoder itself failed (ffmpeg exited nonzero although the source stream was whole): let run() try
        // another encoder.
        const exitResult = exitBox.result
        const encoderFailed =
          serve.session.failure === null && exitResult !== null && exitResult.code !== 0 && exitResult.why === ''
        throw Object.assign(new Error(LITE_TEXT.failed(why)), encoderFailed ? { encoderFailed: true } : {})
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
