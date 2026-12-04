// Deleting from the vault: the refusal rules (pure), and the count, the trash question and the delete itself
// against a real `rclone rcd` with the fake cloud and vault of transfer-fixture.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import { ProtectedRemoteError } from '../src/main/rclone/commands'
import { DELETE_ERROR, DELETE_REFUSAL, deleteInfo, deleteVaultPath, overlaps, refusal, refusalReason, refusalText, type DeleteContext } from '../src/main/vault/remove'
import type { TransferBatch } from '../src/shared/types'
import { openVault, type VaultFixture } from './transfer-fixture'

const batch = (o: Partial<TransferBatch>): TransferBatch => ({ id: 'b', direction: 'up', sources: [], target: '', name: 'n', status: 'running', plannedFiles: 0, plannedBytes: 0, doneFiles: 0, doneBytes: 0, skipped: 0, failed: 0, failedNames: [], speed: 0, eta: null, createdAt: 0, ...o })
/** The drive's part of the context: connected as X:, nothing queued, nothing being copied in, nothing left over. */
const xd = (o: Partial<DeleteContext['xdrive']> = {}): DeleteContext['xdrive'] => ({ mounted: true, letter: 'X:', queued: [], copying: [], leftover: 0, ...o })
const free: DeleteContext = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: xd() }

describe('overlaps', () => {
  it('is true for the same path, a parent and a child, whatever the spelling', () => {
    expect(overlaps('애니/영상', '애니/영상')).toBe(true)
    expect(overlaps('애니', '애니/영상/01.mkv')).toBe(true)
    expect(overlaps('애니/영상/01.mkv', '애니')).toBe(true)
    expect(overlaps('Docs/A', 'docs/a/b')).toBe(true)
    expect(overlaps('애니'.normalize('NFD'), '애니'.normalize('NFC') + '/x')).toBe(true)
  })
  it('is false for siblings and for names that only start alike', () => {
    expect(overlaps('애니/영상', '애니/사진')).toBe(false)
    expect(overlaps('ab', 'a')).toBe(false)
    expect(overlaps('a/bc', 'a/b')).toBe(false)
  })
})

describe('refusal', () => {
  it('lets a free path through', () => expect(refusal('애니/옛 폴더', free)).toBeNull())
  it('refuses a bad path and the root', () => {
    expect(refusal('../x', free)).toBe(DELETE_REFUSAL.badPath)
    expect(refusal('', free)).toBe(DELETE_REFUSAL.root)
  })
  it('refuses while the migration or a verification runs', () => {
    expect(refusal('a', { ...free, migrationBusy: true })).toBe(DELETE_REFUSAL.busy)
    expect(refusal('a', { ...free, verifyRunning: true })).toBe(DELETE_REFUSAL.busy)
  })
  it('refuses every path while the transfer list could not be read, right after the busy rule', () => {
    const unknown: DeleteContext = { ...free, transfersUnknown: true }
    expect(DELETE_REFUSAL.transfersUnknown).toBe('전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.')
    // A hidden waiting batch may touch any path: nothing is let through.
    expect(refusal('애니/옛 폴더', unknown)).toBe(DELETE_REFUSAL.transfersUnknown)
    // The rules before it keep their answers; the ones after it are not reached.
    expect(refusal('', unknown)).toBe(DELETE_REFUSAL.root)
    expect(refusal('../x', unknown)).toBe(DELETE_REFUSAL.badPath)
    expect(refusal('a', { ...unknown, migrationBusy: true })).toBe(DELETE_REFUSAL.busy)
    expect(refusal('a', { ...unknown, restoring: 'a' })).toBe(DELETE_REFUSAL.transfersUnknown)
    expect(refusal('a', { ...unknown, xdrive: xd({ mounted: false, leftover: 2 }) })).toBe(DELETE_REFUSAL.transfersUnknown)
    expect(refusal('a', { ...free, transfersUnknown: false })).toBeNull()
  })
  it('refuses what an unfinished transfer touches, and only that', () => {
    const up = batch({ direction: 'up', sources: ['C:\\pc\\여행 사진'], target: '사진', status: 'waiting' })
    const down = batch({ direction: 'down', sources: ['문서/2024'], target: 'D:\\받기', status: 'asking' })
    const ctx = { ...free, batches: [up, down, batch({ direction: 'up', sources: ['C:\\pc\\끝난것'], target: '', status: 'done' })] }
    expect(refusal('사진', ctx)).toBe(DELETE_REFUSAL.transfer)
    expect(refusal('사진/여행 사진/2024', ctx)).toBe(DELETE_REFUSAL.transfer)
    expect(refusal('문서', ctx)).toBe(DELETE_REFUSAL.transfer)
    expect(refusal('사진/다른 폴더', ctx)).toBeNull()
    expect(refusal('끝난것', ctx)).toBeNull()
  })
  it('refuses what the drive is still uploading, and everything while unknown files are left', () => {
    expect(refusal('애니', { ...free, xdrive: xd({ queued: ['애니/영상01.mkv'] }) })).toBe(DELETE_REFUSAL.xdrive('X:'))
    expect(refusal('문서', { ...free, xdrive: xd({ queued: ['애니/영상01.mkv'] }) })).toBeNull()
    expect(refusal('문서', { ...free, xdrive: xd({ mounted: false, leftover: 2 }) })).toBe(DELETE_REFUSAL.leftover('X:'))
  })
  it('names the drive by the configured letter; with X: the sentences are those of v11 (spec 2.5 A46)', () => {
    expect(DELETE_REFUSAL.xdrive('X:')).toBe('X: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 지워 주세요.')
    expect(DELETE_REFUSAL.leftover('X:')).toBe('X: 드라이브에 아직 올라가지 않은 파일이 있습니다. X: 를 연결해 다 올린 뒤에 지워 주세요.')
    expect(refusal('애니', { ...free, xdrive: xd({ letter: 'Y:', queued: ['애니/a'] }) })).toBe('Y: 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 지워 주세요.')
    expect(refusal('문서', { ...free, xdrive: xd({ letter: 'Y:', mounted: false, leftover: 1 }) })).toBe(
      'Y: 드라이브에 아직 올라가지 않은 파일이 있습니다. Y: 를 연결해 다 올린 뒤에 지워 주세요.'
    )
    expect(refusalText('transfer', 'Y:')).toBe(DELETE_REFUSAL.transfer)
    expect(refusalText('copying', 'Y:')).toBe(DELETE_REFUSAL.copying('Y:'))
  })
  it('will not delete what Explorer is still copying into the drive, nor a folder above it (spec 3.1 D49)', () => {
    const text = '탐색기가 X: 드라이브로 아직 복사하고 있는 파일이 있습니다. 복사가 끝난 뒤에 해 주세요.'
    expect(DELETE_REFUSAL.copying('X:')).toBe(text)
    const ctx: DeleteContext = { ...free, xdrive: xd({ copying: ['애니/새 폴더/영상01.mkv', '문서/큰 파일.zip'] }) }
    expect(refusal('애니/새 폴더/영상01.mkv', ctx)).toBe(text)
    expect(refusal('애니/새 폴더', ctx)).toBe(text)
    expect(refusal('애니', ctx)).toBe(text)
    expect(refusal('문서/큰 파일.zip', ctx)).toBe(text)
    // Compared like the queued paths: by segments, in any case and Unicode form.
    expect(refusal('애니/새 폴더'.normalize('NFD'), ctx)).toBe(text)
    expect(refusal('애니/새 폴더 2', ctx)).toBeNull()
    expect(refusal('문서/다른 파일.zip', ctx)).toBeNull()
    // Checked beside the queued uploads, after them; the rules before both keep their answers.
    expect(refusalReason('애니', { ...free, xdrive: xd({ queued: ['애니/b'], copying: ['애니/a'] }) })).toBe('xdrive')
    expect(refusalReason('애니', { ...free, xdrive: xd({ queued: ['문서/b'], copying: ['애니/a'] }) })).toBe('copying')
    expect(refusalReason('애니', { ...ctx, restoring: '애니/x' })).toBe('restoring')
    expect(refusalReason('애니', { ...ctx, migrationBusy: true })).toBe('busy')
    // The list is the watcher's last look while connected: with the drive away it says nothing.
    expect(refusal('애니', { ...free, xdrive: xd({ mounted: false, copying: ['애니/a'] }) })).toBeNull()
    expect(refusalReason('애니', { ...free, xdrive: xd({ mounted: false, copying: ['애니/a'], leftover: 1 }) })).toBe('leftover')
    expect(refusal('애니', { ...free, xdrive: xd({ letter: 'Y:', copying: ['애니/a'] }) })).toBe(
      '탐색기가 Y: 드라이브로 아직 복사하고 있는 파일이 있습니다. 복사가 끝난 뒤에 해 주세요.'
    )
  })
  it('will not delete what is being restored, nor a folder above or below it', () => {
    const ctx = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: xd(), restoring: '사진/여행' }
    expect([refusal('사진/여행', ctx), refusal('사진', ctx), refusal('사진/여행/a.jpg', ctx)]).toEqual([DELETE_REFUSAL.restoring, DELETE_REFUSAL.restoring, DELETE_REFUSAL.restoring])
    expect(refusal('사진/다른것', ctx)).toBeNull()
    expect(refusal('사진/여행', { ...ctx, restoring: null })).toBeNull()
  })
  it('takes an upload into the vault root by its name alone, and every unfinished status', () => {
    for (const status of ['waiting', 'scanning', 'asking', 'running'] as const) {
      const ctx = { ...free, batches: [batch({ direction: 'up', sources: ['D:\\받은 것\\영상\\'], target: '', status })] }
      expect(refusal('영상/01.mkv', ctx)).toBe(DELETE_REFUSAL.transfer)
    }
    for (const status of ['done', 'failed', 'cancelled'] as const) {
      const ctx = { ...free, batches: [batch({ direction: 'up', sources: ['D:\\받은 것\\영상'], target: '', status })] }
      expect(refusal('영상/01.mkv', ctx)).toBeNull()
    }
  })
})

describe('the count before a delete (fake rclone)', () => {
  const dump = { gdrive: { type: 'drive', client_id: 'x', scope: 'drive', token: '{}' } }
  afterEach(() => vi.useRealTimers())

  it('leaves the count out when rclone can not give it, and still says where deleted things go', async () => {
    const rc = (async (p: string) => {
      if (p === 'config/dump') return dump
      if (p === 'operations/size') throw new Error('directory not found')
      if (p === 'operations/stat') return { item: null }
      throw new Error('unexpected ' + p)
    }) as RcCaller
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '없는 폴더', isDir: true })).toEqual({ trash: true })
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '없는.txt', isDir: false })).toEqual({ trash: true })
  })

  it('stops waiting for a slow count after countMs, leaving no timer and no unhandled rejection behind', async () => {
    vi.useFakeTimers()
    let fail!: (e: Error) => void
    const rc = (async (p: string) => {
      if (p === 'config/dump') return dump
      if (p === 'operations/size') return new Promise((_, reject) => (fail = reject))
      throw new Error('unexpected ' + p)
    }) as RcCaller
    const info = deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '큰 폴더', isDir: true, countMs: 3000 })
    let settled = false
    void info.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(2999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await info).toEqual({ trash: true })
    expect(vi.getTimerCount()).toBe(0)
    fail(new Error('context canceled'))
    await vi.advanceTimersByTimeAsync(0)
  })

  it('waits ten seconds for the count by default, and clears its timer when the count comes first', async () => {
    vi.useFakeTimers()
    let answer!: (v: unknown) => void
    const rc = (async (p: string) => {
      if (p === 'config/dump') return dump
      if (p === 'operations/size') return new Promise<unknown>((resolve) => (answer = resolve))
      throw new Error('unexpected ' + p)
    }) as RcCaller
    const info = deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '큰 폴더', isDir: true })
    await vi.advanceTimersByTimeAsync(9999)
    answer({ count: 3, bytes: 300, sizeless: 0 })
    expect(await info).toEqual({ files: 3, bytes: 300, trash: true })
    expect(vi.getTimerCount()).toBe(0)
    // ... and not one moment longer: at 10 000 ms the count is dropped.
    const late = deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '큰 폴더', isDir: true })
    await vi.advanceTimersByTimeAsync(10_000)
    answer({ count: 3, bytes: 300, sizeless: 0 })
    expect(await late).toEqual({ trash: true })
  })

  it('answers where deleted things go at once, without counting, when asked not to count', async () => {
    const asked: string[] = []
    const rc = (async (p: string) => {
      asked.push(p)
      if (p === 'config/dump') return { gdrive: { ...dump.gdrive, use_trash: 'false' } }
      throw new Error('unexpected ' + p)
    }) as RcCaller
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '큰 폴더', isDir: true, count: false })).toEqual({ trash: false })
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'a.txt', isDir: false, count: false })).toEqual({ trash: false })
    expect(asked).toEqual(['config/dump', 'config/dump'])
  })

  it('still fails without counting when it can not read where deleted things go', async () => {
    const rc = (async (p: string) => {
      if (p === 'config/dump') throw new Error('connect ECONNREFUSED')
      throw new Error('unexpected ' + p)
    }) as RcCaller
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '큰 폴더', isDir: true, count: false })).rejects.toThrow(new Error('Google Drive 설정(휴지통 사용 여부)을 읽지 못했습니다: connect ECONNREFUSED'))
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '', isDir: true, count: false })).rejects.toThrow(DELETE_REFUSAL.root)
  })

  it('reads every spelling rclone takes for "false" as no trash', async () => {
    for (const [value, trash] of [['false', false], ['False', false], ['0', false], ['true', true], ['', true]] as const) {
      const rc = (async (p: string) => {
        if (p === 'config/dump') return { gdrive: { ...dump.gdrive, use_trash: value } }
        if (p === 'operations/stat') return { item: { Path: 'a.txt', Name: 'a.txt', Size: 5, MimeType: 'text/plain', ModTime: '2026-12-02T00:00:00Z', IsDir: false } }
        throw new Error('unexpected ' + p)
      }) as RcCaller
      expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'a.txt', isDir: false })).toEqual({ files: 1, bytes: 5, trash })
    }
  })

  it('fails when it can not read where deleted things go, with rclone\'s reason after the sentence', async () => {
    const rc = (async (p: string) => {
      if (p === 'config/dump') throw new Error('connect ECONNREFUSED')
      return { item: null }
    }) as RcCaller
    // The sentence's full stop gives way to the colon when a reason follows (exact message, not a substring).
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'a.txt', isDir: false })).rejects.toThrow(new Error('Google Drive 설정(휴지통 사용 여부)을 읽지 못했습니다: connect ECONNREFUSED'))
  })

  it('says so in Korean when a purge job fails without a reason', async () => {
    const rc = (async (p: string) => {
      if (p === 'operations/purge') return { jobid: 7 }
      if (p === 'job/status') return { finished: true, success: false, error: '', duration: 0.1, executeId: 'x' }
      throw new Error('unexpected ' + p)
    }) as RcCaller
    await expect(deleteVaultPath(rc, { vaultRemote: 'gcrypt', path: '옛 폴더', isDir: true, protectedRemotes: ['src'] })).rejects.toThrow(DELETE_ERROR.noReason)
  })
})

describe('with a real vault', () => {
  let fx: VaultFixture
  beforeAll(async () => {
    fx = await openVault('cloudvault-remove-')
  }, 60000)
  afterAll(async () => {
    await fx?.close()
  })

  const names = async (dir: string) => ((await fx.daemon.rc<{ list: { Path: string }[] }>('operations/list', { fs: 'gcrypt:', remote: dir })).list ?? []).map((e) => e.Path).sort()
  it('deletes one file and leaves its neighbours', async () => {
    await fx.inVault('del1/a.txt', 'alpha'); await fx.inVault('del1/b.txt', 'beta')
    await deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: 'del1/a.txt', isDir: false, protectedRemotes: ['src'] })
    expect(await names('del1')).toEqual(['del1/b.txt'])
  })
  it('deletes a folder with everything in it', async () => {
    await fx.inVault('del2/옛 폴더/x.txt', 'x'); await fx.inVault('del2/옛 폴더/sub/y.txt', 'yy'); await fx.inVault('del2/keep.txt', 'k')
    await deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: 'del2/옛 폴더', isDir: true, protectedRemotes: ['src'] })
    expect(await names('del2')).toEqual(['del2/keep.txt'])
  })
  it('counts what a folder holds and the size of a file, and reads where deleted things go', async () => {
    await fx.inVault('del3/a.txt', 'alpha'); await fx.inVault('del3/sub/b.txt', 'beta!')
    expect(await deleteInfo(fx.daemon.rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del3', isDir: true })).toEqual({ files: 2, bytes: 10, trash: true })
    expect(await deleteInfo(fx.daemon.rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del3/a.txt', isDir: false })).toEqual({ files: 1, bytes: 5, trash: true })
  })
  it('counts a folder by the string it is given for it, and by the vault remote and the path without one', async () => {
    await fx.inVault('del6/a.txt', 'alpha'); await fx.inVault('del6/sub/b.txt', 'beta!')
    const asked: [string, unknown][] = []
    const rc = (async (p: string, a?: any) => {
      if (p !== 'config/dump') asked.push([p, a?.fs])
      return fx.daemon.rc(p, a)
    }) as RcCaller
    // As the app does it: a string rclone has not seen before for each delete dialog (spec 2.1).
    const named = (p: string) => `gcrypt,remote="gdrive,description=del-6:vault":${p}`
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del6', isDir: true, folderFs: named })).toEqual({ files: 2, bytes: 10, trash: true })
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del6', isDir: true })).toEqual({ files: 2, bytes: 10, trash: true })
    // A file is looked at from the top of the vault, as before.
    expect(await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del6/a.txt', isDir: false, folderFs: named })).toEqual({ files: 1, bytes: 5, trash: true })
    expect(asked).toEqual([
      ['operations/size', named('del6')],
      ['operations/size', 'gcrypt:del6'],
      ['operations/stat', 'gcrypt:']
    ])
  })
  it('says deleted things are gone for good when the drive remote does not use the trash', async () => {
    const rc = (async (p: string, a?: any) => (p === 'config/dump' ? { gdrive: { type: 'drive', use_trash: 'false' } } : fx.daemon.rc(p, a))) as RcCaller
    expect((await deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del3/a.txt', isDir: false })).trash).toBe(false)
  })
  it('does not promise the trash when the drive remote is not in the config', async () => {
    const rc = (async (p: string, a?: any) => (p === 'config/dump' ? { other: { type: 'drive' } } : fx.daemon.rc(p, a))) as RcCaller
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: 'del3/a.txt', isDir: false })).rejects.toThrow(DELETE_ERROR.config)
  })
  it('does not ask rclone about the vault root or about a path outside the vault', async () => {
    const rc = vi.fn() as unknown as RcCaller
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '', isDir: true })).rejects.toThrow(DELETE_REFUSAL.root)
    await expect(deleteInfo(rc, { vaultRemote: 'gcrypt', driveRemote: 'gdrive', path: '../x', isDir: false })).rejects.toThrow(DELETE_REFUSAL.badPath)
    expect(rc).not.toHaveBeenCalled()
  })
  it('fails with rclone\'s reason when what it should delete is not there', async () => {
    // rclone's own words (the purge job's error, the deletefile answer), not a sentence of the app's.
    await expect(deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: 'del4/없는 폴더', isDir: true, protectedRemotes: ['src'] })).rejects.toThrow(/cannot find the path|not found/)
    await expect(deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: 'del4/없는.txt', isDir: false, protectedRemotes: ['src'] })).rejects.toThrow(/cannot find the path|not found/)
  })
  it('never sends a delete the builders refuse', async () => {
    await fx.inVault('del5/a.txt', 'alpha')
    await expect(deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: 'del5/a.txt', isDir: false, protectedRemotes: ['gcrypt'] })).rejects.toThrow(ProtectedRemoteError)
    await expect(deleteVaultPath(fx.daemon.rc, { vaultRemote: 'gcrypt', path: '', isDir: true, protectedRemotes: ['src'] })).rejects.toThrow(ProtectedRemoteError)
    expect(await names('del5')).toEqual(['del5/a.txt'])
  })
})
