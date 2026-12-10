// v13.4 S1: backup sets of the state files and rclone.conf — which sets stay, when one is made, what a restore replaces
// and saves first, copy-then-verify. Temporary profiles only; nothing here reads the real profile or rclone.conf.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BackupStore,
  DAILY_MS,
  KEEP_NEWEST,
  applyRestore,
  backupDue,
  changeOf,
  isSetId,
  parsePending,
  restorePlan,
  setIdOf,
  setsToKeep,
  type SetInfo
} from '../src/main/safety/backups'
import { RCLONE_CONF, STATE_FILES, confRemotes, judgeConf, scanStateFiles } from '../src/main/safety/stateFiles'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-backups-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const H = 60 * 60 * 1000
const set = (i: number, o: Partial<SetInfo> = {}): SetInfo => ({ id: `s${String(i).padStart(2, '0')}`, at: i * H, allParsed: true, bytes: 1000, ...o })

describe('which sets are kept', () => {
  it('keeps the newest 14 and drops the older ones', () => {
    const sets = Array.from({ length: 20 }, (_, i) => set(i + 1))
    const { keep, drop } = setsToKeep(sets)
    expect(keep).toHaveLength(KEEP_NEWEST)
    expect(keep[0]).toBe('s20')
    expect(drop.sort()).toEqual(['s01', 's02', 's03', 's04', 's05', 's06'])
  })

  it('never keeps fewer than the 3 newest sets in which every file read, however old', () => {
    // The 16 newest all hold a broken file: the 3 newest good ones are older than the 14 kept.
    const sets = [...Array.from({ length: 4 }, (_, i) => set(i + 1)), ...Array.from({ length: 16 }, (_, i) => set(i + 5, { allParsed: false }))]
    const { keep } = setsToKeep(sets)
    expect(keep).toHaveLength(KEEP_NEWEST + 3)
    expect(keep).toEqual(expect.arrayContaining(['s04', 's03', 's02']))
    expect(keep).not.toContain('s01')
  })

  it('drops the oldest while all kept sets pass the size bound, but never the newest nor a protected good one', () => {
    const sets = [set(1), set(2, { allParsed: false, bytes: 30 }), set(3, { allParsed: false, bytes: 30 }), set(4, { allParsed: false, bytes: 30 })]
    const { keep, drop } = setsToKeep(sets, { maxBytes: 1050 })
    expect(keep).toContain('s04') // the newest
    expect(keep).toContain('s01') // the only good one
    expect(drop).toEqual(expect.arrayContaining(['s02', 's03']))
  })

  it('an empty list keeps nothing and drops nothing', () => {
    expect(setsToKeep([])).toEqual({ keep: [], drop: [] })
  })
})

describe('when a set is made at start', () => {
  const now = 100 * DAILY_MS
  it('at the first start of another build (or the first build that keeps sets)', () => {
    expect(backupDue({ newestAt: now - 1000, now, build: 'b2', lastBuild: 'b1' })).toBe('new-build')
    expect(backupDue({ newestAt: null, now, build: 'b2', lastBuild: null })).toBe('new-build')
  })
  it('when the newest set is older than a day, or there is none', () => {
    expect(backupDue({ newestAt: now - DAILY_MS, now, build: 'b', lastBuild: 'b' })).toBe('daily')
    expect(backupDue({ newestAt: null, now, build: 'b', lastBuild: 'b' })).toBe('daily')
    expect(backupDue({ newestAt: now - DAILY_MS + 60_000, now, build: 'b', lastBuild: 'b' })).toBeNull()
  })
  it('when the clock was set back (the newest is more than an hour in the future)', () => {
    expect(backupDue({ newestAt: now + 2 * H, now, build: 'b', lastBuild: 'b' })).toBe('daily')
    expect(backupDue({ newestAt: now + 10 * 60_000, now, build: 'b', lastBuild: 'b' })).toBeNull()
  })
})

describe('what a restore replaces', () => {
  const manifest = {
    files: [
      { name: 'settings.json', bytes: 1, sha256: 'a', parsed: true },
      { name: 'favorites.json', bytes: 1, sha256: 'b', parsed: true },
      { name: 'transfers.json', bytes: 1, sha256: 'c', parsed: false },
      { name: RCLONE_CONF, bytes: 1, sha256: 'd', parsed: true, origin: 'x' }
    ]
  }
  it('everything that reads but the work files, never a broken copy, and never rclone.conf unless asked by itself', () => {
    const p = restorePlan(manifest, {})
    expect(p.put).toEqual(['settings.json', 'favorites.json'])
    expect(p.skipped).toEqual([])
    // Asked for by name, a broken copy is said.
    expect(restorePlan(manifest, { files: ['transfers.json'] }).skipped).toEqual([{ name: 'transfers.json', why: 'bad' }])
  })
  it('the work files and the drive record only when named (review M2)', () => {
    const all = { files: ['settings.json', 'transfers.json', 'migration.json', 'xdrive.json'].map((name) => ({ name, bytes: 1, sha256: 'x', parsed: true })) }
    expect(restorePlan(all, {}).put).toEqual(['settings.json'])
    expect(restorePlan(all, { files: ['transfers.json', 'migration.json'] }).put).toEqual(['transfers.json', 'migration.json'])
  })
  it('rclone.conf only with its own tick', () => {
    expect(restorePlan(manifest, { rcloneConf: true }).put).toContain(RCLONE_CONF)
    expect(restorePlan(manifest, { files: [RCLONE_CONF] }).put).not.toContain(RCLONE_CONF)
  })
  it('chosen files only; a file the set does not hold is left as it is now (never removed)', () => {
    const p = restorePlan(manifest, { files: ['favorites.json', 'downloads.json', 'nope.json'] })
    expect(p.put).toEqual(['favorites.json'])
    expect(p.skipped).toEqual([
      { name: 'downloads.json', why: 'absent' },
      { name: 'nope.json', why: 'unknown' }
    ])
  })
})

describe('the plain words of a difference', () => {
  it('counts now → then, 같음, 다름, 지금은 없음, a broken copy', () => {
    expect(changeOf({ parsed: true, same: false, nowPresent: true, nowCount: 12, thenCount: 9 })).toBe('12 → 9개')
    expect(changeOf({ parsed: true, same: true, nowPresent: true, nowCount: 3, thenCount: 3 })).toBe('같음')
    expect(changeOf({ parsed: true, same: false, nowPresent: true, nowCount: 3, thenCount: 3 })).toBe('다름')
    expect(changeOf({ parsed: true, same: false, nowPresent: true, nowCount: null, thenCount: null })).toBe('다름')
    expect(changeOf({ parsed: true, same: false, nowPresent: false, nowCount: null, thenCount: 2 })).toBe('지금은 없음')
    expect(changeOf({ parsed: false, same: false, nowPresent: true, nowCount: 1, thenCount: null })).toBe('읽을 수 없는 사본')
  })
})

describe('set names and the pending restore', () => {
  it('names a set by its local time and reason', () => {
    const id = setIdOf(new Date(2026, 11, 10, 5, 3, 9), 'daily')
    expect(id).toBe('2026-12-10_05-03-09_daily')
    expect(isSetId(id)).toBe(true)
    expect(isSetId(`${id}-2`)).toBe(true)
    expect(isSetId('../evil')).toBe(false)
    expect(isSetId('2026-12-10_05-03-09_other')).toBe(false)
  })
  it('reads only a well-formed request', () => {
    expect(parsePending({ version: 1, set: '2026-12-10_05-03-09_manual', rcloneConf: true, at: 1 })).toEqual({
      version: 1,
      set: '2026-12-10_05-03-09_manual',
      rcloneConf: true,
      at: 1
    })
    expect(parsePending({ version: 1, set: '..\\..\\x', at: 1 })).toBeNull()
    expect(parsePending(null)).toBeNull()
  })
})

const CONF = '[gdrive]\ntype = drive\ntoken = {"access_token":"ya29.SECRET"}\n\n[gcrypt]\ntype = crypt\npassword = OBSCURED\n'
const FAV_NOW = JSON.stringify({ version: 1, folders: [], items: [{ path: 'now', isDir: false, folderId: null, at: 9 }] })

/** A profile with some state files and an rclone.conf beside it. */
function profile(): { dir: string; conf: string } {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ vaultRemote: 'gcrypt', autoMount: true }))
  fs.writeFileSync(path.join(dir, 'favorites.json'), JSON.stringify({ version: 1, folders: [], items: [{ path: 'a', isDir: false, folderId: null, at: 1 }] }))
  fs.writeFileSync(path.join(dir, 'transfers.json'), JSON.stringify({ batches: [], paused: false, blocked: {}, limits: {} }))
  const conf = path.join(dir, 'rclone-home', 'rclone.conf')
  fs.mkdirSync(path.dirname(conf))
  fs.writeFileSync(conf, CONF)
  return { dir, conf }
}

describe('BackupStore', () => {
  it('copies every state file there and rclone.conf, each with its size, hash and whether it read', () => {
    const p = profile()
    fs.writeFileSync(path.join(p.dir, 'downloads.json'), 'not json')
    let t = Date.UTC(2026, 11, 10)
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => p.conf, app: '0.1.0', build: 'b1', now: () => t })
    const made = store.make('manual')!
    expect(made).not.toBeNull()
    const names = made.manifest.files.map((f) => f.name).sort()
    expect(names).toEqual(['downloads.json', 'favorites.json', RCLONE_CONF, 'settings.json', 'transfers.json'])
    expect(made.manifest.files.find((f) => f.name === 'downloads.json')!.parsed).toBe(false)
    expect(made.manifest.files.find((f) => f.name === RCLONE_CONF)!.parsed).toBe(true)
    expect(made.manifest.build).toBe('b1')
    // The copies match, and no partial folder is left.
    expect(store.read(made.id, 'favorites.json')!.toString()).toBe(fs.readFileSync(path.join(p.dir, 'favorites.json'), 'utf8'))
    expect(fs.readdirSync(store.root).filter((n) => n.endsWith('.partial'))).toEqual([])
    const info = store.info()
    expect(info).toMatchObject({ count: 1, newestAt: t, newestGoodAt: null, rcloneConfCopies: 1 })
    t += 1000
    // Two sets in the same second get distinct names.
    const again = store.make('manual')!
    expect(again.id).not.toBe(made.id)
  })

  it('a copy whose bytes no longer match its manifest is never read back', () => {
    const p = profile()
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b' })
    const made = store.make('daily')!
    fs.writeFileSync(path.join(store.root, made.id, 'settings.json'), '{"tampered":true}')
    expect(store.read(made.id, 'settings.json')).toBeNull()
    expect(store.newestGood('settings.json')).toBeNull()
  })

  it('newestGood judges a copy by this build’s rule, whatever the set’s manifest says (review S2)', () => {
    const p = profile()
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b' })
    const made = store.make('daily')!
    // A later build wrote favourites of another version and called the copy readable.
    const v2 = JSON.stringify({ version: 2, folders: [], items: [] })
    fs.writeFileSync(path.join(store.root, made.id, 'favorites.json'), v2)
    const m = store.manifestOf(made.id)!
    const f = m.files.find((x) => x.name === 'favorites.json')!
    f.sha256 = createHash('sha256').update(v2).digest('hex')
    f.bytes = v2.length
    fs.writeFileSync(path.join(store.root, made.id, 'manifest.json'), JSON.stringify(m))
    expect(store.read(made.id, 'favorites.json')!.toString()).toBe(v2)
    expect(store.newestGood('favorites.json')).toBeNull()
  })

  it('newestGood skips sets in which the file did not read', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    const good = store.make('daily')!
    t += 10_000
    fs.writeFileSync(path.join(p.dir, 'favorites.json'), '{broken')
    store.make('daily')
    expect(store.newestGood('favorites.json')!.id).toBe(good.id)
  })

  it('makes nothing when the drive is nearly full', () => {
    const p = profile()
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', freeBytes: () => 1024 })
    expect(store.make('daily')).toBeNull()
    expect(store.list()).toEqual([])
  })

  it('prunes past 14 sets and removes leftovers of a set cut short', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    const cut = path.join(store.root, '2020-01-01_00-00-00_daily.partial')
    fs.mkdirSync(cut, { recursive: true })
    fs.utimesSync(cut, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000))
    for (let i = 0; i < 16; i++) {
      t += 120_000
      store.make('daily')
    }
    expect(store.list()).toHaveLength(KEEP_NEWEST)
    expect(fs.readdirSync(store.root).some((n) => n.endsWith('.partial'))).toBe(false)
  })

  it('the restore list says what differs from now, in plain words, without any value of rclone.conf', () => {
    const p = profile()
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => p.conf, app: '0', build: 'b' })
    store.make('manual')
    fs.writeFileSync(
      path.join(p.dir, 'favorites.json'),
      JSON.stringify({ version: 1, folders: [], items: [1, 2, 3].map((i) => ({ path: `p${i}`, isDir: false, folderId: null, at: i })) })
    )
    fs.writeFileSync(p.conf, '[gdrive]\ntype = drive\n')
    const [view] = store.views(p.conf)
    expect(view.reasonText).toBe('직접 만듦')
    expect(view.files.find((f) => f.name === 'favorites.json')!.change).toBe('3 → 1개')
    expect(view.files.find((f) => f.name === 'settings.json')!.change).toBe('같음')
    expect(view.files.find((f) => f.name === RCLONE_CONF)).toMatchObject({ rcloneConf: true, change: '1 → 2개 리모트' })
    expect(view.changes).toEqual(['즐겨찾기: 3 → 1개', 'rclone 설정 (보관함 열쇠·로그인): 1 → 2개 리모트'])
    expect(JSON.stringify(view)).not.toMatch(/SECRET|OBSCURED|ya29/)
  })
})

describe('applyRestore (at the next start)', () => {
  it('saves the files as they are now as a set first, then replaces only the planned ones', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => p.conf, app: '0', build: 'b', now: () => t })
    const old = store.make('daily')!
    t += 60_000
    const newer = JSON.stringify({ vaultRemote: 'gcrypt', autoMount: false, newer: true })
    fs.writeFileSync(path.join(p.dir, 'settings.json'), newer)
    fs.writeFileSync(p.conf, '[gdrive]\ntype = drive\n')
    const r = applyRestore(store, { version: 1, set: old.id, rcloneConf: false, at: t }, { profile: p.dir, confNow: p.conf })
    expect(r.refused).toBeUndefined()
    expect(r.put.sort()).toEqual(['favorites.json', 'settings.json'])
    expect(JSON.parse(fs.readFileSync(path.join(p.dir, 'settings.json'), 'utf8')).newer).toBeUndefined()
    // rclone.conf was not asked for: it stays as it is now.
    expect(fs.readFileSync(p.conf, 'utf8')).toBe('[gdrive]\ntype = drive\n')
    // The set made first holds what was replaced.
    expect(store.read(r.before!, 'settings.json')!.toString()).toBe(newer)
    expect(store.manifestOf(r.before!)!.reason).toBe('before-restore')
  })

  it('rclone.conf comes back only when asked, to where rclone keeps it now', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => p.conf, app: '0', build: 'b', now: () => t })
    const old = store.make('daily')!
    t += 60_000
    fs.rmSync(p.conf)
    const r = applyRestore(store, { version: 1, set: old.id, files: [], rcloneConf: true, at: t }, { profile: p.dir, confNow: p.conf })
    expect(r.put).toEqual([RCLONE_CONF])
    expect(fs.readFileSync(p.conf, 'utf8')).toBe(CONF)
  })

  it('restoring the oldest of 14 sets: the set made first does not push it out before it is read (review M1)', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    const oldest = store.make('daily')!
    for (let i = 1; i < KEEP_NEWEST; i++) {
      t += 120_000
      fs.writeFileSync(path.join(p.dir, 'favorites.json'), JSON.stringify({ version: 1, folders: [], items: [{ path: `n${i}`, isDir: false, folderId: null, at: i }] }))
      store.make('daily')
    }
    expect(store.list()).toHaveLength(KEEP_NEWEST)
    t += 120_000
    const r = applyRestore(store, { version: 1, set: oldest.id, files: ['favorites.json', 'settings.json'], rcloneConf: false, at: t }, { profile: p.dir, confNow: null })
    expect(r.refused).toBeUndefined()
    expect(r.failed).toEqual([])
    expect(r.put.sort()).toEqual(['favorites.json', 'settings.json'])
    expect(JSON.parse(fs.readFileSync(path.join(p.dir, 'favorites.json'), 'utf8')).items[0].path).toBe('a')
    // Pinned while the restore ran: still there.
    expect(store.manifestOf(oldest.id)).not.toBeNull()
  })

  it('a set named by deps.pinned (a restore asked for) is never pruned', () => {
    const p = profile()
    let t = 1_000_000
    let pinned: string[] = []
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t, pinned: () => pinned })
    const oldest = store.make('daily')!
    pinned = [oldest.id]
    for (let i = 0; i < KEEP_NEWEST + 2; i++) {
      t += 120_000
      store.make('manual')
    }
    expect(store.manifestOf(oldest.id)).not.toBeNull()
    pinned = []
    t += 120_000
    store.make('manual')
    expect(store.manifestOf(oldest.id)).toBeNull()
  })

  it('a file the set made first could not hold (too big, or held) is left as it is and reported; the rest goes (review S1)', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    const old = store.make('daily')!
    t += 60_000
    // The transfer list now is bigger than a set takes.
    const big = JSON.stringify({ batches: [{ id: 'x', pad: 'y'.repeat(21 * 1024 * 1024) }], paused: false, blocked: {}, limits: {} })
    fs.writeFileSync(path.join(p.dir, 'transfers.json'), big)
    fs.writeFileSync(path.join(p.dir, 'favorites.json'), FAV_NOW)
    const r = applyRestore(store, { version: 1, set: old.id, files: ['transfers.json', 'favorites.json'], rcloneConf: false, at: t }, { profile: p.dir, confNow: null })
    expect(r.notSaved).toEqual(['transfers.json'])
    expect(r.put).toEqual(['favorites.json'])
    expect(fs.statSync(path.join(p.dir, 'transfers.json')).size).toBe(Buffer.byteLength(big))
    expect(store.manifestOf(r.before!)!.files.some((f) => f.name === 'transfers.json')).toBe(false)
  })

  it('a file that is not there now is put back (nothing to lose)', () => {
    const p = profile()
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t })
    const old = store.make('daily')!
    t += 60_000
    fs.rmSync(path.join(p.dir, 'favorites.json'))
    const r = applyRestore(store, { version: 1, set: old.id, files: ['favorites.json'], rcloneConf: false, at: t }, { profile: p.dir, confNow: null })
    expect(r.put).toEqual(['favorites.json'])
  })

  it('replaces nothing when the files as they are now can not be saved first, or the set is gone', () => {
    const p = profile()
    let free = 1e12
    let t = 1_000_000
    const store = new BackupStore({ profile: p.dir, rcloneConf: () => null, app: '0', build: 'b', now: () => t, freeBytes: () => free })
    const old = store.make('daily')!
    t += 60_000
    fs.writeFileSync(path.join(p.dir, 'settings.json'), '{"now":1}')
    free = 10
    const r = applyRestore(store, { version: 1, set: old.id, rcloneConf: false, at: t }, { profile: p.dir, confNow: null })
    expect(r.refused).toBe('no-before')
    expect(fs.readFileSync(path.join(p.dir, 'settings.json'), 'utf8')).toBe('{"now":1}')
    expect(applyRestore(store, { version: 1, set: '2020-01-01_00-00-00_daily', rcloneConf: false, at: t }, { profile: p.dir, confNow: null }).refused).toBe('no-set')
  })
})

describe('the state files and rclone.conf', () => {
  it('every file is told apart: missing, readable, broken', () => {
    const p = profile()
    fs.writeFileSync(path.join(p.dir, 'pace.json'), '')
    fs.writeFileSync(path.join(p.dir, 'verify-reports.json'), '{}')
    const scan = scanStateFiles(p.dir)
    const of = (n: string) => scan.find((f) => f.name === n)!.state
    expect(of('settings.json')).toBe('ok')
    expect(of('migration.json')).toBe('missing')
    expect(of('pace.json')).toBe('bad')
    // It parses, but not as this build's shape: another build's file, left alone (review S2).
    expect(of('verify-reports.json')).toBe('other')
    expect(scan).toHaveLength(STATE_FILES.length)
  })
  it('rclone.conf: only the section names, and an empty or zeroed file does not read', () => {
    expect(confRemotes(CONF)).toEqual(['gdrive', 'gcrypt'])
    expect(judgeConf(Buffer.from(CONF))).toBe('ok')
    expect(judgeConf(Buffer.alloc(0))).toBe('bad')
    expect(judgeConf(Buffer.alloc(64))).toBe('bad')
  })
})
