// The authorised Drive v3 calls of the bin (v13 bundle C), against the in-memory Drive of helpers/fakeDrive.ts.
import { describe, expect, it } from 'vitest'
import { DRIVE_TEXT, DriveApi, DriveError, DriveStopped, isDriveId, type DriveApiDeps } from '../src/main/drive/api'
import { CLIENT_ID, CLIENT_SECRET, CREDS, FOLDER, FakeDrive, REFRESH_TOKEN, did } from './helpers/fakeDrive'

const ROOT = did('ROOT')
const A = did('A')
const B = did('B')

/** A Drive with one folder and two files, an api on a clock of its own (a sleep moves the clock, nothing waits). */
function make(over: Partial<DriveApiDeps> = {}) {
  const drive = new FakeDrive()
  drive.folder(ROOT, 'root')
  drive.file(A, 'a', ROOT, 100)
  drive.file(B, 'b', ROOT, 200)
  const t = { now: 1_000_000 }
  const slept: number[] = []
  const logged: string[] = []
  const api = new DriveApi({
    creds: async () => CREDS,
    fetch: drive.fetch,
    now: () => t.now,
    sleep: async (ms) => {
      slept.push(ms)
      t.now += ms
    },
    random: () => 1,
    log: (line) => logged.push(line),
    ...over
  })
  return { drive, api, t, slept, logged }
}

const failure = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('did not fail')
}

describe('the calls', () => {
  it('lists with the query, 1000 a page, the user’s own drive only, and only the fields that are used', async () => {
    const { drive, api } = make()
    const page = await api.list({ q: `'${ROOT}' in parents and trashed = false` })
    expect(page.files.map((f) => f.id)).toEqual([A, B])
    expect(page.nextPageToken).toBeUndefined()
    const req = drive.requests.find((r) => r.method === 'GET' && r.path === '/drive/v3/files')
    expect(req?.query).toEqual({
      q: `'${ROOT}' in parents and trashed = false`,
      pageSize: '1000',
      corpora: 'user',
      spaces: 'drive',
      fields: 'nextPageToken,files(id,name,parents,mimeType,trashed,explicitlyTrashed,trashedTime,size)'
    })
  })

  it('reads a file as the engine uses it: folder or not, the flags, the trash time and the size as numbers', async () => {
    const { drive, api } = make()
    drive.trash(A, Date.UTC(2026, 11, 7, 1, 2, 3))
    expect(await api.get(A)).toEqual({
      id: A,
      name: 'a',
      parents: [ROOT],
      isFolder: false,
      trashed: true,
      explicitlyTrashed: true,
      trashedAt: Date.UTC(2026, 11, 7, 1, 2, 3),
      size: 100
    })
    expect(await api.get(ROOT)).toEqual({ id: ROOT, name: 'root', parents: [], isFolder: true, trashed: false, explicitlyTrashed: false, trashedAt: null, size: null })
  })

  it('hands on the page token and gives the next one back', async () => {
    const { drive, api } = make()
    drive.pageMax = 1
    const first = await api.list({ q: 'trashed = false' })
    expect(first.files.length).toBe(1)
    const second = await api.list({ q: 'trashed = false', pageToken: first.nextPageToken })
    expect(second.files.length).toBe(1)
    expect(second.files[0].id).not.toBe(first.files[0].id)
  })

  it('answers null for a file that is not there', async () => {
    const { api } = make()
    expect(await api.get(did('NOPE'))).toBeNull()
  })

  it('updates by PATCH with only what is to change, and gives the file back as it is afterwards', async () => {
    const { drive, api } = make()
    drive.trash(A)
    const after = await api.update(A, { trashed: false, name: 'a2' })
    expect(after).toMatchObject({ id: A, name: 'a2', trashed: false, explicitlyTrashed: false })
    const patch = drive.requests.find((r) => r.method === 'PATCH')
    expect(patch?.body).toEqual({ trashed: false, name: 'a2' })
    expect(patch?.id).toBe(A)
  })

  it('puts a file from one folder into another in the same call', async () => {
    const { drive, api } = make()
    const other = did('OTHER')
    drive.folder(other, 'other')
    const after = await api.update(A, { trashed: true, parent: { from: ROOT, to: other } })
    expect(after.parents).toEqual([other])
    expect(after.trashed).toBe(true)
    const patch = drive.requests.find((r) => r.method === 'PATCH')
    expect(patch?.query).toMatchObject({ addParents: other, removeParents: ROOT })
    expect(patch?.body).toEqual({ trashed: true })
    expect((await failure(api.update(A, { parent: { from: 'trash', to: other } }))).message).toBe(DRIVE_TEXT.badId)
  })

  it('deletes by id, and tells a file that was already gone apart', async () => {
    const { drive, api } = make()
    expect(await api.remove(A)).toBe('deleted')
    expect(drive.files.has(A)).toBe(false)
    expect(await api.remove(A)).toBe('gone')
  })

  it('never sends a call for something that is not a file id: the word ‘trash’ would empty the whole trash', async () => {
    const { drive, api } = make()
    for (const bad of ['trash', 'root', '', 'a/b', '../trash', 'short', `${A}/copy`, `${A}?x=1`]) {
      expect(isDriveId(bad)).toBe(false)
      for (const call of [() => api.remove(bad), () => api.update(bad, { trashed: false }), () => api.get(bad)]) {
        const e = await failure(call())
        expect(e).toBeInstanceOf(DriveError)
        expect(e.message).toBe(DRIVE_TEXT.badId)
      }
    }
    expect(drive.requests).toEqual([])
    expect(drive.emptyTrashCalls).toBe(0)
  })
})

describe('the access token', () => {
  it('is fetched by a refresh grant with the stored client, once for many calls', async () => {
    const { drive, api } = make()
    await api.get(A)
    await api.get(B)
    await Promise.all([api.get(A), api.get(B)])
    expect(drive.refreshes).toBe(1)
    const grant = drive.requests.find((r) => r.path === '/token')
    expect(grant?.method).toBe('POST')
    expect(grant?.body).toEqual({ grant_type: 'refresh_token', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: REFRESH_TOKEN })
  })

  it('is asked for once when the first calls come together', async () => {
    const { drive, api } = make()
    await Promise.all([api.get(A), api.get(B), api.get(ROOT)])
    expect(drive.refreshes).toBe(1)
  })

  it('is kept until one minute before it runs out', async () => {
    const { drive, api, t } = make()
    drive.expiresIn = 3600
    await api.get(A)
    t.now += 3600_000 - 60_001
    await api.get(A)
    expect(drive.refreshes).toBe(1)
    t.now += 2
    await api.get(A)
    expect(drive.refreshes).toBe(2)
  })

  it('is fetched anew once after a 401, and the call is sent again', async () => {
    const { drive, api } = make()
    await api.get(A)
    drive.expireToken()
    expect((await api.get(A))?.id).toBe(A)
    expect(drive.refreshes).toBe(2)
  })

  it('a second 401 in a row ends the call with the sign-in sentence', async () => {
    const { drive, api } = make()
    drive.fail({ status: 401 }, 2)
    const e = await failure(api.get(A))
    expect(e.message).toBe(DRIVE_TEXT.auth)
    expect(drive.refreshes).toBe(2)
  })

  it('a sign-in Google turns down ends with the sign-in sentence, without any Drive call', async () => {
    const { drive, api } = make()
    drive.tokenError = 'invalid_grant'
    expect((await failure(api.get(A))).message).toBe(DRIVE_TEXT.auth)
    expect(drive.requests.filter((r) => r.path !== '/token')).toEqual([])
  })

  it('refuses with a fixed sentence when the connection has no client of its own', async () => {
    const { drive, api } = make({ creds: async () => null })
    const e = await failure(api.list({ q: 'trashed = true' }))
    expect(e).toBeInstanceOf(DriveError)
    expect(e.message).toBe(DRIVE_TEXT.noClient)
    expect(drive.requests).toEqual([])
  })
})

describe('retries', () => {
  it('waits longer each time after 429, 5xx and a rate-limit 403, then gets its answer', async () => {
    const { drive, api, slept } = make()
    drive.fail({ status: 429 })
    drive.fail({ status: 503 })
    drive.fail({ status: 403, reason: 'userRateLimitExceeded' })
    drive.fail({ status: 403, reason: 'rateLimitExceeded' })
    expect((await api.get(A))?.id).toBe(A)
    // random() is 1 here: the full 1 s, 2 s, 4 s, 8 s.
    expect(slept.filter((ms) => ms >= 1000)).toEqual([1000, 2000, 4000, 8000])
  })

  it('spreads the waits: between half and the whole of the doubled time', async () => {
    const { drive, api, slept } = make({ random: () => 0 })
    drive.fail({ status: 500 }, 3)
    await api.get(A)
    expect(slept.filter((ms) => ms >= 500)).toEqual([500, 1000, 2000])
  })

  it('waits as long as Google asks with Retry-After', async () => {
    const { drive, api, slept } = make()
    drive.fail({ status: 429, retryAfter: 7 })
    await api.get(A)
    expect(slept).toContain(7000)
  })

  it('gives up after five retries with a fixed sentence', async () => {
    const { drive, api } = make()
    drive.fail({ status: 429 }, 100)
    const e = await failure(api.get(A))
    expect(e).toBeInstanceOf(DriveError)
    expect(e.message).toBe(DRIVE_TEXT.rate)
    expect(drive.requests.filter((r) => r.id === A).length).toBe(6)
  })

  it('sends a call again after a connection that failed, and says so when it keeps failing', async () => {
    const { drive, api } = make()
    drive.fail({ network: true }, 2)
    expect((await api.get(A))?.id).toBe(A)
    drive.fail({ network: true }, 100)
    expect((await failure(api.remove(A))).message).toBe(DRIVE_TEXT.network)
    expect(drive.files.has(A)).toBe(true)
  })

  it('does not retry a 403 that is not about the rate, a 400 or a 404', async () => {
    const { drive, api } = make()
    drive.fail({ status: 403, reason: 'insufficientFilePermissions' })
    expect((await failure(api.update(A, { trashed: true }))).message).toBe(DRIVE_TEXT.forbidden)
    drive.fail({ status: 400, reason: 'invalid' })
    expect((await failure(api.list({ q: 'x' }))).message).toBe(DRIVE_TEXT.badRequest)
    expect((await failure(api.update(did('NOPE'), { trashed: false }))).message).toBe(DRIVE_TEXT.notFound)
    expect(drive.requests.filter((r) => r.path !== '/token').length).toBe(3)
  })

  it('a rate-limit answer holds back the other calls too', async () => {
    // Short waits (the pacing) pass at once; a long one (after the 429) lasts until the test lets it go.
    const held: (() => void)[] = []
    const made = make({
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          const pass = (): void => {
            made.t.now += ms
            resolve()
          }
          if (ms < 500) pass()
          else held.push(pass)
        })
    })
    const { drive, api } = made
    await api.get(ROOT)
    drive.fail({ status: 429 }, 1, (r) => r.id === A)
    const first = api.get(A)
    await new Promise((r) => setTimeout(r, 5))
    const second = api.get(B)
    await new Promise((r) => setTimeout(r, 5))
    expect(drive.requests.filter((r) => r.id === B).length).toBe(0)
    for (let i = 0; i < 5; i++) {
      for (const pass of held.splice(0)) pass()
      await new Promise((r) => setTimeout(r, 5))
    }
    expect((await first)?.id).toBe(A)
    expect((await second)?.id).toBe(B)
  })
})

describe('time limits and stopping', () => {
  it('gives a call that gets no answer up after its time limit, tries again, and says so in the end', async () => {
    const { drive, api } = make({ timeoutMs: 15, maxRetries: 1 })
    drive.fail({ hang: true }, 100, (r) => r.id === A)
    const e = await failure(api.get(A))
    expect(e.message).toBe(DRIVE_TEXT.timeout)
    expect(drive.requests.filter((r) => r.id === A).length).toBe(2)
  })

  it('a call under way ends at once when its signal aborts', async () => {
    const { drive, api } = make()
    drive.fail({ hang: true }, 1, (r) => r.id === A)
    const stop = new AbortController()
    const call = failure(api.get(A, { signal: stop.signal }))
    await new Promise((r) => setTimeout(r, 5))
    stop.abort()
    expect(await call).toBeInstanceOf(DriveStopped)
  })

  it('a wait between two tries ends at once when the signal aborts, and nothing more is sent', async () => {
    const stop = new AbortController()
    const { drive, api } = make({
      sleep: (ms, signal) =>
        new Promise<void>((resolve, reject) => {
          if (ms < 1000) return resolve()
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    })
    drive.fail({ status: 503 }, 100)
    const call = failure(api.remove(A, { signal: stop.signal }))
    await new Promise((r) => setTimeout(r, 5))
    const sent = drive.requests.length
    stop.abort()
    expect(await call).toBeInstanceOf(DriveStopped)
    expect(drive.requests.length).toBe(sent)
    expect(drive.files.has(A)).toBe(true)
  })

  it('a call that waits for a new token ends at once when its signal aborts; the others still get the token', async () => {
    let give: () => void = () => undefined
    const { drive, api } = make({ creds: () => new Promise((resolve) => (give = () => resolve(CREDS))) })
    const stop = new AbortController()
    const call = failure(api.remove(A, { signal: stop.signal }))
    const other = api.get(B)
    await new Promise((r) => setTimeout(r, 5))
    stop.abort()
    expect(await call).toBeInstanceOf(DriveStopped)
    give()
    expect((await other)?.id).toBe(B)
    expect(drive.files.has(A)).toBe(true)
  })

  it('sends nothing for a signal that has already aborted', async () => {
    const { drive, api } = make()
    const stop = new AbortController()
    stop.abort()
    expect(await failure(api.remove(A, { signal: stop.signal }))).toBeInstanceOf(DriveStopped)
    expect(drive.requests).toEqual([])
  })
})

describe('pacing', () => {
  it('starts at most ten reads a second', async () => {
    const { api, t } = make()
    await api.get(A)
    const started = t.now
    for (let i = 0; i < 30; i++) await api.get(A)
    expect(t.now - started).toBeGreaterThanOrEqual(2900)
  })

  it('starts writes more slowly than reads: about three a second', async () => {
    const { drive, api, t } = make()
    for (let i = 0; i < 10; i++) drive.file(did(`W${i}`), `w${i}`, ROOT)
    await api.get(A)
    const started = t.now
    for (let i = 0; i < 10; i++) await api.remove(did(`W${i}`))
    expect(t.now - started).toBeGreaterThanOrEqual(2700)
  })

  it('never has more than three writes on their way at once', async () => {
    let flying = 0
    let most = 0
    const drive = new FakeDrive()
    drive.folder(ROOT, 'root')
    for (let i = 0; i < 12; i++) drive.file(did(`W${i}`), `w${i}`, ROOT)
    const api = new DriveApi({
      creds: async () => CREDS,
      sleep: async () => undefined,
      fetch: async (input, init) => {
        const write = init?.method === 'DELETE'
        if (write) most = Math.max(most, ++flying)
        await new Promise((r) => setTimeout(r, 2))
        try {
          return await drive.fetch(input, init)
        } finally {
          if (write) flying--
        }
      }
    })
    await Promise.all(Array.from({ length: 12 }, (_, i) => api.remove(did(`W${i}`))))
    expect(most).toBe(3)
    expect(drive.files.size).toBe(1)
  })
})

describe('secrets', () => {
  it('no token, secret or id is part of any error message or log line, whatever fails', async () => {
    const { drive, api, logged } = make({ timeoutMs: 15, maxRetries: 1 })
    const messages: string[] = []
    const note = async (p: Promise<unknown>): Promise<void> => {
      messages.push((await failure(p)).message)
    }
    await api.get(A)
    for (const f of [{ status: 429 }, { status: 500 }, { status: 403, reason: 'forbidden' }, { status: 400 }, { status: 401 }, { network: true as const }, { hang: true as const }]) {
      drive.fail(f, 100, (r) => r.id === A)
      await note(api.get(A))
      await note(api.update(A, { name: 'x' }))
      await note(api.remove(A))
      // What is left of the script goes: the next round starts clean.
      ;(drive as unknown as { scripts: unknown[] }).scripts = []
    }
    drive.expireToken()
    drive.tokenError = 'invalid_grant'
    await note(api.get(A))
    drive.tokenError = 'invalid_client'
    await note(api.get(A))
    drive.tokenError = undefined
    drive.fail({ network: true }, 100, (r) => r.path === '/token')
    await note(api.get(A))
    expect(messages.length).toBe(24)
    expect(logged.length).toBeGreaterThan(0)
    const said = [...messages, ...logged].join('\n')
    for (const secret of [...drive.issued, CLIENT_SECRET, REFRESH_TOKEN, CLIENT_ID, A, 'ya29', 'Bearer']) expect(said).not.toContain(secret)
  })

  it('a folder’s mime type is the only thing that makes it one', async () => {
    const { drive, api } = make()
    drive.add({ id: did('ODD'), name: 'x', parents: [ROOT], mimeType: FOLDER + '.not' })
    expect((await api.get(did('ODD')))?.isFolder).toBe(false)
  })
})
