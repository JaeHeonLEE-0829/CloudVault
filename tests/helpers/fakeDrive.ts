// An in-memory Google Drive for the tests of the bin (v13 bundle C): a `fetch` that answers the Drive v3 calls the app
// makes (files.list / get / update / delete and the token endpoint) the way the real Drive answered in the check of
// 2026-12-08, and a stand-in for the vault remote's `decode` / `encode`. Not a test file itself.
import type { RcCaller } from '../../src/main/rclone/client'

export const FOLDER = 'application/vnd.google-apps.folder'
export const CLIENT_ID = '987654321098-q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6.apps.googleusercontent.com'
export const CLIENT_SECRET = 'GOCSPX-fakeSecretFakeSecretFakeSecret1'
export const REFRESH_TOKEN = '1//0e-fake-refresh-token-value-0001'
export const CREDS = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN }

export type FakeFile = {
  id: string
  name: string
  parents: string[]
  mimeType: string
  trashed: boolean
  explicitlyTrashed: boolean
  trashedTime?: string
  size?: number
}

export type FakeRequest = { method: string; path: string; id?: string; query: Record<string, string>; body?: any; auth: string | null }

/** What the next matching request gets instead of its real answer. */
export type Failure =
  | { status: number; reason?: string; retryAfter?: number }
  /** fetch itself rejects (no connection). */
  | { network: true }
  /** No answer until the request is aborted. */
  | { hang: true }

type Script = { left: number; failure: Failure; match: (r: FakeRequest) => boolean }

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const errorBody = (code: number, reason: string, message: string): unknown => ({
  error: { code, message, errors: [{ domain: 'global', reason, message }] }
})

/** Pads a short label to an id of the length Google's have ('F1' -> 'F1xxxxxxxxxxxxxxxxxxxxxxxxxx'). */
export const did = (label: string): string => label.padEnd(28, 'x')

export class FakeDrive {
  files = new Map<string, FakeFile>()
  /** Every request that reached the Drive API or the token endpoint, in order. */
  requests: FakeRequest[] = []
  refreshes = 0
  /** Calls of files.emptyTrash: must stay 0 for ever. */
  emptyTrashCalls = 0
  /** The most entries a page of files.list holds. */
  pageMax = 1000
  /** `error` of the token endpoint's answer, when set. */
  tokenError: string | undefined
  expiresIn = 3599
  /** Whether `explicitlyTrashed` is a query term (it is on the real Drive, though no reference lists it). */
  explicitTerm = true
  /** The top of My Drive: where the real Drive moves an item taken out of the trash while a folder above it is in the trash. */
  myDriveRoot: string | undefined
  /** For the next `left` looks at one id, `trashed` reads as `value` (Google flags what is under a folder only seconds later). */
  lag = new Map<string, { value: boolean; left: number }>()
  /**
   * Measured 2026-12-09: taking a folder out of the trash takes everything under it out too, also what was put in the
   * trash separately before. Off: a Drive that leaves those where they are.
   */
  folderRestoreTakesAll = false
  /** What files.list (its answers and its query) still says of an id, whatever files.get says: the search index lags. */
  listSays = new Map<string, Partial<FakeFile>>()
  /** Every access token handed out (the tests search logs and errors for them). */
  issued: string[] = []
  now: () => number = () => Date.UTC(2026, 11, 8, 3, 0, 0)
  /** Called as each Drive request arrives, before it is answered (something else changing the Drive in between). */
  onRequest: ((r: FakeRequest) => void) | undefined
  private current: string | undefined
  private scripts: Script[] = []
  private pages = new Map<string, FakeFile[]>()
  private pageSeq = 0

  // ---- building the Drive ----

  add(f: Partial<FakeFile> & { id: string; name: string }): FakeFile {
    const file: FakeFile = { parents: [], mimeType: 'application/octet-stream', trashed: false, explicitlyTrashed: false, ...f }
    this.files.set(file.id, file)
    return file
  }

  folder(id: string, name: string, parent?: string): FakeFile {
    return this.add({ id, name, parents: parent ? [parent] : [], mimeType: FOLDER })
  }

  file(id: string, name: string, parent: string, size = 48): FakeFile {
    return this.add({ id, name, parents: [parent], size })
  }

  /** Puts an item in the trash the way a delete does: the item explicitly, everything under it with it. */
  trash(id: string, at: number = this.now()): void {
    const f = this.must(id)
    f.explicitlyTrashed = true
    f.trashedTime = new Date(at).toISOString()
    this.settle()
  }

  untrash(id: string): void {
    const f = this.must(id)
    f.explicitlyTrashed = false
    delete f.trashedTime
    this.settle()
  }

  /** Deletes for good, with everything under it. */
  purge(id: string): void {
    for (const c of [...this.files.values()]) if (c.parents.includes(id)) this.purge(c.id)
    this.files.delete(id)
  }

  /** The access token in use stops being accepted (as when it has run out). */
  expireToken(): void {
    this.current = undefined
  }

  /** The next `times` requests that `match` get `failure`. */
  fail(failure: Failure, times = 1, match: (r: FakeRequest) => boolean = (r) => r.path !== '/token'): void {
    this.scripts.push({ left: times, failure, match })
  }

  writes(): FakeRequest[] {
    return this.requests.filter((r) => r.method === 'PATCH' || r.method === 'DELETE')
  }

  private untrashUnder(id: string): void {
    for (const c of this.files.values()) {
      if (!c.parents.includes(id)) continue
      c.explicitlyTrashed = false
      delete c.trashedTime
      this.untrashUnder(c.id)
    }
  }

  private must(id: string): FakeFile {
    const f = this.files.get(id)
    if (!f) throw new Error(`fake drive: no such id ${id}`)
    return f
  }

  /** `trashed` of every item: its own explicit flag, or a trashed folder above it. */
  private settle(): void {
    const trashedOf = (f: FakeFile, depth = 0): boolean => {
      if (f.explicitlyTrashed) return true
      const parent = f.parents[0] !== undefined ? this.files.get(f.parents[0]) : undefined
      return parent !== undefined && depth < 100 ? trashedOf(parent, depth + 1) : false
    }
    for (const f of this.files.values()) f.trashed = trashedOf(f)
  }

  private resource(f: FakeFile): Record<string, unknown> {
    const r: Record<string, unknown> = {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      trashed: f.trashed,
      explicitlyTrashed: f.explicitlyTrashed
    }
    if (f.parents.length) r.parents = [...f.parents]
    if (f.trashedTime !== undefined) r.trashedTime = f.trashedTime
    if (f.size !== undefined) r.size = String(f.size)
    return r
  }

  // ---- the query language, as far as the app uses it ----

  private matcher(q: string): ((f: FakeFile) => boolean) | null {
    const tests: ((f: FakeFile) => boolean)[] = []
    for (const term of q.split(/\s+and\s+/)) {
      let m: RegExpExecArray | null
      if (this.explicitTerm && (m = /^explicitlyTrashed\s*=\s*(true|false)$/.exec(term))) {
        const want = m[1] === 'true'
        tests.push((f) => f.explicitlyTrashed === want)
      } else if ((m = /^trashed\s*=\s*(true|false)$/.exec(term))) {
        const want = m[1] === 'true'
        tests.push((f) => f.trashed === want)
      } else if ((m = /^'([^']+)' in parents$/.exec(term))) {
        const id = m[1]
        tests.push((f) => f.parents.includes(id))
      } else if ((m = /^mimeType\s*(=|!=)\s*'([^']+)'$/.exec(term))) {
        const [, op, mime] = m
        tests.push((f) => (f.mimeType === mime) === (op === '='))
      } else if ((m = /^name\s*=\s*'((?:[^'\\]|\\.)*)'$/.exec(term))) {
        const name = m[1].replace(/\\(.)/g, '$1')
        tests.push((f) => f.name === name)
      } else {
        // As the real Drive: `explicitlyTrashed` and anything else it does not know is an invalid query.
        return null
      }
    }
    return (f) => tests.every((t) => t(f))
  }

  // ---- fetch ----

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    const signal = init?.signal ?? undefined
    if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError')
    const query: Record<string, string> = {}
    for (const [k, v] of url.searchParams) query[k] = v

    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body ?? ''))
      const req: FakeRequest = { method, path: '/token', query, body: Object.fromEntries(form), auth: null }
      this.requests.push(req)
      const scripted = await this.scripted(req, signal)
      if (scripted) return scripted
      this.refreshes++
      if (this.tokenError) return json(400, { error: this.tokenError, error_description: 'Token has been expired or revoked.' })
      if (form.get('grant_type') !== 'refresh_token' || form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET) {
        return json(401, { error: 'invalid_client', error_description: 'Unauthorized' })
      }
      if (form.get('refresh_token') !== REFRESH_TOKEN) return json(400, { error: 'invalid_grant', error_description: 'Bad Request' })
      this.current = `ya29.fake-access-token-${String(this.issued.length + 1).padStart(4, '0')}-AbCdEfGhIjKlMnOp`
      this.issued.push(this.current)
      return json(200, { access_token: this.current, expires_in: this.expiresIn, scope: 'https://www.googleapis.com/auth/drive', token_type: 'Bearer' })
    }

    if (url.origin !== 'https://www.googleapis.com' || !url.pathname.startsWith('/drive/v3/files')) {
      throw new Error(`fake drive: unexpected url ${url.origin}${url.pathname}`)
    }
    const rest = url.pathname.slice('/drive/v3/files'.length)
    const id = rest.startsWith('/') ? decodeURIComponent(rest.slice(1)) : undefined
    let body: any
    if (typeof init?.body === 'string' && init.body !== '') body = JSON.parse(init.body)
    const req: FakeRequest = { method, path: url.pathname, id, query, body, auth: headers.get('authorization') }
    this.requests.push(req)
    this.onRequest?.(req)

    if (id === 'trash') {
      this.emptyTrashCalls++
      throw new Error('fake drive: files.emptyTrash must never be called')
    }
    const scripted = await this.scripted(req, signal)
    if (scripted) return scripted
    if (this.current === undefined || req.auth !== `Bearer ${this.current}`) {
      return json(401, errorBody(401, 'authError', 'Invalid Credentials'))
    }
    const notFound = (): Response => json(404, errorBody(404, 'notFound', `File not found: ${id}.`))

    if (id === undefined) {
      if (method !== 'GET') return json(400, errorBody(400, 'badRequest', 'Bad Request'))
      let rows: FakeFile[]
      if (query.pageToken !== undefined) {
        const kept = this.pages.get(query.pageToken)
        if (!kept) return json(400, errorBody(400, 'invalid', 'Invalid Value'))
        rows = kept
      } else {
        const match = this.matcher(query.q ?? '')
        if (!match) return json(400, errorBody(400, 'invalid', 'Invalid Value'))
        rows = [...this.files.values()].map((f) => (this.listSays.has(f.id) ? { ...f, ...this.listSays.get(f.id) } : f)).filter(match)
      }
      const size = Math.max(1, Math.min(Number(query.pageSize ?? 100), this.pageMax))
      const page = rows.slice(0, size)
      const answer: Record<string, unknown> = { files: page.map((f) => this.resource(f)) }
      if (rows.length > size) {
        const token = `page-${++this.pageSeq}`
        this.pages.set(token, rows.slice(size))
        answer.nextPageToken = token
      }
      return json(200, answer)
    }

    const file = this.files.get(id)
    if (!file) return notFound()
    if (method === 'GET') {
      const r = this.resource(file)
      const lag = this.lag.get(id)
      if (lag && lag.left > 0) {
        lag.left--
        r.trashed = lag.value
      }
      return json(200, r)
    }
    if (method === 'PATCH') {
      if (typeof body?.name === 'string') file.name = body.name
      if (query.addParents !== undefined || query.removeParents !== undefined) {
        file.parents = [...file.parents.filter((p) => p !== query.removeParents), ...(query.addParents !== undefined ? [query.addParents] : [])]
      }
      if (body?.trashed === true) {
        file.explicitlyTrashed = true
        file.trashedTime = new Date(this.now()).toISOString()
      } else if (body?.trashed === false) {
        file.explicitlyTrashed = false
        delete file.trashedTime
        this.settle()
        if (this.folderRestoreTakesAll && file.mimeType === FOLDER && !file.trashed) this.untrashUnder(file.id)
        // Measured 2026-12-08: still under a trashed folder, the item is moved to the top of My Drive.
        if (file.trashed && this.myDriveRoot !== undefined) file.parents = [this.myDriveRoot]
      }
      this.settle()
      return json(200, this.resource(file))
    }
    if (method === 'DELETE') {
      this.purge(id)
      return new Response(null, { status: 204 })
    }
    return json(400, errorBody(400, 'badRequest', 'Bad Request'))
  }

  private async scripted(req: FakeRequest, signal: AbortSignal | undefined): Promise<Response | null> {
    const s = this.scripts.find((x) => x.left > 0 && x.match(req))
    if (!s) return null
    s.left--
    const f = s.failure
    if ('network' in f) {
      // What a failed fetch may carry in its text: the engine must never pass it on.
      throw new TypeError(`fetch failed: connect ECONNRESET ${req.path} ${req.auth ?? ''} ${JSON.stringify(req.body ?? '')}`)
    }
    if ('hang' in f) {
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')))
      })
    }
    const reason = f.reason ?? (f.status === 429 ? 'rateLimitExceeded' : f.status === 401 ? 'authError' : 'backendError')
    const headers: Record<string, string> = {}
    if (f.retryAfter !== undefined) headers['retry-after'] = String(f.retryAfter)
    return json(f.status, errorBody(f.status, reason, `scripted failure for ${req.id ?? 'list'} with ${req.auth ?? 'no auth'}`), headers)
  }
}

// ---- the vault remote's name encryption ----

/** A stand-in for the vault's name encryption: the same name always gives the same text, and it can be turned back. */
export const enc = (name: string): string => 'q9' + Buffer.from(name, 'utf8').toString('hex')

const dec = (name: string): string | null => {
  if (!/^q9([0-9a-f]{2})+$/.test(name)) return null
  return Buffer.from(name.slice(2), 'hex').toString('utf8')
}

/**
 * rclone's `backend/command` for `decode` and `encode` on the vault remote. As rclone 1.76: `decode` answers one name
 * per argument and fails as a whole when any one of them does not decrypt.
 */
export function fakeCrypt(vaultRemote = 'gcrypt'): { rc: RcCaller; calls: { command: string; args: string[] }[] } {
  const calls: { command: string; args: string[] }[] = []
  const rc = (async (path: string, params: Record<string, unknown> = {}) => {
    if (path !== 'backend/command') throw new Error('unexpected rc ' + path)
    if (params.fs !== `${vaultRemote}:`) throw new Error('unexpected fs ' + String(params.fs))
    const args = params.arg as string[]
    const command = String(params.command)
    calls.push({ command, args: [...args] })
    if (command === 'encode') return { result: args.map(enc) }
    if (command === 'decode') {
      const out: string[] = []
      for (const a of args) {
        const plain = dec(a)
        if (plain === null) throw new Error(`failed to decrypt: ${a}: illegal base32 data at input byte 0`)
        out.push(plain)
      }
      return { result: out }
    }
    throw new Error('unexpected command ' + command)
  }) as RcCaller
  return { rc, calls }
}
