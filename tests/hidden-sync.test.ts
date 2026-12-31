// The hidden list shared by the PCs of a vault: which word wins (src/shared/hiddenSync.ts), and the file on the drive
// (src/main/vault/hiddenSync.ts) against a fake rclone. With CLOUDVAULT_RCLONE_TEST=<rclone> also against a real one, a crypt
// remote over a local folder: two PCs, the names encrypted, nothing in the vault folder.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, type RcCaller } from '../src/main/rclone/client'
import { ProtectedRemoteError, assertWritable, remoteOf, syncFolderFs } from '../src/main/rclone/commands'
import { HiddenSync, SHARED_NAME, type HiddenSyncDeps } from '../src/main/vault/hiddenSync'
import { EMPTY_HIDDEN, applyHiddenMove, hideItems, isHidden, unhideItems, type Hidden } from '../src/shared/hidden'
import { EMPTY_SYNC, SHOWN_KEPT, mergeShared, noteHiddenChange, parseMarks, parseShared, type HiddenSyncState, type SharedHidden } from '../src/shared/hiddenSync'

const file = (p: string) => ({ path: p, isDir: false })
const dir = (p: string) => ({ path: p, isDir: true })
const paths = (h: { items: { path: string }[] }): string[] => h.items.map((i) => i.path).sort()

/** One PC: its two files in memory. */
class Pc {
  hidden: Hidden = EMPTY_HIDDEN
  state: HiddenSyncState = EMPTY_SYNC
  told: string[][] = []
  change(next: Hidden, now: number): void {
    const n = noteHiddenChange(this.hidden, next, this.state.shown, now)
    this.hidden = n.hidden
    this.state = { ...this.state, shown: n.shown }
  }
  hide(now: number, ...items: { path: string; isDir: boolean }[]): void {
    this.change(hideItems(this.hidden, items, now), now)
  }
  show(now: number, ...p: string[]): void {
    this.change(unhideItems(this.hidden, p), now)
  }
  /** Shares with the file `shared`; gives the file as it is after that. */
  meet(shared: SharedHidden | null): SharedHidden | null {
    const m = mergeShared(this.hidden, this.state.shown, shared)
    this.hidden = m.hidden
    this.state = { version: 1, synced: true, shown: m.shown }
    return m.upload ? { version: 1, items: m.hidden.items, shown: m.shown } : shared
  }
}

describe('which word wins', () => {
  it('a new PC gets everything hidden at home, and an empty list hides or shows nothing elsewhere', () => {
    const home = new Pc()
    const cafe = new Pc()
    home.hide(100, dir('사진/비밀'), file('a.txt'))
    let shared = home.meet(null)
    shared = cafe.meet(shared)
    expect(paths(cafe.hidden)).toEqual(['a.txt', '사진/비밀'])
    const before = home.hidden
    expect(home.meet(shared)).toBe(shared)
    expect(home.hidden).toBe(before)
  })

  it('what was shown again stays shown, hidden again is hidden, whichever PC shares first', () => {
    for (const homeFirst of [true, false]) {
      const home = new Pc()
      const cafe = new Pc()
      home.hide(100, file('a'), file('b'))
      let shared = cafe.meet(home.meet(null))
      home.show(200, 'a')
      cafe.hide(210, file('c'))
      for (const pc of homeFirst ? [home, cafe, home] : [cafe, home, cafe]) shared = pc.meet(shared)
      expect(paths(home.hidden)).toEqual(['b', 'c'])
      expect(paths(cafe.hidden)).toEqual(['b', 'c'])
      cafe.hide(300, file('a'))
      shared = home.meet(cafe.meet(shared))
      expect(paths(home.hidden)).toEqual(['a', 'b', 'c'])
    }
  })

  it('counts the user\'s order, not the clock: a PC whose clock is behind still shows and hides', () => {
    const fast = new Pc()
    const slow = new Pc()
    fast.hide(9_000, file('a'))
    let shared = slow.meet(fast.meet(null))
    slow.show(10, 'a')
    shared = fast.meet(slow.meet(shared))
    expect(paths(fast.hidden)).toEqual([])
    slow.hide(11, file('a'))
    fast.meet(slow.meet(shared))
    expect(paths(fast.hidden)).toEqual(['a'])
  })

  it('follows a move there and back', () => {
    const home = new Pc()
    const cafe = new Pc()
    home.hide(100, dir('A'), file('A/x'))
    let shared = cafe.meet(home.meet(null))
    home.change(applyHiddenMove(home.hidden, 'A', 'B'), 200)
    shared = cafe.meet(home.meet(shared))
    expect(paths(cafe.hidden)).toEqual(['B', 'B/x'])
    home.change(applyHiddenMove(home.hidden, 'B', 'A'), 201)
    shared = cafe.meet(home.meet(shared))
    expect(paths(cafe.hidden)).toEqual(['A', 'A/x'])
    expect(isHidden(cafe.hidden, 'B')).toBe(false)
  })

  it('a lost or older hidden.json gets back what is hidden, and a backup put back by the user counts', () => {
    const home = new Pc()
    home.hide(100, file('a'), file('b'))
    let shared = home.meet(null)
    const backup = home.hidden
    home.hidden = EMPTY_HIDDEN
    shared = home.meet(shared)
    expect(paths(home.hidden)).toEqual(['a', 'b'])
    home.show(200, 'a')
    shared = home.meet(shared)
    home.hidden = backup
    shared = home.meet(shared)
    const cafe = new Pc()
    cafe.meet(shared)
    expect(paths(cafe.hidden)).toEqual(['a', 'b'])
  })

  it('at the same time hidden wins, and the marks do not grow without end', () => {
    const m = mergeShared({ version: 1, items: [{ path: 'a', isDir: false, at: 5 }] }, [], { version: 1, items: [], shown: [{ path: 'a', at: 5 }] })
    expect(paths(m.hidden)).toEqual(['a'])
    const many = parseMarks(Array.from({ length: SHOWN_KEPT + 10 }, (_, n) => ({ path: 'p' + n, at: n })))
    expect(many).toHaveLength(SHOWN_KEPT)
    expect(many.some((x) => x.path === 'p0')).toBe(false)
  })

  it('reads only a file it knows', () => {
    for (const bad of [null, [], {}, { version: 2, items: [], shown: [] }, { version: 1, items: [] }]) expect(parseShared(bad)).toBeNull()
    expect(parseShared({ version: 1, items: [{ path: 'a', isDir: false, at: 1 }, { path: 3 }], shown: [{ path: 'b', at: 2 }, { path: 'b', at: 3 }, { path: '', at: 1 }] })).toEqual({
      version: 1,
      items: [{ path: 'a', isDir: false, at: 1 }],
      shown: [{ path: 'b', at: 3 }]
    })
  })
})

describe('the shared folder', () => {
  it('is beside the vault, seen through its encryption, and never on a protected remote', () => {
    const fs = syncFolderFs({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', nonce: 'n1' })
    expect(fs).toBe('gcrypt,remote="gdrive,description=n1:cloudvault-sync":')
    expect(remoteOf(fs)).toBe('gcrypt')
    expect(() => assertWritable(fs, ['gcrypt'])).toThrow(ProtectedRemoteError)
    expect(() => syncFolderFs({ vaultRemote: 'g"x', driveRemote: 'gdrive', nonce: 'n1' })).toThrow(ProtectedRemoteError)
  })
})

/** A PC around the real class; `rc` is what it speaks to. */
function pcOver(rc: RcCaller, work: string, o: Partial<HiddenSyncDeps> = {}): { pc: Pc; sync: HiddenSync; logged: string[] } {
  const pc = new Pc()
  const logged: string[] = []
  const sync = new HiddenSync({
    rc: () => rc,
    place: async () => ({ vaultRemote: 'gcrypt', driveRemote: 'gdrive' }),
    protectedRemotes: async () => [],
    dir: work,
    read: () => ({ hidden: pc.hidden, state: pc.state }),
    apply: (m, changed) => {
      pc.hidden = m.hidden
      pc.state = { version: 1, synced: true, shown: m.shown }
      pc.told.push(changed)
    },
    log: (l) => logged.push(l),
    copyPollMs: 5,
    ...o
  })
  return { pc, sync, logged }
}

describe('sharing through rclone (fake)', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cv-hsync-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  /** The drive as one file: `drive.text` null while there is none. */
  function fakeDrive(): { rc: RcCaller; drive: { text: string | null; copies: string[]; fail: string | null } } {
    const drive = { text: null as string | null, copies: [] as string[], fail: null as string | null }
    const rc = (async (p: string, q: any = {}) => {
      if (drive.fail) throw new Error(drive.fail)
      if (p === 'operations/stat') return { item: drive.text === null ? null : { Size: drive.text.length } }
      if (p === 'job/status') return { finished: true, success: true, error: '' }
      if (p !== 'operations/copyfile') throw new Error('unexpected ' + p)
      if (remoteOf(q.dstFs) === 'gcrypt') {
        drive.text = readFileSync(path.join(q.srcFs, q.srcRemote), 'utf8')
        drive.copies.push('up')
      } else {
        writeFileSync(path.join(q.dstFs, q.dstRemote), drive.text ?? '')
        drive.copies.push('down')
      }
      return { jobid: 1 }
    }) as RcCaller
    return { rc, drive }
  }

  it('sends only what the drive lacks, tells only what changed, and leaves no passing file', async () => {
    const { rc, drive } = fakeDrive()
    const home = pcOver(rc, path.join(root, 'home'))
    const cafe = pcOver(rc, path.join(root, 'cafe'))
    home.pc.hide(1, file('a'))
    expect(await home.sync.sync()).toBe('synced')
    expect(await cafe.sync.sync()).toBe('synced')
    await home.sync.sync()
    expect(drive.copies).toEqual(['up', 'down', 'down'])
    expect(cafe.pc.told).toEqual([['a']])
    expect(home.pc.told).toEqual([[], []])
    expect(readdirSync(path.join(root, 'home')).concat(readdirSync(path.join(root, 'cafe')))).toEqual([])
  })

  it('never writes over a file it does not know, and is off without a vault or a readable list', async () => {
    const { rc, drive } = fakeDrive()
    drive.text = '{"version":9}'
    const a = pcOver(rc, path.join(root, 'x'))
    a.pc.hide(1, file('a'))
    await expect(a.sync.sync()).rejects.toThrow('형식')
    a.sync.stop()
    expect(drive.text).toBe('{"version":9}')
    expect(a.pc.state.synced).toBe(false)
    expect(a.logged).toHaveLength(1)
    expect(await pcOver(rc, path.join(root, 'y'), { place: async () => null }).sync.sync()).toBe('off')
    const b = pcOver(rc, path.join(root, 'z'), { read: () => null })
    await expect(b.sync.sync()).rejects.toThrow('hidden.json')
    b.sync.stop()
  })

  it('a change made while it runs goes with the next, and a failure is tried again by the next call', async () => {
    const { rc, drive } = fakeDrive()
    const a = pcOver(rc, path.join(root, 'w'))
    const first = a.sync.sync()
    a.pc.hide(1, file('late'))
    const second = a.sync.sync()
    expect(a.sync.sync()).toBe(second)
    await Promise.all([first, second])
    expect(JSON.parse(drive.text!).items.map((i: { path: string }) => i.path)).toEqual(['late'])
    drive.fail = 'offline'
    await expect(a.sync.sync()).rejects.toThrow('offline')
    drive.fail = null
    expect(await a.sync.sync()).toBe('synced')
    a.sync.stop()
  })
})

const RCLONE = process.env.CLOUDVAULT_RCLONE_TEST ?? ''
describe.skipIf(RCLONE === '')('sharing through a real rclone crypt', () => {
  let root = ''
  let rcd: ChildProcess | undefined
  let rc: RcCaller
  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cv-hsync-real-'))
    mkdirSync(path.join(root, 'drive', 'vault'), { recursive: true })
    const config = path.join(root, 'rclone.conf')
    writeFileSync(config, `[gdrive]\ntype = alias\nremote = ${path.join(root, 'drive').replace(/\\/g, '/')}\n\n[gcrypt]\ntype = crypt\nremote = gdrive:vault\npassword = ${await obscure('synthetic one')}\npassword2 = ${await obscure('synthetic two')}\n`)
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => resolve(p))
      })
    })
    rcd = spawn(RCLONE, ['rcd', '--rc-addr', `127.0.0.1:${port}`, '--rc-user', 'cv', '--rc-pass', 'x', '--config', config], { stdio: 'ignore', windowsHide: true })
    rc = createClient({ url: `http://127.0.0.1:${port}`, user: 'cv', pass: 'x' })
    for (let n = 0; n < 100; n++) {
      try {
        await rc('rc/noop')
        return
      } catch {
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }, 30_000)
  afterAll(() => {
    rcd?.kill()
    for (let n = 0; n < 20; n++)
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        break
      } catch {
        /* the process still closes */
      }
  })
  const obscure = (s: string): Promise<string> =>
    new Promise((resolve, reject) => {
      let out = ''
      const p = spawn(RCLONE, ['obscure', s], { windowsHide: true })
      p.stdout.on('data', (d) => (out += d))
      p.on('close', (c) => (c === 0 ? resolve(out.trim()) : reject(new Error('obscure'))))
    })

  it('two PCs see the same list; its name and content are encrypted and the vault folder stays empty', async () => {
    const home = pcOver(rc, path.join(root, 'home'))
    const cafe = pcOver(rc, path.join(root, 'cafe'))
    expect(await cafe.sync.sync()).toBe('synced')
    expect(existsSync(path.join(root, 'drive', 'cloudvault-sync'))).toBe(false)
    home.pc.hide(Date.now(), dir('사진/비밀 폴더'), file('문서/#1 [a].txt'))
    await home.sync.sync()
    await cafe.sync.sync()
    expect(paths(cafe.pc.hidden)).toEqual(paths(home.pc.hidden))
    cafe.pc.show(Date.now(), '문서/#1 [a].txt')
    await cafe.sync.sync()
    await home.sync.sync()
    expect(paths(home.pc.hidden)).toEqual(['사진/비밀 폴더'])
    const kept = readdirSync(path.join(root, 'drive', 'cloudvault-sync'))
    expect(kept).toHaveLength(1)
    expect(kept[0]).not.toContain(SHARED_NAME)
    const bytes = readFileSync(path.join(root, 'drive', 'cloudvault-sync', kept[0]))
    expect(bytes.subarray(0, 8).toString('latin1')).toBe('RCLONE\0\0')
    expect(bytes.includes(Buffer.from('비밀'))).toBe(false)
    expect(readdirSync(path.join(root, 'drive', 'vault'))).toEqual([])
    expect(readdirSync(path.join(root, 'home')).concat(readdirSync(path.join(root, 'cafe')))).toEqual([])
  }, 60_000)
})
