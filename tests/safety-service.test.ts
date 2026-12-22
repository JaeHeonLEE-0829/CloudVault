// v13.4 S1/S2/S6 at start (SafetyService.early): the self-heal by file class, the bad copy kept, a restore asked for
// applied once with the current files saved first, the safe-mode decision, the leftovers of the last run. Temporary
// profiles only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SafetyService } from '../src/main/safety/service'
import { healChoices } from '../src/main/safety/selfHeal'
import type { SafetyState } from '../src/shared/safety'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const FAV = (n: number): string => JSON.stringify({ version: 1, folders: [], items: Array.from({ length: n }, (_, i) => ({ path: `p${i}`, isDir: false, folderId: null, at: i })) })

function profile(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-safety-'))
  dirs.push(d)
  fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ vaultRemote: 'gcrypt', autoMount: true }))
  fs.writeFileSync(path.join(d, 'favorites.json'), FAV(2))
  fs.writeFileSync(path.join(d, 'transfers.json'), JSON.stringify({ batches: [{ id: 'a', status: 'running' }, { id: 'b', status: 'done' }], paused: false, blocked: {}, limits: {} }))
  return d
}

function service(dir: string, o: { argv?: string[]; now?: () => number; build?: string } = {}) {
  const emitted: SafetyState[] = []
  const toasts: string[] = []
  const log: string[] = []
  const s = new SafetyService({
    profile: dir,
    argv: o.argv ?? ['app.exe'],
    appVersion: '0.1.0',
    build: o.build ?? 'b1',
    log: (l) => void log.push(l),
    emit: (x) => void emitted.push(x),
    toast: (_t, b) => void toasts.push(b),
    now: o.now
  })
  return { s, emitted, toasts, log }
}

/** A first start that makes a set (as boot() does right after rclone answered). */
function firstStart(dir: string, now = Date.now()): void {
  const { s } = service(dir, { now: () => now })
  s.early()
  s.afterRclone(null)
  s.marker.ended()
}

describe('self-heal at start', () => {
  it('a broken favourites file comes back from the newest set in which it read, with a notice; the broken bytes stay beside it', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 60_000)
    fs.writeFileSync(path.join(dir, 'favorites.json'), '\0\0\0\0')
    const { s, toasts } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(2))
    expect(fs.readFileSync(path.join(dir, 'favorites.json.bad'))).toEqual(Buffer.from('\0\0\0\0'))
    expect(s.findings.healed.map((h) => h.name)).toEqual(['favorites.json'])
    expect(s.state().notices.map((n) => n.kind)).toEqual(['healed'])
    expect(toasts).toEqual([])
  })

  it('a broken transfer list is never put back by itself: kept aside, offered for the click', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 60_000)
    fs.writeFileSync(path.join(dir, 'transfers.json'), '{"batches":')
    const { s } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'transfers.json'), 'utf8')).toBe('{"batches":')
    expect(fs.existsSync(path.join(dir, 'transfers.json.bad'))).toBe(true)
    expect(s.findings.healed).toEqual([])
    expect(s.findings.heal).toMatchObject([{ name: 'transfers.json', heal: 'ask', action: 'ask' }])
  })

  it('a broken settings.json comes back by itself from the newest set in which it read, before anything reads it (sandbox FAIL 2)', () => {
    const dir = profile()
    const good = fs.readFileSync(path.join(dir, 'settings.json'))
    firstStart(dir, Date.now() - 60_000)
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"vaultRemote":"gcr')
    const { s } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'settings.json'))).toEqual(good)
    expect(fs.readFileSync(path.join(dir, 'settings.json.bad'), 'utf8')).toBe('{"vaultRemote":"gcr')
    expect(s.findings.healed.map((h) => h.name)).toEqual(['settings.json'])
    expect(s.state().notices[0].text).toMatch(/^설정 파일이 손상되어 .+ 백업으로 되돌렸습니다\./)
  })

  it('a broken settings.json with no set that has it is left as it is (the defaults stay in memory: index.ts)', () => {
    const dir = profile()
    fs.writeFileSync(path.join(dir, 'settings.json'), '\0\0\0')
    const { s } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).toBe('\0\0\0')
    expect(s.findings.heal).toMatchObject([{ name: 'settings.json', heal: 'auto', action: 'none' }])
    expect(s.state().notices).toEqual([])
  })

  it('without a good copy nothing is put back, and the choice says so', () => {
    const dir = profile()
    fs.writeFileSync(path.join(dir, 'favorites.json'), 'x')
    const { s } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe('x')
    expect(s.findings.heal).toMatchObject([{ name: 'favorites.json', action: 'none', from: null }])
  })

  it('a file only held by another program, or missing, is not broken', () => {
    expect(healChoices([{ name: 'favorites.json', state: 'unreadable', bytes: 0 }, { name: 'pace.json', state: 'missing', bytes: 0 }], () => ({ id: 'x', at: 1 }))).toEqual([])
  })
})

describe('a restore asked for in the last run', () => {
  it('is applied at the next start, before anything reads the files, once; the files as they were are a set of their own', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 120_000)
    fs.writeFileSync(path.join(dir, 'favorites.json'), FAV(5))
    const asking = service(dir)
    asking.s.early()
    const [set] = asking.s.backupViews()
    expect(set.changes).toEqual(['즐겨찾기: 5 → 2개'])
    asking.s.askRestore(set.id, ['favorites.json'], false)
    asking.s.marker.ended()
    const next = service(dir)
    next.s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(2))
    expect(next.s.state().notices.map((n) => n.kind)).toEqual(['restored'])
    const before = next.s.backupViews().find((v) => v.reason === 'before-restore')!
    expect(before.files.find((f) => f.name === 'favorites.json')!.change).toBe('2 → 5개')
    // Applied once: the start after it changes nothing.
    fs.writeFileSync(path.join(dir, 'favorites.json'), FAV(7))
    service(dir).s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(7))
  })

  it('[되살리기] asks for the file from the newest set in which it read; one with no good copy is refused', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 60_000)
    const { s } = service(dir)
    s.early()
    expect(() => s.askHeal('settings.json')).not.toThrow()
    expect(() => s.askHeal('migration.json')).toThrow('이 파일을 되살릴 백업이 없습니다.')
    expect(() => s.askHeal('..\\evil')).toThrow()
    expect(() => s.askRestore('2020-01-01_00-00-00_daily', undefined, false)).toThrow('그 백업을 찾지 못했습니다.')
  })
})

describe('review fixes', () => {
  it('M2: a restore that put back the transfer list holds the transfers for that start, and says so', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 120_000)
    fs.writeFileSync(path.join(dir, 'transfers.json'), JSON.stringify({ batches: [], paused: false, blocked: {}, limits: {} }))
    const asking = service(dir)
    asking.s.early()
    const [set] = asking.s.backupViews()
    asking.s.askRestore(set.id, ['transfers.json', 'favorites.json'], false)
    asking.s.marker.ended()
    const next = service(dir)
    next.s.early()
    expect(next.s.restoredWork).toBe(true)
    expect(next.s.state().held).toEqual(['transfers'])
    expect(next.s.state().safeMode).toEqual({ on: false })
    expect(next.s.state().notices.at(-1)!.text).toContain('저절로 시작하지 않습니다')
  })

  it('M2: a restore of other files holds nothing', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 120_000)
    const asking = service(dir)
    asking.s.early()
    asking.s.askRestore(asking.s.backupViews()[0].id, ['favorites.json'], false)
    const next = service(dir)
    next.s.early()
    expect(next.s.state().held).toEqual([])
  })

  it('S6: a restore is applied once, even when its request is still there at the next start', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 120_000)
    fs.writeFileSync(path.join(dir, 'favorites.json'), FAV(5))
    const asking = service(dir)
    asking.s.early()
    asking.s.askRestore(asking.s.backupViews()[0].id, ['favorites.json'], false)
    const request = fs.readFileSync(path.join(dir, 'safety', 'pending-restore.json'))
    service(dir).s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(2))
    // The request could not be removed (held a moment by another program): it is there again at the next start.
    fs.writeFileSync(path.join(dir, 'favorites.json'), FAV(7))
    fs.writeFileSync(path.join(dir, 'safety', 'pending-restore.json'), request)
    const third = service(dir)
    third.s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(7))
    expect(fs.existsSync(path.join(dir, 'safety', 'pending-restore.json'))).toBe(false)
  })

  it('S6: a request more than a day old is not applied', () => {
    const dir = profile()
    const t0 = Date.now() - 3 * 24 * 3600_000
    firstStart(dir, t0)
    fs.writeFileSync(path.join(dir, 'favorites.json'), FAV(5))
    const asking = service(dir, { now: () => t0 + 1000 })
    asking.s.early()
    asking.s.askRestore(asking.s.backupViews()[0].id, ['favorites.json'], false)
    const later = service(dir)
    later.s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(FAV(5))
    expect(later.s.state().notices.map((n) => n.kind)).toEqual(['restore-failed'])
  })

  it('S2: a favourites file of another version is left alone (not healed, no notice)', () => {
    const dir = profile()
    firstStart(dir, Date.now() - 60_000)
    const v2 = JSON.stringify({ version: 2, folders: [], items: [1, 2, 3] })
    fs.writeFileSync(path.join(dir, 'favorites.json'), v2)
    const { s } = service(dir)
    s.early()
    expect(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8')).toBe(v2)
    expect(fs.existsSync(path.join(dir, 'favorites.json.bad'))).toBe(false)
    expect(s.findings.files.find((f) => f.name === 'favorites.json')!.state).toBe('other')
    expect(s.state().notices).toEqual([])
  })

  it('S2: the same broken bytes met again are not tried again and not told again', () => {
    const dir = profile()
    fs.writeFileSync(path.join(dir, 'migration.json'), '{"items":')
    const first = service(dir)
    first.s.early()
    expect(first.s.findings.heal).toMatchObject([{ name: 'migration.json', action: 'none' }])
    expect(first.s.findings.heal[0].repeat).toBeUndefined()
    first.s.marker.ended()
    const second = service(dir)
    second.s.early()
    expect(second.s.findings.heal).toMatchObject([{ name: 'migration.json', action: 'none', repeat: true }])
    expect(second.log.some((l) => l.includes('migration.json'))).toBe(false)
    // Other bytes are new again.
    fs.writeFileSync(path.join(dir, 'migration.json'), '{"items":[')
    const third = service(dir)
    third.s.early()
    expect(third.s.findings.heal[0].repeat).toBeUndefined()
  })
})

describe('the start', () => {
  it('a backup set is made at the first start of a build, not at the next start of the same build within a day', () => {
    const dir = profile()
    const t = Date.now()
    firstStart(dir, t)
    expect(service(dir).s.backups.info().count).toBe(1)
    const again = service(dir, { now: () => t + 1000 })
    again.s.early()
    again.s.afterRclone(null)
    expect(again.s.backups.info().count).toBe(1)
    const other = service(dir, { now: () => t + 2000, build: 'b2' })
    other.s.early()
    other.s.afterRclone(null)
    expect(other.s.backups.list()[0].manifest.reason).toBe('new-build')
  })

  it('three starts that never got healthy put the fourth in safe mode, holding everything back, on the troubleshooting screen', () => {
    const dir = profile()
    let t = Date.now()
    for (let i = 0; i < 3; i++) {
      service(dir, { now: () => t }).s.early()
      t += 20_000
    }
    const { s } = service(dir, { now: () => t })
    s.early()
    expect(s.state()).toMatchObject({ safeMode: { on: true, reason: 'crashes' }, startScreen: 'troubleshoot' })
    expect(s.state().held.sort()).toEqual(['drive', 'index', 'thumbs', 'transfers'])
    expect(s.findings.lastRun).toBe('unclean')
    s.release('drive')
    expect(s.state().held).not.toContain('drive')
  })

  it('finds what the last run left: transfers that were running, a bin run, a cut-off move (only the notice: never resumed)', () => {
    const dir = profile()
    fs.mkdirSync(path.join(dir, 'safety'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'safety', 'bin-run.json'), JSON.stringify({ kind: 'empty', at: 1 }))
    fs.writeFileSync(path.join(dir, 'safety', 'move-journal.json'), JSON.stringify({ version: 1, startedAt: 1, paths: ['a/x', 'a/y', 'a/z'], target: 'b', choice: null, done: 1, moved: 1 }))
    const { s } = service(dir)
    s.early()
    expect(s.findings).toMatchObject({ transfersCut: 1, binCut: 'empty' })
    expect(fs.existsSync(path.join(dir, 'safety', 'bin-run.json'))).toBe(false)
    expect(s.state().move).toMatchObject({ total: 3, done: 1, cut: 'crash' })
    expect(fs.existsSync(path.join(dir, 'safety', 'move-journal.json'))).toBe(true)
    s.moveSettled()
    expect(s.state().move).toBeNull()
  })

  it('a held piece of work or a cut-off move that was dealt with leaves the last check too', () => {
    const { s } = service(profile())
    s.early()
    const line = (id: string): object => ({ id, verdict: 'warn', text: id })
    ;(s as any).check = { at: 1, withDrive: false, worst: 'warn', lines: [{ id: 'rclone', verdict: 'ok', text: '' }, line('held:transfers'), line('move')] }
    s.release('transfers')
    expect(s.state().check).toMatchObject({ worst: 'warn', lines: [{ id: 'rclone' }, { id: 'move' }] })
    s.moveSettled()
    expect(s.state().check).toMatchObject({ worst: 'ok', lines: [{ id: 'rclone' }] })
  })

  it('an unexpected error is counted each time and told once', () => {
    const dir = profile()
    const { s, toasts } = service(dir)
    s.early()
    s.unexpected()
    s.unexpected()
    expect(s.state().unexpected).toMatchObject({ count: 2 })
    expect(toasts).toHaveLength(1)
    expect(s.state().notices.filter((n) => n.kind === 'unexpected')).toHaveLength(1)
    const id = s.state().notices[0].id
    s.dismissNotice(id)
    expect(s.state().notices).toEqual([])
  })
})
