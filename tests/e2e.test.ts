// End-to-end against a real `rclone rcd`, using local folders in place of the clouds:
//   src    (alias -> local folder)  plays MEGA, and is protected
//   gdrive (alias -> local folder)  plays Google Drive
//   gcrypt (crypt -> gdrive:vault)  is the encrypted vault
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { createClient } from '../src/main/rclone/client'
import { classifyError, MigrationQueue } from '../src/main/migration/queue'
import { LIST_CAP, Verifier } from '../src/main/verify/report'
import * as setup from '../src/main/setup'
import * as vault from '../src/main/vault/mount'
import { LocalBackup } from '../src/main/subscription'
import type { MigrationState, Settings } from '../src/shared/types'

const settings: Settings = {
  sourceRemote: 'src',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: false,
  extraProtected: []
}

let tmp: string
let srcDir: string
let dstDir: string
let conf: string
let daemon: RcloneDaemon

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).replace(/\\/g, '/')]
  })
}

const snapshot = (dir: string): string =>
  walk(dir)
    .sort()
    .map((f) => `${f}:${statSync(path.join(dir, f)).size}:${statSync(path.join(dir, f)).mtimeMs}`)
    .join('\n')

function untilPhase(q: MigrationQueue, phases: MigrationState['phase'][], ms = 60000): Promise<MigrationState> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${phases}; now ${q.state.phase}`)), ms)
    const check = (s: MigrationState): void => {
      if (phases.includes(s.phase)) {
        clearTimeout(t)
        q.off('update', check)
        resolve(s)
      }
    }
    q.on('update', check)
    check(q.state)
  })
}

function newQueue(name: string, extra: Partial<ConstructorParameters<typeof MigrationQueue>[0]> = {}): MigrationQueue {
  return new MigrationQueue({
    rc: () => daemon.rc,
    statePath: path.join(tmp, name),
    sourceRemote: 'src',
    destRemote: 'gcrypt',
    protectedRemotes: () => setup.protectedRemotes(daemon.rc, settings),
    pollMs: 100,
    retryDelayMs: 100,
    ...extra
  })
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'cloudvault-test-'))
  srcDir = path.join(tmp, 'src')
  dstDir = path.join(tmp, 'dst')
  conf = path.join(tmp, 'rclone.conf')
  mkdirSync(path.join(srcDir, '사진', '2024 여행'), { recursive: true })
  mkdirSync(path.join(srcDir, 'docs'), { recursive: true })
  mkdirSync(dstDir, { recursive: true })
  writeFileSync(path.join(srcDir, '사진', '2024 여행', '바다 풍경 (최종).txt'), 'sea '.repeat(1000))
  writeFileSync(path.join(srcDir, '사진', 'a.bin'), Buffer.alloc(300_000, 7))
  writeFileSync(path.join(srcDir, 'docs', 'readme.md'), '# hello')
  writeFileSync(path.join(srcDir, 'root-file.txt'), 'at the top level')
  writeFileSync(conf, '')

  daemon = new RcloneDaemon({ configPath: conf, env: { RCLONE_BWLIMIT: 'off' } })
  await daemon.start()
  const rc = daemon.rc
  await rc('config/create', { name: 'src', type: 'alias', parameters: { remote: srcDir } })
  await rc('config/create', { name: 'gdrive', type: 'alias', parameters: { remote: dstDir } })
}, 60000)

afterAll(async () => {
  await daemon?.stop()
  rmSync(tmp, { recursive: true, force: true })
})

describe('daemon', () => {
  it('requires the per-launch credentials', async () => {
    const version = await daemon.rc<{ version: string }>('core/version')
    expect(version.version).toMatch(/^v1\./)
    expect(daemon.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    // By node:http, as the app's own client: the global fetch refuses some ports outright ("bad port"), and the
    // port is a random free one.
    const anonymous = await new Promise<number>((resolve, reject) => {
      const req = http.request(`${daemon.url}/core/version`, { method: 'POST', agent: false }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
    expect(anonymous).toBe(401)
    const wrong = createClient({ url: daemon.url, user: 'cv', pass: 'wrong' })
    await expect(wrong('core/version')).rejects.toThrow()
  })

  it('a daemon started on its own config makes rclone processes it starts default to that config', async () => {
    // `rclone config file` only prints which config file is in use.
    const out = await daemon.rc<{ result: string }>('core/command', {
      command: 'config',
      arg: ['file'],
      returnType: 'COMBINED_OUTPUT'
    })
    expect(out.result.toLowerCase()).toContain(conf.toLowerCase())
  })

  it('a daemon whose port is taken before rclone can bind it starts on another port', async () => {
    // The port is picked by opening and closing a listener, and another process can take it before rclone binds
    // it: here a stand-in for another daemon starting at the same time, which turns away our credentials.
    const blocker = http.createServer((_req, res) => res.writeHead(401).end())
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const taken = (blocker.address() as AddressInfo).port
    const ownConf = path.join(tmp, 'taken-port.conf')
    writeFileSync(ownConf, '')
    const exits: (number | null)[] = []
    const other = new RcloneDaemon({ configPath: ownConf, firstPort: taken, onExit: (code) => exits.push(code) })
    try {
      await other.start()
      expect(other.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(other.url).not.toBe(`http://127.0.0.1:${taken}`)
      expect((await other.rc<{ version: string }>('core/version')).version).toMatch(/^v1\./)
      // The attempt that could not bind is start()'s own business, not a running daemon that went away.
      expect(exits).toEqual([])
    } finally {
      await other.stop()
      await new Promise((resolve) => blocker.close(resolve))
    }
  }, 30000)

  it('stop() during start() does not launch another rclone', async () => {
    // The first attempt is still waiting for an answer on a taken port when the app quits and calls stop().
    const blocker = http.createServer((_req, res) => res.writeHead(401).end())
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const ownConf = path.join(tmp, 'stop-during-start.conf')
    writeFileSync(ownConf, '')
    const other = new RcloneDaemon({ configPath: ownConf, firstPort: (blocker.address() as AddressInfo).port })
    try {
      const starting = other.start()
      await new Promise((resolve) => setTimeout(resolve, 50))
      const stopping = other.stop()
      await expect(starting).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
      await stopping
      expect(other.running).toBe(false)
    } finally {
      await other.stop()
      await new Promise((resolve) => blocker.close(resolve))
    }
  }, 30000)

  it('keepStarting keeps trying with a delay until rclone is up, and gives up when told', async () => {
    // An rclone that can not start: node exits at once on the `rcd` argument.
    const ownConf = path.join(tmp, 'keep-starting.conf')
    writeFileSync(ownConf, '')
    const other = new RcloneDaemon({ configPath: ownConf, rclonePath: process.execPath })
    const calls: number[] = []
    const ends: number[] = []
    let upFrom = 2 // the start() call from which rclone can be started again
    const start = other.start.bind(other)
    other.start = () => {
      calls.push(Date.now())
      if (calls.length >= upFrom) other.rclonePath = daemon.rclonePath
      return start().finally(() => ends.push(Date.now()))
    }
    try {
      expect(await other.keepStarting(() => false, 300)).toBe(true)
      expect(other.running).toBe(true)
      expect(calls).toHaveLength(2)
      // A pause of about delayMs, not an immediate retry (timers can fire a millisecond or so early by Date.now()).
      expect(calls[1] - ends[0]).toBeGreaterThanOrEqual(250)
      await other.stop()

      upFrom = Infinity
      other.rclonePath = process.execPath
      calls.length = 0
      ends.length = 0
      expect(await other.keepStarting(() => calls.length >= 1, 300)).toBe(false)
      expect(calls).toHaveLength(1)
      expect(other.running).toBe(false)
    } finally {
      await other.stop()
    }
  }, 60000)

  it('a daemon that answered and later dies calls onExit once', async () => {
    const ownConf = path.join(tmp, 'dies-later.conf')
    writeFileSync(ownConf, '')
    const exits: (number | null)[] = []
    const other = new RcloneDaemon({ configPath: ownConf, onExit: (code) => exits.push(code) })
    try {
      await other.start()
      // rclone goes away by itself, not through stop(): the app restarts it from onExit.
      await other.rc('core/quit').catch(() => undefined)
      for (let i = 0; i < 100 && other.running; i++) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(other.running).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(exits).toHaveLength(1)
    } finally {
      await other.stop()
    }
  }, 30000)

  it('three failed attempts end in the same error and never call onExit', async () => {
    // An rclone that can not start: node exits at once on the `rcd` argument. A preload script counts the launches.
    const counter = path.join(tmp, 'count-launch.cjs')
    const launches = path.join(tmp, 'launches.txt')
    writeFileSync(counter, `require('fs').appendFileSync(${JSON.stringify(launches)}, 'x')`)
    writeFileSync(launches, '')
    const ownConf = path.join(tmp, 'never-starts.conf')
    writeFileSync(ownConf, '')
    const exits: (number | null)[] = []
    const other = new RcloneDaemon({
      configPath: ownConf,
      rclonePath: process.execPath,
      env: { NODE_OPTIONS: `--require ${counter}` },
      onExit: (code) => exits.push(code)
    })
    await expect(other.start()).rejects.toThrow('rclone rcd 가 시작 직후 종료되었습니다.')
    expect(readFileSync(launches, 'utf8')).toBe('xxx')
    expect(other.running).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(exits).toEqual([])
  }, 30000)
})

describe('setup', () => {
  it('lets the vault be re-created with other passwords while it is still empty', async () => {
    await setup.createVault(daemon.rc, settings, {})
    const first = (await setup.dumpConfig(daemon.rc)).gcrypt.password
    expect(await setup.vaultIsEmpty(daemon.rc, settings)).toBe(true)
    await setup.resetVault(daemon.rc, settings)
    expect((await setup.dumpConfig(daemon.rc)).gcrypt).toBeUndefined()
    await expect(setup.createVault(daemon.rc, settings, { password: 'short', salt: 'short' })).rejects.toThrow(/12자/)
    await setup.createVault(daemon.rc, settings, { password: 'my own password 1', salt: 'my own password 2' })
    expect((await setup.dumpConfig(daemon.rc)).gcrypt.password).not.toBe(first)
    const kit = await setup.recoveryKitText(daemon.rc, daemon.rclonePath, settings)
    expect(kit).toContain('my own password 1')
    expect(kit).toContain('my own password 2')
    await setup.resetVault(daemon.rc, settings)
  })

  it('creates the vault once and refuses to replace its passwords', async () => {
    await setup.createVault(daemon.rc, settings, {})
    await expect(setup.createVault(daemon.rc, settings, {})).rejects.toThrow(/이미 있습니다/)
    const dump = await setup.dumpConfig(daemon.rc)
    expect(dump.gcrypt.type).toBe('crypt')
    expect(dump.gcrypt.remote).toBe('gdrive:vault')
  })

  it('recovery kit holds passwords that really open the vault', async () => {
    const text = await setup.recoveryKitText(daemon.rc, daemon.rclonePath, settings)
    const password = /password\)\s*: (\S+)/.exec(text)![1]
    const salt = /password2\)\s*: (\S+)/.exec(text)![1]
    expect(password.length).toBeGreaterThan(30)
    expect(salt.length).toBeGreaterThan(30)
    expect(password).not.toBe(salt)
    // Rebuilt from the kit alone, in a separate config, later in the suite.
    writeFileSync(path.join(tmp, 'kit.json'), JSON.stringify({ password, salt }))
  })

  it('logging in again as a different account really switches accounts', async () => {
    const a = path.join(tmp, 'account-a')
    const b = path.join(tmp, 'account-b')
    mkdirSync(path.join(a, 'from-a'), { recursive: true })
    mkdirSync(path.join(b, 'from-b'), { recursive: true })
    const names = async (): Promise<string[]> => (await vault.list(daemon.rc, 'swap', '')).map((e) => e.name)

    await setup.replaceRemote(daemon.rc, 'swap', 'alias', { remote: a }, 'fail')
    expect(await names()).toEqual(['from-a'])
    await setup.replaceRemote(daemon.rc, 'swap', 'alias', { remote: b }, 'fail')
    expect(await names()).toEqual(['from-b'])

    // A failed login reports the error and leaves the previous working account in place.
    await expect(
      setup.replaceRemote(daemon.rc, 'swap', 'alias', { remote: path.join(tmp, 'no-such-account') }, '로그인 실패')
    ).rejects.toThrow(/로그인 실패/)
    expect(await names()).toEqual(['from-b'])

    // A failed first login leaves nothing behind.
    await expect(
      setup.replaceRemote(daemon.rc, 'fresh', 'alias', { remote: path.join(tmp, 'no-such-account') }, '로그인 실패')
    ).rejects.toThrow(/로그인 실패/)
    expect((await setup.dumpConfig(daemon.rc)).fresh).toBeUndefined()
  }, 30000)

  it('rejects values that are not a Google OAuth client before opening the browser', () => {
    const good = '123456789012-abcdefghijklmnopqrstuvwxyz123456.apps.googleusercontent.com'
    expect(() => setup.validateClient({})).not.toThrow()
    expect(() => setup.validateClient({ clientId: good, clientSecret: 'GOCSPX-abcdefghijklmnopqrstuvwxyz12' })).not.toThrow()
    expect(() => setup.validateClient({ clientId: 'my-proj', clientSecret: 'GOCSPX-abcdefghijklmnopqrstuvwxyz12' })).toThrow(/형식/)
    expect(() => setup.validateClient({ clientId: good, clientSecret: 'short' })).toThrow(/짧습니다/)
    expect(() => setup.validateClient({ clientId: good })).toThrow(/모두/)
  })

  it('a finished Google sign-in replaces the old connection exactly, token included', async () => {
    const token = JSON.stringify({ access_token: 'new', token_type: 'Bearer', refresh_token: 'r', expiry: '2030-01-01T00:00:00Z' })
    const cfg = (name: string, extra: Record<string, string>): string[] =>
      ['config', 'create', name, 'drive', 'scope=drive', ...Object.entries(extra).map(([k, v]) => `${k}=${v}`), '--non-interactive', '--config', conf]
    execFileSync(daemon.rclonePath, cfg('gd_old', { token: token.replace('new', 'old') }))
    execFileSync(daemon.rclonePath, cfg('gd_new', { token, client_id: 'cid', client_secret: 'csecret' }))
    await setup.promoteRemote(daemon.rc, 'gd_new', 'gd_old')
    const dump = await setup.dumpConfig(daemon.rc)
    expect(dump.gd_old).toEqual(dump.gd_new)
    expect(JSON.parse(dump.gd_old.token).access_token).toBe('new')
    expect(dump.gd_old.client_id).toBe('cid')
    await expect(setup.promoteRemote(daemon.rc, 'nope', 'gd_old')).rejects.toThrow()
    expect((await setup.dumpConfig(daemon.rc)).gd_old.client_id).toBe('cid')
  })

  it('treats the source as protected', async () => {
    expect(await setup.protectedRemotes(daemon.rc, settings)).toContain('src')
  })

  it('sees remotes added by the rclone CLI while running', async () => {
    execFileSync(daemon.rclonePath, ['config', 'create', 'extra', 'alias', `remote=${tmp}`, '--config', conf])
    const dump = await setup.dumpConfig(daemon.rc)
    expect(dump.extra?.type).toBe('alias')
  })
})

describe('migration', () => {
  it('copies everything, encrypted, without touching the source', async () => {
    const before = snapshot(srcDir)
    const q = newQueue('m1.json')
    q.setItems([{ src: '사진' }, { src: 'docs' }, { src: '', rootFilesOnly: true }])
    q.start()
    const end = await untilPhase(q, ['finished'])
    expect(end.items.map((i) => i.status)).toEqual(['done', 'done', 'done'])

    expect(snapshot(srcDir)).toBe(before)

    const stored = walk(dstDir)
    expect(stored.length).toBe(4)
    for (const f of stored) {
      expect(f.startsWith('vault/')).toBe(true)
      expect(f).not.toMatch(/사진|여행|바다|readme|root-file|docs|a\.bin/)
    }
    const big = stored.map((f) => readFileSync(path.join(dstDir, f))).find((b) => b.length > 250_000)!
    expect(big.subarray(0, 8).toString()).toBe('RCLONE\x00\x00')
    expect(big.includes(Buffer.alloc(64, 7))).toBe(false)

    const persisted = JSON.parse(readFileSync(path.join(tmp, 'm1.json'), 'utf8'))
    expect(persisted.phase).toBe('finished')
  }, 90000)

  it('root-files-only item does not descend into folders', async () => {
    mkdirSync(path.join(tmp, 'dst2'), { recursive: true })
    await daemon.rc('config/create', { name: 'plain2', type: 'alias', parameters: { remote: path.join(tmp, 'dst2') } })
    const q = newQueue('m2.json', { destRemote: 'plain2' })
    q.setItems([{ src: '', rootFilesOnly: true }])
    q.start()
    await untilPhase(q, ['finished'])
    expect(walk(path.join(tmp, 'dst2'))).toEqual(['root-file.txt'])
  }, 60000)

  it('refuses to run with the source as destination', async () => {
    const q = newQueue('m3.json', { destRemote: 'src', maxAttempts: 1 })
    q.setItems([{ src: 'docs' }])
    q.start()
    const end = await untilPhase(q, ['finished'])
    expect(end.items[0].status).toBe('error')
    expect(end.items[0].lastError).toMatch(/protected/)
  }, 30000)

  it('re-check picks up a file added to the source after the run finished', async () => {
    const lateSrc = path.join(tmp, 'late-src')
    const lateDst = path.join(tmp, 'late-dst')
    mkdirSync(path.join(lateSrc, 'folder'), { recursive: true })
    mkdirSync(lateDst)
    writeFileSync(path.join(lateSrc, 'folder', 'first.txt'), 'first')
    await daemon.rc('config/create', { name: 'latesrc', type: 'alias', parameters: { remote: lateSrc } })
    await daemon.rc('config/create', { name: 'latedst', type: 'alias', parameters: { remote: lateDst } })
    const q = newQueue('m7.json', { sourceRemote: 'latesrc', destRemote: 'latedst' })
    q.setItems([{ src: 'folder' }])
    q.start()
    await untilPhase(q, ['finished'])
    const firstCopy = statSync(path.join(lateDst, 'folder', 'first.txt')).mtimeMs

    writeFileSync(path.join(lateSrc, 'folder', 'added-later.bin'), Buffer.alloc(50_000, 3))
    // Selecting the same folder again must not silently do nothing...
    expect(q.setItems([{ src: 'folder' }]).items[0].status).toBe('done')
    // ...so there is an explicit re-check.
    expect(q.recheck().items[0].status).toBe('pending')
    q.start()
    const end = await untilPhase(q, ['finished'])
    expect(end.items[0].status).toBe('done')
    expect(walk(lateDst).sort()).toEqual(['folder/added-later.bin', 'folder/first.txt'])
    // The file that was already there was left alone, not copied again.
    expect(statSync(path.join(lateDst, 'folder', 'first.txt')).mtimeMs).toBe(firstCopy)
  }, 60000)

  it('pauses mid-transfer and resumes to completion', async () => {
    const slowSrc = path.join(tmp, 'slow-src')
    const slowDst = path.join(tmp, 'slow-dst')
    mkdirSync(slowSrc)
    mkdirSync(slowDst)
    writeFileSync(path.join(slowSrc, 'big.bin'), Buffer.alloc(3_000_000, 1))
    writeFileSync(path.join(slowSrc, 'small.txt'), 'x')
    await daemon.rc('config/create', { name: 'slowsrc', type: 'alias', parameters: { remote: slowSrc } })
    await daemon.rc('config/create', { name: 'slowdst', type: 'alias', parameters: { remote: slowDst } })
    await daemon.rc('core/bwlimit', { rate: '300k' })
    try {
      const q = newQueue('m4.json', { sourceRemote: 'slowsrc', destRemote: 'slowdst' })
      q.setItems([{ src: '' }])
      q.start()
      await new Promise((r) => setTimeout(r, 1500))
      expect(q.state.phase).toBe('running')
      const paused = await q.pause()
      expect(paused.phase).toBe('paused')
      expect(paused.items[0].status).toBe('pending')
      expect(walk(slowDst)).not.toContain('big.bin')

      // A new queue object on the same state file = the app restarted.
      const q2 = newQueue('m4.json', { sourceRemote: 'slowsrc', destRemote: 'slowdst' })
      expect(q2.state.items[0].status).toBe('pending')
      await daemon.rc('core/bwlimit', { rate: 'off' })
      q2.start()
      const end = await untilPhase(q2, ['finished'])
      expect(end.items[0].status).toBe('done')
      expect(walk(slowDst).sort()).toEqual(['big.bin', 'small.txt'])
    } finally {
      await daemon.rc('core/bwlimit', { rate: 'off' })
    }
  }, 90000)
})

describe('verification', () => {
  const newVerifier = (): Verifier =>
    new Verifier({
      rc: () => daemon.rc,
      sourceRemote: 'src',
      destRemote: 'gcrypt',
      reportPath: path.join(tmp, 'reports.json'),
      pollMs: 100
    })

  it('passes size, quick and download checks on a clean migration', async () => {
    const v = newVerifier()
    for (const kind of ['size', 'quick', 'download'] as const) {
      v.run(kind, '')
      const st = await v.wait()
      expect(st.error).toBeUndefined()
      expect(st.results[0].kind).toBe(kind)
      expect(st.results[0].ok, st.results[0].summary).toBe(true)
    }
    expect(v.state.results[2].source).toEqual({ count: 4, bytes: 4000 + 300_000 + 7 + 16 })
  }, 90000)

  it('says in words how the two sides differ, keeps the result when it can not be saved, and calls a stop a stop', async () => {
    const sizes = [{ count: 5, bytes: 1500 }, { count: 2, bytes: 1500 }]
    let jobid = 0
    let hang = false
    const rc = (async (p: string, params: { jobid?: number }) => {
      if (p === 'operations/size') return { jobid: jobid++ }
      return p === 'job/status' ? { finished: !hang, success: true, error: '', output: sizes[params.jobid ?? 0] } : {}
    }) as typeof daemon.rc
    const reportPath = path.join(tmp, 'reports-folder')
    mkdirSync(reportPath)
    const v = new Verifier({ rc: () => rc, sourceRemote: 'src', destRemote: 'gcrypt', reportPath, pollMs: 1 })
    v.run('size', '')
    const st = await v.wait()
    expect(st.results[0].summary).toBe('일치하지 않습니다. 보관함이 MEGA보다 파일 수 3개 적음, 용량 같음.')
    expect(st.error).toContain('저장하지 못했습니다')
    hang = true
    v.run('size', '')
    expect((await v.stop()).error).toBe('검증을 중지했습니다.')
  })

  it('reports a file that is missing from the vault', async () => {
    const victim = walk(dstDir)
      .map((f) => path.join(dstDir, f))
      .find((f) => statSync(f).size > 250_000)!
    rmSync(victim)
    const v = newVerifier()
    v.run('quick', '')
    const st = await v.wait()
    expect(st.results[0].ok).toBe(false)
    expect(st.results[0].missingOnDst).toEqual(['사진/a.bin'])

    v.run('size', '')
    expect((await v.wait()).results[0].ok).toBe(false)
  }, 60000)

  it('keeps a huge result small and writes the full list to a file', async () => {
    const many = path.join(tmp, 'many-src')
    const none = path.join(tmp, 'many-dst')
    mkdirSync(many)
    mkdirSync(none)
    for (let i = 0; i < LIST_CAP + 120; i++) writeFileSync(path.join(many, `파일-${String(i).padStart(4, '0')}.txt`), 'x')
    await daemon.rc('config/create', { name: 'manysrc', type: 'alias', parameters: { remote: many } })
    await daemon.rc('config/create', { name: 'manydst', type: 'alias', parameters: { remote: none } })
    const reportPath = path.join(tmp, 'many-reports.json')
    const v = new Verifier({ rc: () => daemon.rc, sourceRemote: 'manysrc', destRemote: 'manydst', reportPath, pollMs: 100 })
    v.run('quick', '')
    const r = (await v.wait()).results[0]
    expect(r.ok).toBe(false)
    expect(r.missingCount).toBe(LIST_CAP + 120)
    expect(r.missingOnDst).toHaveLength(LIST_CAP)
    expect(r.summary).toContain(String(LIST_CAP + 120))
    const full = readFileSync(r.listFile!, 'utf8')
    expect(full.split(/\r\n/).filter((l) => l.startsWith('파일-'))).toHaveLength(LIST_CAP + 120)
    expect(statSync(reportPath).size).toBeLessThan(60_000)

    // An oversized report saved by an older build is trimmed when loaded.
    const big = { ...r, missingOnDst: Array.from({ length: 5000 }, (_, i) => `p${i}`), missingCount: undefined }
    writeFileSync(reportPath, JSON.stringify([big]))
    const loaded = new Verifier({ rc: () => daemon.rc, sourceRemote: 'manysrc', destRemote: 'manydst', reportPath }).state.results[0]
    expect(loaded.missingOnDst).toHaveLength(LIST_CAP)
    expect(loaded.missingCount).toBe(5000)
  }, 90000)

  it('reports corrupted content only when downloading', async () => {
    // Put the file back, then flip a byte in another stored file.
    const q = newQueue('m5.json')
    q.setItems([{ src: '사진' }])
    q.start()
    await untilPhase(q, ['finished'])
    const victim = walk(dstDir)
      .map((f) => path.join(dstDir, f))
      .find((f) => statSync(f).size > 3000 && statSync(f).size < 10_000)!
    const data = readFileSync(victim)
    data[data.length - 10] ^= 0xff
    writeFileSync(victim, data)

    const v = newVerifier()
    v.run('quick', '')
    expect((await v.wait()).results[0].ok).toBe(true)
    v.run('download', '')
    const st = await v.wait()
    expect(st.results[0].ok).toBe(false)
    const bad = [...(st.results[0].differ ?? []), ...(st.results[0].errors ?? [])]
    expect(bad).toEqual(['사진/2024 여행/바다 풍경 (최종).txt'])
  }, 90000)
})

describe('vault', () => {
  it('lists decrypted names, folders first', async () => {
    const top = await vault.list(daemon.rc, 'gcrypt', '')
    expect(top.map((e) => e.name).sort()).toEqual(['docs', 'root-file.txt', '사진'].sort())
    expect(top.map((e) => e.isDir)).toEqual([true, true, false])
  })

  it('uploads and downloads through the vault', async () => {
    await ignoreEarlierJobs()
    const local = path.join(tmp, 'up')
    mkdirSync(path.join(local, 'folder'), { recursive: true })
    writeFileSync(path.join(local, 'one.txt'), 'one')
    writeFileSync(path.join(local, 'folder', 'two.txt'), 'two')
    const prot = await setup.protectedRemotes(daemon.rc, settings)
    const jobs = await vault.upload(
      daemon.rc,
      'gcrypt',
      prot,
      [path.join(local, 'one.txt'), path.join(local, 'folder')],
      'inbox'
    )
    expect(jobs).toBe(2)
    await waitIdle()
    expect((await vault.list(daemon.rc, 'gcrypt', 'inbox')).map((e) => e.name)).toEqual(['folder', 'one.txt'])
    expect(walk(srcDir)).not.toContain('one.txt')

    const out = path.join(tmp, 'down')
    mkdirSync(out)
    await vault.download(daemon.rc, 'gcrypt', prot, 'inbox/one.txt', false, out)
    await vault.download(daemon.rc, 'gcrypt', prot, 'inbox/folder', true, out)
    await waitIdle()
    expect(readFileSync(path.join(out, 'one.txt'), 'utf8')).toBe('one')
    expect(readFileSync(path.join(out, 'folder', 'two.txt'), 'utf8')).toBe('two')

    await expect(vault.upload(daemon.rc, 'src', prot, [path.join(local, 'one.txt')], '')).rejects.toThrow(/protected/)
  }, 60000)

  it('can no longer be re-created once it holds files', async () => {
    expect(await setup.vaultIsEmpty(daemon.rc, settings)).toBe(false)
    await expect(setup.resetVault(daemon.rc, settings)).rejects.toThrow(/이미 파일/)
    expect((await setup.dumpConfig(daemon.rc)).gcrypt.type).toBe('crypt')
  })

  it('can be opened with nothing but the recovery kit', async () => {
    const kit = JSON.parse(readFileSync(path.join(tmp, 'kit.json'), 'utf8'))
    const conf2 = path.join(tmp, 'recover.conf')
    writeFileSync(conf2, '')
    const run = (args: string[]): string =>
      execFileSync(daemon.rclonePath, [...args, '--config', conf2], { encoding: 'utf8' })
    run(['config', 'create', 'gdrive', 'alias', `remote=${dstDir}`])
    run([
      'config', 'create', 'gcrypt', 'crypt', 'remote=gdrive:vault', 'filename_encryption=standard',
      'directory_name_encryption=true', `password=${kit.password}`, `password2=${kit.salt}`, '--obscure'
    ])
    expect(run(['cat', 'gcrypt:docs/readme.md'])).toBe('# hello')
  }, 60000)
})

describe('local backup', () => {
  it('saves the whole vault, decrypted, to a local folder', async () => {
    const dest = path.join(tmp, 'local-backup')
    mkdirSync(dest)
    let finished = ''
    const b = new LocalBackup({
      rc: () => daemon.rc,
      vaultRemote: 'gcrypt',
      protectedRemotes: () => setup.protectedRemotes(daemon.rc, settings),
      onFinished: (d) => (finished = d),
      pollMs: 100
    })
    b.start(dest)
    const st = await b.wait()
    // One stored file was deliberately corrupted earlier in this suite: the backup must say so, not pass silently.
    expect(st.ok).toBe(false)
    expect(st.error).toBeTruthy()
    expect(finished).toBe('')
    expect(readFileSync(path.join(dest, 'docs', 'readme.md'), 'utf8')).toBe('# hello')
    expect(readFileSync(path.join(dest, '사진', 'a.bin')).equals(Buffer.alloc(300_000, 7))).toBe(true)

    // Repair the vault by re-copying from the source, then the backup completes.
    const stored = walk(dstDir).map((f) => path.join(dstDir, f))
    rmSync(stored.find((f) => statSync(f).size > 3000 && statSync(f).size < 10_000)!)
    const q = newQueue('m6.json')
    q.setItems([{ src: '사진' }])
    q.start()
    await untilPhase(q, ['finished'])
    b.start(dest)
    const st2 = await b.wait()
    expect(st2.error).toBeUndefined()
    expect(st2.ok).toBe(true)
    expect(finished).toBe(dest)
    expect(readFileSync(path.join(dest, '사진', '2024 여행', '바다 풍경 (최종).txt'), 'utf8')).toBe('sea '.repeat(1000))
  }, 90000)

  it('refuses a folder that is too small', () => {
    expect(() => LocalBackup.checkSpace(tmp, Number.MAX_SAFE_INTEGER)).toThrow(/부족/)
    expect(() => LocalBackup.checkSpace(tmp, 1)).not.toThrow()
    expect(() => LocalBackup.checkSpace(tmp, undefined)).not.toThrow()
  })
})

describe('error classification', () => {
  it('separates daily limits from a full drive', () => {
    expect(classifyError('googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')).toBe('quota')
    expect(classifyError('Error 403: The user has exceeded their Drive storage quota, storageQuotaExceeded')).toBe('full')
    expect(classifyError('Over quota (EOVERQUOTA)')).toBe('quota')
    expect(classifyError('connection reset by peer')).toBe('other')
  })

  it('a per-minute request limit is not mistaken for the daily upload limit', () => {
    // These pass after a short back-off; waiting an hour for them would only lose time.
    expect(
      classifyError(
        'googleapi: Error 403: User Rate Limit Exceeded. Rate of requests for user exceed configured project quota. You may consider re-evaluating expected per-user traffic to the API and adjust project quota limits accordingly., userRateLimitExceeded'
      )
    ).toBe('other')
    expect(classifyError('googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded')).toBe('other')
    expect(classifyError('googleapi: got HTTP response code 429 with body: Too Many Requests')).toBe('other')
    expect(classifyError('googleapi: Error 403: User Rate Limit Exceeded, userRateLimitExceeded')).toBe('other')
    expect(
      classifyError(
        "googleapi: Error 403: Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user' of service 'drive.googleapis.com', rateLimitExceeded"
      )
    ).toBe('other')
    expect(classifyError('googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')).toBe('quota')
  })

  it('a file name in the message can not turn the daily upload limit into a short wait', () => {
    expect(
      classifyError('[429] Too Many Requests 모음.zip: Failed to copy: googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')
    ).toBe('quota')
    expect(classifyError('RJ429807 rateLimitExceeded 정리.7z: Failed to copy: googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')).toBe('quota')
  })

  it('recognises an expired Google sign-in', () => {
    expect(classifyError('oauth2: cannot fetch token: 400 Bad Request Response: {"error": "invalid_grant", "error_description": "Token has been expired or revoked."}')).toBe('auth')
    expect(classifyError('failed to create oauth client: empty token found - please run "rclone config reconnect gdrive:"')).toBe('auth')
  })
})

/** Jobs from earlier tests (some fail on purpose) that waitIdle should not judge. */
const ignoredJobs = new Set<number>()
async function ignoreEarlierJobs(): Promise<void> {
  const { jobids } = await daemon.rc<{ jobids: number[] }>('job/list')
  for (const id of jobids) ignoredJobs.add(id)
}

async function waitIdle(): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const all = await daemon.rc<{ jobids: number[] }>('job/list')
    const jobids = all.jobids.filter((id) => !ignoredJobs.has(id))
    const states = await Promise.all(jobids.map((jobid) => daemon.rc('job/status', { jobid })))
    if (states.every((s: any) => s.finished)) {
      const failed = states.filter((s: any) => !s.success && s.error !== 'stopped' && !/context canceled/.test(s.error))
      if (failed.length) throw new Error('job failed: ' + failed.map((s: any) => s.error).join('; '))
      return
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('jobs did not finish')
}
