// v13.2 T1: the direct read of a vault file from rclone's --rc-serve, against a stand-in server on 127.0.0.1: the
// credentials go along (and only from here), odd names arrive as they are, refusals are told from other failures,
// a file bigger than allowed is not read to its end, and a give-up aborts the read.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServeFetcher, readThumbSource, type ServeBase } from '../src/main/vault/thumbFetch'

const AUTH = 'Basic ' + Buffer.from('cv:made-up-pass').toString('base64')
const seen: { path: string; auth: string | undefined }[] = []
let server: http.Server
let base: ServeBase

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const raw = req.url ?? ''
    const decoded = decodeURIComponent(raw)
    seen.push({ path: decoded, auth: req.headers.authorization })
    if (req.headers.authorization !== AUTH) {
      res.writeHead(401).end('401 Unauthorized\n')
      return
    }
    const name = decoded.slice(decoded.lastIndexOf('/') + 1)
    if (name === 'quota.png') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(`{"error":"failed to find object: googleapi: Error 403: Quota exceeded for quota metric 'Total Query Cost'"}`)
      return
    }
    if (name === 'gone.png') {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{"error":"failed to find object: object not found","status":404}')
      return
    }
    if (name === 'slow.png') return // never answers
    if (name === 'big.png') {
      res.writeHead(200, { 'Content-Length': String(10_000) })
      res.end(Buffer.alloc(10_000, 1))
      return
    }
    if (name === 'nolength.png') {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' })
      for (let i = 0; i < 10; i++) res.write(Buffer.alloc(1000, 2))
      res.end()
      return
    }
    const body = Buffer.from(`bytes of ${decoded}`)
    res.writeHead(200, { 'Content-Length': String(body.length), 'Last-Modified': 'Wed, 09 Dec 2026 14:58:32 GMT' })
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  base = { url: `http://127.0.0.1:${port}`, auth: AUTH, fs: 'gcrypt:' }
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
})

const get = (f: ReturnType<typeof createServeFetcher>, p: string, maxBytes = 1_000_000, signal = new AbortController().signal) =>
  f.get(p, { maxBytes, signal })

describe('the direct read', () => {
  it('reads the file of an odd name under [remote:], with the credentials, and gives its length and Last-Modified', async () => {
    const f = createServeFetcher(() => base)
    const name = 'dir [x] #y/sub ?q&r/a [1] #2 %3 ?4 &5 +6 한글.png'
    const r = await get(f, name)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.bytes.toString()).toBe(`bytes of /[gcrypt:]/${name}`)
    expect(r.length).toBe(r.bytes.length)
    expect(r.lastModified).toBe('Wed, 09 Dec 2026 14:58:32 GMT')
    expect(seen[seen.length - 1]).toEqual({ path: `/[gcrypt:]/${name}`, auth: AUTH })
    f.close()
  })

  it('is not ready and reads nothing while rclone is not running', async () => {
    const f = createServeFetcher(() => null)
    expect(f.ready()).toBe(false)
    const before = seen.length
    expect(await get(f, 'a.png')).toMatchObject({ ok: false, refused: false })
    expect(seen.length).toBe(before)
  })

  it('tells a refusal (an error answer naming the quota) from a file not found and from wrong credentials', async () => {
    const f = createServeFetcher(() => base)
    expect(await get(f, 'quota.png')).toMatchObject({ ok: false, refused: true, status: 500 })
    expect(await get(f, 'gone.png')).toMatchObject({ ok: false, refused: false, status: 404 })
    const wrong = createServeFetcher(() => ({ ...base, auth: 'Basic eDp5' }))
    expect(await get(wrong, 'a.png')).toMatchObject({ ok: false, refused: false, status: 401 })
    f.close()
    wrong.close()
  })

  it('does not read a file bigger than allowed, by its length or as it comes', async () => {
    const f = createServeFetcher(() => base)
    expect(await get(f, 'big.png', 5000)).toMatchObject({ ok: false, refused: false, why: 'too big' })
    expect(await get(f, 'nolength.png', 5000)).toMatchObject({ ok: false, why: 'too big' })
    const whole = await get(f, 'nolength.png', 20_000)
    expect(whole.ok && whole.bytes.length).toBe(10_000)
    f.close()
  })

  it('a give-up aborts the read at once', async () => {
    const f = createServeFetcher(() => base)
    const ac = new AbortController()
    const p = get(f, 'slow.png', 1000, ac.signal)
    setTimeout(() => ac.abort(), 50)
    expect(await p).toMatchObject({ ok: false, refused: false, why: 'aborted' })
    const pre = new AbortController()
    pre.abort()
    expect(await get(f, 'a.png', 1000, pre.signal)).toMatchObject({ ok: false, why: 'aborted' })
    f.close()
  })

  it('a server that is not there is no refusal', async () => {
    const f = createServeFetcher(() => ({ ...base, url: 'http://127.0.0.1:1' }))
    expect(await get(f, 'a.png')).toMatchObject({ ok: false, refused: false, status: 0 })
    f.close()
  })
})

describe('reading a PC copy (T4)', () => {
  it('reads a file whole, and nothing that is empty, too big, a folder or not there', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-thumbsrc-'))
    try {
      const file = path.join(dir, 'a.png')
      fs.writeFileSync(file, Buffer.alloc(100, 3))
      expect((await readThumbSource(file, 1000))?.length).toBe(100)
      expect(await readThumbSource(file, 99)).toBeNull()
      fs.writeFileSync(path.join(dir, 'empty.png'), '')
      expect(await readThumbSource(path.join(dir, 'empty.png'), 1000)).toBeNull()
      expect(await readThumbSource(dir, 1000)).toBeNull()
      expect(await readThumbSource(path.join(dir, 'nope.png'), 1000)).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
