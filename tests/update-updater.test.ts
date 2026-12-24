// v13.20: the updater over a fake GitHub — check, streamed download with size + SHA-256 check, token header, failures.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { UpdateFetch, UpdateFetchResponse, UpdateState } from '../src/shared/update'
import { UPDATE_API_LATEST, UPDATE_API_LIST, UPDATE_TEXT } from '../src/shared/update'
import { BackupStore } from '../src/main/safety/backups'
import { Updater, pendingInstalled, type UpdaterDeps } from '../src/main/update/updater'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cv-upd-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const installerBytes = Buffer.from('MZ fake installer bytes for the updater test — '.repeat(40))
const shaOf = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

type Call = { url: string; headers: Record<string, string> }

function jsonResponse(raw: unknown, status = 200): UpdateFetchResponse {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, body: null, json: async () => raw }
}

function binResponse(bytes: Buffer, status = 200): UpdateFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (n.toLowerCase() === 'content-length' ? String(bytes.length) : null) },
    body: (async function* () {
      for (let i = 0; i < bytes.length; i += 16) yield bytes.subarray(i, i + 16)
    })(),
    json: async () => null
  }
}

function payload(
  version: string,
  o: { bytes?: Buffer; digest?: string | null; size?: number; name?: string; noExe?: boolean } = {}
): Record<string, unknown> {
  const bytes = o.bytes ?? installerBytes
  const digest = o.digest === undefined ? `sha256:${shaOf(bytes)}` : o.digest
  const assets = o.noExe
    ? [{ id: 9, name: 'notes.txt', url: 'https://api.github.com/repos/x/y/releases/assets/9', browser_download_url: 'https://github.com/x/y', size: 3 }]
    : [
        {
          id: 7,
          name: o.name ?? `CloudVault-Setup-v${version}.exe`,
          url: 'https://api.github.com/repos/JaeHeonLEE-0829/CloudVault/releases/assets/7',
          browser_download_url: `https://github.com/JaeHeonLEE-0829/CloudVault/releases/download/v${version}/CloudVault-Setup-v${version}.exe`,
          size: o.size ?? bytes.length,
          ...(digest === null ? {} : { digest })
        }
      ]
  return {
    tag_name: `v${version}`,
    name: `CloudVault v${version}`,
    body: 'notes',
    published_at: '2026-12-21T00:00:00Z',
    html_url: `https://github.com/JaeHeonLEE-0829/CloudVault/releases/tag/v${version}`,
    assets
  }
}

type Harness = {
  updater: Updater
  states: UpdateState[]
  calls: Call[]
  logs: string[]
  ready: UpdateState[]
  onChange: (s: UpdateState) => void
}

function harness(o: {
  current?: string
  token?: string | null
  auto?: boolean
  api?: () => UpdateFetchResponse | Promise<UpdateFetchResponse>
  bin?: () => UpdateFetchResponse | Promise<UpdateFetchResponse>
  extra?: Partial<UpdaterDeps>
}): Harness {
  const states: UpdateState[] = []
  const calls: Call[] = []
  const logs: string[] = []
  const ready: UpdateState[] = []
  const fetchImpl: UpdateFetch = async (url, init) => {
    calls.push({ url, headers: init.headers })
    if (url === UPDATE_API_LATEST) return o.api ? o.api() : jsonResponse(payload('13.19'))
    if (o.bin) return o.bin()
    return binResponse(installerBytes)
  }
  const h = {
    updater: undefined as unknown as Updater,
    states,
    calls,
    logs,
    ready,
    onChange: (s: UpdateState) => {
      states.push(s)
      if (s.phase === 'ready') ready.push(s)
    }
  }
  h.updater = new Updater({
    currentVersion: o.current ?? '13.19.0',
    dir: dir,
    token: () => o.token ?? null,
    autoUpdate: () => o.auto ?? false,
    fetch: fetchImpl,
    log: (line) => void logs.push(line),
    onChange: h.onChange,
    ...o.extra
  })
  return h
}

const untilReady = async (h: Harness): Promise<UpdateState> => {
  for (let i = 0; i < 500; i++) {
    if (h.ready.length > 0) return h.ready[0]
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('never became ready')
}

describe('Updater: checking', () => {
  it('says up to date when the latest tag is not newer; nothing is downloaded', async () => {
    const h = harness({ current: '13.19.0' })
    const s = await h.updater.check()
    expect(s.phase).toBe('up-to-date')
    expect(s.latest?.tag).toBe('v13.19')
    expect(s.checkedAt).not.toBeNull()
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].url).toBe(UPDATE_API_LATEST)
    expect(h.calls[0].headers.Authorization).toBeUndefined()
    expect(h.updater.installerPath()).toBeNull()
  })

  it('a newer tag with autoUpdate off: available, no download yet; download() then finishes', async () => {
    const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20')) })
    const s = await h.updater.check()
    expect(s.phase).toBe('available')
    expect(s.latest?.tag).toBe('v13.20')
    expect(h.calls).toHaveLength(1)
    const done = await h.updater.download()
    expect(done.phase).toBe('ready')
    expect(existsSync(h.updater.installerPath()!)).toBe(true)
    expect(readFileSync(h.updater.installerPath()!).equals(installerBytes)).toBe(true)
    expect(h.ready).toHaveLength(1)
    expect(path.basename(h.updater.installerPath()!)).toBe('CloudVault-Setup-v13.20.exe')
    expect(h.calls[1].url).toBe('https://api.github.com/repos/JaeHeonLEE-0829/CloudVault/releases/assets/7')
    expect(h.calls[1].headers.Accept).toBe('application/octet-stream')
  })

  it('autoUpdate on: check starts the download by itself and notifies once when ready', async () => {
    let notified = 0
    const h = harness({
      current: '13.19.0',
      auto: true,
      token: 'ghp_secret_token',
      api: () => jsonResponse(payload('13.20')),
      extra: { notifyReady: () => void notified++ }
    })
    await h.updater.check()
    const ready = await untilReady(h)
    expect(ready.phase).toBe('ready')
    expect(notified).toBe(1)
    expect(existsSync(h.updater.installerPath()!)).toBe(true)
    // The token goes on the API call and the asset call, never into the log.
    expect(h.calls[0].headers.Authorization).toBe('Bearer ghp_secret_token')
    expect(h.calls[1].headers.Authorization).toBe('Bearer ghp_secret_token')
    expect(h.logs.join('\n')).not.toContain('ghp_secret_token')
    expect(JSON.stringify(h.states)).not.toContain('ghp_secret_token')
    expect(h.updater.readyToInstallOnQuit()).toBe(true)
    // progress was reported and finished at the full size
    const progress = h.states.filter((s) => s.progress !== null)
    expect(progress.length).toBeGreaterThan(0)
    expect(progress.at(-1)?.progress?.done).toBe(installerBytes.length)
  })

  it('canAuto false (a development run): auto setting on still only checks, never downloads by itself', async () => {
    const h = harness({
      current: '13.19.0',
      auto: true,
      api: () => jsonResponse(payload('13.20')),
      extra: { canAuto: () => false }
    })
    const s = await h.updater.check()
    expect(s.phase).toBe('available')
    expect(s.autoUpdate).toBe(true)
    expect(h.calls).toHaveLength(1)
    h.updater.start()
    h.updater.stopTimers()
  })

  it('is ready without fetching again when a verified file is already there', async () => {
    const h = harness({
      current: '13.19.0',
      api: () => jsonResponse(payload('13.20'))
    })
    await h.updater.check()
    const target = path.join(dir, 'downloads', 'CloudVault-Setup-v13.20.exe')
    await h.updater.download()
    expect(existsSync(target)).toBe(true)
    // A fresh updater with the same folder (the app was restarted) finds the file and trusts the digest.
    const h2 = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20')) })
    await h2.updater.check()
    const done = await h2.updater.download()
    expect(done.phase).toBe('ready')
    expect(h2.calls).toHaveLength(1) // only the API call: no second download
  })

  it('re-downloads when the file left in the folder does not match the digest', async () => {
    const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20')) })
    await h.updater.check()
    const dl = path.join(dir, 'downloads')
    mkdirSync(dl, { recursive: true })
    const target = path.join(dl, 'CloudVault-Setup-v13.20.exe')
    writeFileSync(target, Buffer.alloc(installerBytes.length, 0x41)) // same size, wrong bytes
    const done = await h.updater.download()
    expect(done.phase).toBe('ready')
    expect(readFileSync(target).equals(installerBytes)).toBe(true)
    expect(h.calls).toHaveLength(2)
  })

  it('a release without an .exe is an error naming the tag', async () => {
    const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20', { noExe: true })) })
    const s = await h.updater.check()
    expect(s.phase).toBe('error')
    expect(s.error).toBe(UPDATE_TEXT.noAsset('v13.20'))
    expect(s.latest).toBeNull()
  })

  it('a 404 with no token says a token is needed; with a token it points at permissions', async () => {
    const anon = harness({ current: '13.19.0', api: () => jsonResponse({ message: 'Not Found' }, 404) })
    const a = await anon.updater.check()
    expect(a.phase).toBe('auth')
    expect(a.error).toContain('비공개')
    expect(a.hasToken).toBe(false)

    const tok = harness({ current: '13.19.0', token: 'ghp_x', api: () => jsonResponse({ message: 'Not Found' }, 404) })
    const b = await tok.updater.check()
    expect(b.phase).toBe('auth')
    expect(b.hasToken).toBe(true)
    expect(b.error).toContain('Contents: Read')
  })

  it('a 401 is auth; a 500 or a thrown fetch is an error', async () => {
    const h401 = harness({ current: '13.19.0', api: () => jsonResponse({ message: 'Bad credentials' }, 401) })
    expect((await h401.updater.check()).phase).toBe('auth')

    const h500 = harness({ current: '13.19.0', api: () => jsonResponse({}, 500) })
    const e500 = await h500.updater.check()
    expect(e500.phase).toBe('error')
    expect(e500.error).toContain('HTTP 500')

    const hNet = harness({
      current: '13.19.0',
      api: () => {
        throw new Error('getaddrinfo ENOTFOUND api.github.com')
      }
    })
    const net = await hNet.updater.check()
    expect(net.phase).toBe('error')
    expect(net.error).toBe(UPDATE_TEXT.network)
    expect(hNet.logs.join('\n')).toContain('ENOTFOUND')
  })

  it('a response that is not a release is an error, and a second check while one runs is ignored', async () => {
    const bad = harness({ current: '13.19.0', api: () => jsonResponse({ hello: 'world' }) })
    expect((await bad.updater.check()).error).toBe(UPDATE_TEXT.badAnswer)

    let release: (() => void) | undefined
    const slow = harness({
      current: '13.19.0',
      api: () =>
        new Promise<UpdateFetchResponse>((resolve) => {
          release = () => resolve(jsonResponse(payload('13.19')))
        })
    })
    const first = slow.updater.check()
    const second = await slow.updater.check()
    expect(second.phase).toBe('checking')
    release?.()
    expect((await first).phase).toBe('up-to-date')
    expect(slow.calls).toHaveLength(1)
  })
})

describe('Updater: downloading', () => {
  it('a wrong SHA-256 digest is an error and leaves neither the file nor the part', async () => {
    const h = harness({
      current: '13.19.0',
      api: () => jsonResponse(payload('13.20', { digest: `sha256:${'0'.repeat(64)}` }))
    })
    await h.updater.check()
    const s = await h.updater.download()
    expect(s.phase).toBe('error')
    expect(s.error).toBe(UPDATE_TEXT.hashMismatch)
    expect(h.updater.installerPath()).toBeNull()
    const dl = path.join(dir, 'downloads')
    expect(readdirSync(dl)).toEqual([])
  })

  it('a size that differs from the release is an error', async () => {
    const h = harness({
      current: '13.19.0',
      api: () => jsonResponse(payload('13.20', { size: installerBytes.length + 10 }))
    })
    await h.updater.check()
    const s = await h.updater.download()
    expect(s.phase).toBe('error')
    expect(s.error).toBe(UPDATE_TEXT.sizeMismatch)
    expect(readdirSync(path.join(dir, 'downloads'))).toEqual([])
  })

  it('an asset with no digest is accepted on its size alone', async () => {
    const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20', { digest: null })) })
    await h.updater.check()
    const s = await h.updater.download()
    expect(s.phase).toBe('ready')
  })

  it('a download HTTP failure becomes auth/error, not a crash', async () => {
    const h = harness({
      current: '13.19.0',
      api: () => jsonResponse(payload('13.20')),
      bin: () => jsonResponse({ message: 'Bad credentials' }, 401)
    })
    await h.updater.check()
    const s = await h.updater.download()
    expect(s.phase).toBe('auth')
    expect(s.progress).toBeNull()
  })

  it('a download that stops sending or can not be written ends in error, so it can be tried again', async () => {
    const calls: string[] = []
    const h = harness({
      current: '13.19.0',
      extra: {
        stallMs: 100,
        fetch: async (url, init) => {
          calls.push(url)
          if (url === UPDATE_API_LATEST) return jsonResponse(payload('13.20'))
          const res = binResponse(installerBytes)
          if (calls.length > 2) {
            // the folder is gone when the first bytes are written; the chunk is bigger than the stream's buffer
            rmSync(path.join(dir, 'downloads'), { recursive: true })
            return { ...res, body: (async function* () { yield Buffer.alloc(1024 * 1024) })() }
          }
          return {
            ...res,
            body: (async function* () {
              yield installerBytes.subarray(0, 16)
              await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
            })()
          }
        }
      }
    })
    await h.updater.check()
    expect(await h.updater.download()).toMatchObject({ phase: 'error', error: UPDATE_TEXT.stalled })
    expect(await h.updater.download()).toMatchObject({ phase: 'error', error: UPDATE_TEXT.saveFailed })
    expect(calls).toHaveLength(3)
    // The disk's error names the file: only its code is written down.
    expect(h.logs.join('\n')).not.toContain(path.basename(dir))
  })

  it('says why a download failed: no connection, cut off, no space, the file gone', async () => {
    const failing = async (bin: () => UpdateFetchResponse): Promise<UpdateState> => {
      const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20')), bin })
      await h.updater.check()
      return h.updater.download()
    }
    const cut = (e: Error): UpdateFetchResponse => ({
      ...binResponse(installerBytes),
      body: (async function* () {
        yield installerBytes.subarray(0, 4)
        throw e
      })()
    })
    expect((await failing(() => { throw new TypeError('fetch failed') })).error).toBe(UPDATE_TEXT.network)
    expect((await failing(() => cut(new TypeError('terminated')))).error).toBe(UPDATE_TEXT.disconnected)
    expect((await failing(() => cut(Object.assign(new Error('write'), { code: 'ENOSPC' })))).error).toBe(UPDATE_TEXT.noSpace(installerBytes.length))
    expect((await failing(() => jsonResponse({}, 502))).error).toContain('설치 파일을 내려받지 못했습니다(HTTP 502)')
    // The release changed since the check: trying again starts with a check.
    expect(await failing(() => jsonResponse({}, 404))).toMatchObject({ phase: 'error', error: UPDATE_TEXT.assetGone, latest: null })
  })

  it('removes the installers of older versions, and offers the download again when the ready file is gone', async () => {
    const dl = path.join(dir, 'downloads')
    mkdirSync(dl)
    writeFileSync(path.join(dl, 'CloudVault-Setup-v13.18.exe'), 'old')
    const h = harness({ current: '13.19.0', api: () => jsonResponse(payload('13.20')) })
    await h.updater.check()
    expect((await h.updater.download()).phase).toBe('ready')
    expect(readdirSync(dl)).toEqual(['CloudVault-Setup-v13.20.exe'])
    rmSync(path.join(dl, 'CloudVault-Setup-v13.20.exe'))
    expect(h.updater.readyToInstallOnQuit()).toBe(false)
    expect(h.updater.state()).toMatchObject({ phase: 'error', error: UPDATE_TEXT.notReady })
    expect((await h.updater.download()).phase).toBe('ready')
  })

  it('download() before any newer release known does nothing', async () => {
    const h = harness({ current: '13.19.0' })
    const s = await h.updater.download()
    expect(s.phase).toBe('idle')
    expect(h.calls).toHaveLength(0)
  })
})

describe('Updater: settings and lifecycle', () => {
  it('setAutoUpdate and refresh: turning auto on schedules a check, refresh clears an auth wait', async () => {
    let auto = false
    const h = harness({
      current: '13.19.0',
      auto: false,
      api: () => jsonResponse({}, 404),
      extra: { autoUpdate: () => auto }
    })
    const auth = await h.updater.check()
    expect(auth.phase).toBe('auth')
    auto = true
    const refreshed = h.updater.refresh()
    expect(refreshed.phase).toBe('idle')
    expect(refreshed.autoUpdate).toBe(true)

    const on = h.updater.setAutoUpdate(true)
    expect(on.autoUpdate).toBe(true)
    h.updater.stopTimers()
    auto = false
    const offState = h.updater.setAutoUpdate(false)
    expect(offState.autoUpdate).toBe(false)
  })

  it('state() reflects a token saved after the updater was made (hasToken only, never the value)', () => {
    let token: string | null = null
    const h = harness({ current: '13.19.0', extra: { token: () => token } })
    expect(h.updater.state().hasToken).toBe(false)
    token = 'ghp_new'
    const s = h.updater.state()
    expect(s.hasToken).toBe(true)
    expect(JSON.stringify(s)).not.toContain('ghp_new')
  })
})

describe('Updater: test builds and picking a version', () => {
  const testBuild = (version: string): object => ({ ...payload(version), tag_name: `test-${version}`, prerelease: true })
  const list = (): UpdateFetchResponse =>
    jsonResponse([payload('13.27'), payload('13.28'), payload('13.29'), payload('13.30'), testBuild('13.30.4'), testBuild('13.30.5')])
  /** 설정을 흉내 낸다: pin 은 index.ts 처럼 자동 업데이트를 함께 끈다. */
  const setup = (o: { current?: string; channel?: 'stable' | 'test'; auto?: boolean; bin?: UpdateFetch } = {}) => {
    const set = { auto: o.auto ?? false, channel: o.channel ?? 'stable', pinned: null as string | null }
    const urls: string[] = []
    const h = harness({
      current: o.current ?? '13.30.0',
      extra: {
        autoUpdate: () => set.auto,
        channel: () => set.channel,
        pinned: () => set.pinned,
        pin: (v) => {
          set.auto = false
          set.pinned = v
        },
        fetch: async (url, init) => {
          urls.push(url)
          if (url === UPDATE_API_LIST) return list()
          if (url === UPDATE_API_LATEST) return jsonResponse(payload('13.30'))
          return o.bin ? o.bin(url, init) : binResponse(installerBytes)
        }
      }
    })
    return { ...h, set, urls }
  }
  const nameOf = (u: Updater): string => path.basename(u.installerPath() ?? '')

  it('stable follows releases/latest only; test follows the highest of the list, releases included', async () => {
    const stable = setup()
    expect(await stable.updater.check()).toMatchObject({ phase: 'up-to-date', channel: 'stable' })
    expect(stable.urls).toEqual([UPDATE_API_LATEST])
    const test = setup({ channel: 'test' })
    expect(await test.updater.check()).toMatchObject({ phase: 'available', latest: { tag: 'test-13.30.5', prerelease: true } })
    expect(test.urls).toEqual([UPDATE_API_LIST])
  })

  it('back to stable: a test build already downloaded is not installed any more', async () => {
    const h = setup({ channel: 'test' })
    await h.updater.check()
    await h.updater.download()
    expect(h.updater.readyToInstallOnQuit()).toBe(true)
    h.set.channel = 'stable'
    expect(h.updater.channelChanged()).toMatchObject({ phase: 'idle', latest: null })
    expect(h.updater.readyToInstallOnQuit()).toBe(false)
  })

  it('lists down to 13.28 and refuses what is not in it, or is the version now', async () => {
    const h = setup()
    expect(() => h.updater.pick('v13.29')).toThrow(UPDATE_TEXT.badPick)
    expect((await h.updater.list()).map((r) => r.tag)).toEqual(['test-13.30.5', 'test-13.30.4', 'v13.30', 'v13.29', 'v13.28'])
    for (const bad of ['v13.27', 'v13.30', undefined]) expect(() => h.updater.pick(bad)).toThrow(UPDATE_TEXT.badPick)
    expect(h.set.pinned).toBeNull()
  })

  it('a picked lower version replaces a ready one, stays, and only it is installed', async () => {
    const h = setup({ channel: 'test', auto: true })
    await h.updater.check()
    await untilReady(h)
    await h.updater.list()
    const s = await h.updater.pick('v13.29')
    h.updater.stopTimers()
    expect(s).toMatchObject({ phase: 'ready', picked: true, pinned: '13.29.0', autoUpdate: false })
    expect(nameOf(h.updater)).toBe('CloudVault-Setup-v13.29.exe')
    expect(readdirSync(path.join(dir, 'downloads'))).toEqual(['CloudVault-Setup-v13.29.exe'])
  })

  it('picking during a download drops that download; its late end changes nothing', async () => {
    const h = setup({
      channel: 'test',
      bin: async (_url, init) => {
        if (h.urls.length > 3) return binResponse(installerBytes)
        return {
          ...binResponse(installerBytes),
          body: (async function* () {
            yield installerBytes.subarray(0, 16)
            await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
          })()
        }
      }
    })
    await h.updater.list()
    await h.updater.check()
    const first = h.updater.download()
    await new Promise((r) => setTimeout(r, 30))
    expect((await h.updater.pick('v13.28')).phase).toBe('ready')
    await first
    expect(nameOf(h.updater)).toBe('CloudVault-Setup-v13.28.exe')
    expect(h.states.some((s) => s.phase === 'error')).toBe(false)
    expect(h.ready).toHaveLength(1)
  })

  it('following the latest again drops the picked installer', async () => {
    const h = setup()
    await h.updater.list()
    await h.updater.pick('v13.29')
    h.set.auto = true
    h.set.pinned = null
    expect(h.updater.setAutoUpdate(true)).toMatchObject({ phase: 'idle', picked: false, pinned: null })
    h.updater.stopTimers()
    expect(h.updater.readyToInstallOnQuit()).toBe(false)
  })

  it('a lower version is installed only after a backup; a newer one needs none', async () => {
    const h = setup()
    await h.updater.list()
    await h.updater.pick('v13.29')
    writeFileSync(path.join(dir, 'settings.json'), '{}')
    const store = (free: number): BackupStore =>
      new BackupStore({ profile: dir, rcloneConf: () => null, app: '13.30.0', build: 'x', freeBytes: () => free })
    expect(h.updater.mayInstall(() => store(0).make('manual'))).toBe(false)
    expect(h.updater.mayInstall(() => store(1e12).make('manual'))).toBe(true)
    expect(store(1e12).list()).toHaveLength(1)
    await h.updater.pick('test-13.30.5')
    expect(h.updater.mayInstall(() => null)).toBe(true)
  })

  it('a pin that can not be saved changes nothing', async () => {
    const h = harness({
      current: '13.30.0',
      extra: {
        fetch: async () => list(),
        pin: () => {
          throw new Error('disk')
        }
      }
    })
    await h.updater.list()
    expect(() => h.updater.pick('v13.29')).toThrow('disk')
    expect(h.updater.state().phase).toBe('idle')
  })
})

// v13.23: a pending marker left by an older helper after the update was already installed is stale — the running app
// silences and clears it instead of warning. Anything newer (or unreadable) keeps warning.
describe('pending marker left after a successful install (v13.23)', () => {
  it('is stale when its version is the running app version or older', () => {
    expect(pendingInstalled(JSON.stringify({ version: 'v13.23', installer: 'CloudVault.Setup.13.23.0.exe', at: 1 }), '13.23.0')).toBe(true)
    expect(pendingInstalled(JSON.stringify({ version: 'v13.22', installer: 'x.exe', at: 1 }), '13.23.0')).toBe(true)
    expect(pendingInstalled(JSON.stringify({ version: '13.23.0', installer: 'x.exe', at: 1 }), '13.23.0')).toBe(true)
  })

  it('keeps warning for a newer version and for anything it cannot read', () => {
    expect(pendingInstalled(JSON.stringify({ version: 'v13.24', installer: 'x.exe', at: 1 }), '13.23.0')).toBe(false)
    expect(pendingInstalled(JSON.stringify({ version: '', installer: 'x.exe', at: 1 }), '13.23.0')).toBe(false)
    expect(pendingInstalled(JSON.stringify({ at: 1 }), '13.23.0')).toBe(false)
    expect(pendingInstalled('not json', '13.23.0')).toBe(false)
    expect(pendingInstalled(JSON.stringify({ version: 'vNext', at: 1 }), '13.23.0')).toBe(false)
  })
})
