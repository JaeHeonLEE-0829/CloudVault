// v13.12: the ranged read of any part of a file (Fetcher.range), against a local server standing in for --rc-serve.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServeFetcher } from '../src/main/vault/thumbFetch'

const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))
let server: http.Server
let url = ''
const seen: string[] = []
const mode = { ignoreRange: false, status: 0 }

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Basic secret') {
      res.statusCode = 401
      return res.end()
    }
    seen.push(req.headers.range ?? '')
    if (mode.status) {
      res.statusCode = mode.status
      return res.end(mode.status === 429 ? 'rateLimitExceeded' : 'no')
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (m && !mode.ignoreRange) {
      const a = Number(m[1])
      const b = Math.min(Number(m[2]), body.length - 1)
      res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${body.length}`, 'Content-Length': b - a + 1 })
      return res.end(body.subarray(a, b + 1))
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

const fetcher = () => createServeFetcher(() => ({ url, auth: 'Basic secret', fs: 'gcrypt:' }))
const signal = () => new AbortController().signal

describe('Fetcher.range', () => {
  it('asks for exactly the bytes and gives them with the file size from Content-Range', async () => {
    const f = fetcher()
    const r = await f.range!('a.mp4', { start: 100, endInclusive: 199, signal: signal() })
    f.close()
    expect(seen.at(-1)).toBe('bytes=100-199')
    expect(r).toMatchObject({ ok: true, length: 1000 })
    expect(r.ok && Array.from(r.bytes.subarray(0, 3))).toEqual([100, 101, 102])
    expect(r.ok && r.bytes.length).toBe(100)
  })

  it('a server that ignores the range gives no bytes of the middle of a file (a 200 is the whole file)', async () => {
    mode.ignoreRange = true
    const f = fetcher()
    const r = await f.range!('a.mp4', { start: 100, endInclusive: 199, signal: signal() })
    f.close()
    mode.ignoreRange = false
    expect(r.ok).toBe(false)
  })

  it('a refusal says so; a bad range is no request', async () => {
    mode.status = 429
    const f = fetcher()
    const r = await f.range!('a.mp4', { start: 0, endInclusive: 9, signal: signal() })
    mode.status = 0
    expect(r).toMatchObject({ ok: false, refused: true })
    const before = seen.length
    expect(await f.range!('a.mp4', { start: 10, endInclusive: 5, signal: signal() })).toMatchObject({ ok: false })
    f.close()
    expect(seen.length).toBe(before)
  })

  it('a stop from outside ends the read', async () => {
    const ctl = new AbortController()
    ctl.abort()
    const f = fetcher()
    expect(await f.range!('a.mp4', { start: 0, endInclusive: 9, signal: ctl.signal })).toMatchObject({ ok: false, why: 'aborted' })
    f.close()
  })

  it('the first-bytes read of v13.5 keeps its way: no size, and a 200 is taken up to the bytes asked', async () => {
    mode.ignoreRange = true
    const f = fetcher()
    const r = await f.head!('a.mp4', { bytes: 50, signal: signal() })
    f.close()
    mode.ignoreRange = false
    expect(r).toMatchObject({ ok: true, length: null })
    expect(r.ok && r.bytes.length).toBe(50)
  })
})
