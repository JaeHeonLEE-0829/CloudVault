// Video thumbnails by ffmpeg from ranged reads (v13.12): the block session, the local server, the ffmpeg runs, and (when
// build/ffmpeg/ffmpeg.exe is there) the whole of it against a real ffmpeg and a video made on the spot.
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, describe, expect, it } from 'vitest'
import {
  RangeSession,
  VIDEO_BLOCK,
  VIDEO_HEAD_BLOCKS,
  VIDEO_SPAN_BLOCKS,
  VIDEO_TAIL_BLOCKS,
  VideoProxy,
  createVideoMaker,
  ffmpegPath,
  frameArgs,
  frameAt,
  parseProbe,
  probeArgs,
  type RangeAnswer,
  type RangeRead,
  type SpawnLike,
  type VideoChild
} from '../src/main/vault/videoThumb'

const MB = 1024 * 1024
const FFMPEG = path.join(__dirname, '..', 'build', 'ffmpeg', 'ffmpeg.exe')
const live = new AbortController().signal

/** A file of `size` bytes whose every byte is its position mod 251, read through a recording `read`. */
function memoryFile(size: number, over: Partial<{ length: number | null; fail: (start: number) => RangeAnswer | null }> = {}) {
  const calls: Array<[number, number]> = []
  const read: RangeRead = async (_p, start, end) => {
    calls.push([start, end])
    const f = over.fail?.(start)
    if (f) return f
    const bytes = new Uint8Array(end - start + 1)
    for (let i = 0; i < bytes.length; i++) bytes[i] = (start + i) % 251
    return { ok: true, bytes, length: over.length === undefined ? size : over.length }
  }
  return { read, calls }
}

describe('RangeSession', () => {
  it('prefetches the start and the end at once, in two calls', async () => {
    const f = memoryFile(20 * MB)
    const s = new RangeSession('a/b.mp4', 20 * MB, f.read, live)
    s.prefetch()
    await Promise.all([s.block(0), s.block(19)])
    expect(f.calls).toEqual([
      [0, VIDEO_HEAD_BLOCKS * MB - 1],
      [(20 - VIDEO_TAIL_BLOCKS) * MB, 20 * MB - 1]
    ])
    expect((await s.block(3))[0]).toBe((3 * MB) % 251)
  })

  it('reads a block that is not there with the VIDEO_SPAN_BLOCKS - 1 after it, and each block once', async () => {
    const f = memoryFile(40 * MB)
    const s = new RangeSession('a.mp4', 40 * MB, f.read, live)
    for (let i = 10; i < 10 + 2 * VIDEO_SPAN_BLOCKS; i++) await s.block(i)
    await s.block(10)
    expect(f.calls).toEqual([
      [10 * MB, (10 + VIDEO_SPAN_BLOCKS) * MB - 1],
      [(10 + VIDEO_SPAN_BLOCKS) * MB, (10 + 2 * VIDEO_SPAN_BLOCKS) * MB - 1]
    ])
  })

  it('a file shorter than the prefetch is read whole, its last block short', async () => {
    const size = (VIDEO_HEAD_BLOCKS - 1) * MB + 5
    const f = memoryFile(size)
    const s = new RangeSession('a.mp4', size, f.read, live)
    s.prefetch()
    expect(f.calls).toEqual([[0, size - 1]])
    expect((await s.block(VIDEO_HEAD_BLOCKS - 1)).length).toBe(5)
  })

  it('a refused read, a changed file, a short answer and the byte limit fail every block after it', async () => {
    const refused = new RangeSession('a', 10 * MB, memoryFile(10 * MB, { fail: () => ({ ok: false, refused: true, why: 'x' }) }).read, live)
    await expect(refused.block(0)).rejects.toThrow('refused')
    expect(refused.failure).toBe('refused')
    await expect(refused.block(7)).rejects.toThrow('refused')

    const changed = new RangeSession('a', 10 * MB, memoryFile(10 * MB, { length: 11 * MB }).read, live)
    await expect(changed.block(0)).rejects.toThrow('changed')

    const short = new RangeSession('a', 10 * MB, async () => ({ ok: true, bytes: new Uint8Array(5), length: 10 * MB }), live)
    await expect(short.block(0)).rejects.toThrow('read')

    const big = new RangeSession('a', 100 * MB, memoryFile(100 * MB).read, live, false, 2 * VIDEO_SPAN_BLOCKS * MB)
    await big.block(0)
    await big.block(10)
    await expect(big.block(20)).rejects.toThrow('big')
  })

  it('a prefetch whose blocks nobody asks for is no unhandled rejection', async () => {
    const s = new RangeSession('a', 10 * MB, memoryFile(10 * MB, { fail: () => ({ ok: false, refused: false, why: 'x' }) }).read, live)
    s.prefetch()
    await new Promise((r) => setTimeout(r, 20))
    expect(s.failure).toBe('read')
  })
})

function get(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

describe('VideoProxy', () => {
  const proxy = new VideoProxy()
  afterAll(() => proxy.close())

  it('serves ranges of the session, open ended ones too, and answers HEAD and a range past the end', async () => {
    const size = 5 * MB + 100
    const f = memoryFile(size)
    const { url, remove } = await proxy.add(new RangeSession('a.mp4', size, f.read, live))
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{36}$/)
    const mid = await get(url, { Range: `bytes=${MB - 10}-${MB + 9}` })
    expect(mid.status).toBe(206)
    expect(mid.headers['content-range']).toBe(`bytes ${MB - 10}-${MB + 9}/${size}`)
    expect(mid.body.length).toBe(20)
    expect(mid.body[0]).toBe((MB - 10) % 251)
    const open = await get(url, { Range: `bytes=${size - 300}-` })
    expect(open.status).toBe(206)
    expect(open.body.length).toBe(300)
    expect(open.body[299]).toBe((size - 1) % 251)
    const whole = await get(url)
    expect(whole.status).toBe(200)
    expect(whole.body.length).toBe(size)
    expect((await get(url, {}, 'HEAD')).headers['content-length']).toBe(String(size))
    expect((await get(url, { Range: `bytes=${size}-` })).status).toBe(416)
    remove()
    expect((await get(url)).status).toBe(404)
  })

  it('serves nothing but a session path: no other path, and no other method', async () => {
    const { url, remove } = await proxy.add(new RangeSession('a.mp4', MB, memoryFile(MB).read, live))
    const base = url.slice(0, url.lastIndexOf('/'))
    expect((await get(`${base}/`)).status).toBe(404)
    expect((await get(`${base}/nope`)).status).toBe(404)
    expect((await get(url, {}, 'POST')).status).toBe(404)
    remove()
  })

  it('a session that fails cuts the answer off instead of sending wrong bytes', async () => {
    const f = memoryFile(4 * MB, { fail: () => ({ ok: false, refused: true, why: 'x' }) })
    const { url, remove } = await proxy.add(new RangeSession('a.mp4', 4 * MB, f.read, live))
    await expect(get(url)).rejects.toBeTruthy()
    remove()
  })
})

describe('the ffmpeg runs', () => {
  it('reads the length and the picture stream from the probe text', () => {
    const text = `Input #0, mov,mp4, from 'x':\n  Duration: 00:01:30.50, start: 0.0, bitrate: 1000 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080\n  Stream #0:1: Audio: aac`
    expect(parseProbe(text)).toEqual({ duration: 90.5, hasVideo: true })
    expect(parseProbe('Duration: N/A\n  Stream #0:0: Audio: mp3')).toEqual({ duration: 0, hasVideo: false })
    expect(parseProbe('  Duration: 00:00:05.00\n  Stream #0:1: Video: mjpeg (attached pic), 300x300')).toEqual({ duration: 5, hasVideo: false })
  })

  it('takes the frame at a tenth of the length, 0 when it is not known', () => {
    expect(frameAt(90.5)).toBe(9.05)
    expect(frameAt(0)).toBe(0)
    expect(frameAt(Number.NaN)).toBe(0)
  })

  it('gives ffmpeg a local URL only, and no way to read anything else', () => {
    const p = probeArgs('http://127.0.0.1:1/t')
    expect(p).toContain('-nostdin')
    expect(p[p.indexOf('-protocol_whitelist') + 1]).toBe('http,tcp')
    const f = frameArgs('http://127.0.0.1:1/t', 9.05, 512)
    expect(f[f.indexOf('-ss') + 1]).toBe('9.05')
    expect(f.join(' ')).toContain('min(iw\\,512)')
    expect(f.join(' ')).toContain('-f image2pipe -c:v png -')
    expect(f.some((a) => /^[a-z]:\\/i.test(a))).toBe(false)
    // v13.13: bounded requests, a short probe, the key frame with its own time (else ffmpeg decodes on to the place)
    for (const a of [p, f]) expect(a[a.indexOf('-request_size') + 1]).toBe('262144')
    expect(f.indexOf('-noaccurate_seek')).toBeLessThan(f.indexOf('-i'))
    expect(f[f.indexOf('-fps_mode') + 1]).toBe('passthrough')
    const full = frameArgs('http://127.0.0.1:1/t', 9.05, 512, false)
    expect(full).not.toContain('-noaccurate_seek')
    expect(full).not.toContain('-probesize')
    expect(full).toContain('-protocol_whitelist')
  })

  it('finds ffmpeg in the resources of the installed app, in build/ffmpeg otherwise', () => {
    expect(ffmpegPath({ packaged: true, resourcesPath: 'R', appPath: 'A' })).toBe(path.join('R', 'ffmpeg', 'ffmpeg.exe'))
    expect(ffmpegPath({ packaged: false, resourcesPath: 'R', appPath: 'A' })).toBe(path.join('A', 'build', 'ffmpeg', 'ffmpeg.exe'))
  })
})

/** A fake ffmpeg: each run is answered by `script` from its arguments (stdout bytes, stderr text, exit code). */
function fakeSpawn(script: (args: readonly string[]) => { out?: Buffer; err?: string; code?: number }) {
  const runs: string[][] = []
  const spawn: SpawnLike = (_cmd, args) => {
    runs.push([...args])
    const child = new EventEmitter() as unknown as VideoChild
    const out = new PassThrough()
    const err = new PassThrough()
    ;(child as unknown as { stdout: PassThrough; stderr: PassThrough; kill: () => boolean; pid: undefined }).stdout = out
    ;(child as unknown as { stderr: PassThrough }).stderr = err
    ;(child as unknown as { kill: () => boolean }).kill = () => true
    setImmediate(() => {
      const r = script(args)
      if (r.out) out.write(r.out)
      if (r.err) err.write(r.err)
      out.end()
      err.end()
      setImmediate(() => child.emit('close', r.code ?? 0))
    })
    return child
  }
  return { spawn, runs }
}

const PROBE_OK = 'Duration: 00:01:40.00\n  Stream #0:0: Video: h264, 1280x720'
const PNG = Buffer.alloc(500, 7)
const item = { path: 'v/a.mp4', size: 3 * MB, modTime: '2026-12-12T00:00:00Z' }
const readOk = memoryFile(3 * MB).read

describe('createVideoMaker (fake ffmpeg)', () => {
  const opt = { maxPx: 512, signal: live }

  it('probes, then takes the frame at a tenth of the length', async () => {
    const f = fakeSpawn((args) => (args.includes('-frames:v') ? { out: PNG } : { err: PROBE_OK, code: 1 }))
    const m = createVideoMaker({ ffmpeg: 'ffmpeg.exe', read: readOk, spawn: f.spawn, verify: false })
    const r = await m.make(item, opt)
    expect(r.ok).toBe(true)
    expect(f.runs).toHaveLength(2)
    expect(f.runs[1][f.runs[1].indexOf('-ss') + 1]).toBe('10.00')
    m.close()
  })

  it('a frame that is not there at that place is tried the full way, then at the start', async () => {
    const f = fakeSpawn((args) => {
      if (!args.includes('-frames:v')) return { err: PROBE_OK, code: 1 }
      // The run at the start has no seek at all (v13.16).
      return !args.includes('-ss') ? { out: PNG } : { code: 1 }
    })
    const m = createVideoMaker({ ffmpeg: 'ffmpeg.exe', read: readOk, spawn: f.spawn, verify: false })
    expect((await m.make(item, opt)).ok).toBe(true)
    expect(f.runs).toHaveLength(4)
    expect(f.runs[1]).toContain('-noaccurate_seek')
    expect(f.runs[2]).not.toContain('-noaccurate_seek')
    expect(f.runs[2][f.runs[2].indexOf('-ss') + 1]).toBe('10.00')
    expect(f.runs[3]).not.toContain('-noaccurate_seek')
    m.close()
  })

  it('the quick run failing is followed by the full one at the same place', async () => {
    const f = fakeSpawn((args) => {
      if (!args.includes('-frames:v')) return { err: PROBE_OK, code: 1 }
      return args.includes('-noaccurate_seek') ? { code: 1 } : { out: PNG }
    })
    const m = createVideoMaker({ ffmpeg: 'ffmpeg.exe', read: readOk, spawn: f.spawn, verify: false })
    expect((await m.make(item, opt)).ok).toBe(true)
    expect(f.runs).toHaveLength(3)
    expect(f.runs[2]).not.toContain('-probesize')
    m.close()
  })

  it('no picture stream: novideo; no frame at all: noframe', async () => {
    const audio = fakeSpawn(() => ({ err: 'Duration: 00:00:10.00\n  Stream #0:0: Audio: aac', code: 1 }))
    const m1 = createVideoMaker({ ffmpeg: 'f', read: readOk, spawn: audio.spawn, verify: false })
    expect(await m1.make(item, opt)).toMatchObject({ ok: false, kind: 'novideo' })
    const none = fakeSpawn((args) => (args.includes('-frames:v') ? { code: 1 } : { err: PROBE_OK, code: 1 }))
    const m2 = createVideoMaker({ ffmpeg: 'f', read: readOk, spawn: none.spawn, verify: false })
    expect(await m2.make(item, opt)).toMatchObject({ ok: false, kind: 'noframe' })
  })

  it('a refused read is told as refused, a changed file as changed, a failed read as an error (not the file)', async () => {
    const f = fakeSpawn(() => ({ code: 1 }))
    const refused = createVideoMaker({ ffmpeg: 'f', read: async () => ({ ok: false, refused: true, why: 'x' }), spawn: f.spawn, verify: false })
    // ffmpeg reads through the server: here it only does what the fake says, so the session fails by its own prefetch.
    expect(await refused.make(item, opt)).toMatchObject({ ok: false, kind: 'refused' })
    const changed = createVideoMaker({ ffmpeg: 'f', read: memoryFile(3 * MB, { length: 9 }).read, spawn: f.spawn, verify: false })
    expect(await changed.make(item, opt)).toMatchObject({ ok: false, kind: 'changed' })
    const down = createVideoMaker({ ffmpeg: 'f', read: async () => ({ ok: false, refused: false, why: 'x' }), spawn: f.spawn, verify: false })
    expect(await down.make(item, opt)).toMatchObject({ ok: false, kind: 'error' })
  })

  it('without ffmpeg, or with one whose hash is not the shipped one, nothing runs and ready() says so', async () => {
    const none = createVideoMaker({ ffmpeg: null, read: readOk })
    expect(none.ready()).toBe(false)
    expect(await none.make(item, opt)).toMatchObject({ ok: false, kind: 'error' })
    const file = path.join(os.tmpdir(), `cv-fake-ffmpeg-${process.pid}.exe`)
    fs.writeFileSync(file, 'not ffmpeg')
    try {
      const f = fakeSpawn(() => ({ out: PNG }))
      const wrong = createVideoMaker({ ffmpeg: file, read: readOk, spawn: f.spawn })
      expect(wrong.ready()).toBe(true)
      expect(await wrong.make(item, opt)).toMatchObject({ ok: false, kind: 'error' })
      expect(wrong.ready()).toBe(false)
      expect(f.runs).toEqual([])
    } finally {
      fs.rmSync(file, { force: true })
    }
  })

  it('a program that will not start makes ready() false; an aborted make says aborted', async () => {
    const spawn: SpawnLike = () => {
      const child = new EventEmitter() as unknown as VideoChild
      ;(child as unknown as { stdout: PassThrough }).stdout = new PassThrough()
      ;(child as unknown as { stderr: PassThrough }).stderr = new PassThrough()
      ;(child as unknown as { kill: () => boolean }).kill = () => true
      setImmediate(() => child.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })))
      return child
    }
    const m = createVideoMaker({ ffmpeg: 'f', read: readOk, spawn, verify: false })
    expect(await m.make(item, opt)).toMatchObject({ ok: false, kind: 'error' })
    expect(m.ready()).toBe(false)
    const ctl = new AbortController()
    ctl.abort()
    expect(await createVideoMaker({ ffmpeg: 'f', read: readOk, spawn, verify: false }).make(item, { maxPx: 512, signal: ctl.signal })).toMatchObject({ kind: 'aborted' })
  })
})

// ---- a real ffmpeg, a real video, the real server -------------------------------------------------------------------
const haveFfmpeg = fs.existsSync(FFMPEG)

describe.skipIf(!haveFfmpeg)('with the shipped ffmpeg', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-video-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  function makeVideo(name: string, extra: string[]): Buffer {
    const file = path.join(dir, name)
    const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=12,noise=alls=40:allf=t', '-c:v', 'mpeg4', '-q:v', '2', '-g', '25', ...extra, file], { windowsHide: true })
    if (r.status !== 0) throw new Error(`could not make the test video: ${r.stderr}`)
    return fs.readFileSync(file)
  }

  function maker(data: Buffer, calls: Array<[number, number]>) {
    return createVideoMaker({
      ffmpeg: FFMPEG,
      verify: false,
      read: async (_p, start, end) => {
        calls.push([start, end])
        return { ok: true, bytes: new Uint8Array(data.subarray(start, end + 1)), length: data.length }
      }
    })
  }

  const dims = (png: Uint8Array): [number, number] => [Buffer.from(png).readUInt32BE(16), Buffer.from(png).readUInt32BE(20)]

  it('makes a frame of a video whose index is at its end (the mp4 default), reading a fraction of it', async () => {
    const data = makeVideo('end.mp4', [])
    expect(data.length).toBeGreaterThan(8 * MB)
    const calls: Array<[number, number]> = []
    const m = maker(data, calls)
    const r = await m.make({ path: 'v/end.mp4', size: data.length, modTime: '' }, { maxPx: 256, signal: live })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(Buffer.from(r.png).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect(dims(r.png)).toEqual([256, 144])
    }
    const read = calls.reduce((n, [a, b]) => n + (b - a + 1), 0)
    expect(read).toBeLessThan(data.length)
    expect(calls.length).toBeLessThanOrEqual(8)
    m.close()
  }, 60_000)

  it('makes a frame of a faststart mp4 and of a mkv, never scaled up', async () => {
    for (const [name, extra] of [
      ['fast.mp4', ['-movflags', '+faststart']],
      ['v.mkv', []]
    ] as const) {
      const data = makeVideo(name, [...extra])
      const m = maker(data, [])
      const r = await m.make({ path: `v/${name}`, size: data.length, modTime: '' }, { maxPx: 1024, signal: live })
      expect(r.ok, name).toBe(true)
      if (r.ok) expect(dims(r.png)).toEqual([640, 360])
      m.close()
    }
  }, 120_000)

  // v13.16: pictures Chromium does not decode go the same way (FFMPEG_IMAGE_EXTENSIONS).
  it('makes a thumbnail of the pictures only ffmpeg decodes', async () => {
    const made = (ext: string): Buffer => {
      const file = path.join(dir, `pic.${ext}`)
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=1', '-frames:v', '1', file], { windowsHide: true })
      if (r.status !== 0) throw new Error(`could not make the test ${ext}: ${r.stderr}`)
      return fs.readFileSync(file)
    }
    // A PSD by hand (ffmpeg writes none): 8BPS header, three empty sections, raw RGB planes of 320x180.
    const psdHead = Buffer.alloc(26)
    psdHead.write('8BPS', 0, 'latin1')
    psdHead.writeUInt16BE(1, 4)
    psdHead.writeUInt16BE(3, 12)
    psdHead.writeUInt32BE(180, 14)
    psdHead.writeUInt32BE(320, 18)
    psdHead.writeUInt16BE(8, 22)
    psdHead.writeUInt16BE(3, 24)
    const samples: Record<string, Buffer> = {
      psd: Buffer.concat([psdHead, Buffer.alloc(12), Buffer.alloc(2), Buffer.alloc(3 * 320 * 180, 0x80)]),
      svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#369"/></svg>')
    }
    for (const ext of ['tga', 'exr', 'hdr', 'jp2', 'jxl', 'qoi', 'pcx', 'ppm', 'pgm', 'pbm']) samples[ext] = made(ext)
    const failed: string[] = []
    for (const [ext, data] of Object.entries(samples)) {
      const m = maker(data, [])
      const r = await m.make({ path: `v/pic.${ext}`, size: data.length, modTime: '' }, { maxPx: 256, signal: live })
      if (!r.ok || dims(r.png)[0] !== 256) failed.push(`${ext}: ${r.ok ? dims(r.png).join('x') : r.why}`)
      m.close()
    }
    expect(failed).toEqual([])
  }, 180_000)

  // v13.18: music's cover (COVER_AUDIO_EXTENSIONS); music without one has no picture stream.
  it('makes a thumbnail of the cover inside a music file, and none of music without a cover', async () => {
    const run = (args: string[]): void => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true })
      if (r.status !== 0) throw new Error(`could not make the test music: ${r.stderr}`)
    }
    const cover = path.join(dir, 'cover.png')
    run(['-f', 'lavfi', '-i', 'testsrc2=size=300x300:rate=1', '-frames:v', '1', cover])
    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=40']
    const withCover: Record<string, string[]> = {
      mp3: ['-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-id3v2_version', '3', '-disposition:v', 'attached_pic'],
      flac: ['-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic'],
      m4a: ['-map', '0:a', '-map', '1:v', '-c:a', 'aac', '-c:v', 'copy', '-disposition:v', 'attached_pic']
    }
    const failed: string[] = []
    for (const [ext, extra] of Object.entries(withCover)) {
      const file = path.join(dir, `song.${ext}`)
      run([...tone, '-i', cover, ...extra, file])
      const data = fs.readFileSync(file)
      const m = maker(data, [])
      const r = await m.make({ path: `v/song.${ext}`, size: data.length, modTime: '' }, { maxPx: 256, signal: live })
      if (!r.ok || dims(r.png).join('x') !== '256x256') failed.push(`${ext}: ${r.ok ? dims(r.png).join('x') : r.why}`)
      m.close()
    }
    expect(failed).toEqual([])
    const bare = path.join(dir, 'bare.mp3')
    run([...tone, bare])
    const data = fs.readFileSync(bare)
    const m = maker(data, [])
    expect(await m.make({ path: 'v/bare.mp3', size: data.length, modTime: '' }, { maxPx: 256, signal: live })).toMatchObject({ ok: false, kind: 'novideo' })
    m.close()
  }, 120_000)

  it('a file that is no video ends as no frame, and an aborted make stops ffmpeg', async () => {
    const junk = Buffer.from('this is a text file, not a video. '.repeat(100000)).subarray(0, 3 * MB)
    const m = maker(junk, [])
    expect(await m.make({ path: 'v/junk.mp4', size: junk.length, modTime: '' }, { maxPx: 256, signal: live })).toMatchObject({ ok: false })
    const data = makeVideo('abort.mp4', [])
    const ctl = new AbortController()
    const slow = createVideoMaker({
      ffmpeg: FFMPEG,
      verify: false,
      read: async (_p, start, end, signal) => {
        await new Promise((r) => setTimeout(r, 300))
        if (signal.aborted) return { ok: false, refused: false, why: 'aborted' }
        return { ok: true, bytes: new Uint8Array(data.subarray(start, end + 1)), length: data.length }
      }
    })
    const p = slow.make({ path: 'v/abort.mp4', size: data.length, modTime: '' }, { maxPx: 256, signal: ctl.signal })
    setTimeout(() => ctl.abort(), 100)
    expect((await p).ok).toBe(false)
    slow.close()
    m.close()
  }, 60_000)
})
