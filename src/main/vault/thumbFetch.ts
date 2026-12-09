// The direct read of a vault file for its thumbnail (v13.2 T1): one GET of the whole file from `rclone rcd --rc-serve`
// on 127.0.0.1, which decrypts it on the way. Only the main process does this: the rc credentials are added here and
// never leave it (the decode window is handed the bytes). No Range requests: a ranged read costs rclone one more Drive
// call, and the vault's typical picture is small (median 61 KB PNG, 375 KB JPEG).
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
    close: () => agent.destroy()
  }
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
