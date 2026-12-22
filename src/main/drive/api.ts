// Authorised calls to Google Drive v3, by file id (v13 bundle C: the bin). The only code of the app that talks to Drive
// without rclone. What it promises:
// - the access token comes from a refresh grant with the client the rclone config holds, is kept in memory until a
//   minute before it runs out, and is asked for once however many calls wait for it;
// - the token, the client secret and the refresh token are never logged and never part of an error: every error is one
//   of the fixed sentences of DRIVE_TEXT (Google's own text names file ids, a failed fetch may name anything);
// - only files.list / get / update / delete exist here. files.emptyTrash (DELETE …/files/trash) would empty the whole
//   Drive's trash: it is not implemented, and nothing that is not a file id ever becomes part of a URL (isDriveId);
// - 429, 5xx, a rate-limit 403, a lost connection and a call that got no answer in time are tried again with doubled,
//   spread waits; every call has a time limit and ends at once when its signal aborts;
// - reads start at most ten a second, writes about three a second and three at once.
// No electron import: this runs in plain Node too.

/** Google's token endpoint (google-login.ts keeps its own copy, which it does not export). */
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const FILES_URL = 'https://www.googleapis.com/drive/v3/files'
export const FOLDER_MIME = 'application/vnd.google-apps.folder'
/** Everything the bin reads of a file; nothing else is asked for. */
const FILE_FIELDS = 'id,name,parents,mimeType,trashed,explicitlyTrashed,trashedTime,size'

export const DRIVE_TEXT = {
  noClient: '이 Google 연결에는 직접 만든 클라이언트가 없어 휴지통을 쓸 수 없습니다. ‘연결 설정’에서 클라이언트 ID 를 넣고 다시 로그인해 주세요.',
  auth: 'Google 로그인이 만료되었습니다. ‘연결 설정’에서 다시 로그인해 주세요.',
  client: 'Google 클라이언트 설정이 올바르지 않아 로그인을 확인하지 못했습니다. ‘연결 설정’을 확인해 주세요.',
  rate: 'Google Drive 가 요청이 너무 많다고 답했습니다. 잠시 뒤 다시 해 주세요.',
  server: 'Google Drive 서버 오류로 하지 못했습니다. 잠시 뒤 다시 해 주세요.',
  network: 'Google Drive 에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
  timeout: 'Google Drive 가 제때 답하지 않았습니다. 잠시 뒤 다시 해 주세요.',
  forbidden: 'Google Drive 가 이 작업을 허용하지 않았습니다.',
  notFound: 'Google Drive 에서 그 항목을 찾지 못했습니다.',
  badRequest: 'Google Drive 가 요청을 받아들이지 않았습니다.',
  badAnswer: 'Google Drive 의 답을 읽지 못했습니다.',
  badId: 'Google Drive 항목 번호가 올바르지 않습니다.',
  stopped: '멈췄습니다.'
} as const

export type DriveErrorKind = keyof typeof DRIVE_TEXT

/** A failed Drive call. Its message is the fixed sentence of its kind: no id, no name, no token. */
export class DriveError extends Error {
  constructor(
    public kind: DriveErrorKind,
    public status?: number
  ) {
    super(DRIVE_TEXT[kind])
  }
}

/** The call's signal aborted. */
export class DriveStopped extends DriveError {
  constructor() {
    super('stopped')
  }
}

export type DriveCreds = { clientId: string; clientSecret: string; refreshToken: string }

/** A file as the bin reads it. `trashedAt`: epoch ms, null when Drive gives no time. `size`: bytes as stored (encrypted), null for a folder. */
export type DriveFile = {
  id: string
  name: string
  parents: string[]
  isFolder: boolean
  trashed: boolean
  explicitlyTrashed: boolean
  trashedAt: number | null
  size: number | null
}

export type DriveApiDeps = {
  /** The client and sign-in of the Drive connection; null when it has no client of its own. Read anew for every token. */
  creds: () => Promise<DriveCreds | null>
  fetch?: typeof fetch
  now?: () => number
  /** Waits `ms`; rejects when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** 0 ≤ x ≤ 1, for the spread of the waits. */
  random?: () => number
  /** Counts and codes only (retries, a new token): fit for app.log. */
  log?: (line: string) => void
  /** Time limit of one request (default 30 s). */
  timeoutMs?: number
  /** Tries after the first one (default 5). */
  maxRetries?: number
}

export type CallOptions = { signal?: AbortSignal }

/** A Drive file id: letters, digits, '_' and '-', 16 or more. Never 'trash', 'root' or anything with a '/'. */
export function isDriveId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{16,}$/.test(id)
}

const READ_INTERVAL_MS = 100
const READS_AT_ONCE = 6
const WRITE_INTERVAL_MS = 300
const WRITES_AT_ONCE = 3
const FIRST_WAIT_MS = 1000
const LONGEST_WAIT_MS = 32_000
const LONGEST_RETRY_AFTER_MS = 60_000
/** A token is not used in its last minute. */
const TOKEN_MARGIN_MS = 60_000

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DriveStopped())
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new DriveStopped())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** `work`, or DriveStopped as soon as the signal aborts (the work goes on for the others that wait for it). */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new DriveStopped())
    signal.addEventListener('abort', onAbort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** What one request came to: Google's answer, or why there is none. */
type Outcome = { status: number; body: unknown; retryAfterMs?: number } | { failed: 'network' | 'timeout' }

/** The first `reason` of a Drive error answer, when it is a plain word. */
function reasonOf(body: unknown): string {
  const reason = (body as { error?: { errors?: { reason?: unknown }[] } } | null)?.error?.errors?.[0]?.reason
  return typeof reason === 'string' && /^[A-Za-z]{1,40}$/.test(reason) ? reason : ''
}

function asFile(v: unknown): DriveFile | null {
  const f = v as Record<string, unknown> | null
  if (!f || typeof f !== 'object' || typeof f.id !== 'string') return null
  const isFolder = f.mimeType === FOLDER_MIME
  const at = typeof f.trashedTime === 'string' ? Date.parse(f.trashedTime) : NaN
  const size = typeof f.size === 'string' || typeof f.size === 'number' ? Number(f.size) : NaN
  return {
    id: f.id,
    name: typeof f.name === 'string' ? f.name : '',
    parents: Array.isArray(f.parents) ? f.parents.filter((p): p is string => typeof p === 'string') : [],
    isFolder,
    trashed: f.trashed === true,
    explicitlyTrashed: f.explicitlyTrashed === true,
    trashedAt: Number.isNaN(at) ? null : at,
    size: isFolder || !Number.isFinite(size) || size < 0 ? null : size
  }
}

/** Lets `atOnce` pieces of work run together and starts them `intervalMs` apart, never before `holdUntil()`. */
class Pace {
  private next = 0
  private active = 0
  private waiting: (() => void)[] = []

  constructor(
    private intervalMs: number,
    private atOnce: number,
    private now: () => number,
    private sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
    private holdUntil: () => number
  ) {}

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    while (this.active >= this.atOnce) {
      await new Promise<void>((resolve) => this.waiting.push(resolve))
      if (signal?.aborted) {
        // The turn goes on to the next one that waits.
        this.waiting.shift()?.()
        throw new DriveStopped()
      }
    }
    this.active++
    try {
      for (;;) {
        const now = this.now()
        const at = Math.max(now, this.next, this.holdUntil())
        this.next = at + this.intervalMs
        if (at <= now) break
        await this.sleep(at - now, signal)
        // A rate-limit answer that came meanwhile holds this start back as well.
        if (this.holdUntil() <= this.now()) break
      }
      return await work()
    } finally {
      this.active--
      this.waiting.shift()?.()
    }
  }
}

export class DriveApi {
  private fetchFn: typeof fetch
  private now: () => number
  private sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private random: () => number
  private timeoutMs: number
  private maxRetries: number
  private token: { value: string; expiresAt: number } | undefined
  private refreshing: Promise<string> | undefined
  /** After a rate-limit answer no call starts before this time. */
  private hold = 0
  private reads: Pace
  private writes: Pace

  constructor(private deps: DriveApiDeps) {
    this.fetchFn = deps.fetch ?? ((input, init) => fetch(input, init))
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? defaultSleep
    this.random = deps.random ?? Math.random
    this.timeoutMs = deps.timeoutMs ?? 30_000
    this.maxRetries = deps.maxRetries ?? 5
    this.reads = new Pace(READ_INTERVAL_MS, READS_AT_ONCE, this.now, this.sleep, () => this.hold)
    this.writes = new Pace(WRITE_INTERVAL_MS, WRITES_AT_ONCE, this.now, this.sleep, () => this.hold)
  }

  /** One page of files.list for the query `q` (the user's own drive, 1000 a page). */
  async list(p: { q: string; pageToken?: string }, o: CallOptions = {}): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
    const query = new URLSearchParams({ q: p.q, pageSize: '1000', corpora: 'user', spaces: 'drive', fields: `nextPageToken,files(${FILE_FIELDS})` })
    if (p.pageToken !== undefined) query.set('pageToken', p.pageToken)
    const r = await this.call('read', 'GET', `${FILES_URL}?${query}`, undefined, o.signal)
    if (r.status !== 200) throw this.failure(r)
    const body = r.body as { files?: unknown; nextPageToken?: unknown } | null
    if (!body || !Array.isArray(body.files)) throw new DriveError('badAnswer')
    const files = body.files.map(asFile).filter((f): f is DriveFile => f !== null)
    return typeof body.nextPageToken === 'string' && body.nextPageToken !== '' ? { files, nextPageToken: body.nextPageToken } : { files }
  }

  /** The file as it is now, or null when there is none with this id. */
  async get(id: string, o: CallOptions = {}): Promise<DriveFile | null> {
    const r = await this.call('read', 'GET', this.fileUrl(id), undefined, o.signal)
    if (r.status === 404) return null
    if (r.status !== 200) throw this.failure(r)
    const file = asFile(r.body)
    if (!file) throw new DriveError('badAnswer')
    return file
  }

  /** files.update: moves the file into or out of the trash and / or renames it. Gives it back as it is afterwards. */
  async update(id: string, patch: { trashed?: boolean; name?: string; parent?: { from: string; to: string } }, o: CallOptions = {}): Promise<DriveFile> {
    const body: Record<string, unknown> = {}
    let url = this.fileUrl(id)
    // `parent`: out of the folder `from`, into the folder `to` (the bin's repair when Drive moved a restored item).
    if (patch.parent !== undefined) {
      if (!isDriveId(patch.parent.from) || !isDriveId(patch.parent.to)) throw new DriveError('badId')
      url += `&addParents=${patch.parent.to}&removeParents=${patch.parent.from}`
    }
    if (patch.trashed !== undefined) body.trashed = patch.trashed
    if (patch.name !== undefined) body.name = patch.name
    const r = await this.call('write', 'PATCH', url, JSON.stringify(body), o.signal)
    if (r.status !== 200) throw this.failure(r)
    const file = asFile(r.body)
    if (!file) throw new DriveError('badAnswer')
    return file
  }

  /** files.delete: gone for good, a folder with everything in it. 'gone': there was no file with this id. */
  async remove(id: string, o: CallOptions = {}): Promise<'deleted' | 'gone'> {
    const r = await this.call('write', 'DELETE', this.fileUrl(id), undefined, o.signal)
    if (r.status === 404) return 'gone'
    if (r.status !== 204 && r.status !== 200) throw this.failure(r)
    return 'deleted'
  }

  private fileUrl(id: string): string {
    if (!isDriveId(id)) throw new DriveError('badId')
    return `${FILES_URL}/${id}?fields=${encodeURIComponent(FILE_FIELDS)}`
  }

  /** The error of an answer that is not what the call wanted. */
  private failure(r: { status: number; body: unknown }): DriveError {
    const reason = reasonOf(r.body)
    if (r.status === 404) return new DriveError('notFound', 404)
    if (r.status === 403) return new DriveError(reason === 'dailyLimitExceeded' || reason === 'quotaExceeded' ? 'rate' : 'forbidden', 403)
    if (r.status === 400) return new DriveError('badRequest', 400)
    if (r.status >= 500) return new DriveError('server', r.status)
    return new DriveError('badAnswer', r.status)
  }

  private say(line: string): void {
    try {
      this.deps.log?.(line)
    } catch {
      // A log that is not there changes nothing.
    }
  }

  /** How long to wait before try number `attempt + 1`: 1 s doubled each time up to 32 s, half of it spread. */
  private waitFor(attempt: number, retryAfterMs?: number): number {
    const whole = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** attempt)
    const spread = Math.round(whole / 2 + (Math.min(1, Math.max(0, this.random())) * whole) / 2)
    return retryAfterMs !== undefined ? Math.max(spread, Math.min(retryAfterMs, LONGEST_RETRY_AFTER_MS)) : spread
  }

  /**
   * One Drive call with its retries. Returns Google's answer whatever its status, except the ones that are tried again
   * (and, in the end, thrown) here: 401 once with a new token, 429 / 5xx / a rate-limit 403 / no connection / no answer
   * in time with waits.
   */
  private async call(kind: 'read' | 'write', method: string, url: string, body: string | undefined, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
    const pace = kind === 'read' ? this.reads : this.writes
    let newTokenTried = false
    for (let attempt = 0; ; ) {
      if (signal?.aborted) throw new DriveStopped()
      const token = await untilAborted(this.accessToken(), signal)
      if (signal?.aborted) throw new DriveStopped()
      let r: Outcome
      try {
        r = await pace.run(() => this.once(method, url, { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body, signal), signal)
      } catch (e) {
        // Only a stop comes out of there as an error; whatever else it is, its text is not passed on.
        throw e instanceof DriveError ? e : new DriveStopped()
      }
      if ('status' in r && r.status === 401) {
        if (this.token?.value === token) this.token = undefined
        if (newTokenTried) throw new DriveError('auth', 401)
        newTokenTried = true
        continue
      }
      const why = this.retryable(r)
      if (why === null) return r as { status: number; body: unknown }
      if (attempt >= this.maxRetries) throw new DriveError(why, 'status' in r ? r.status : undefined)
      const wait = this.waitFor(attempt, 'status' in r ? r.retryAfterMs : undefined)
      if (why === 'rate') this.hold = Math.max(this.hold, this.now() + wait)
      attempt++
      this.say(`Drive 요청 다시 시도 ${attempt}/${this.maxRetries}: ${'status' in r ? `HTTP ${r.status}` : r.failed} (${wait}ms 뒤)`)
      try {
        await this.sleep(wait, signal)
      } catch {
        throw new DriveStopped()
      }
    }
  }

  /** Why the request is tried again, or null when its answer stands. */
  private retryable(r: Outcome): 'rate' | 'server' | 'network' | 'timeout' | null {
    if ('failed' in r) return r.failed
    if (r.status === 429) return 'rate'
    if (r.status >= 500) return 'server'
    if (r.status === 403) {
      const reason = reasonOf(r.body)
      if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') return 'rate'
    }
    return null
  }

  /** One request with its time limit. Throws only DriveStopped (the caller's signal aborted). */
  private async once(method: string, url: string, headers: Record<string, string>, body: string | URLSearchParams | undefined, signal?: AbortSignal): Promise<Outcome> {
    if (signal?.aborted) throw new DriveStopped()
    const attempt = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      attempt.abort()
    }, this.timeoutMs)
    const onAbort = (): void => attempt.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await this.fetchFn(url, { method, headers, body, signal: attempt.signal })
      const text = res.status === 204 ? '' : await res.text()
      let parsed: unknown = null
      try {
        parsed = text === '' ? null : JSON.parse(text)
      } catch {
        parsed = null
      }
      const after = Number(res.headers.get('retry-after'))
      return Number.isFinite(after) && after > 0 ? { status: res.status, body: parsed, retryAfterMs: after * 1000 } : { status: res.status, body: parsed }
    } catch {
      // The error itself is dropped: a failed fetch may quote the request.
      if (signal?.aborted) throw new DriveStopped()
      return { failed: timedOut ? 'timeout' : 'network' }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** The token to send: the kept one, or a new one that every caller waiting for it shares. */
  private accessToken(): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt - TOKEN_MARGIN_MS) return Promise.resolve(this.token.value)
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = undefined
    })
    return this.refreshing
  }

  /** The refresh grant. It is not tied to one caller's signal: the others wait for the same answer. */
  private async refresh(): Promise<string> {
    let creds: DriveCreds | null
    try {
      creds = await this.deps.creds()
    } catch {
      throw new DriveError('client')
    }
    if (!creds || !creds.clientId || !creds.clientSecret || !creds.refreshToken) throw new DriveError('noClient')
    const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.refreshToken })
    for (let attempt = 0; ; attempt++) {
      const asked = this.now()
      const r = await this.once('POST', TOKEN_URL, {}, form)
      const answer = 'status' in r ? (r.body as Record<string, unknown> | null) : null
      if ('status' in r && r.status === 200 && answer && typeof answer.access_token === 'string' && answer.access_token !== '') {
        const seconds = typeof answer.expires_in === 'number' && Number.isFinite(answer.expires_in) && answer.expires_in > 0 ? answer.expires_in : 3600
        this.token = { value: answer.access_token, expiresAt: asked + seconds * 1000 }
        this.say('Drive 접근 토큰을 새로 받음')
        return answer.access_token
      }
      if (answer && answer.error === 'invalid_grant') throw new DriveError('auth')
      if (answer && typeof answer.error === 'string' && /^(invalid_client|unauthorized_client|invalid_request)$/.test(answer.error)) throw new DriveError('client')
      const why = 'failed' in r ? r.failed : r.status === 429 ? 'rate' : r.status >= 500 ? 'server' : null
      if (why === null) throw new DriveError('badAnswer', 'status' in r ? r.status : undefined)
      if (attempt >= this.maxRetries) throw new DriveError(why)
      const wait = this.waitFor(attempt)
      this.say(`Drive 토큰 요청 다시 시도 ${attempt + 1}/${this.maxRetries}: ${'status' in r ? `HTTP ${r.status}` : r.failed} (${wait}ms 뒤)`)
      await this.sleep(wait)
    }
  }
}
