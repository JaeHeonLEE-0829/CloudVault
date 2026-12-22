import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  LITE_MAX_NAME_BYTES,
  canMakeLiteCopy,
  companionName,
  companionNamesOfSource,
  companionPathsFor,
  companionStanding,
  isCompanionName,
  isLiteSourceName,
  makeCopyRefusal,
  parseCompanionName,
  renameCompanionPairs,
  shownInVault,
  staleCompanionNames,
  type LiteQuality
} from '../src/shared/liteCopy'
import {
  LITE_TEXT,
  LiteCopyService,
  LiteInputProxy,
  LITE_CLEAN_TEXT,
  LITE_COPY_CONCURRENCY,
  LITE_PROXY_AHEAD,
  LITE_PROXY_BLOCK,
  LITE_PROXY_MAX_BLOCKS,
  chooseEncoder,
  encodeArgs,
  encoderCandidates,
  isHardwareEncoder,
  linkedCompanionPaths,
  moveCompanionsAfterMove,
  parseRangeHeader,
  probeArgs,
  removeCompanionsAfterDelete,
  removeLinkedCompanions,
  scaleFilter,
  uploadStream,
  videoEncoderArgs,
  type CompanionOps,
  type LiteFolderEntry,
  type SpawnLike
} from '../src/main/vault/liteCopy'
import { servePath } from '../src/main/vault/thumbRules'

const FFMPEG = (() => {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
  return r.status === 0 ? 'ffmpeg' : null
})()

describe('shared lite copy names', () => {
  it('names and parses a copy of a Korean video with its size', () => {
    const name = companionName('여행.mp4', '480p', 123456)
    expect(name).toBe('여행.mp4.__cv480p.s2n9c.mp4')
    expect(parseCompanionName(name)).toEqual({ sourceName: '여행.mp4', quality: '480p', sourceSize: 123456 })
    expect(isCompanionName(name)).toBe(true)
    expect(isCompanionName('여행.mp4')).toBe(false)
    expect(isCompanionName('notes.__cv480p.txt')).toBe(false)
    expect(parseCompanionName('a.__cv480p.s0.mp4')).toBeNull()
    expect(parseCompanionName('a.__cv480p.s01.mp4')).toBeNull()
    expect(parseCompanionName('a.__cv240p.s1.mp4')).toBeNull()
    expect(parseCompanionName(companionName(name, '720p', 5))).toBeNull()
    expect(companionPathsFor('dir/여행.mp4', 100)).toEqual([
      { quality: '480p', path: 'dir/여행.mp4.__cv480p.s2s.mp4' },
      { quality: '720p', path: 'dir/여행.mp4.__cv720p.s2s.mp4' }
    ])
  })

  it('refuses non videos, copies and names over the rclone crypt limit', () => {
    expect(canMakeLiteCopy('clip.mov', false, 10)).toBe(true)
    expect(canMakeLiteCopy('photo.jpg', false, 10)).toBe(false)
    expect(canMakeLiteCopy('clip.mp4', true, 10)).toBe(false)
    expect(canMakeLiteCopy('clip.mp4', false, 0)).toBe(false)
    const copy = companionName('clip.mp4', '720p', 10)
    expect(canMakeLiteCopy(copy, false, 10)).toBe(false)
    expect(makeCopyRefusal('clip.mp4', false, 10, '480p')).toBeNull()
    const long = '가'.repeat(45) + '.mp4' // 146 bytes with the .mp4
    expect(makeCopyRefusal(long, false, 10, '480p')).not.toBeNull()
    const fits = '가'.repeat(35) + '.mp4'
    expect(new TextEncoder().encode(companionName(fits, '480p', 1)).length).toBeLessThanOrEqual(LITE_MAX_NAME_BYTES)
  })

  it('tells current, stale and orphan copies apart', () => {
    const name = companionName('a.mp4', '480p', 1000)
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 1000, modTimeMs: 1000 })).toBe('current')
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 999 })).toBe('stale')
    expect(companionStanding({ name, modTimeMs: 5000 }, null)).toBe('orphan')
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 1000, modTimeMs: 5000 + 10 * 60_000 })).toBe('stale')
    // clock slack: a modified time a minute after the copy is not yet a different file
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 1000, modTimeMs: 5000 + 60_000 }, 10_000_000)).toBe('current')
    // a source dated far in the future (a camera clock set wrong) is not taken for a later replacement
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 1000, modTimeMs: 9_999_999_999_000 }, 10_000_000)).toBe('current')
    // a source written later than the copy, and not in the future, is a replacement
    expect(companionStanding({ name, modTimeMs: 5000 }, { size: 1000, modTimeMs: 5000 + 10 * 60_000 }, 10_000_000)).toBe('stale')
  })

  it('lists stale copies of a folder and hides all copies from the vault view', () => {
    const good = companionName('good.mp4', '480p', 100)
    const orphan = companionName('gone.mp4', '720p', 100)
    const stale = companionName('old.mp4', '480p', 100)
    const entries = [
      { name: 'good.mp4', isDir: false, size: 100 },
      { name: good, isDir: false, size: 20 },
      { name: orphan, isDir: false, size: 20 },
      { name: 'old.mp4', isDir: false, size: 250 },
      { name: stale, isDir: false, size: 20 },
      { name: 'other.mp4', isDir: false, size: 100 }
    ]
    expect(staleCompanionNames(entries).sort()).toEqual([orphan, stale].sort())
    expect(shownInVault(entries).map((e) => e.name)).toEqual(['good.mp4', 'old.mp4', 'other.mp4'])
    expect(companionNamesOfSource('good.mp4', entries)).toEqual([good])
    expect(renameCompanionPairs('good.mp4', '새 이름.mp4', entries)).toEqual([
      { fromName: good, toName: companionName('새 이름.mp4', '480p', 100) }
    ])
  })
})

describe('ffmpeg arguments', () => {
  it('picks a GPU encoder first (nvenc → qsv → amf), then libx264, then libopenh264, else nothing', () => {
    const table = ' V....D libx264              libx264 H.264\n V....D libopenh264          OpenH264 H.264\n'
    expect(chooseEncoder(table)).toBe('libx264')
    expect(chooseEncoder(' V....D libopenh264          OpenH264 H.264\n')).toBe('libopenh264')
    expect(chooseEncoder(' V....D mpeg4                MPEG-4 part 2\n')).toBeNull()
    const all =
      ' V....D h264_amf             AMD AMF H.264\n V..... h264_qsv             QSV H.264\n V....D h264_nvenc           NVENC H.264\n V....D libx264              libx264 H.264\n V....D libopenh264          OpenH264 H.264\n'
    expect(chooseEncoder(all)).toBe('h264_nvenc')
    expect(encoderCandidates(all)).toEqual(['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264', 'libopenh264'])
    expect(encoderCandidates(' V..... h264_qsv             QSV H.264\n V....D h264_amf             AMD AMF H.264\n')).toEqual([
      'h264_qsv',
      'h264_amf'
    ])
    expect(chooseEncoder(' V..... h264_qsv             QSV H.264\n V....D h264_amf             AMD AMF H.264\n')).toBe('h264_qsv')
    expect(isHardwareEncoder('h264_nvenc')).toBe(true)
    expect(isHardwareEncoder('h264_qsv')).toBe(true)
    expect(isHardwareEncoder('h264_amf')).toBe(true)
    expect(isHardwareEncoder('libx264')).toBe(false)
    expect(isHardwareEncoder('libopenh264')).toBe(false)
  })

  it('builds a fragmented MP4 that goes to stdout with metadata dropped', () => {
    const a = encodeArgs({ url: 'http://127.0.0.1:1/tok', quality: '720p', encoder: 'libopenh264' })
    expect(a[a.length - 1]).toBe('pipe:1')
    expect(a).toContain('+frag_keyframe+empty_moov+default_base_moof')
    expect(a[a.indexOf('-map_metadata') + 1]).toBe('-1')
    expect(a).toContain('libopenh264')
    expect(a).toContain('bitrate')
    expect(a).toContain('-threads')
    expect(a[a.indexOf('-b:a') + 1]).toBe('128k')
    expect(scaleFilter('720p')).toContain('min(1280\\,iw)')
    expect(scaleFilter('480p')).toContain('min(854\\,iw)')
    expect(scaleFilter('480p')).toContain('force_original_aspect_ratio=decrease')
    const b = encodeArgs({ url: 'http://127.0.0.1:1/tok', quality: '480p', encoder: 'libx264' })
    expect(b).toContain('libx264')
    expect(b).toContain('veryfast')
    expect(b).toContain('-threads')
    expect(b[b.indexOf('-threads') + 1]).toBe('0')
    for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf'] as const) {
      const args = encodeArgs({ url: 'http://127.0.0.1:1/tok', quality: '720p', encoder: enc })
      expect(args).toContain(enc)
      expect(args).toContain('1800k')
      expect(args).toContain('main')
      expect(args[args.length - 1]).toBe('pipe:1')
      expect(args).not.toContain('libx264')
    }
    expect(videoEncoderArgs('h264_nvenc', '480p')).toEqual(
      expect.arrayContaining(['-c:v', 'h264_nvenc', '-preset', 'p4'])
    )
  })

  it('probes an encoder with one tiny synthetic frame to nowhere (v13.22)', () => {
    for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264', 'libopenh264'] as const) {
      const args = probeArgs(enc)
      expect(args).toContain(enc)
      expect(args).toContain('lavfi')
      expect(args[args.length - 1]).toBe('-')
      expect(args[args.indexOf('-f') + 1]).toBe('lavfi')
      expect(args).toContain('null')
      expect(args).toContain('-frames:v')
      // no input URL, no output file: nothing read from the vault and nothing written to disk
      expect(args.join(' ')).not.toContain('http')
      expect(args.some((x) => x.endsWith('.mp4'))).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// A stand-in rclone rc (serve + uploadfile) and the vault's stat calls, in memory.
// ---------------------------------------------------------------------------------------------------------------------

type Uploaded = { dir: string; name: string; bytes: Buffer }

function makeFakeRc(o: {
  serveFs: string
  files: Map<string, Buffer>
  serveOverride?: (p: string) => Buffer | null
  /** A download that trickles (a chunk every `streamMs`), so a client can walk away while it is still under way. */
  streamMs?: number
  /** The upstream connection goes mid-body for these paths (headers and a few bytes, then a reset). */
  serveCut?: (p: string) => boolean
}) {
  const auth = 'Basic ' + Buffer.from('cv:secret').toString('base64')
  const uploads: Uploaded[] = []
  const aborted: string[] = []
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.headers.authorization !== auth) {
      res.statusCode = 401
      return void res.end()
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      // rc-serve path: /[<encoded fs>]/<vault path segments>
      const segs = u.pathname.split('/').filter((s) => s !== '')
      const fs = decodeURIComponent(segs[0] ?? '').replace(/^\[|\]$/g, '')
      if (fs !== `${o.serveFs}:`) {
        res.statusCode = 404
        return void res.end()
      }
      const vaultPath = segs.slice(1).map(decodeURIComponent).join('/')
      const bytes = o.serveOverride?.(vaultPath) ?? o.files.get(vaultPath) ?? null
      if (bytes === null) {
        res.statusCode = 404
        return void res.end()
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''))
      const a = range ? Number(range[1]) : 0
      const b = range && range[2] !== '' ? Math.min(bytes.length - 1, Number(range[2])) : bytes.length - 1
      if (a >= bytes.length || b < a) {
        res.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` })
        return void res.end()
      }
      const slice = bytes.subarray(a, b + 1)
      res.writeHead(range ? 206 : 200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length,
        ...(range ? { 'Content-Range': `bytes ${a}-${b}/${bytes.length}` } : {})
      })
      if (req.method === 'HEAD') return void res.end()
      if (o.serveCut?.(vaultPath)) {
        res.write(slice.subarray(0, Math.min(64, slice.length)))
        setTimeout(() => req.socket.destroy(), 5)
        return
      }
      if (o.streamMs !== undefined) {
        let off = 0
        let timer: NodeJS.Timeout | undefined
        res.on('close', () => clearTimeout(timer))
        const tick = (): void => {
          if (res.destroyed) return
          const end = Math.min(slice.length, off + 64 * 1024)
          res.write(slice.subarray(off, end))
          off = end
          if (off >= slice.length) res.end()
          else timer = setTimeout(tick, o.streamMs)
        }
        return void tick()
      }
      return void res.end(slice)
    }
    if (req.method === 'POST' && u.pathname === '/operations/uploadfile') {
      const dir = u.searchParams.get('remote') ?? ''
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('aborted', () => aborted.push(dir))
      req.on('close', () => {
        if (!req.complete) aborted.push(dir)
      })
      req.on('end', () => {
        if (!req.complete) return
        const body = Buffer.concat(chunks)
        const m = /boundary=([^;]+)/.exec(String(req.headers['content-type'] ?? ''))
        if (!m) {
          res.statusCode = 400
          return void res.end(JSON.stringify({ error: 'no boundary' }))
        }
        const boundary = m[1]
        const closing = Buffer.from(`\r\n--${boundary}--\r\n`)
        if (!body.subarray(body.length - closing.length).equals(closing)) {
          res.statusCode = 400
          return void res.end(JSON.stringify({ error: 'no closing boundary' }))
        }
        const headEnd = body.indexOf('\r\n\r\n')
        const headers = body.subarray(0, headEnd).toString('utf8')
        const fm = /filename\*=UTF-8''([^\r\n;]+)/.exec(headers)
        if (!fm) {
          res.statusCode = 400
          return void res.end(JSON.stringify({ error: 'no filename' }))
        }
        const name = decodeURIComponent(fm[1].replace(/%(?![0-9A-Fa-f]{2})/g, '%25'))
        const bytes = Buffer.from(body.subarray(headEnd + 4, body.length - closing.length))
        uploads.push({ dir, name, bytes })
        o.files.set(dir === '' ? name : `${dir}/${name}`, bytes)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{}')
      })
      return
    }
    res.statusCode = 404
    res.end()
  })
  return new Promise<{
    url: string
    auth: string
    uploads: Uploaded[]
    aborted: string[]
    stat: (fs: string, remote: string) => Promise<{ item: { Size: number; ModTime: string; IsDir: boolean } | null }>
    close: () => Promise<void>
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      resolve({
        url: `http://127.0.0.1:${port}`,
        auth,
        uploads,
        aborted,
        stat: async (fs, remote) => {
          if (fs !== `${o.serveFs}:`) return { item: null }
          const bytes = o.files.get(remote)
          if (bytes !== undefined) return { item: { Size: bytes.length, ModTime: new Date(1_700_000_000_000).toUTCString(), IsDir: false } }
          // A folder exists when it holds something.
          if ([...o.files.keys()].some((k) => k.startsWith(remote === '' ? '' : `${remote}/`))) {
            return { item: { Size: 0, ModTime: new Date(1_700_000_000_000).toUTCString(), IsDir: true } }
          }
          return { item: null }
        },
        close: () => new Promise<void>((r) => server.close(() => r()))
      })
    })
  })
}

describe('uploadStream', () => {
  it('streams a Korean file name as one multipart part and refuses a finish that says no', async () => {
    const files = new Map<string, Buffer>()
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    try {
      const { Readable } = await import('node:stream')
      const name = companionName('한글 영상.mp4', '480p', 1234)
      const up = await uploadStream({
        base: { url: fake.url, auth: fake.auth },
        fs: 'gcrypt:',
        remoteDir: '폴더',
        fileName: name,
        mime: 'video/mp4',
        source: Readable.from([Buffer.from('hello '), Buffer.from('world')]),
        signal: new AbortController().signal,
        beforeFinish: async () => null
      })
      expect(up.bytes).toBe(11)
      expect(fake.uploads).toHaveLength(1)
      expect(fake.uploads[0].dir).toBe('폴더')
      expect(fake.uploads[0].name).toBe(name)
      expect(fake.uploads[0].bytes.toString()).toBe('hello world')

      await expect(
        uploadStream({
          base: { url: fake.url, auth: fake.auth },
          fs: 'gcrypt:',
          remoteDir: '폴더',
          fileName: companionName('거부.mp4', '480p', 1),
          mime: 'video/mp4',
          source: Readable.from([Buffer.from('partial')]),
          signal: new AbortController().signal,
          beforeFinish: async () => 'no'
        })
      ).rejects.toThrow()
      expect(fake.uploads).toHaveLength(1)
    } finally {
      await fake.close()
    }
  })

  it('limits only the wait for rclone answer, not the encoding, and asks for streaming whatever the size', async () => {
    const { Readable } = await import('node:stream')
    let query = new URLSearchParams()
    let answers = true
    const server = http.createServer((req, res) => {
      query = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
      req.resume()
      req.on('end', () => {
        if (answers) res.end('{}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const slow = (): Promise<{ bytes: number }> =>
      uploadStream({
        base: { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, auth: 'x' },
        fs: 'gcrypt:',
        remoteDir: '',
        fileName: 'a.mp4',
        mime: 'video/mp4',
        source: Readable.from(
          (async function* () {
            for (let i = 0; i < 4; i++) {
              await new Promise((r) => setTimeout(r, 100))
              yield Buffer.from('x')
            }
          })()
        ),
        signal: new AbortController().signal,
        beforeFinish: async () => null,
        timeoutMs: 200
      })
    try {
      expect(await slow()).toEqual({ bytes: 4 })
      // rclone would otherwise store a part that was cut off below 100 KiB as a whole file
      expect(JSON.parse(query.get('_config') ?? '{}')).toEqual({ StreamingUploadCutoff: '0' })
      answers = false
      await expect(slow()).rejects.toThrow('no-answer')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

describe('LiteCopyService with a stand-in ffmpeg', () => {
  it('a video no encoder can convert does not give the encoders up for the next video', async () => {
    const files = new Map<string, Buffer>([
      ['깨진.mp4', Buffer.from('broken')],
      ['정상.mp4', Buffer.from('fine')]
    ])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const { PassThrough } = await import('node:stream')
    const used: string[] = []
    const ended = (code: number, out = ''): never => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: code, kill: () => true })
      child.stdout.on('end', () => child.emit('close', code))
      child.stdout.end(out)
      return child as never
    }
    const spawn: SpawnLike = (_cmd, args) => {
      if (args.includes('-encoders')) return ended(0, ' V....D h264_nvenc x\n V....D libx264 x\n')
      if (args.includes('lavfi')) return ended(0)
      used.push(args[args.indexOf('-c:v') + 1])
      return used.length <= 2 ? ended(1) : ended(0, 'copy')
    }
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      spawn
    })
    try {
      await expect(service.start({ path: '깨진.mp4', quality: '480p' })).rejects.toThrow('만들지 못했습니다')
      expect(fake.uploads).toHaveLength(0)
      expect(await service.unavailable()).toBeNull()
      expect((await service.start({ path: '정상.mp4', quality: '480p' })).bytes).toBe(4)
      expect(used).toEqual(['h264_nvenc', 'libx264', 'h264_nvenc'])
    } finally {
      service.close()
      await fake.close()
    }
  }, 30_000)
})

describe('LiteInputProxy', () => {
  it('forwards range reads to rclone with auth and reports a changed source', async () => {
    const files = new Map<string, Buffer>([['d/v.mp4', Buffer.from('0123456789')]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files, serveOverride: () => Buffer.from('0123456789abcdef') })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({
        serve: { url: fake.url, auth: fake.auth },
        fs: 'gcrypt:',
        vaultPath: 'd/v.mp4',
        size: 10
      })
      const r = await fetch(served.url, { headers: { Range: 'bytes=2-5' } })
      // the server now has 16 bytes: the proxy expected 10 → changed
      expect(r.status).toBe(409)
      expect(served.session.failure).toBe('changed')
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  })

  it('serves the listed size with the upstream range status', async () => {
    const files = new Map<string, Buffer>([['d/v.mp4', Buffer.from('0123456789')]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/v.mp4', size: 10 })
      const r = await fetch(served.url, { headers: { Range: 'bytes=2-5' } })
      expect(r.status).toBe(206)
      expect(await r.text()).toBe('2345')
      expect(r.headers.get('content-range')).toBe('bytes 2-5/10')
      expect(served.session.failure).toBeNull()
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  })

  // v13.20: the v13.19 failure (`stream 0, offset 0x20: partial file`). ffmpeg opens a new connection with another Range
  // for every seek and closes the old one while it is still downloading (e.g. after reading the first boxes of an MP4
  // whose moov atom is at the end). That client-side close is not a failure of the source: the session must stay
  // good for the next Range request (v13.19 marked it 'read' and answered 502).
  it('keeps the session usable after the client walks away from a download (ffmpeg seek)', async () => {
    const size = 3 * 1024 * 1024
    const body = Buffer.alloc(size)
    for (let i = 0; i < size; i++) body[i] = i % 251
    const files = new Map<string, Buffer>([['d/v.mp4', body]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files, streamMs: 2 })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/v.mp4', size })
      // First Range (as ffmpeg's probe): read a little, then close the connection mid-body.
      await new Promise<void>((resolve) => {
        const first = http.get(served.url, { headers: { Range: 'bytes=0-' } }, (res) => {
          res.once('data', () => {
            first.destroy()
            resolve()
          })
        })
        first.on('error', () => undefined)
      })
      await new Promise((r) => setTimeout(r, 120))
      expect(served.session.failure).toBeNull()
      // Next Range (the seek): still served, not 502.
      const r = await fetch(served.url, { headers: { Range: `bytes=${size - 1000}-` } })
      expect(r.status).toBe(206)
      expect(r.headers.get('content-range')).toBe(`bytes ${size - 1000}-${size - 1}/${size}`)
      const got = Buffer.from(await r.arrayBuffer())
      expect(got.length).toBe(1000)
      expect(got.equals(body.subarray(size - 1000))).toBe(true)
      expect(served.session.failure).toBeNull()
      expect(served.session.requests).toBe(2)
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  })

  it('passes a 416 for a range past the end through and stays usable', async () => {
    const files = new Map<string, Buffer>([['d/v.mp4', Buffer.from('0123456789')]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/v.mp4', size: 10 })
      const past = await fetch(served.url, { headers: { Range: 'bytes=10-' } })
      expect(past.status).toBe(416)
      expect(past.headers.get('content-range')).toBe('bytes */10')
      expect(served.session.failure).toBeNull()
      const ok = await fetch(served.url, { headers: { Range: 'bytes=2-5' } })
      expect(ok.status).toBe(206)
      expect(await ok.text()).toBe('2345')
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  })

  it('a source that breaks while the client is waiting still fails the session', async () => {
    const files = new Map<string, Buffer>([['d/v.mp4', Buffer.alloc(1024 * 1024, 7)]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files, serveCut: () => true })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/v.mp4', size: 1024 * 1024 })
      await expect(
        fetch(served.url, { headers: { Range: 'bytes=0-' } }).then((r) => r.arrayBuffer())
      ).rejects.toThrow()
      await new Promise((r) => setTimeout(r, 60))
      expect(served.session.failure).toBe('read')
      const again = await fetch(served.url, { headers: { Range: 'bytes=0-3' } })
      expect(again.status).toBe(502)
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  })

  it('parses Range headers, including suffix ranges and past-the-end ranges (v13.22)', () => {
    expect(parseRangeHeader(undefined, 100)).toBeNull()
    expect(parseRangeHeader('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(parseRangeHeader('bytes=90-', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRangeHeader('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRangeHeader('bytes=100-', 100)).toBe('invalid')
    expect(parseRangeHeader('bytes=20-10', 100)).toBe('invalid')
    expect(parseRangeHeader('items=0-1', 100)).toBe('invalid')
  })

  it('reads in bounded blocks, serves a range across a block boundary and answers a seek from the blocks kept (v13.22)', async () => {
    const size = 5 * LITE_PROXY_BLOCK + 123
    const body = Buffer.allocUnsafe(size)
    for (let i = 0; i < size; i++) body[i] = i % 251
    const files = new Map<string, Buffer>([['d/big.mp4', body]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/big.mp4', size })
      // HEAD is answered from the listed size without touching rclone
      const head = await fetch(served.url, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe(String(size))
      expect(served.session.bytes).toBe(0)
      // a range across the first block boundary comes back byte for byte
      const start = LITE_PROXY_BLOCK - 10
      const end = LITE_PROXY_BLOCK + 9
      const part = await fetch(served.url, { headers: { Range: `bytes=${start}-${end}` } })
      expect(part.status).toBe(206)
      expect(part.headers.get('content-range')).toBe(`bytes ${start}-${end}/${size}`)
      expect(Buffer.from(await part.arrayBuffer()).equals(body.subarray(start, end + 1))).toBe(true)
      // the whole file, with read-ahead blocks (LITE_PROXY_AHEAD) in one rclone range per run: each byte read once
      expect(LITE_PROXY_AHEAD).toBeGreaterThanOrEqual(1)
      const whole = await fetch(served.url, { headers: { Range: 'bytes=0-' } })
      expect(whole.status).toBe(206)
      expect(Buffer.from(await whole.arrayBuffer()).equals(body)).toBe(true)
      expect(served.session.failure).toBeNull()
      expect(served.session.bytes).toBe(size)
      // the blocks are still in memory: a seek back to the start and a suffix range at the end read nothing new
      const bytesAfterWhole = served.session.bytes
      const again = await fetch(served.url, { headers: { Range: 'bytes=0-99' } })
      expect((await again.arrayBuffer()).byteLength).toBe(100)
      expect(served.session.bytes).toBe(bytesAfterWhole)
      const tail = await fetch(served.url, { headers: { Range: 'bytes=-50' } })
      expect(tail.status).toBe(206)
      expect(tail.headers.get('content-range')).toBe(`bytes ${size - 50}-${size - 1}/${size}`)
      expect(Buffer.from(await tail.arrayBuffer()).equals(body.subarray(size - 50))).toBe(true)
      expect(served.session.bytes).toBe(bytesAfterWhole)
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  }, 30_000)

  it('keeps memory bounded: the least recently read blocks fall out and are read again only when asked (v13.22)', async () => {
    const blocks = LITE_PROXY_MAX_BLOCKS + 3
    const size = blocks * LITE_PROXY_BLOCK - 7
    const body = Buffer.alloc(size, 0x5a)
    const files = new Map<string, Buffer>([['d/long.mp4', body]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const proxy = new LiteInputProxy()
    try {
      const served = await proxy.add({ serve: { url: fake.url, auth: fake.auth }, fs: 'gcrypt:', vaultPath: 'd/long.mp4', size })
      const whole = await fetch(served.url, { headers: { Range: 'bytes=0-' } })
      expect(whole.status).toBe(206)
      expect((await whole.arrayBuffer()).byteLength).toBe(size)
      const afterWhole = served.session.bytes
      expect(afterWhole).toBeGreaterThanOrEqual(size)
      // the first block was evicted: asking for it reads it again
      const early = await fetch(served.url, { headers: { Range: 'bytes=0-9' } })
      expect(early.status).toBe(206)
      expect((await early.arrayBuffer()).byteLength).toBe(10)
      expect(served.session.bytes).toBeGreaterThan(afterWhole)
      // let the read-ahead blocks of that refetch finish arriving, then the tail block is still held (no new read)
      await new Promise((r) => setTimeout(r, 150))
      const afterEarly = served.session.bytes
      const tail = await fetch(served.url, { headers: { Range: `bytes=${size - 10}-` } })
      expect(tail.status).toBe(206)
      expect((await tail.arrayBuffer()).byteLength).toBe(10)
      expect(served.session.bytes).toBe(afterEarly)
      served.remove()
    } finally {
      proxy.close()
      await fake.close()
    }
  }, 30_000)
})

const topLevelBoxes = (b: Buffer): { type: string; at: number }[] => {
  const out: { type: string; at: number }[] = []
  let pos = 0
  while (pos + 8 <= b.length) {
    let size = b.readUInt32BE(pos)
    const type = b.toString('latin1', pos + 4, pos + 8)
    if (size === 1 && pos + 16 <= b.length) size = Number(b.readBigUInt64BE(pos + 8))
    if (size === 0) size = b.length - pos
    if (size < 8 || pos + size > b.length) break
    out.push({ type, at: pos })
    pos += size
  }
  return out
}

describe.skipIf(FFMPEG === null)('LiteCopyService with real ffmpeg', () => {
  let dir = ''
  let src: Buffer
  const SRC_NAME = '테스트 영상.mp4'
  const SRC_PATH = `가족/${SRC_NAME}`

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'cv-lite-test-'))
    const out = path.join(dir, 'src.mp4')
    const r = spawnSync(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '2',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', out
      ],
      { encoding: 'utf8' }
    )
    if (r.status !== 0) throw new Error(r.stderr)
    src = readFileSync(out)
  })

  afterAll(() => {
    if (dir !== '') rmSync(dir, { recursive: true, force: true })
  })

  it('encodes 480p straight into rclone uploadfile with no file written beside it', async () => {
    const files = new Map<string, Buffer>([[SRC_PATH, src]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false
    })
    try {
      const before = new Set(readdirSync(os.tmpdir()))
      let lastProgress = 0
      const res = await service.start({ path: SRC_PATH, quality: '480p' as LiteQuality, onProgress: (n) => (lastProgress = n) })
      const expected = companionName(SRC_NAME, '480p', src.length)
      expect(res.companionPath).toBe(`가족/${expected}`)
      expect(res.companionName).toBe(expected)
      expect(res.bytes).toBeGreaterThan(1000)
      expect(lastProgress).toBe(res.bytes)
      expect(fake.uploads).toHaveLength(1)
      expect(fake.uploads[0].dir).toBe('가족')
      expect(fake.uploads[0].name).toBe(expected)
      const out = fake.uploads[0].bytes
      const boxes = topLevelBoxes(out)
      const moov = boxes.find((b) => b.type === 'moov')
      const mdat = boxes.find((b) => b.type === 'mdat')
      expect(moov).toBeDefined()
      expect(mdat).toBeDefined()
      // moov at the front: playable while it downloads (what faststart does to a file)
      expect((moov as { at: number }).at).toBeLessThan((mdat as { at: number }).at)

      // ffprobe reads the streamed copy: H.264, 480p keeping the aspect, AAC
      const probeFile = path.join(dir, 'probe.mp4')
      writeFileSync(probeFile, out)
      const probe = spawnSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height', '-show_entries', 'format_tags', '-of', 'json', probeFile],
        { encoding: 'utf8' }
      )
      const j = JSON.parse(probe.stdout) as {
        streams: { codec_type: string; codec_name: string; width?: number; height?: number }[]
        format: { tags?: Record<string, string> }
      }
      const v = j.streams.find((s) => s.codec_type === 'video')
      expect(v?.codec_name).toBe('h264')
      expect(v?.width).toBe(640)
      expect(v?.height).toBe(360)
      expect(j.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac')).toBe(true)
      // no camera / location metadata came along: only the muxer's own brand and encoder tags
      expect(Object.keys(j.format.tags ?? {}).sort()).toEqual(['compatible_brands', 'encoder', 'major_brand', 'minor_version'])
      // nothing new in the temp folder (the copy never was a file)
      const added = readdirSync(os.tmpdir()).filter((n) => !before.has(n) && !n.startsWith('cv-lite-test-'))
      expect(added, added.join(', ')).toEqual([])
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  it('uploads nothing when the source changed after it was listed', async () => {
    const files = new Map<string, Buffer>([[SRC_PATH, src]])
    const fake = await makeFakeRc({
      serveFs: 'gcrypt',
      files,
      // rclone now answers with another total size: the file is not the one listed
      serveOverride: () => Buffer.concat([src, Buffer.from('x')])
    })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      proxy: new LiteInputProxy()
    })
    try {
      await expect(service.start({ path: SRC_PATH, quality: '480p' })).rejects.toThrow(LITE_TEXT.changed)
      expect(fake.uploads).toHaveLength(0)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  it('a cancelled job leaves no object behind', async () => {
    const files = new Map<string, Buffer>([[SRC_PATH, src]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      proxy: new LiteInputProxy()
    })
    try {
      const ac = new AbortController()
      ac.abort()
      await expect(service.start({ path: SRC_PATH, quality: '720p', signal: ac.signal })).rejects.toThrow(LITE_TEXT.cancelled)
      expect(fake.uploads).toHaveLength(0)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  it('refuses what is not a video and what rclone does not have', async () => {
    const files = new Map<string, Buffer>([['가족/사진.jpg', Buffer.from('x')]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      proxy: new LiteInputProxy()
    })
    try {
      await expect(service.start({ path: '가족/사진.jpg', quality: '480p' })).rejects.toThrow('동영상 파일만')
      await expect(service.start({ path: '가족/없음.mp4', quality: '480p' })).rejects.toThrow(LITE_TEXT.missing)
      expect(fake.uploads).toHaveLength(0)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  const realSpawn: SpawnLike = (cmd, args, o) => nodeSpawn(cmd, [...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }) as never

  it('probes encoders and uses a working one automatically (v13.22)', async () => {
    // In this environment the GPU encoders are listed by ffmpeg but do not open (no driver): the probe must pick
    // libx264 instead of failing the copy.
    const files = new Map<string, Buffer>([[SRC_PATH, src]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false
    })
    try {
      expect(await service.unavailable()).toBeNull()
      const res = await service.start({ path: SRC_PATH, quality: '480p' as LiteQuality })
      expect(res.bytes).toBeGreaterThan(1000)
      expect(fake.uploads).toHaveLength(1)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  it('encodes a longer 720p video whose moov atom is at the end (ffmpeg seeks through the block proxy) (v13.22)', async () => {
    const big = path.join(dir, 'long.mp4')
    const made = spawnSync(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '10',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', big
      ],
      { encoding: 'utf8' }
    )
    expect(made.status).toBe(0)
    const longSrc = readFileSync(big)
    // what a camera writes: the index (moov) sits after the video data, so ffmpeg must seek
    expect(longSrc.indexOf(Buffer.from('moov'))).toBeGreaterThan(longSrc.length / 2)
    expect(longSrc.length).toBeGreaterThan(1024 * 1024)
    const files = new Map<string, Buffer>([['가족/long.mp4', longSrc]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false
    })
    try {
      const res = await service.start({ path: '가족/long.mp4', quality: '480p' as LiteQuality })
      expect(res.companionPath).toBe(`가족/${companionName('long.mp4', '480p', longSrc.length)}`)
      expect(fake.uploads).toHaveLength(1)
      expect(fake.uploads[0].bytes.length).toBeGreaterThan(10_000)
    } finally {
      service.close()
      await fake.close()
    }
  }, 120_000)

  it('falls back to the next encoder when a GPU encoder fails at run time, uploading only the good copy (v13.22)', async () => {
    const files = new Map<string, Buffer>([[SRC_PATH, src]])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    let nvencEncodes = 0
    let nvencProbed = false
    const spawn: SpawnLike = (cmd, args, o) => {
      const a = [...args]
      if (a.includes('h264_nvenc')) {
        if (a.includes('lavfi')) {
          // Pretend the probe succeeds (a GPU encoder that opens for one tiny frame)...
          nvencProbed = true
          return nodeSpawn(process.execPath, ['-e', ''], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }) as never
        }
        // ...then fails on the real video, like a driver that gives up mid-run.
        nvencEncodes++
        return nodeSpawn(process.execPath, ['-e', 'process.exit(1)'], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }) as never
      }
      return realSpawn(cmd, a, o)
    }
    const logs: string[] = []
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      spawn,
      log: (line) => logs.push(line)
    })
    try {
      const res = await service.start({ path: SRC_PATH, quality: '480p' as LiteQuality })
      expect(nvencProbed).toBe(true)
      expect(nvencEncodes).toBe(1)
      expect(res.companionPath).toBe(`가족/${companionName(SRC_NAME, '480p', src.length)}`)
      expect(res.bytes).toBeGreaterThan(1000)
      // only the software retry reached Drive: the failed attempt wrote no object
      expect(fake.uploads).toHaveLength(1)
      expect(fake.uploads[0].name).toBe(companionName(SRC_NAME, '480p', src.length))
      expect(logs.some((l) => l.includes('h264_nvenc') && l.includes('다시 시도'))).toBe(true)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)

  it('encodes up to two copies at once and uploads both (v13.22)', async () => {
    const OTHER = '가족/둘째.mp4'
    const files = new Map<string, Buffer>([
      [SRC_PATH, src],
      [OTHER, src]
    ])
    const fake = await makeFakeRc({ serveFs: 'gcrypt', files })
    let active = 0
    let maxActive = 0
    const spawn: SpawnLike = (cmd, args, o) => {
      const a = [...args]
      if (a[a.length - 1] !== 'pipe:1') return realSpawn(cmd, a, o)
      const child = nodeSpawn(cmd, a, { ...o, stdio: ['ignore', 'pipe', 'pipe'] })
      active++
      maxActive = Math.max(maxActive, active)
      child.on('close', () => {
        active--
      })
      return child as never
    }
    const service = new LiteCopyService({
      rc: ((p: string, params: Record<string, unknown>) => fake.stat(String(params.fs), String(params.remote))) as never,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url: fake.url, auth: fake.auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      spawn,
      concurrency: LITE_COPY_CONCURRENCY
    })
    try {
      expect(LITE_COPY_CONCURRENCY).toBe(2)
      const [a, b] = await Promise.all([
        service.start({ path: SRC_PATH, quality: '480p' as LiteQuality }),
        service.start({ path: OTHER, quality: '480p' as LiteQuality })
      ])
      expect(maxActive).toBe(2)
      expect(fake.uploads).toHaveLength(2)
      expect(new Set([a.companionName, b.companionName]).size).toBe(2)
    } finally {
      service.close()
      await fake.close()
    }
  }, 60_000)
})

describe('companion lifecycle', () => {
  const entry = (name: string, size = 20): LiteFolderEntry => ({ name, isDir: false, size })
  const source = { name: 'v.mp4', isDir: false, size: 1000 }

  it('removes the copies of a deleted file, and none for a folder', async () => {
    const c480 = companionName('v.mp4', '480p', 1000)
    const c720 = companionName('v.mp4', '720p', 1000)
    const other = companionName('w.mp4', '480p', 500)
    const listing = [source, entry(c480), entry(c720), entry(other)]
    const deleted: string[] = []
    const ops: CompanionOps = {
      listFolder: async () => listing,
      deleteFile: async (p) => void deleted.push(p),
      moveFile: async () => undefined
    }
    expect((await removeCompanionsAfterDelete(ops, 'dir/v.mp4', false)).sort()).toEqual([`dir/${c480}`, `dir/${c720}`].sort())
    expect(deleted.sort()).toEqual([`dir/${c480}`, `dir/${c720}`].sort())
    expect(await removeCompanionsAfterDelete(ops, 'dir', true)).toEqual([])
  })

  it('keeps going when one delete fails', async () => {
    const c480 = companionName('v.mp4', '480p', 1000)
    const c720 = companionName('v.mp4', '720p', 1000)
    const errors: string[] = []
    const ops: CompanionOps = {
      listFolder: async () => [source, entry(c480), entry(c720)],
      deleteFile: async (p) => {
        if (p.endsWith(c480)) throw new Error('no')
      },
      moveFile: async () => undefined,
      onError: (op) => void errors.push(op)
    }
    expect(await removeCompanionsAfterDelete(ops, 'v.mp4', false)).toEqual([c720])
    expect(errors).toEqual(['delete'])
  })

  it('renames and moves copies beside their renamed original', async () => {
    const c480 = companionName('v.mp4', '480p', 1000)
    const before = [source, entry(c480)]
    const moved: { from: string; to: string }[] = []
    const ops: CompanionOps = {
      listFolder: async (d) => (d === 'a' ? before : []),
      deleteFile: async () => undefined,
      moveFile: async (from, to) => void moved.push({ from, to })
    }
    const res = await moveCompanionsAfterMove(ops, 'a/v.mp4', 'a/새.mp4', before, false)
    const to = companionName('새.mp4', '480p', 1000)
    expect(res).toEqual([{ from: `a/${c480}`, to: `a/${to}` }])
    expect(moved).toEqual([{ from: `a/${c480}`, to: `a/${to}` }])

    // to another folder, same name
    const moved2: { from: string; to: string }[] = []
    const ops2: CompanionOps = {
      listFolder: async () => [],
      deleteFile: async () => undefined,
      moveFile: async (from, to) => void moved2.push({ from, to })
    }
    expect(await moveCompanionsAfterMove(ops2, 'a/v.mp4', 'b/v.mp4', before, false)).toEqual([{ from: `a/${c480}`, to: `b/${c480}` }])
    expect(moved2).toEqual([{ from: `a/${c480}`, to: `b/${c480}` }])
    // a folder carries its copies itself
    expect(await moveCompanionsAfterMove(ops2, 'a', 'b', before, true)).toEqual([])
  })

  it('replaces a copy already at the destination and reports failures without throwing', async () => {
    const c480 = companionName('v.mp4', '480p', 1000)
    const before = [entry(c480)]
    const order: string[] = []
    const destName = companionName('w.mp4', '480p', 1000)
    const ops: CompanionOps = {
      listFolder: async () => [entry(destName)],
      deleteFile: async (p) => void order.push(`delete:${p}`),
      moveFile: async (f, t) => void order.push(`move:${f}->${t}`)
    }
    await moveCompanionsAfterMove(ops, 'v.mp4', 'w.mp4', before, false)
    expect(order).toEqual([`delete:${destName}`, `move:${c480}->${destName}`])

    const errors: string[] = []
    const failing: CompanionOps = {
      listFolder: async () => [],
      deleteFile: async () => undefined,
      moveFile: async () => {
        throw new Error('taken')
      },
      onError: (op) => void errors.push(op)
    }
    expect(await moveCompanionsAfterMove(failing, 'v.mp4', 'w.mp4', before, false)).toEqual([])
    expect(errors).toEqual(['move'])
  })
})

describe('linked companion removal (v13.21)', () => {
  const entry = (name: string, size = 20): LiteFolderEntry => ({ name, isDir: false, size })
  const aC480 = companionName('a.mp4', '480p', 1000)
  const bC480 = companionName('b.mp4', '480p', 2000)
  const rootC480 = companionName('root.mp4', '480p', 1000)
  const rootC720 = companionName('root.mp4', '720p', 1000)
  const otherC = companionName('other.mp4', '480p', 500)
  const listings: Record<string, LiteFolderEntry[]> = {
    '': [entry('root.mp4', 1000), entry(rootC480), entry(rootC720), entry('other.mp4', 500), entry(otherC)],
    '가족': [entry('a.mp4', 1000), entry(aC480), entry('b.mp4', 2000), entry(bC480), entry('사진.jpg', 100)]
  }
  const sorted = (xs: string[]): string[] => [...xs].sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }))
  const ops = (asked: string[], deleted: string[], fail: string[] = [], errors: string[] = []): CompanionOps => ({
    listFolder: async (dir) => {
      asked.push(dir)
      const list = listings[dir]
      if (list === undefined) throw new Error('no such folder')
      return list
    },
    deleteFile: async (p) => {
      if (fail.some((f) => p.endsWith(f))) throw new Error('boom')
      deleted.push(p)
    },
    moveFile: async () => undefined,
    onError: (op) => void errors.push(op)
  })

  it('tells a video source from a copy, a picture and a folder', () => {
    expect(isLiteSourceName('clip.mov', false)).toBe(true)
    expect(isLiteSourceName('clip.mp4', true)).toBe(false)
    expect(isLiteSourceName('photo.jpg', false)).toBe(false)
    expect(isLiteSourceName(companionName('clip.mp4', '480p', 100), false)).toBe(false)
  })

  it('finds only the copies of the picked videos in their own folders (480p and 720p), each folder listed once', async () => {
    const asked: string[] = []
    const scan = await linkedCompanionPaths(ops(asked, []), ['가족/a.mp4', '가족/a.mp4', 'root.mp4', 'other.mp4'])
    expect(sorted(scan.paths)).toEqual(sorted([`가족/${aC480}`, rootC480, rootC720, otherC]))
    expect(asked.filter((d) => d === '가족')).toHaveLength(1)
    expect(asked.filter((d) => d === '')).toHaveLength(1)
    expect(scan.listErrors).toBe(0)
    // b.mp4's copy and the pictures are in the same folder but not of a picked video
    expect(scan.paths).not.toContain(`가족/${bC480}`)
  })

  it('ignores folders, pictures, non-video names and copies handed in as sources', async () => {
    const scan = await linkedCompanionPaths(ops([], []), ['가족/사진.jpg', `가족/${aC480}`, '', '가족'])
    expect(scan).toEqual({ paths: [], listErrors: 0 })
  })

  it('removes only the linked copies: an original, a copy of another video and the rest of the folder stay', async () => {
    const asked: string[] = []
    const deleted: string[] = []
    const res = await removeLinkedCompanions(ops(asked, deleted), ['가족/a.mp4', '가족/b.mp4', 'root.mp4'])
    const want = sorted([`가족/${aC480}`, `가족/${bC480}`, rootC480, rootC720])
    expect(sorted(res.removed)).toEqual(want)
    expect(sorted(deleted)).toEqual(want)
    expect(res.failed).toEqual([])
    expect(deleted).not.toContain('가족/a.mp4')
    expect(deleted).not.toContain('가족/b.mp4')
    expect(deleted).not.toContain('root.mp4')
    expect(deleted).not.toContain('other.mp4')
    expect(deleted).not.toContain(otherC)
    expect(deleted).not.toContain('가족/사진.jpg')
  })

  it('keeps going when one delete fails, and counts a folder that could not be listed', async () => {
    const deleted: string[] = []
    const errors: string[] = []
    const res = await removeLinkedCompanions(ops([], deleted, [rootC480], errors), ['missing-folder/a.mp4', 'root.mp4'])
    expect(res.removed).toEqual([rootC720])
    expect(deleted).toEqual([rootC720])
    expect(res.failed.map((f) => f.path)).toEqual([rootC480])
    expect(res.listErrors).toBe(1)
    expect(errors).toEqual(['list', 'delete'])
    expect(LITE_CLEAN_TEXT.cancelled).toContain('취소')
  })
})

describe('vault menu', () => {
  const baseCtx = { mounted: true, received: false, starred: 'none', targets: [{ id: 'top', label: '맨 위' }] } as const

  it('offers a lightweight copy submenu to one video (the qualities whose copy name fits)', async () => {
    const { menuFor, menuChoice } = await import('../src/renderer/src/screens/browserMenu')
    const { menuChoicesOk } = await import('../src/shared/menuChoices')
    const ctx = baseCtx
    const m = menuFor([{ name: 'clip.mov', isDir: false, size: 1000 }], ctx)
    const line = m.find((e) => e.id === 'liteCopy')
    expect(line?.label).toBe('경량 사본 만들기')
    expect(line?.enabled).toBe(true)
    expect(line?.submenu?.map((s) => s.id)).toEqual(['liteCopy:480p', 'liteCopy:720p'])
    expect(menuChoicesOk(m)).toBe(true)
    expect(menuChoice('liteCopy:720p')).toEqual({ action: 'liteCopy', arg: '720p' })
    // a picture, a copy itself, and a video without its size (not known to the menu) get no line
    expect(menuFor([{ name: 'photo.jpg', isDir: false, size: 1000 }], ctx).some((e) => e.id === 'liteCopy')).toBe(false)
    expect(menuFor([{ name: companionName('clip.mp4', '480p', 1000), isDir: false, size: 1000 }], ctx).some((e) => e.id === 'liteCopy')).toBe(false)
    expect(menuFor([{ name: 'clip.mp4', isDir: false }], ctx).some((e) => e.id === 'liteCopy')).toBe(false)
  })

  it('offers a lightweight copy submenu to a folder and to several videos or folders (v13.24)', async () => {
    const { LITE_COPY, LITE_COPY_BUSY, menuChoice, menuFor } = await import('../src/renderer/src/screens/browserMenu')
    const { menuChoicesOk } = await import('../src/shared/menuChoices')
    const ctx = baseCtx
    const sub = (m: { id: string; submenu?: { id: string; enabled: boolean }[] }[]) => m.find((e) => e.id === 'liteCopy')?.submenu?.map((s) => s.id)
    // one folder: the batch scans everything below it
    expect(sub(menuFor([{ name: '가족', isDir: true, size: 0 }], ctx))).toEqual(['liteCopy:480p', 'liteCopy:720p'])
    // several videos: only the picked videos are converted by the batch
    const videos = menuFor([{ name: 'a.mp4', isDir: false, size: 1 }, { name: 'b.mov', isDir: false, size: 2 }], ctx)
    expect(sub(videos)).toEqual(['liteCopy:480p', 'liteCopy:720p'])
    expect(videos.find((e) => e.id === 'liteCopy')?.label).toBe(LITE_COPY)
    expect(menuChoicesOk(videos)).toBe(true)
    // a folder among other picked rows (a picture next to it) still offers it
    const mixed = menuFor([{ name: '가족', isDir: true, size: 0 }, { name: 'photo.jpg', isDir: false, size: 10 }], ctx)
    expect(sub(mixed)).toEqual(['liteCopy:480p', 'liteCopy:720p'])
    expect(menuChoicesOk(mixed)).toBe(true)
    // several rows with no video and no folder: no line
    expect(menuFor([{ name: 'photo.jpg', isDir: false, size: 10 }, { name: 'note.txt', isDir: false, size: 5 }], ctx).some((e) => e.id === 'liteCopy')).toBe(false)
    expect(menuFor([{ name: companionName('a.mp4', '480p', 1), isDir: false, size: 1 }], ctx).some((e) => e.id === 'liteCopy')).toBe(false)
    // while a batch runs the line is shown disabled with a note, for one video and for several rows
    const busyCtx = { ...baseCtx, liteRunning: true }
    for (const picked of [
      [{ name: 'clip.mov', isDir: false, size: 1000 }],
      [{ name: 'a.mp4', isDir: false, size: 1 }, { name: 'b.mp4', isDir: false, size: 1 }],
      [{ name: '가족', isDir: true, size: 0 }]
    ]) {
      const m = menuFor(picked, busyCtx)
      const line = m.find((e) => e.id === 'liteCopy')
      expect(line?.label).toBe(LITE_COPY_BUSY)
      expect(line?.enabled).toBe(false)
      expect(line?.submenu?.every((s) => !s.enabled)).toBe(true)
      // the batch still starts from the returned id when it is enabled again
      expect(menuChoice('liteCopy:480p')).toEqual({ action: 'liteCopy', arg: '480p' })
      expect(menuChoicesOk(m)).toBe(true)
    }
  })

  it('offers 경량 사본 지우기 only when the folders really have copies (one video or several)', async () => {
    const { menuFor, menuChoice } = await import('../src/renderer/src/screens/browserMenu')
    const { menuChoicesOk } = await import('../src/shared/menuChoices')
    const base = { mounted: true, received: false, starred: 'none', targets: [{ id: 'top', label: '맨 위' }] } as const
    const ctx = { ...base, liteCopies: 2 }
    const one = menuFor([{ name: 'clip.mov', isDir: false, size: 1000 }], ctx)
    const line = one.find((e) => e.id === 'liteDelete')
    expect(line?.label).toBe('경량 사본 지우기')
    expect(line?.enabled).toBe(true)
    expect(menuChoicesOk(one)).toBe(true)
    expect(menuChoice('liteDelete')).toEqual({ action: 'liteDelete', arg: null })
    const many = menuFor([{ name: 'a.mp4', isDir: false, size: 1 }, { name: 'b.mp4', isDir: false, size: 1 }], ctx)
    expect(many.some((e) => e.id === 'liteDelete')).toBe(true)
    expect(many.some((e) => e.id === 'liteCopy')).toBe(true)
    expect(menuChoicesOk(many)).toBe(true)
    // no copies in the folders (0, or never asked): the line is not there, for one video and for several
    for (const c of [{ ...base, liteCopies: 0 }, base]) {
      expect(menuFor([{ name: 'clip.mov', isDir: false, size: 1000 }], c).some((e) => e.id === 'liteDelete')).toBe(false)
      expect(menuFor([{ name: 'a.mp4', isDir: false, size: 1 }, { name: 'b.mp4', isDir: false, size: 1 }], c).some((e) => e.id === 'liteDelete')).toBe(false)
    }
  })
})

// Keep the URL helper referenced: the fake rc serves rclone's own --rc-serve path shape.
void servePath
