// Optional end-to-end check against a real rclone (v1.76) with a crypt remote over a local backend:
//   CLOUDVAULT_RCLONE_TEST=<path to rclone binary> npx vitest run tests/lite-copy-rclone.test.ts
// Proves the streamed upload and the in-memory read work through rclone crypt (name + content encrypted,
// nothing but the vault's own two encrypted objects written). Skipped when the variable is not set.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { companionName } from '../src/shared/liteCopy'
import { LiteCopyService, type SpawnLike } from '../src/main/vault/liteCopy'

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
  const srcPath = '가족/테스트 영상.mp4'
  let src: Buffer

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cv-lite-rclone-'))
    store = path.join(root, 'store')
    config = path.join(root, 'rclone.conf')
    const plain = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(root, 'src.mp4')])
    if (plain.status !== 0) throw new Error(String(plain.stderr))
    src = readFileSync(path.join(root, 'src.mp4'))
    const pass = spawnSync(RCLONE, ['obscure', 'vault-pass-1'], { encoding: 'utf8' }).stdout.trim()
    const pass2 = spawnSync(RCLONE, ['obscure', 'vault-pass-2'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(
      config,
      `[store]\ntype = local\n\n[gcrypt]\ntype = crypt\nremote = ${store}\nfilename_encryption = standard\ndirectory_name_encryption = true\npassword = ${pass}\npassword2 = ${pass2}\n`,
      'utf8'
    )
    const put = spawnSync(RCLONE, ['copyto', '--config', config, path.join(root, 'src.mp4'), `gcrypt:${srcPath}`], { encoding: 'utf8' })
    if (put.status !== 0) throw new Error(put.stderr)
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
  }, 60_000)

  afterAll(() => {
    rcd?.kill()
    if (root !== '') rmSync(root, { recursive: true, force: true })
  })

  it('uploads the encrypted copy beside the encrypted original, readable only through the vault keys', async () => {
    const rc = (endpoint: string, params: Record<string, unknown> = {}) => rcPost(url, auth, endpoint, params) as never
    const service = new LiteCopyService({
      rc,
      vaultRemote: 'gcrypt',
      rcBase: () => ({ url, auth }),
      ffmpeg: 'ffmpeg',
      verify: false,
      spawn: ((cmd, args, o) => spawn(cmd, [...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] })) as unknown as SpawnLike
    })
    try {
      const res = await service.start({ path: srcPath, quality: '480p' })
      expect(res.companionName).toBe(companionName('테스트 영상.mp4', '480p', src.length))
      expect(res.bytes).toBeGreaterThan(1000)

      // Through the vault keys: exactly the original and its one copy in the folder.
      const listed = spawnSync(RCLONE, ['lsjson', '--config', config, 'gcrypt:가족'], { encoding: 'utf8' })
      const items = JSON.parse(listed.stdout) as { Name: string; Size: number }[]
      expect(items.map((i) => i.Name).sort()).toEqual(['테스트 영상.mp4', companionName('테스트 영상.mp4', '480p', src.length)].sort())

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
      // Two objects only (the original and the copy); nothing like a manifest or properties file.
      const rawFiles = rawNames.filter((n) => statSync(path.join(store, n)).isFile())
      expect(rawFiles.length).toBe(2)
    } finally {
      service.close()
    }
  }, 90_000)
})
