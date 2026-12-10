// v13.4 S3: the start check's verdicts from fake facts — a clean check raises nothing, each fault its line with one
// sentence and, where there is one, its repair.
import { describe, expect, it } from 'vitest'
import { verdicts, worstOf, type CheckFacts } from '../src/main/safety/startCheck'
import { STATE_FILES } from '../src/main/safety/stateFiles'
import type { CheckLine } from '../src/shared/safety'

const clean: CheckFacts = {
  rclone: { version: 'v1.70.0' },
  conf: { known: true, present: true, remotes: ['mega', 'gdrive', 'gcrypt'] },
  confCopyHasVault: true,
  wants: { vault: 'gcrypt', drive: 'gdrive' },
  files: STATE_FILES.map((f) => ({ name: f.name, state: 'ok' as const, bytes: 10 })),
  heal: [],
  healed: [],
  winfsp: true,
  drive: { letter: 'X:', mounted: true, exists: true },
  writable: { profile: true, cache: true },
  disk: { level: 'ok', drive: 'C:', freeBytes: 100 * 1024 ** 3 },
  lastRun: 'clean',
  safeMode: { on: false },
  held: [],
  heldTransfers: 0,
  heldMigration: false,
  move: null,
  interrupted: 0,
  transfersCut: 0,
  binCut: null,
  updateLeftover: false,
  recoveryKitSaved: true,
  backups: { count: 5, newestAt: Date.UTC(2026, 11, 10), newestGoodAt: Date.UTC(2026, 11, 10), rcloneConfCopies: 5 }
}
const line = (lines: CheckLine[], id: string): CheckLine | undefined => lines.find((l) => l.id === id)

describe('the start check', () => {
  it('a clean start: every line 정상, nothing to show a banner for', () => {
    const lines = verdicts(clean)
    expect(lines.every((l) => l.verdict === 'ok')).toBe(true)
    expect(worstOf(lines)).toBe('ok')
    expect(lines.map((l) => l.id)).toEqual(['rclone', 'conf', 'files', 'winfsp', 'drive', 'writable', 'disk', 'last-run', 'backups'])
  })

  it('rclone not answering: a problem with [rclone 다시 시작]', () => {
    const l = line(verdicts({ ...clean, rclone: { version: null } }), 'rclone')!
    expect(l).toMatchObject({ verdict: 'problem', repair: { id: 'restart-rclone' } })
  })

  it('rclone.conf gone: a problem, with the way back when a copy exists', () => {
    expect(line(verdicts({ ...clean, conf: { known: true, present: false, remotes: [] } }), 'conf')).toMatchObject({
      verdict: 'problem',
      repair: { id: 'open-restore' }
    })
    const none = line(verdicts({ ...clean, conf: { known: true, present: false, remotes: [] }, backups: { ...clean.backups, rcloneConfCopies: 0 } }), 'conf')!
    expect(none.verdict).toBe('problem')
    expect(none.repair).toBeUndefined()
    expect(none.text).toContain('복구 키트')
  })

  it('the vault missing from rclone.conf: a problem when a backed-up copy has it, else the setup is simply not done', () => {
    const lost = { ...clean, conf: { known: true, present: true, remotes: ['gdrive'] } }
    expect(line(verdicts(lost), 'conf')).toMatchObject({ verdict: 'problem', repair: { id: 'open-restore' } })
    expect(line(verdicts({ ...lost, confCopyHasVault: false }), 'conf')).toMatchObject({ verdict: 'warn' })
    // Without a vault there is no recovery kit to ask for.
    expect(line(verdicts({ ...lost, confCopyHasVault: false, recoveryKitSaved: false }), 'recovery-kit')).toBeUndefined()
  })

  it('a broken settings file with a good copy: a problem with [되살리기] for that file; without a copy no button', () => {
    const files = clean.files.map((f) => (f.name === 'settings.json' ? { ...f, state: 'bad' as const } : f))
    const withCopy = verdicts({ ...clean, files, heal: [{ name: 'settings.json', heal: 'ask', action: 'ask', from: { id: 's', at: 0 } }] })
    expect(line(withCopy, 'file:settings.json')).toMatchObject({ verdict: 'problem', repair: { id: 'heal-file', file: 'settings.json' } })
    expect(line(withCopy, 'file:settings.json')!.text).toContain('기본 설정으로 시작했습니다')
    expect(line(withCopy, 'files')).toBeUndefined()
    const noCopy = verdicts({ ...clean, files, heal: [{ name: 'settings.json', heal: 'ask', action: 'none', from: null }] })
    expect(line(noCopy, 'file:settings.json')!.repair).toBeUndefined()
    expect(worstOf(noCopy)).toBe('problem')
  })

  it('a broken settings.json without a copy: the defaults in memory, the file untouched, what to do (sandbox FAIL 2)', () => {
    const files = clean.files.map((f) => (f.name === 'settings.json' ? { ...f, state: 'bad' as const } : f))
    const l = line(verdicts({ ...clean, files, heal: [{ name: 'settings.json', heal: 'auto', action: 'none', from: null }] }), 'file:settings.json')!
    expect(l.verdict).toBe('problem')
    expect(l.text).toContain('기본 설정으로 동작합니다. 파일은 바꾸지 않았습니다.')
    expect(l.text).toContain('드라이브 문자')
    const again = line(verdicts({ ...clean, files, heal: [{ name: 'settings.json', heal: 'auto', action: 'none', from: null, repeat: true }] }), 'file:settings.json')!
    expect(again.verdict).toBe('warn')
  })

  it('favourites put back by themselves: a 주의 that says so (no banner)', () => {
    const files = clean.files.map((f) => (f.name === 'favorites.json' ? { ...f, state: 'bad' as const } : f))
    const lines = verdicts({ ...clean, files, healed: [{ name: 'favorites.json', at: Date.UTC(2026, 11, 9, 3) }] })
    expect(line(lines, 'file:favorites.json')).toMatchObject({ verdict: 'warn' })
    expect(line(lines, 'file:favorites.json')!.text).toContain('되살렸습니다')
    expect(worstOf(lines)).toBe('warn')
  })

  it('a file held by another program: 주의, it is read again later', () => {
    const files = clean.files.map((f) => (f.name === 'transfers.json' ? { ...f, state: 'unreadable' as const } : f))
    expect(line(verdicts({ ...clean, files }), 'file:transfers.json')).toMatchObject({ verdict: 'warn' })
  })

  it('the drive letter taken by someone else: a problem without a button (nothing is stopped)', () => {
    const l = line(verdicts({ ...clean, drive: { letter: 'X:', mounted: false, exists: true } }), 'drive')!
    expect(l.verdict).toBe('problem')
    expect(l.repair).toBeUndefined()
    expect(line(verdicts({ ...clean, drive: { letter: 'X:', mounted: false, exists: false } }), 'drive')!.verdict).toBe('ok')
  })

  it('WinFsp missing, folders not writable, the disk low and full', () => {
    expect(line(verdicts({ ...clean, winfsp: false }), 'winfsp')!.verdict).toBe('problem')
    expect(line(verdicts({ ...clean, writable: { profile: false, cache: true } }), 'writable')!.verdict).toBe('problem')
    expect(line(verdicts({ ...clean, writable: { profile: true, cache: false } }), 'writable')!.verdict).toBe('problem')
    expect(line(verdicts({ ...clean, writable: { profile: true, cache: null } }), 'writable')!.verdict).toBe('ok')
    expect(line(verdicts({ ...clean, disk: { level: 'low', drive: 'C:', freeBytes: 4 * 1024 ** 3 } }), 'disk')).toMatchObject({ verdict: 'warn' })
    const full = line(verdicts({ ...clean, disk: { level: 'critical', drive: 'C:', freeBytes: 1.5 * 1024 ** 3 } }), 'disk')!
    expect(full.verdict).toBe('problem')
    expect(full.text).toContain('C: 의 빈 공간이 1.5GB 뿐입니다')
  })

  it('what the last run left: an unclean end, a cut-off move, a bin run, cut-off copies, cut-off transfers', () => {
    const lines = verdicts({
      ...clean,
      lastRun: 'unclean',
      move: { total: 5, done: 2, moved: 7, choice: 'merge', target: 'a', startedAt: 0, cut: 'crash' },
      binCut: 'empty',
      interrupted: 3,
      transfersCut: 2,
      updateLeftover: true
    })
    expect(line(lines, 'last-run')!.verdict).toBe('warn')
    expect(line(lines, 'move')).toMatchObject({ verdict: 'warn', text: '지난번 옮기기가 도중에 끊겼습니다: 5개 중 2개 완료.', repair: { id: 'resume-move' } })
    expect(line(lines, 'bin-cut')!.text).toBe('휴지통 비우기가 끝나지 않았습니다 — 휴지통에서 다시 누르면 이어집니다.')
    expect(line(lines, 'interrupted')).toMatchObject({ repair: { id: 'show-interrupted' } })
    expect(line(lines, 'transfers-cut')).toMatchObject({ verdict: 'ok', text: '지난번에 끊긴 전송 2개를 이어서 보냅니다.' })
    expect(line(lines, 'update')!.verdict).toBe('warn')
    expect(worstOf(lines)).toBe('warn')
  })

  it('safe mode: the reason, [보통으로 다시 시작], and a line with its button for each thing it held back', () => {
    const lines = verdicts({ ...clean, safeMode: { on: true, reason: 'crashes' }, held: ['transfers', 'drive', 'index', 'thumbs'], heldTransfers: 3, transfersCut: 1 })
    expect(lines[0]).toMatchObject({ id: 'safe-mode', verdict: 'warn', repair: { id: 'restart-normal' } })
    expect(lines[0].text).toContain('10분 안에 세 번')
    expect(line(lines, 'held:transfers')).toMatchObject({ text: '안전 모드라 전송 3개를 저절로 이어 하지 않았습니다.', repair: { id: 'start-held', what: 'transfers' } })
    for (const what of ['drive', 'index', 'thumbs']) expect(line(lines, `held:${what}`)!.repair).toMatchObject({ id: 'start-held', what })
    expect(line(lines, 'transfers-cut')!.verdict).toBe('warn')
  })

  it('a restore that put back the transfer list or the migration: their work is held, with its button (review M2)', () => {
    const lines = verdicts({ ...clean, held: ['transfers'], heldTransfers: 2, heldMigration: true })
    expect(line(lines, 'safe-mode')).toBeUndefined()
    expect(line(lines, 'held:transfers')).toMatchObject({
      verdict: 'warn',
      text: '백업에서 되돌린 기록이라 전송 2개와 MEGA 옮기기를 저절로 이어 하지 않았습니다.',
      repair: { id: 'start-held', what: 'transfers' }
    })
    expect(line(verdicts({ ...clean, held: ['transfers'], heldTransfers: 0, heldMigration: false }), 'held:transfers')).toBeUndefined()
  })

  it('a file of another build’s shape is left alone, as a 주의 without a button (review S2)', () => {
    const files = clean.files.map((f) => (f.name === 'favorites.json' ? { ...f, state: 'other' as const } : f))
    const l = line(verdicts({ ...clean, files }), 'file:favorites.json')!
    expect(l).toMatchObject({ verdict: 'warn' })
    expect(l.repair).toBeUndefined()
    expect(l.text).toContain('다른 판의 형식')
  })

  it('a broken file with no way back raises the banner once; met again it is a 주의 (review N2)', () => {
    const files = clean.files.map((f) => (f.name === 'migration.json' ? { ...f, state: 'bad' as const } : f))
    const first = verdicts({ ...clean, files, heal: [{ name: 'migration.json', heal: 'ask', action: 'none', from: null }] })
    expect(line(first, 'file:migration.json')!.verdict).toBe('problem')
    const again = verdicts({ ...clean, files, heal: [{ name: 'migration.json', heal: 'ask', action: 'none', from: null, repeat: true }] })
    expect(line(again, 'file:migration.json')!.verdict).toBe('warn')
  })

  it('a fresh profile (no rclone.conf, no copy, no kit) is no problem; a drive rclone could not be asked about is not called taken (review N3)', () => {
    const fresh = { ...clean, conf: { known: true, present: false, remotes: [] }, backups: { ...clean.backups, rcloneConfCopies: 0 }, recoveryKitSaved: false }
    expect(line(verdicts(fresh), 'conf')).toMatchObject({ verdict: 'warn' })
    expect(line(verdicts({ ...clean, drive: { letter: 'X:', mounted: null, exists: true } }), 'drive')).toMatchObject({ verdict: 'warn' })
  })

  it('the ways back: no backup yet, no copy of rclone.conf, no recovery kit', () => {
    expect(line(verdicts({ ...clean, backups: { count: 0, newestAt: null, newestGoodAt: null, rcloneConfCopies: 0 } }), 'backups')).toMatchObject({
      verdict: 'warn',
      repair: { id: 'backup-now' }
    })
    expect(line(verdicts({ ...clean, backups: { ...clean.backups, rcloneConfCopies: 0 } }), 'backups')!.text).toContain('사본이 아직 없습니다')
    expect(line(verdicts({ ...clean, recoveryKitSaved: false }), 'recovery-kit')).toMatchObject({ repair: { id: 'export-recovery-kit' } })
  })

  it('Google Drive only on demand, and each answer has its verdict', () => {
    expect(line(verdicts(clean), 'reach')).toBeUndefined()
    expect(line(verdicts({ ...clean, reach: 'yes' }), 'reach')!.verdict).toBe('ok')
    expect(line(verdicts({ ...clean, reach: 'no' }), 'reach')!.verdict).toBe('problem')
    expect(line(verdicts({ ...clean, reach: 'login' }), 'reach')!.text).toContain('로그인이 만료')
    expect(line(verdicts({ ...clean, reach: 'error' }), 'reach')!.verdict).toBe('warn')
  })
})
