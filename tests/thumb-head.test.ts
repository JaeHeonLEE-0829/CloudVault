// v13.5 P3: a picture's size from one ranged read of its first 256 KB — the ranged GET itself (a local server standing
// in for --rc-serve), and the read under the thumbnails' token bucket and refusal pause.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServeFetcher, type FetchResult } from '../src/main/vault/thumbFetch'
import { ThumbnailService } from '../src/main/vault/thumbnails'
import { imageSize } from '../src/main/vault/thumbRules'

/** A PNG header of w x h, then `pad` bytes. */
function png(w: number, h: number, pad = 0): Buffer {
  const b = Buffer.alloc(33 + pad)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}
/** A JPEG whose SOF comes after `app` bytes of APP1 data (EXIF), split over as many segments as needed. */
function jpegWithSofAfter(app: number, w: number, h: number): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]
  let left = app
  while (left > 0) {
    const n = Math.min(left, 65_000)
    const seg = Buffer.alloc(4 + n)
    seg[0] = 0xff
    seg[1] = 0xe1
    seg.writeUInt16BE(n + 2, 2)
    parts.push(seg)
    left -= n
  }
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(h, 5)
  sof.writeUInt16BE(w, 7)
  parts.push(sof, Buffer.alloc(64))
  return Buffer.concat(parts)
}

const files: Record<string, Buffer> = {
  'a.png': png(640, 480, 500_000),
  'late.jpg': jpegWithSofAfter(300_000, 4000, 3000),
  'early.jpg': jpegWithSofAfter(1000, 1920, 1080)
}
let server: http.Server
let url = ''
const seen: { path: string; range?: string }[] = []
const mode = { ignoreRange: false, status: 0 }
beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Basic secret') {
      res.statusCode = 401
      return res.end()
    }
    const name = decodeURIComponent((req.url ?? '').replace(/^\/\[[^\]]+\]\//, ''))
    seen.push({ path: name, range: req.headers.range })
    if (mode.status) {
      res.statusCode = mode.status
      return res.end(mode.status === 429 ? 'rateLimitExceeded' : 'no')
    }
    const body = files[name]
    if (!body) {
      res.statusCode = 404
      return res.end('not found')
    }
    const m = /^bytes=0-(\d+)$/.exec(req.headers.range ?? '')
    if (m && !mode.ignoreRange) {
      const end = Math.min(Number(m[1]), body.length - 1)
      res.writeHead(206, { 'Content-Range': `bytes 0-${end}/${body.length}`, 'Content-Length': end + 1 })
      return res.end(body.subarray(0, end + 1))
    }
    res.writeHead(200, { 'Content-Length': body.length })
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
})

const KB256 = 256 * 1024
const fetcher = () => createServeFetcher(() => ({ url, auth: 'Basic secret', fs: 'gcrypt:' }))

describe('the ranged read', () => {
  it('asks for the first 256 KB only and reads the size from them', async () => {
    const f = fetcher()
    const r = (await f.head!('a.png', { bytes: KB256, signal: new AbortController().signal })) as Extract<FetchResult, { ok: true }>
    f.close()
    expect(r.ok).toBe(true)
    expect(r.bytes.length).toBe(KB256)
    expect(seen.at(-1)).toEqual({ path: 'a.png', range: `bytes=0-${KB256 - 1}` })
    expect(imageSize(r.bytes)).toEqual({ width: 640, height: 480 })
  })

  it('a server that ignores the range: only 256 KB are taken', async () => {
    mode.ignoreRange = true
    const f = fetcher()
    const r = await f.head!('a.png', { bytes: KB256, signal: new AbortController().signal })
    f.close()
    mode.ignoreRange = false
    expect(r.ok && r.bytes.length).toBe(KB256)
  })

  it('a JPEG whose header lies beyond 256 KB gives no size (null); one within gives it', async () => {
    const f = fetcher()
    const late = await f.head!('late.jpg', { bytes: KB256, signal: new AbortController().signal })
    const early = await f.head!('early.jpg', { bytes: KB256, signal: new AbortController().signal })
    f.close()
    expect(late.ok && imageSize(late.bytes)).toBeNull()
    expect(early.ok && imageSize(early.bytes)).toEqual({ width: 1920, height: 1080 })
  })

  it('a missing file and a refusal are failures; a refusal says so', async () => {
    const f = fetcher()
    const gone = await f.head!('none.png', { bytes: KB256, signal: new AbortController().signal })
    mode.status = 429
    const refused = await f.head!('a.png', { bytes: KB256, signal: new AbortController().signal })
    mode.status = 0
    f.close()
    expect(gone).toMatchObject({ ok: false, status: 404, refused: false })
    expect(refused).toMatchObject({ ok: false, refused: true })
  })
})

describe('under the thumbnails’ rate', () => {
  function svc(o: { perSecond: number; burst: number; head: (p: string) => Promise<FetchResult> }) {
    const heads: string[] = []
    const s = new ThumbnailService({
      shell: { make: async () => null, reset: () => undefined },
      decoder: { decode: async () => null, reset: () => undefined },
      fetcher: {
        ready: () => true,
        get: async () => ({ ok: false, refused: false, status: 0, why: 'x' }),
        head: (p) => {
          heads.push(p)
          return o.head(p)
        }
      },
      xPath: () => null,
      mounted: () => false,
      onMade: () => undefined,
      rate: () => ({ atOnce: 8, perSecond: o.perSecond, burst: o.burst })
    })
    return { s, heads }
  }
  const item = (path: string) => ({ path, size: 1, modTime: '2026-01-01T00:00:00Z' })

  it('takes one token; with none to come within 5 s it gives up without reading', async () => {
    const { s, heads } = svc({ perSecond: 0.01, burst: 1, head: async () => ({ ok: true, bytes: png(2, 3), length: null, lastModified: null }) })
    expect(await s.readHead(item('a.png'), KB256)).toEqual(png(2, 3))
    expect(await s.readHead(item('b.png'), KB256)).toBeNull()
    expect(heads).toEqual(['a.png'])
  })

  it('refusals count as the thumbnails’ do: after three, reading stops for a minute', async () => {
    const { s, heads } = svc({ perSecond: 1000, burst: 1000, head: async () => ({ ok: false, refused: true, status: 429, why: 'HTTP 429' }) })
    for (let i = 0; i < 3; i++) expect(await s.readHead(item(`r${i}.png`), KB256)).toBeNull()
    expect(s.pausedUntil()).not.toBeNull()
    expect(await s.readHead(item('after.png'), KB256)).toBeNull()
    expect(heads).toEqual(['r0.png', 'r1.png', 'r2.png'])
  })
})
