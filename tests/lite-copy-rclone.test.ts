// Optional end-to-end check against a real rclone (v1.76) with a crypt remote over a local backend:
//   CLOUDVAULT_RCLONE_TEST=<path to rclone binary> npx vitest run tests/lite-copy-rclone.test.ts
// Proves the streamed upload and the in-memory read work through rclone crypt (name + content encrypted,
// nothing but the vault's own encrypted objects written), including the batch over the vault (설정 › 영상 경량 사본).
// Skipped when the variable is not set.
//
// The source video is long enough (15 s, moov at the end) that ffmpeg seeks: it reads the first boxes on one Range
// request, opens another for the moov atom at the end, closes the first connection mid-download, then seeks back to
// the first sample. v13.19 failed exactly there (`stream 0, offset 0x20: partial file`) because that client-side
// close poisoned the proxy session; the small 2 s file the test used before never made ffmpeg seek.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { companionName, type LiteBatchState } from '../src/shared/liteCopy'
import { LiteCopyService, type SpawnLike } from '../src/main/vault/liteCopy'
import { LiteBatchRunner, listVaultForLite } from '../src/main/vault/liteBatch'

const RCLONE = process.env.CLOUDVAULT_RCLONE_TEST ?? ''
const FFMPEG = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0 ? 'ffmpeg' : null

function rcPost(url: string, auth: string, endpoint: string, params: Record<string, unknown>): Promise<any> {
  const body = JSON.stringify(params)
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${url}/${endpoint}`,
      {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) return reject(new Error(`${endpoint}: ${text}`))
          try {
            resolve(JSON.parse(text))
          } catch {
            resolve(text)
          }
        })
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

describe.skipIf(RCLONE === '' || FFMPEG === null)('LiteCopyService through real rclone crypt', () => {
  let root = ''
  let store = ''
  let config = ''
  let rcd: ChildProcess | undefined
  let url = ''
  const auth = 'Basic ' + Buffer.from('cv:secret').toString('base64')
  const srcName = '테스트 영상.mp4'
  const srcPath = `가족/${srcName}`
  let src: Buffer

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cv-lite-rclone-'))
    store = path.join(root, 'store')
    config = path.join(root, 'rclone.conf')
    const plain = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '15',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', path.join(root, 'src.mp4')
    ])
    if (plain.status !== 0) throw new Error(String(plain.stderr))
    src = readFileSync(path.join(root, 'src.mp4'))
    // moov at the end (what a camera writes): ffmpeg has to seek for it
    expect(src.indexOf(Buffer.from('moov'))).toBeGreaterThan(src.length / 2)
    expect(src.length).toBeGreaterThan(1024 * 1024)
    const pass = spawnSync(RCLONE, ['obscure', 'vault-pass-1'], { encoding: 'utf8' }).stdout.trim()
    const pass2 = spawnSync(RCLONE, ['obscure', 'vault-pass-2'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(
      config,
      `[store]\ntype = local\n\n[gcrypt]\ntype = crypt\nremote = ${store}\nfilename_encryption = standard\ndirectory_name_encryption = true\npassword = ${pass}\npassword2 = ${pass2}\n`,
      'utf8'
    )
    for (const p of [srcPath, '가족/둘째.mp4', '다른/셋째.mp4']) {
      const put = spawnSync(RCLONE, ['copyto', '--config', config, path.join(root, 'src.mp4'), `gcrypt:${p}`], { encoding: 'utf8' })
      if (put.status !== 0) throw new Error(put.stderr)
    }
    // a fixed free port
    const port = 20000 + Math.floor(Math.random() * 20000)
    url = `http://127.0.0.1:${port}`
    rcd = spawn(RCLONE, ['rcd', '--rc-addr', `127.0.0.1:${port}`, '--rc-user', 'cv', '--rc-pass', 'secret', '--rc-serve', '--config', config, '--log-level', 'ERROR'], { stdio: 'ignore' })
    for (let i = 0; i < 100; i++) {
      try {
        await rcPost(url, auth, 'core/version', {})
        return
      } catch {
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    throw new Error('rclone rcd did not answer')
  }, 120_000)

  afterAll(() => {
    rcd?.kill()
    if (root !== '') rmSync(root, { recursive: true, force: true })
  })

  const rc = (endpoint: string, params: Record<string, unknown> = {}) => rcPost(url, auth, endpoint, params) as never

  const makeService = (): LiteCopyService =>
    new LiteCopyService({
      rc,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url, auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      spawn: ((cmd, args, o) => spawn(cmd, [...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] })) as unknown as SpawnLike
    })

  const vaultNames = (folder: string): string[] => {
    const listed = spawnSync(RCLONE, ['lsjson', '--config', config, `gcrypt:${folder}`], { encoding: 'utf8' })
    if (listed.status !== 0) throw new Error(listed.stderr)
    return (JSON.parse(listed.stdout) as { Name: string }[]).map((i) => i.Name).sort()
  }

  it('uploads the encrypted copy beside the encrypted original, readable only through the vault keys', async () => {
    const service = makeService()
    try {
      const res = await service.start({ path: srcPath, quality: '480p' })
      expect(res.companionName).toBe(companionName(srcName, '480p', src.length))
      expect(res.bytes).toBeGreaterThan(1000)

      // Through the vault keys: the originals and just this one new copy in the folder.
      expect(vaultNames('가족')).toEqual(['둘째.mp4', srcName, companionName(srcName, '480p', src.length)].sort())

      // The copy decrypts to a playable MP4 (moov first).
      const copyPath = path.join(root, 'copy.mp4')
      const got = spawnSync(RCLONE, ['copyto', '--config', config, `gcrypt:${res.companionPath}`, copyPath], { encoding: 'utf8' })
      expect(got.status).toBe(0)
      const bytes = readFileSync(copyPath)
      expect(bytes.length).toBe(res.bytes)
      const moov = bytes.indexOf(Buffer.from('moov'))
      const mdat = bytes.indexOf(Buffer.from('mdat'))
      expect(moov).toBeGreaterThan(0)
      expect(moov).toBeLessThan(mdat)

      // On the underlying store: encrypted names, and no plaintext hint of the copy's name or quality.
      const rawNames = readdirSync(store, { recursive: true, encoding: 'utf8' }) as string[]
      for (const n of rawNames) {
        expect(n).not.toContain('테스트')
        expect(n).not.toContain('__cv')
        expect(n).not.toContain('480p')
      }
      // Three originals and their one copy so far; nothing like a manifest or properties file.
      const rawFiles = rawNames.filter((n) => statSync(path.join(store, n)).isFile())
      expect(rawFiles.length).toBe(4)
    } finally {
      service.close()
    }
  }, 120_000)

  it('a batch over the whole vault skips the video that has its copy and converts the others, then skips them too', async () => {
    const service = makeService()
    const states: LiteBatchState[] = []
    const batch = new LiteBatchRunner({
      list: (scope) => listVaultForLite(rc, 'gcrypt', scope),
      copy: (o) => service.start(o),
      onState: (s) => states.push(s)
    })
    try {
      batch.start({ scope: { kind: 'all' }, quality: '480p' })
      await batch.whenDone()
      expect(batch.current).toMatchObject({ phase: 'done', total: 3, skipped: 1, done: 2, failed: 0, handled: 3 })
      expect(batch.current.failures).toEqual([])
      expect(states.some((s) => s.phase === 'running' && s.done === 1)).toBe(true)
      expect(vaultNames('가족')).toEqual(
        [srcName, '둘째.mp4', companionName(srcName, '480p', src.length), companionName('둘째.mp4', '480p', src.length)].sort()
      )
      expect(vaultNames('다른')).toEqual(['셋째.mp4', companionName('셋째.mp4', '480p', src.length)].sort())
      // originals 3 + copies 3, nothing else on the store
      const rawFiles = (readdirSync(store, { recursive: true, encoding: 'utf8' }) as string[]).filter((n) =>
        statSync(path.join(store, n)).isFile()
      )
      expect(rawFiles.length).toBe(6)

      // Running it again converts nothing: every video has its current copy.
      batch.start({ scope: { kind: 'all' }, quality: '480p' })
      await batch.whenDone()
      expect(batch.current).toMatchObject({ phase: 'done', total: 3, skipped: 3, done: 0, failed: 0 })
    } finally {
      service.close()
    }
  }, 180_000)

  it('a batch over one folder (720p) covers only that folder and its sub-folders', async () => {
    const service = makeService()
    const batch = new LiteBatchRunner({
      list: (scope) => listVaultForLite(rc, 'gcrypt', scope),
      copy: (o) => service.start(o),
      onState: () => undefined
    })
    try {
      batch.start({ scope: { kind: 'folder', path: '다른' }, quality: '720p' })
      await batch.whenDone()
      expect(batch.current).toMatchObject({ phase: 'done', scope: { kind: 'folder', path: '다른' }, quality: '720p' })
      expect(batch.current.total).toBe(1)
      expect(batch.current.done).toBe(1)
      expect(batch.current.failed).toBe(0)
      expect(vaultNames('다른')).toEqual(
        ['셋째.mp4', companionName('셋째.mp4', '480p', src.length), companionName('셋째.mp4', '720p', src.length)].sort()
      )
      // the folders outside the scope got no 720p copy
      expect(vaultNames('가족')).toEqual(
        [srcName, '둘째.mp4', companionName(srcName, '480p', src.length), companionName('둘째.mp4', '480p', src.length)].sort()
      )
    } finally {
      service.close()
    }
  }, 120_000)
})
