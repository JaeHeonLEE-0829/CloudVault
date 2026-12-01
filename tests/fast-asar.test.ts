// The staging folder inside the app. Electron's own fs presents a file named *.asar as a folder (its own
// archive format) and keeps any such file it has looked at open until the app exits, so nobody can delete
// it. On 2026-11-27 a downloaded resources/app.asar stopped the fast path that way: it never looked
// complete, and removing it failed with "rm returned EISDIR". So the staging folder must never be touched
// through node:fs, only through the staging module, which inside Electron is the untouched "original-fs".
// Here every node:fs call on the staging folder is recorded and refused, and the staging module stands for
// original-fs.
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { runFast, type Downloader } from '../src/main/migration/fast'

const guard = vi.hoisted(() => ({ roots: [] as string[], touched: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { resolve } = await import('node:path')
  const inStage = (p: unknown): boolean =>
    typeof p === 'string' && guard.roots.some((r) => resolve(p).toLowerCase().startsWith(r.toLowerCase()))
  const names = [
    'accessSync',
    'copyFileSync',
    'existsSync',
    'lstatSync',
    'mkdirSync',
    'openSync',
    'opendirSync',
    'readFileSync',
    'readdirSync',
    'realpathSync',
    'renameSync',
    'rmSync',
    'rmdirSync',
    'statSync',
    'statfsSync',
    'unlinkSync',
    'utimesSync',
    'writeFileSync'
  ] as const
  const electronFs: Record<string, unknown> = { ...real }
  for (const name of names) {
    const fn = real[name] as (...a: unknown[]) => unknown
    electronFs[name] = (...args: unknown[]) => {
      if (inStage(args[0]) || inStage(args[1])) {
        guard.touched.push(`${name} ${String(args[0])}`)
        throw new Error(`staging folder touched through node:fs (${name})`)
      }
      return fn(...args)
    }
  }
  return { ...electronFs, default: electronFs }
})

vi.mock('../src/main/stagefs', async () => ({ stageFs: await vi.importActual('node:fs') }))

// The test's own file handling uses the real fs.
const fs = await vi.importActual<typeof import('node:fs')>('node:fs')

const BIG = 200_000
const OLD = new Date('2021-03-04T05:06:07Z')

let tmp: string
let daemon: RcloneDaemon

function walk(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name)
    return fs.statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).replace(/\\/g, '/')]
  })
}

function put(dir: string, rel: string, size: number, fill: number): void {
  const p = path.join(dir, ...rel.split('/'))
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, Buffer.alloc(size, fill))
  fs.utimesSync(p, OLD, OLD)
}

/** Plays MEGA's client: copies under a temporary name, renames, sets the original date last. */
class FakeClient implements Downloader {
  started: string[] = []
  constructor(private srcDir: string) {}

  async start(remotePath: string, localDir: string): Promise<void> {
    this.started.push(remotePath)
    const from = path.join(this.srcDir, ...remotePath.split('/').filter(Boolean))
    const to = path.join(localDir, path.basename(from))
    setTimeout(() => {
      const part = path.join(localDir, `.getxfer.${this.started.length}.mega`)
      fs.copyFileSync(from, part)
      fs.renameSync(part, to)
      const st = fs.statSync(from)
      fs.utimesSync(to, st.mtime, st.mtime)
    }, 50)
  }

  async cancelAll(): Promise<void> {}
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-asar-'))
  const conf = path.join(tmp, 'rclone.conf')
  fs.writeFileSync(conf, '')
  daemon = new RcloneDaemon({ configPath: conf })
  await daemon.start()
}, 60000)

afterAll(async () => {
  await daemon?.stop()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('fast path inside Electron', () => {
  it('never touches the staging folder through node:fs, so a big app.asar goes through like any other file', async () => {
    const src = path.join(tmp, 'src')
    const dst = path.join(tmp, 'dst')
    const stageRoot = path.join(tmp, 'cloudvault-stage')
    const stageDir = path.join(stageRoot, 'item')
    fs.mkdirSync(dst, { recursive: true })
    put(src, 'Game/resources/app.asar', BIG + 1000, 7)
    put(src, 'Game/data.bin', BIG + 2000, 8)
    put(src, 'Game/readme.txt', 300, 9)
    // What another item left behind, cleared when this one starts.
    put(stageRoot, 'other-item/Old/resources/app.asar', 1000, 6)
    await daemon.rc('config/create', { name: 'asrc', type: 'alias', parameters: { remote: src } })
    await daemon.rc('config/create', { name: 'adst', type: 'alias', parameters: { remote: dst } })
    const client = new FakeClient(src)
    guard.roots.push(stageRoot)

    const r = await runFast({
      rc: daemon.rc,
      downloader: client,
      listFs: 'asrc:',
      destFs: 'adst:',
      remoteRoot: '',
      stageRoot,
      stageDir,
      capBytes: 10 * BIG,
      protectedRemotes: ['asrc'],
      shouldStop: () => false,
      minSize: BIG,
      pollMs: 50,
      stallMs: 1500,
      dateGraceMs: 400
    })

    expect(guard.touched).toEqual([])
    expect(r).toMatchObject({ stopped: false, doneFiles: 2, left: 0 })
    expect(walk(dst).sort()).toEqual(['Game/data.bin', 'Game/resources/app.asar'])
    const stored = path.join(dst, 'Game', 'resources', 'app.asar')
    expect(fs.readFileSync(stored).equals(Buffer.alloc(BIG + 1000, 7))).toBe(true)
    expect(fs.statSync(stored).mtimeMs).toBe(OLD.getTime())
    expect(walk(stageRoot)).toEqual([])
    expect(walk(src).length).toBe(3)
  }, 60000)
})
