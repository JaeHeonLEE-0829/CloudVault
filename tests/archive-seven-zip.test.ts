// v13.7: the 7-Zip wrapper against the shipped 7z.exe, with archives made in an OS temp folder by the test.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { killTreeWindows, SevenZip, SEVEN_ZIP_SHA256, sevenZipDir, TOOL_CHANGED, TOOL_MISSING, BAD_PASSWORD_TEXT } from '../src/main/archive/sevenZip'
import { CUT_OFF, listFacts } from '../src/main/archive/archiveRules'
import { makeArchive, rawZip, run7z, TOOL_DIR } from './helpers/archives'

let root: string
let src: string
const zip7 = () => new SevenZip({ dir: TOOL_DIR })

beforeAll(async () => {
  // A space and Hangul in the folder: 7-Zip gets such paths as arguments.
  root = mkdtempSync(path.join(tmpdir(), 'cv-7z 압축-'))
  src = path.join(root, 'src')
  mkdirSync(path.join(src, 'top', 'sub'), { recursive: true })
  mkdirSync(path.join(src, 'top', '빈 폴더'), { recursive: true })
  writeFileSync(path.join(src, 'top', 'a.txt'), 'hello')
  writeFileSync(path.join(src, 'top', 'sub', 'b.txt'), 'world')
  writeFileSync(path.join(src, 'top', '한글 이름.txt'), '안녕')
  await makeArchive(src, path.join(root, 'plain.zip'), ['top'])
  await makeArchive(src, path.join(root, 'plain.7z'), ['top'])
  await makeArchive(src, path.join(root, 'enc.zip'), ['top'], { password: 'abc123' })
  await makeArchive(src, path.join(root, 'enc.7z'), ['top'], { password: '비밀 번호123' })
  await makeArchive(src, path.join(root, 'hdr.7z'), ['top'], { password: '한글암호', headers: true })
}, 60_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

/** The byte a password makes of a ZipCrypto entry's 12-byte header: 7-Zip takes the password when it is the check byte. */
function zipCryptoCheck(password: string, header: Buffer): number {
  const table = Array.from({ length: 256 }, (_, i) => {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    return c >>> 0
  })
  const crc = (c: number, b: number): number => ((c >>> 8) ^ table[(c ^ b) & 0xff]) >>> 0
  let [a, b, c] = [0x12345678, 0x23456789, 0x34567890]
  const feed = (x: number): void => {
    a = crc(a, x)
    b = (Math.imul((b + (a & 0xff)) >>> 0, 134775813) + 1) >>> 0
    c = crc(c, b >>> 24)
  }
  for (const x of Buffer.from(password)) feed(x)
  let plain = 0
  for (const x of header) {
    const t = (c | 2) & 0xffff
    plain = x ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff)
    feed(plain)
  }
  return plain
}

it('a wrong password that passes an empty ZipCrypto file is refused by the entry listFacts names', async () => {
  const dir = path.join(root, 'empty')
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'empty.txt'), '')
  writeFileSync(path.join(dir, 'full.txt'), 'something to read')
  const a = path.join(root, 'empty.zip')
  await makeArchive(dir, a, ['empty.txt', 'full.txt'], { password: 'right' })
  const raw = readFileSync(a)
  // The local header of empty.txt: its data (the 12-byte header alone) follows the name.
  let at = 0
  while (raw.toString('latin1', at + 30, at + 30 + raw.readUInt16LE(at + 26)) !== 'empty.txt') at = raw.indexOf('PK\x03\x04', at + 4, 'latin1')
  const data = at + 30 + raw.readUInt16LE(at + 26) + raw.readUInt16LE(at + 28)
  const header = raw.subarray(data, data + 12)
  const check = zipCryptoCheck('right', header)
  const wrong = Array.from({ length: 20_000 }, (_, i) => `wrong${i}`).find((p) => zipCryptoCheck(p, header) === check) as string
  expect((await zip7().test(a, { password: wrong, entry: 'empty.txt' }).result).kind).toBe('fits')
  const listed = await zip7().list(a).result
  if (listed.kind !== 'ok') throw new Error(listed.kind)
  const { probe } = listFacts(listed.entries)
  expect(probe).toBe('full.txt')
  expect((await zip7().test(a, { password: wrong, entry: probe }).result).kind).toBe('wrong')
  expect((await zip7().test(a, { password: 'right', entry: probe }).result).kind).toBe('fits')
})

it('finds the tool in resources when packaged and in build/7zip otherwise', () => {
  expect(sevenZipDir({ packaged: true, resourcesPath: 'C:\\app\\resources', appPath: 'x' })).toBe('C:\\app\\resources\\7zip')
  expect(sevenZipDir({ packaged: false, resourcesPath: 'r', appPath: 'D:\\proj' })).toBe('D:\\proj\\build\\7zip')
})

describe('list', () => {
  it('lists a plain zip and a plain 7z (folders, sizes, Korean names)', async () => {
    for (const name of ['plain.zip', 'plain.7z']) {
      const r = await zip7().list(path.join(root, name)).result
      expect(r.kind).toBe('ok')
      if (r.kind !== 'ok') return
      const byPath = new Map(r.entries.map((e) => [e.path, e]))
      expect(byPath.get('top')?.isDir).toBe(true)
      expect(byPath.get('top\\빈 폴더')?.isDir).toBe(true)
      expect(byPath.get('top\\a.txt')).toEqual({ path: 'top\\a.txt', isDir: false, size: 5, encrypted: false })
      expect(byPath.get('top\\한글 이름.txt')?.size).toBe(Buffer.byteLength('안녕'))
    }
  })

  it('an archive with encrypted entries lists without a password and says which are encrypted', async () => {
    const r = await zip7().list(path.join(root, 'enc.7z')).result
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') expect(listFacts(r.entries)).toMatchObject({ encrypted: true, files: 3 })
  })

  it('encrypted names: no password → password; wrong → wrong; right (Korean) → the entries', async () => {
    const a = path.join(root, 'hdr.7z')
    expect((await zip7().list(a).result).kind).toBe('password')
    expect((await zip7().list(a, { password: '틀린암호' }).result).kind).toBe('wrong')
    const r = await zip7().list(a, { password: '한글암호' }).result
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') expect(r.entries.map((e) => e.path)).toContain('top\\한글 이름.txt')
  })

  it('a file that is no archive fails with 7-Zip’s reason, without the temp folder in it', async () => {
    const r = await zip7().list(path.join(src, 'top', 'a.txt'), { hide: [path.join(src, 'top')] }).result
    expect(r.kind).toBe('failed')
    if (r.kind === 'failed') {
      expect(r.reason).toContain('Cannot open the file as archive')
      expect(r.reason).not.toContain(root)
    }
  })

  it('the crafted traversal zip lists every bad name, so it is refused before anything is extracted', async () => {
    const file = path.join(root, 'evil.zip')
    writeFileSync(
      file,
      rawZip([{ name: 'ok.txt', data: 'ok' }, { name: '..\\x.txt', data: 'x' }, { name: 'sub/../../y.txt' }, { name: '/abs.txt' }, { name: 'C:\\z.txt' }])
    )
    const r = await zip7().list(file).result
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') expect(listFacts(r.entries).unsafe).toBe(4)
  })
})

describe('test (is the password right?)', () => {
  it('zip: right fits, wrong does not, on one entry', async () => {
    expect((await zip7().test(path.join(root, 'enc.zip'), { password: 'abc123', entry: 'top\\a.txt' }).result).kind).toBe('fits')
    expect((await zip7().test(path.join(root, 'enc.zip'), { password: 'nope', entry: 'top\\a.txt' }).result).kind).toBe('wrong')
  })

  it('7z with a Korean password (with a space) on a Korean-named entry', async () => {
    const a = path.join(root, 'enc.7z')
    expect((await zip7().test(a, { password: '비밀 번호123', entry: 'top\\한글 이름.txt' }).result).kind).toBe('fits')
    expect((await zip7().test(a, { password: '비밀번호123', entry: 'top\\한글 이름.txt' }).result).kind).toBe('wrong')
  })

  it('an entry that matches nothing never passes for a fitting password: the whole archive is tried', async () => {
    expect((await zip7().test(path.join(root, 'enc.zip'), { password: 'nope', entry: 'no\\such.txt' }).result).kind).toBe('wrong')
    expect((await zip7().test(path.join(root, 'enc.zip'), { password: 'abc123', entry: 'no\\such.txt' }).result).kind).toBe('fits')
  })

  it('a password with a line break is refused before 7-Zip starts', async () => {
    await expect(zip7().test(path.join(root, 'enc.zip'), { password: 'a\nb' }).result).rejects.toThrow(BAD_PASSWORD_TEXT)
  })
})

describe('extract', () => {
  it('extracts a plain 7z with progress, Korean names and the empty folder included', async () => {
    const out = path.join(root, 'out-plain')
    const seen: number[] = []
    const r = await zip7().extract(path.join(root, 'plain.7z'), out, { onPercent: (n) => seen.push(n) }).result
    expect(r).toEqual({ kind: 'ok', warnings: false })
    expect(readFileSync(path.join(out, 'top', '한글 이름.txt'), 'utf8')).toBe('안녕')
    expect(existsSync(path.join(out, 'top', '빈 폴더'))).toBe(true)
    expect(seen.every((n) => n >= 0 && n <= 100)).toBe(true)
  })

  it('encrypted entries: no password → password; wrong → wrong; right → the files', async () => {
    const a = path.join(root, 'enc.7z')
    expect((await zip7().extract(a, path.join(root, 'out-e1')).result).kind).toBe('password')
    expect((await zip7().extract(a, path.join(root, 'out-e2'), { password: 'x' }).result).kind).toBe('wrong')
    const r = await zip7().extract(a, path.join(root, 'out-e3'), { password: '비밀 번호123' }).result
    expect(r.kind).toBe('ok')
    expect(readFileSync(path.join(root, 'out-e3', 'top', 'sub', 'b.txt'), 'utf8')).toBe('world')
  })

  it('a split set (7z.001, 7z.002, …) extracts from its first volume', async () => {
    const big = path.join(root, 'bigsrc')
    mkdirSync(big)
    // Not compressible: the volumes really split it.
    writeFileSync(path.join(big, 'r.bin'), Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919 + (i >> 3)) % 251)))
    await makeArchive(big, path.join(root, 'split.7z'), ['r.bin'], { volume: '100k', level: 0 })
    const parts = readdirSync(root).filter((n) => n.startsWith('split.7z.')).sort()
    expect(parts.length).toBeGreaterThanOrEqual(3)
    expect(parts[0]).toBe('split.7z.001')
    const r = await zip7().extract(path.join(root, 'split.7z.001'), path.join(root, 'out-split')).result
    expect(r.kind).toBe('ok')
    expect(readFileSync(path.join(root, 'out-split', 'r.bin')).length).toBe(300_000)
  })

  it('stop() ends a running 7-Zip (the process is gone) and says stopped', async () => {
    // 256 MB of zeros: quick to make, long enough to extract that the stop meets a running process.
    const zeros = Buffer.alloc(16 * 1024 * 1024)
    const parts = Array.from({ length: 16 }, () => zeros)
    const r0 = await run7z(root, ['a', '-tzip', '-mx=1', '-bso0', '-bsp0', '-sizeros.bin', 'zeros.zip'], Buffer.concat(parts))
    expect(r0.code).toBe(0)
    let child: ChildProcessWithoutNullStreams | undefined
    const z = new SevenZip({
      dir: TOOL_DIR,
      spawn: (cmd, args, o) => (child = spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams)
    })
    const out = path.join(root, 'out-zeros')
    const h = z.extract(path.join(root, 'zeros.zip'), out)
    for (let i = 0; i < 200 && !child; i++) await new Promise((r) => setTimeout(r, 10))
    expect(child).toBeDefined()
    await h.stop()
    expect((await h.result).kind).toBe('stopped')
    expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true)
    rmSync(out, { recursive: true, force: true })
  }, 60_000)

  it('review pass 2 (N4): ended from outside (taskkill /F, exit 1, no warning) is a failure, not "warnings"', async () => {
    let child: ChildProcessWithoutNullStreams | undefined
    const z = new SevenZip({
      dir: TOOL_DIR,
      spawn: (cmd, args, o) => (child = spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams)
    })
    const out = path.join(root, 'out-killed')
    const h = z.extract(path.join(root, 'zeros.zip'), out)
    for (let i = 0; i < 200 && !child; i++) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 100))
    await killTreeWindows(child!.pid as number)
    expect(await h.result).toEqual({ kind: 'failed', reason: CUT_OFF })
    rmSync(out, { recursive: true, force: true })
  }, 60_000)

  it('sandbox pass 3: a forced end with another exit code (Stop-Process, 4294967295) reads as the same cut-off', async () => {
    let child: ChildProcessWithoutNullStreams | undefined
    const z = new SevenZip({
      dir: TOOL_DIR,
      spawn: (cmd, args, o) => (child = spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams)
    })
    const out = path.join(root, 'out-forced')
    // PowerShell is started and ready BEFORE the extraction: under a loaded full test run its start alone can outlast the
    // extraction, which then ends clean and the kill comes too late.
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const shell = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', '-'], { stdio: 'pipe' })
    const ready = new Promise<void>((resolve) => shell.stdout.on('data', (d: Buffer) => d.toString().includes('ready') && resolve()))
    shell.stdin.write("'ready'\n")
    await ready
    const h = z.extract(path.join(root, 'zeros.zip'), out)
    for (let i = 0; i < 200 && !child; i++) await new Promise((r) => setTimeout(r, 10))
    shell.stdin.write(`Stop-Process -Id ${child!.pid as number} -Force\nexit\n`)
    const result = await h.result
    await new Promise<void>((resolve) => (shell.exitCode !== null ? resolve() : shell.once('exit', () => resolve())))
    expect(result).toEqual({ kind: 'failed', reason: CUT_OFF })
    rmSync(out, { recursive: true, force: true })
  }, 60_000)

  it('review pass 2 (N4): 7-Zip’s own warning (data after the end of the archive, exit 0) is seen and kept as warnings', async () => {
    writeFileSync(path.join(root, 'tail.zip'), Buffer.concat([readFileSync(path.join(root, 'plain.zip')), Buffer.from('DATA AFTER THE END')]))
    const r = await zip7().extract(path.join(root, 'tail.zip'), path.join(root, 'out-tail')).result
    expect(r).toEqual({ kind: 'ok', warnings: true })
    expect((await zip7().extract(path.join(root, 'plain.zip'), path.join(root, 'out-clean')).result)).toEqual({ kind: 'ok', warnings: false })
  })
})

describe('the tool check', () => {
  it('the recorded hashes are those of build/7zip (README.txt)', () => {
    const readme = readFileSync(path.join(TOOL_DIR, 'README.txt'), 'utf8').toLowerCase()
    expect(readme).toContain(SEVEN_ZIP_SHA256['7z.exe'])
    expect(readme).toContain(SEVEN_ZIP_SHA256['7z.dll'])
  })

  it('passes for the shipped files', async () => {
    const z = zip7()
    expect(z.verdict).toBe('unchecked')
    await z.verify()
    expect(z.verdict).toBe('ok')
  })

  it('review note 6: hashes before every run (a same-size change with the old time is still caught), a plugin folder or another program refuses, 7-Zip runs in its own folder', async () => {
    const dir = path.join(root, 'tool-check')
    mkdirSync(dir)
    copyFileSync(path.join(TOOL_DIR, '7z.exe'), path.join(dir, '7z.exe'))
    copyFileSync(path.join(TOOL_DIR, '7z.dll'), path.join(dir, '7z.dll'))
    writeFileSync(path.join(dir, 'License.txt'), 'lgpl')
    const cwds: (string | undefined)[] = []
    const z = new SevenZip({
      dir,
      spawn: (cmd, args, o) => {
        cwds.push(o.cwd)
        return spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams
      }
    })
    expect((await z.list(path.join(root, 'plain.zip')).result).kind).toBe('ok')
    expect(cwds).toEqual([dir])
    // Changed in place, the old modification time put back: no cache answers for it.
    const exe = path.join(dir, '7z.exe')
    const before = statSync(exe)
    const bytes = readFileSync(exe)
    bytes[100] ^= 0x01
    writeFileSync(exe, bytes)
    utimesSync(exe, before.atime, before.mtime)
    await expect(z.list(path.join(root, 'plain.zip')).result).rejects.toThrow(TOOL_CHANGED)
    copyFileSync(path.join(TOOL_DIR, '7z.exe'), exe)
    await z.verify()
    for (const extra of ['Codecs', 'formats']) {
      mkdirSync(path.join(dir, extra))
      await expect(z.verify()).rejects.toThrow(TOOL_CHANGED)
      rmSync(path.join(dir, extra), { recursive: true })
    }
    for (const extra of ['zstd.dll', 'helper.EXE']) {
      writeFileSync(path.join(dir, extra), 'x')
      await expect(z.verify()).rejects.toThrow(TOOL_CHANGED)
      rmSync(path.join(dir, extra))
    }
    await z.verify()
    expect(cwds).toHaveLength(1)
  })

  it('refuses a tampered 7z.exe (one byte changed) and a missing 7z.dll, and starts nothing', async () => {
    const dir = path.join(root, 'tool-copy')
    mkdirSync(dir)
    copyFileSync(path.join(TOOL_DIR, '7z.exe'), path.join(dir, '7z.exe'))
    copyFileSync(path.join(TOOL_DIR, '7z.dll'), path.join(dir, '7z.dll'))
    let spawned = 0
    const z = new SevenZip({
      dir,
      spawn: (cmd, args, o) => {
        spawned++
        return spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams
      }
    })
    expect((await z.list(path.join(root, 'plain.zip')).result).kind).toBe('ok')
    expect(spawned).toBe(1)
    const exe = readFileSync(path.join(dir, '7z.exe'))
    exe[exe.length - 1] ^= 0xff
    writeFileSync(path.join(dir, '7z.exe'), exe)
    // Same size: the time tells that it changed (set apart from the copy's own).
    utimesSync(path.join(dir, '7z.exe'), new Date(2001, 1, 1), new Date(2001, 1, 1))
    await expect(z.list(path.join(root, 'plain.zip')).result).rejects.toThrow(TOOL_CHANGED)
    expect(z.verdict).toBe('changed')
    rmSync(path.join(dir, '7z.dll'))
    copyFileSync(path.join(TOOL_DIR, '7z.exe'), path.join(dir, '7z.exe'))
    await expect(z.extract(path.join(root, 'plain.zip'), path.join(root, 'never')).result).rejects.toThrow(TOOL_MISSING)
    expect(spawned).toBe(1)
    expect(existsSync(path.join(root, 'never'))).toBe(false)
  })

  it('refuses when the recorded hash differs (another release in place)', async () => {
    const z = new SevenZip({ dir: TOOL_DIR, hashes: { '7z.exe': '0'.repeat(64), '7z.dll': SEVEN_ZIP_SHA256['7z.dll'] } })
    await expect(z.verify()).rejects.toThrow(TOOL_CHANGED)
  })
})

it('never puts a password into the command line', async () => {
  const seen: string[][] = []
  const z = new SevenZip({
    dir: TOOL_DIR,
    spawn: (cmd, args, o) => {
      seen.push([cmd, ...args])
      return spawn(cmd, args as string[], { ...o, stdio: 'pipe' }) as ChildProcessWithoutNullStreams
    }
  })
  await z.list(path.join(root, 'hdr.7z'), { password: '한글암호' }).result
  await z.test(path.join(root, 'enc.zip'), { password: 'abc123', entry: 'top\\a.txt' }).result
  await z.extract(path.join(root, 'enc.zip'), path.join(root, 'out-pw'), { password: 'abc123' }).result
  expect(seen.length).toBe(3)
  for (const argv of seen) {
    expect(argv.join(' ')).not.toContain('한글암호')
    expect(argv.join(' ')).not.toContain('abc123')
    expect(argv.some((a) => /^-p/.test(a))).toBe(false)
    expect(argv).toContain('-sccUTF-8')
  }
})
