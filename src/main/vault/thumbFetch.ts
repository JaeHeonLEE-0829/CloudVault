// The direct read of a vault file for its thumbnail (v13.2 T1): one GET of the whole file from `rclone rcd --rc-serve`
// on 127.0.0.1, which decrypts it on the way. Only the main process does this: the rc credentials are added here and
// never leave it (the decode window is handed the bytes). No Range requests for thumbnails: a ranged read costs rclone
// one more Drive call, and the vault's typical picture is small (median 61 KB PNG, 375 KB JPEG). The one ranged read is
// v13.5's picture size for the properties window (`head`): the first 256 KB, once, when the window opens.
import { promises as fsp } from 'node:fs'
import http from 'node:http'
import { looksRefused, servePath } from './thumbRules'

/** T4: a PC file read whole for its thumbnail; null when it can not be read or is bigger than `maxBytes`. */
export async function readThumbSource(path: string, maxBytes: number): Promise<Uint8Array | null> {
  try {
    const st = await fsp.stat(path)
    if (!st.isFile() || st.size > maxBytes || st.size === 0) return null
    const bytes = await fsp.readFile(path)
    return bytes.length > maxBytes ? null : bytes
  } catch {
    return null
  }
}

/** Where rclone serves the vault, and how to log in there. `fs` is the vault remote as rclone names it ('gcrypt:'). */
export type ServeBase = { url: string; auth: string; fs: string }

export type FetchResult =
  | { ok: true; bytes: Buffer; length: number | null; lastModified: string | null }
  /** `refused`: it looked like Google refusing (see looksRefused); `status` 0 when no answer came. */
  | { ok: false; refused: boolean; status: number; why: string }

export type Fetcher = {
  /** rclone is up (a read can be tried now). */
  ready(): boolean
  get(vaultPath: string, o: { maxBytes: number; signal: AbortSignal }): Promise<FetchResult>
  /**
   * v13.5 P3: the first `bytes` of a file in one ranged read (`Range: bytes=0-…`; --rc-serve answers 206 — checked on a
   * scratch rcd, rclone 1.76). A server that ignores the range (200) is read only up to `bytes`. `length` is null.
   */
  head?(vaultPath: string, o: { bytes: number; signal: AbortSignal }): Promise<FetchResult>
  /**
   * v13.12: bytes start…endInclusive of a file in one ranged read (video thumbnails read the parts of a video that its
   * index and frame lie in). Only a 206 answer counts (a 200 would be the whole file); length is the file's size from
   * Content-Range, to tell that it is still the file listed.
   */
   range?(vaultPath: string, o: { start: number; endInclusive: number; signal: AbortSignal }): Promise<FetchResult>
}

/** How much of an error answer is read to tell a refusal from another failure. */
const ERROR_TEXT_MAX = 16 * 1024

/** One connection per read at a time, kept open between reads (the level's limit is far below this). */
export const FETCH_MAX_SOCKETS = 64

export function createServeFetcher(base: () => ServeBase | null): Fetcher & { close(): void } {
  const agent = new http.Agent({ keepAlive: true, maxSockets: FETCH_MAX_SOCKETS })
  return {
    ready: () => base() !== null,
    get: (vaultPath, o) => {
      const b = base()
      if (b === null) return Promise.resolve({ ok: false, refused: false, status: 0, why: 'rclone is not running' })
      return get(agent, b, vaultPath, o)
    },
    head: (vaultPath, o) => {
      const b = base()
      if (b === null) return Promise.resolve({ ok: false, refused: false, status: 0, why: 'rclone is not running' })
      return ranged(agent, b, vaultPath, { start: 0, want: Math.max(1, Math.floor(o.bytes)), signal: o.signal, whole: true, total: false })
    },
    range: (vaultPath, o) => {
      const b = base()
      if (b === null) return Promise.resolve({ ok: false, refused: false, status: 0, why: 'rclone is not running' })
      const want = o.endInclusive - o.start + 1
      if (!(o.start >= 0) || !(want >= 1)) return Promise.resolve({ ok: false, refused: false, status: 0, why: 'bad range' })
      return ranged(agent, b, vaultPath, { start: o.start, want, signal: o.signal, whole: false, total: true })
    },
    close: () => agent.destroy()
  }
}

/**
 * One ranged GET of `o.want` bytes from `o.start` (v13.5 P3: the first bytes for a picture's size; v13.12: any part).
 * `whole`: an answer of 200 (a server that ignored the range) is read only up to `want` (right only from the start).
 * `total`: `length` is the file's size from Content-Range.
 */
function ranged(
  agent: http.Agent,
  b: ServeBase,
  vaultPath: string,
  o: { start: number; want: number; signal: AbortSignal; whole: boolean; total: boolean }
): Promise<FetchResult> {
  return new Promise<FetchResult>((resolve) => {
    let settled = false
    let req: http.ClientRequest | undefined
    function onAbort(): void {
      req?.destroy()
      done({ ok: false, refused: false, status: 0, why: 'aborted' })
    }
    function done(r: FetchResult): void {
      if (settled) return
      settled = true
      o.signal.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const want = o.want
    if (o.signal.aborted) return done({ ok: false, refused: false, status: 0, why: 'aborted' })
    o.signal.addEventListener('abort', onAbort)
    try {
      const headers = { Authorization: b.auth, Range: `bytes=${o.start}-${o.start + want - 1}` }
      req = http.request(`${b.url}${servePath(b.fs, vaultPath)}`, { method: 'GET', agent, headers }, (res) => {
        const status = res.statusCode ?? 0
        const good = status === 206 || (status === 200 && o.whole)
        const range = res.headers['content-range']
        const totalSize = o.total && typeof range === 'string' ? /\/(\d+)$/.exec(range) : null
        const length = totalSize ? Number(totalSize[1]) : null
        const chunks: Buffer[] = []
        let got = 0
        res.on('data', (c: Buffer) => {
          if (!good) {
            if (got <= ERROR_TEXT_MAX) chunks.push(c)
            got += c.length
            return
          }
          chunks.push(c)
          got += c.length
          if (got >= want) {
            // Enough (a server that ignored the range sends the whole file): the rest is not read.
            done({ ok: true, bytes: Buffer.concat(chunks).subarray(0, want), length, lastModified: null })
            res.destroy()
          }
        })
        res.on('error', () => done({ ok: false, refused: false, status: 0, why: 'cut off' }))
        res.on('aborted', () => done({ ok: false, refused: false, status: 0, why: 'cut off' }))
        res.on('end', () => {
          if (good) return done({ ok: true, bytes: Buffer.concat(chunks), length, lastModified: null })
          const text = Buffer.concat(chunks).toString('utf8')
          done({ ok: false, refused: looksRefused(status, text), status, why: `HTTP ${status}` })
        })
      })
      req.on('error', (e: NodeJS.ErrnoException) => done({ ok: false, refused: false, status: 0, why: e?.code ?? 'error' }))
      req.end()
    } catch (e) {
      return done({ ok: false, refused: false, status: 0, why: String((e as Error)?.message ?? e) })
    }
  })
}

function get(agent: http.Agent, b: ServeBase, vaultPath: string, o: { maxBytes: number; signal: AbortSignal }): Promise<FetchResult> {
  return new Promise<FetchResult>((resolve) => {
    let settled = false
    let req: http.ClientRequest | undefined
    function onAbort(): void {
      req?.destroy()
      done({ ok: false, refused: false, status: 0, why: 'aborted' })
    }
    function done(r: FetchResult): void {
      if (settled) return
      settled = true
      o.signal.removeEventListener('abort', onAbort)
      resolve(r)
    }
    if (o.signal.aborted) return done({ ok: false, refused: false, status: 0, why: 'aborted' })
    o.signal.addEventListener('abort', onAbort)
    try {
      req = http.request(`${b.url}${servePath(b.fs, vaultPath)}`, { method: 'GET', agent, headers: { Authorization: b.auth } }, (res) => {
        const status = res.statusCode ?? 0
        const lengthHeader = res.headers['content-length']
        const length = lengthHeader !== undefined && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null
        const chunks: Buffer[] = []
        let got = 0
        // Told before the answer is destroyed: destroying it reports it as cut off.
        if (status === 200 && length !== null && length > o.maxBytes) {
          done({ ok: false, refused: false, status, why: 'too big' })
          res.destroy()
          return
        }
        res.on('data', (c: Buffer) => {
          got += c.length
          if (status !== 200) {
            if (got <= ERROR_TEXT_MAX) chunks.push(c)
            return
          }
          if (got > o.maxBytes) {
            done({ ok: false, refused: false, status, why: 'too big' })
            res.destroy()
            return
          }
          chunks.push(c)
        })
        res.on('error', () => done({ ok: false, refused: false, status: 0, why: 'cut off' }))
        res.on('aborted', () => done({ ok: false, refused: false, status: 0, why: 'cut off' }))
        res.on('end', () => {
          if (status === 200) {
            const bytes = Buffer.concat(chunks)
            if (length !== null && bytes.length !== length) return done({ ok: false, refused: false, status, why: 'cut off' })
            const lm = res.headers['last-modified']
            return done({ ok: true, bytes, length, lastModified: typeof lm === 'string' ? lm : null })
          }
          const text = Buffer.concat(chunks).toString('utf8')
          done({ ok: false, refused: looksRefused(status, text), status, why: `HTTP ${status}` })
        })
      })
      req.on('error', (e: NodeJS.ErrnoException) => done({ ok: false, refused: false, status: 0, why: e?.code ?? 'error' }))
      req.end()
    } catch (e) {
      return done({ ok: false, refused: false, status: 0, why: String((e as Error)?.message ?? e) })
    }
  })
}
