// Pre-transfer scan against a real `rclone rcd` with the fake cloud and vault of transfer-fixture.ts.
//
// node:fs is wrapped as in mount-asar.test.ts: a test can register a folder whose files must only be looked
// at through rclone (inside Electron node:fs presents a *.asar file as a folder).
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RcloneDaemon } from '../src/main/rclone/daemon'
import { RcError, type RcCaller } from '../src/main/rclone/client'
import * as setup from '../src/main/setup'
import {
  ONE_AT_A_TIME_BYTES,
  cryptcheckChecker,
  pairKey,
  scanBatch,
  type ContentChecker,
  type ContentPair,
  type ScanFile,
  type Verdicts
} from '../src/main/transfer/scan'
import type { TransferBatch, TransferDirection } from '../src/shared/types'
import { FIXED, OLD, openVault, put, settings, type VaultFixture } from './transfer-fixture'
import type { PairValues, VerdictStore } from '../src/main/transfer/compared'

const guard = vi.hoisted(() => ({ roots: [] as string[], touched: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { resolve } = await import('node:path')
  const guarded = (p: unknown): boolean =>
    typeof p === 'string' && guard.roots.some((r) => resolve(p).toLowerCase().startsWith(r.toLowerCase()))
  const names = ['accessSync', 'existsSync', 'lstatSync', 'openSync', 'readFileSync', 'readdirSync', 'statSync'] as const
  const electronFs: Record<string, unknown> = { ...real }
  for (const name of names) {
    const fn = real[name] as (...a: unknown[]) => unknown
    electronFs[name] = (...args: unknown[]) => {
      if (guarded(args[0])) {
        guard.touched.push(`${name} ${String(args[0])}`)
        throw new Error(`picked file touched through node:fs (${name})`)
      }
      return fn(...args)
    }
  }
  return { ...electronFs, default: electronFs }
})

// The test's own file handling uses the real fs.
const fs = await vi.importActual<typeof import('node:fs')>('node:fs')

let fx: VaultFixture
let tmp: string
let conf: string
let checkTmp: string
let daemon: RcloneDaemon
let batches = 0

beforeAll(async () => {
  fx = await openVault('cloudvault-scan-')
  ;({ tmp, conf, daemon } = fx)
  checkTmp = path.join(tmp, 'check-tmp')
  fs.mkdirSync(checkTmp)
}, 60000)

afterAll(async () => {
  await fx?.close()
})

function batch(direction: TransferDirection, sources: string[], target: string): TransferBatch {
  return {
    id: `b${++batches}`,
    direction,
    sources,
    target,
    name: 'test',
    status: 'waiting',
    plannedFiles: 0,
    plannedBytes: 0,
    doneFiles: 0,
    doneBytes: 0,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 1
  }
}

const toVault = (localFile: string, vaultPath: string): Promise<void> => fx.toVault(localFile, vaultPath)
const inVault = (vaultPath: string, content: string, mtime?: Date): Promise<void> => fx.inVault(vaultPath, content, mtime)

const sorted = (a: string[]): string[] => [...a].sort()
const nfd = (s: string): string => s.normalize('NFD')
const nfc = (s: string): string => s.normalize('NFC')

const noCheck: ContentChecker = async () => {
  throw new Error('the content check must not run')
}

/** The real content check, recording the pairs it is asked about. */
function recordingChecker(): { checker: ContentChecker; asked: ContentPair[][] } {
  const asked: ContentPair[][] = []
  const real = cryptcheckChecker(daemon.rc, checkTmp)
  const checker: ContentChecker = (localRoot, vaultRoot, pairs, onProgress) => {
    asked.push(pairs)
    return real(localRoot, vaultRoot, pairs, onProgress)
  }
  return { checker, asked }
}

const MiB = 1024 * 1024

/** Four 16 MiB files of other bytes in `dir` and the same in the vault folder `vaultDir`, the PC copies dated OLD. */
async function bigFiles(dir: string, vaultDir: string): Promise<ContentPair[]> {
  const pairs: ContentPair[] = []
  for (let i = 1; i <= 4; i++) {
    put(path.join(dir, `big${i}.bin`), Buffer.alloc(16 * MiB, i))
    pairs.push({ local: `big${i}.bin`, vault: `big${i}.bin`, size: 16 * MiB })
  }
  await daemon.rc('sync/copy', { srcFs: dir, dstFs: `gcrypt:${vaultDir}` })
  for (const p of pairs) fs.utimesSync(path.join(dir, p.local), OLD, OLD)
  return pairs
}

describe('pre-transfer scan', () => {
  it('a file missing on the other side is new', async () => {
    const dir = path.join(tmp, 't1')
    const fresh = put(path.join(dir, 'fresh.txt'), 'hello')
    const there = put(path.join(dir, 'there.txt'), 'already')
    await toVault(there, 't1/there.txt')

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [fresh, there], 't1'), noCheck)

    expect(r.newFiles).toEqual(['fresh.txt'])
    expect(r.identical).toEqual(['there.txt'])
    expect(r.conflicts).toEqual([])
    expect(r.existing).toEqual(['there.txt'])
    expect(r.totalFiles).toBe(2)
    expect(r.totalBytes).toBe(5 + 7)
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].srcFs).toBe(dir)
    expect(r.groups[0].dstFs).toBe('gcrypt:t1')
    expect(r.groups[0].emptyDirs).toEqual([])
    expect(r.groups[0].files.map((f) => [f.rel, f.size]).sort()).toEqual([
      ['fresh.txt', 5],
      ['there.txt', 7]
    ])
  }, 60000)

  it('same size and same time is identical without a content check', async () => {
    const dir = path.join(tmp, 't2')
    const a = put(path.join(dir, 'folder', 'a.txt'), 'alpha')
    const b = put(path.join(dir, 'folder', 'sub', 'b.txt'), 'beta')
    await toVault(a, 't2/folder/a.txt')
    await toVault(b, 't2/folder/sub/b.txt')

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [path.join(dir, 'folder')], 't2'), noCheck)

    expect(sorted(r.identical)).toEqual(['folder/a.txt', 'folder/sub/b.txt'])
    expect(r.newFiles).toEqual([])
    expect(r.conflicts).toEqual([])
    expect(sorted(r.existing)).toEqual(['folder/a.txt', 'folder/sub/b.txt'])
    expect(r.totalFiles).toBe(2)
  }, 60000)

  it('same size but a different time: the same content is identical, different content is a conflict', async () => {
    const dir = path.join(tmp, 't3')
    const same = put(path.join(dir, 'same.txt'), 'twin content')
    const edited = put(path.join(dir, 'edited.txt'), 'first draft!')
    await toVault(same, 't3/same.txt')
    await toVault(edited, 't3/edited.txt')
    // Only the time of the PC copy changes (as for files that went through MEGA)...
    fs.utimesSync(same, OLD, OLD)
    // ...or the content changes but keeps its length.
    put(edited, 'final draft!', OLD)

    const seen: [number, number][] = []
    const r = await scanBatch(
      daemon.rc,
      'gcrypt',
      batch('up', [same, edited], 't3'),
      cryptcheckChecker(daemon.rc, checkTmp),
      (done, total) => seen.push([done, total])
    )

    expect(r.identical).toEqual(['same.txt'])
    expect(r.conflicts).toEqual(['edited.txt'])
    expect(r.newFiles).toEqual([])
    expect(seen.at(-1)).toEqual([2, 2])
  }, 60000)

  it('a different size is a conflict', async () => {
    const dir = path.join(tmp, 't4')
    const a = put(path.join(dir, 'a.txt'), 'abcd', FIXED)
    await inVault('t4/a.txt', 'abc', FIXED)

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [a], 't4'), noCheck)

    expect(r.conflicts).toEqual(['a.txt'])
    expect(r.identical).toEqual([])
    expect(r.newFiles).toEqual([])
  }, 60000)

  it('names with [ ] { } # and a leading space are paired exactly', async () => {
    const dir = path.join(tmp, 't5')
    const brackets = put(path.join(dir, '[a] {b} #c.txt'), 'brackets')
    const space = put(path.join(dir, ' leading space.txt'), 'space')
    const fresh = put(path.join(dir, '{new} [1] #.txt'), 'new one')
    await toVault(brackets, 't5/[a] {b} #c.txt')
    await toVault(space, 't5/ leading space.txt')
    // Different times, so the names also have to survive the content check's file list.
    fs.utimesSync(brackets, OLD, OLD)
    fs.utimesSync(space, OLD, OLD)

    const r = await scanBatch(
      daemon.rc,
      'gcrypt',
      batch('up', [brackets, space, fresh], 't5'),
      cryptcheckChecker(daemon.rc, checkTmp)
    )

    expect(sorted(r.identical)).toEqual([' leading space.txt', '[a] {b} #c.txt'])
    expect(r.newFiles).toEqual(['{new} [1] #.txt'])
    expect(r.conflicts).toEqual([])
  }, 60000)

  it("a name that differs from the vault's only by Unicode normalization or letter case is the same file", async () => {
    expect(pairKey(`Mixed/${nfd('한글')}.TXT`)).toBe(`mixed/${nfc('한글')}.txt`)

    const dir = path.join(tmp, 't6', 'Mixed')
    put(path.join(dir, nfd('한글.txt')), 'hangul', FIXED)
    put(path.join(dir, 'Photo.JPG'), 'photo', FIXED)
    put(path.join(dir, nfd('사진.txt')), 'the longer local one', FIXED)
    put(path.join(dir, 'Big.JPG'), 'the longer local one', FIXED)
    await inVault(`t6/mixed/${nfc('한글.txt')}`, 'hangul', FIXED)
    await inVault('t6/mixed/photo.jpg', 'photo', FIXED)
    await inVault(`t6/mixed/${nfc('사진.txt')}`, 'short', FIXED)
    await inVault('t6/mixed/big.jpg', 'short', FIXED)
    // Same size, other time: the content decides, across the differing names.
    put(path.join(dir, nfd('메모.txt')), 'memo', OLD)
    put(path.join(dir, 'Notes.TXT'), 'note', OLD)
    put(path.join(dir, nfd('일기.txt')), 'mine', OLD)
    put(path.join(dir, 'Diary.TXT'), 'mine', OLD)
    await inVault(`t6/mixed/${nfc('메모.txt')}`, 'memo', FIXED)
    await inVault('t6/mixed/notes.txt', 'note', FIXED)
    await inVault(`t6/mixed/${nfc('일기.txt')}`, 'ours', FIXED)
    await inVault('t6/mixed/diary.txt', 'ours', FIXED)

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [dir], 't6'), cryptcheckChecker(daemon.rc, checkTmp))

    expect(sorted(r.identical)).toEqual(
      sorted([`Mixed/${nfd('한글.txt')}`, 'Mixed/Photo.JPG', `Mixed/${nfd('메모.txt')}`, 'Mixed/Notes.TXT'])
    )
    expect(sorted(r.conflicts)).toEqual(
      sorted([`Mixed/${nfd('사진.txt')}`, 'Mixed/Big.JPG', `Mixed/${nfd('일기.txt')}`, 'Mixed/Diary.TXT'])
    )
    expect(r.newFiles).toEqual([])
    expect(sorted(r.existing)).toEqual(
      sorted([
        `mixed/${nfc('한글.txt')}`,
        'mixed/photo.jpg',
        `mixed/${nfc('사진.txt')}`,
        'mixed/big.jpg',
        `mixed/${nfc('메모.txt')}`,
        'mixed/notes.txt',
        `mixed/${nfc('일기.txt')}`,
        'mixed/diary.txt'
      ])
    )
  }, 60000)

  it('two vault files that pair with one local file: only an unambiguous pair is compared, the other is a conflict', async () => {
    // The vault can hold names that differ only by normalization or case side by side; on the PC they are
    // one file. Each comparison must be against the right vault file, never decided for both at once.
    const out = path.join(tmp, 't17-out')
    await inVault(`dup/${nfc('사과.txt')}`, 'same', FIXED)
    await inVault(`dup/${nfd('사과.txt')}`, 'diff', FIXED)
    await inVault('dup/PHOTO.jpg', 'same', FIXED)
    await inVault('dup/Photo.JPG', 'diff', FIXED)
    put(path.join(out, 'dup', nfc('사과.txt')), 'same', OLD)
    put(path.join(out, 'dup', 'photo.jpg'), 'same', OLD)
    const { checker, asked } = recordingChecker()

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['dup'], out), checker)

    // The exact name is the pair that gets compared; the other spelling is asked about.
    expect(r.identical).toContain(`dup/${nfc('사과.txt')}`)
    expect(r.conflicts).toContain(`dup/${nfd('사과.txt')}`)
    // Of two case spellings at most one is compared; the one with other content is never identical.
    expect(r.conflicts).toContain('dup/Photo.JPG')
    expect(r.newFiles).toEqual([])
    expect(r.totalFiles).toBe(4)
    // Whichever spelling rclone would meet first: one comparison never covers two vault files. The checker
    // answers by local name, so no two pairs share one, and no pair's local name is another vault file.
    const vaultNames = new Set([`dup/${nfc('사과.txt')}`, `dup/${nfd('사과.txt')}`, 'dup/PHOTO.jpg', 'dup/Photo.JPG'])
    expect(asked).toHaveLength(1)
    for (const pairs of asked) {
      expect(new Set(pairs.map((p) => p.local)).size).toBe(pairs.length)
      for (const p of pairs) if (p.local !== p.vault) expect(vaultNames.has(p.local)).toBe(false)
    }
  }, 60000)

  it('two sending files whose names differ only by normalization or case: one is classified normally, the other is a conflict', async () => {
    // Sent as two new files, NFC and NFD would sit side by side on NTFS, and one case spelling would
    // overwrite the other.
    const out = path.join(tmp, 't20-out')
    fs.mkdirSync(out)
    await inVault(`dup2/${nfc('사과.txt')}`, 'one')
    await inVault(`dup2/${nfd('사과.txt')}`, 'two')
    await inVault('dup2/Photo.JPG', 'one')
    await inVault('dup2/PHOTO.jpg', 'two')

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['dup2'], out), noCheck)

    const fileOf = (rel: string): ScanFile => r.groups.flatMap((g) => g.files).find((f) => f.rel === rel)!
    for (const spellings of [
      [`dup2/${nfc('사과.txt')}`, `dup2/${nfd('사과.txt')}`],
      ['dup2/Photo.JPG', 'dup2/PHOTO.jpg']
    ]) {
      const kept = spellings.filter((s) => r.newFiles.includes(s))
      const other = spellings.filter((s) => r.conflicts.includes(s))
      expect(kept).toHaveLength(1)
      expect(other).toHaveLength(1)
      // The other spelling is written where the classified one goes, so "replace" overwrites that one file
      // and "keep both" names its copy after it. In an empty folder that is the classified file's own name.
      expect('dstRel' in fileOf(kept[0])).toBe(false)
      expect(fileOf(other[0]).dstRel).toBe(kept[0])
    }
    expect(r.newFiles).toHaveLength(2)
    expect(r.totalFiles).toBe(4)
  }, 60000)

  it('every receiving folder that pairs with a picked folder is read', async () => {
    const dir = path.join(tmp, 't21', 'Mixed')
    put(path.join(dir, 'a.txt'), 'aaa', FIXED)
    put(path.join(dir, 'b.txt'), 'bbb', FIXED)
    await inVault('t21/Mixed/a.txt', 'aaa', FIXED)
    await inVault('t21/mixed/b.txt', 'bbb', FIXED)

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [dir], 't21'), noCheck)

    expect(sorted(r.identical)).toEqual(['Mixed/a.txt', 'Mixed/b.txt'])
    expect(r.newFiles).toEqual([])
    expect(sorted(r.existing)).toEqual(['Mixed/a.txt', 'mixed/b.txt'])
    // A file that pairs is written where its counterpart is.
    expect(r.groups[0].files.find((f) => f.rel === 'Mixed/b.txt')?.dstRel).toBe('mixed/b.txt')
  }, 60000)

  it('a new file inside a folder that exists on the receiving side under another spelling gets a dstRel with that spelling', async () => {
    const root = path.join(tmp, 't18')
    const dir = path.join(root, 'Mixed')
    put(path.join(dir, 'new.txt'), 'new')
    put(path.join(dir, 'Sub', 'deep.txt'), 'deep')
    fs.mkdirSync(path.join(dir, 'emptyA'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'There'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Sub', 'hollow'), { recursive: true })
    const plain = put(path.join(root, 'plain.txt'), 'plain')
    await inVault('t18/mixed/old.txt', 'old')
    await inVault('t18/mixed/sub/x.txt', 'x')
    await daemon.rc('operations/mkdir', { fs: 'gcrypt:', remote: 't18/mixed/there' })

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [dir, plain], 't18'), noCheck)

    expect(sorted(r.newFiles)).toEqual(['Mixed/Sub/deep.txt', 'Mixed/new.txt', 'plain.txt'])
    const files = r.groups[0].files
    expect(files.find((f) => f.rel === 'Mixed/new.txt')?.dstRel).toBe('mixed/new.txt')
    expect(files.find((f) => f.rel === 'Mixed/Sub/deep.txt')?.dstRel).toBe('mixed/sub/deep.txt')
    // Nothing to follow on the receiving side: no dstRel at all.
    expect('dstRel' in files.find((f) => f.rel === 'plain.txt')!).toBe(false)
    // Empty folders by the same rule; `There` already exists as `there`.
    expect(sorted(r.groups[0].emptyDirs)).toEqual(['mixed/emptyA', 'mixed/sub/hollow'])
  }, 60000)

  it('an unpicked vault file whose name differs only by case does not make a picked download identical', async () => {
    // The comparison's file list names the PC spelling too, which would also admit the unpicked vault file
    // of that spelling; rclone could compare against it and answer for the picked one.
    const out = path.join(tmp, 't19-out')
    await inVault('t19/x.txt', 'diff', FIXED)
    await inVault('t19/X.TXT', 'same', FIXED)
    await inVault('t19/docs/a.txt', 'diff', FIXED)
    await inVault('t19/Docs/a.txt', 'same', FIXED)
    put(path.join(out, 'X.TXT'), 'same', OLD)
    put(path.join(out, 'Docs', 'a.txt'), 'same', OLD)
    const { checker, asked } = recordingChecker()

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['t19/x.txt', 't19/docs'], out), checker)

    expect(r.identical).toEqual([])
    expect(sorted(r.conflicts)).toEqual(['docs/a.txt', 'x.txt'])
    // Neither pair reaches a comparison in which the unpicked file could stand in.
    expect(asked.flat()).toEqual([])
  }, 60000)

  it('a picked item that no longer exists is reported as missing, and the rest is scanned', async () => {
    const dir = path.join(tmp, 't16')
    const here = put(path.join(dir, 'here.txt'), 'still here')
    const failed: string[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      try {
        return await daemon.rc(p, params)
      } catch (e) {
        failed.push(`${p}: ${(e as Error).message}`)
        throw e
      }
    }) as RcCaller

    const r = await scanBatch(
      rc,
      'gcrypt',
      batch('up', [path.join(dir, 'gone.txt'), here, path.join(dir, 'gone folder'), path.join(dir, 'vanished', 'x.txt')], 't16'),
      noCheck
    )

    expect(sorted(r.missing)).toEqual(['gone folder', 'gone.txt', 'x.txt'])
    expect(r.newFiles).toEqual(['here.txt'])
    expect(r.totalFiles).toBe(1)
    expect(r.totalBytes).toBe(10)
    // A group whose picks are all gone has nothing to send.
    expect(r.groups.map((g) => g.srcFs)).toEqual([dir])
    expect(failed).toEqual([])

    // Same on the download side.
    const out = path.join(tmp, 't16-out')
    fs.mkdirSync(out)
    await inVault('t16v/kept.txt', 'kept')
    const down = await scanBatch(rc, 'gcrypt', batch('down', ['t16v/kept.txt', 't16v/gone.txt'], out), noCheck)
    expect(down.missing).toEqual(['gone.txt'])
    expect(down.newFiles).toEqual(['kept.txt'])
    expect(failed).toEqual([])
  }, 60000)

  it('a file named app.asar is a plain file', async () => {
    const root = path.join(tmp, 't7')
    const game = path.join(root, 'Game')
    put(path.join(game, 'app.asar'), 'top')
    put(path.join(game, 'resources', 'app.asar'), 'not an archive')
    guard.roots.push(root)
    try {
      const r = await scanBatch(
        daemon.rc,
        'gcrypt',
        batch('up', [path.join(game, 'app.asar'), path.join(game, 'resources')], 't7'),
        noCheck
      )

      expect(guard.touched).toEqual([])
      expect(sorted(r.newFiles)).toEqual(['app.asar', 'resources/app.asar'])
      expect(r.groups[0].emptyDirs).toEqual([])
      expect(r.totalFiles).toBe(2)
      expect(r.totalBytes).toBe(3 + 14)
    } finally {
      guard.roots.pop()
    }
  }, 60000)

  it('a vault folder that does not exist yet is an empty folder, and scanning it makes no failing rc call', async () => {
    const failed: string[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      try {
        return await daemon.rc(p, params)
      } catch (e) {
        failed.push(`${p}: ${(e as Error).message}`)
        throw e
      }
    }) as RcCaller
    const dir = path.join(tmp, 't8')
    put(path.join(dir, 'pick', 'a.txt'), 'a')
    put(path.join(dir, 'pick', 'deep', 'b.txt'), 'bb')
    const c = put(path.join(dir, 'c.txt'), 'c')

    const r = await scanBatch(rc, 'gcrypt', batch('up', [path.join(dir, 'pick'), c], 'not-yet/inbox'), noCheck)

    expect(failed).toEqual([])
    expect(sorted(r.newFiles)).toEqual(['c.txt', 'pick/a.txt', 'pick/deep/b.txt'])
    expect(r.existing).toEqual([])

    // A vault folder that exists, without the picked folder in it.
    await inVault('t8/other.txt', 'x')
    const r2 = await scanBatch(rc, 'gcrypt', batch('up', [path.join(dir, 'pick')], 't8'), noCheck)

    expect(failed).toEqual([])
    expect(sorted(r2.newFiles)).toEqual(['pick/a.txt', 'pick/deep/b.txt'])
    expect(r2.existing).toEqual(['other.txt'])
  }, 60000)

  it('uploading into the root of a vault that holds nothing yet: everything is new', async () => {
    await setup.createVault(daemon.rc, { ...settings, vaultRemote: 'fresh', vaultFolder: 'fresh' }, {})
    const a = put(path.join(tmp, 't14', 'a.txt'), 'a')

    const r = await scanBatch(daemon.rc, 'fresh', batch('up', [a], ''), noCheck)

    expect(r.newFiles).toEqual(['a.txt'])
    expect(r.groups[0].dstFs).toBe('fresh:')
  }, 60000)

  it('folders without any file are reported as emptyDirs', async () => {
    const dir = path.join(tmp, 't9')
    put(path.join(dir, 'tree', 'a', 'file.txt'), 'f')
    fs.mkdirSync(path.join(dir, 'tree', 'empty'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'tree', 'hollow', 'inner'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'blank'), { recursive: true })

    const r = await scanBatch(
      daemon.rc,
      'gcrypt',
      batch('up', [path.join(dir, 'tree'), path.join(dir, 'blank')], 't9'),
      noCheck
    )

    expect(sorted(r.groups[0].emptyDirs)).toEqual(['blank', 'tree/empty', 'tree/hollow', 'tree/hollow/inner'])
    expect(r.newFiles).toEqual(['tree/a/file.txt'])
    expect(r.totalFiles).toBe(1)
  }, 60000)

  it('download direction pairs vault files with the local target folder', async () => {
    const out = path.join(tmp, 't10-out')
    await inVault('dl/docs/a.txt', 'alpha', FIXED)
    await inVault('dl/docs/sub/b.txt', 'beta')
    await inVault('dl/docs/c.txt', 'gamma', FIXED)
    await inVault('dl/single.txt', 'vault version', FIXED)
    put(path.join(out, 'docs', 'a.txt'), 'alpha', FIXED)
    put(path.join(out, 'docs', 'c.txt'), 'gamma', OLD)
    put(path.join(out, 'single.txt'), 'pc version', FIXED)
    put(path.join(out, 'unrelated.txt'), 'u')

    const r = await scanBatch(
      daemon.rc,
      'gcrypt',
      batch('down', ['dl/docs', 'dl/single.txt'], out),
      cryptcheckChecker(daemon.rc, checkTmp)
    )

    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].srcFs).toBe('gcrypt:dl')
    expect(r.groups[0].dstFs).toBe(out)
    expect(sorted(r.identical)).toEqual(['docs/a.txt', 'docs/c.txt'])
    expect(r.newFiles).toEqual(['docs/sub/b.txt'])
    expect(r.conflicts).toEqual(['single.txt'])
    expect(sorted(r.existing)).toEqual(['docs/a.txt', 'docs/c.txt', 'single.txt', 'unrelated.txt'])
    expect(r.totalFiles).toBe(4)
  }, 60000)

  it('sources from two parent folders become two groups', async () => {
    const p1 = path.join(tmp, 't11', 'p1')
    const p2 = path.join(tmp, 't11', 'p2')
    const a = put(path.join(p1, 'a.txt'), 'a')
    const b = put(path.join(p1, 'b.txt'), 'b')
    const c = put(path.join(p2, 'c.txt'), 'c')

    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [a, c, b], 't11'), noCheck)

    expect(r.groups.map((g) => [g.srcFs, g.dstFs, g.files.map((f) => f.rel).sort()])).toEqual([
      [p1, 'gcrypt:t11', ['a.txt', 'b.txt']],
      [p2, 'gcrypt:t11', ['c.txt']]
    ])
    expect(sorted(r.newFiles)).toEqual(['a.txt', 'b.txt', 'c.txt'])
  }, 60000)

  it('scanBatch stops between groups once shouldStop holds', async () => {
    const p1 = path.join(tmp, 't11s', 'p1')
    const p2 = path.join(tmp, 't11s', 'p2')
    const a = put(path.join(p1, 'dir', 'a.txt'), 'a')
    const c = put(path.join(p2, 'dir', 'c.txt'), 'c')
    // Looked at once the first group's folder has been listed.
    const listed: string[] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      if (p === 'operations/list') listed.push(String(params?.fs))
      return daemon.rc(p, params)
    }) as RcCaller

    const scan = scanBatch(
      rc,
      'gcrypt',
      batch('up', [path.dirname(a), path.dirname(c)], 't11s'),
      noCheck,
      undefined,
      undefined,
      () => listed.includes(p1)
    )

    await expect(scan).rejects.toThrow('같은 파일인지 비교를 멈췄습니다.')
    expect(listed).not.toContain(p2)
  }, 60000)

  it('a batch can name its vault folders by strings of its own: the groups and every look into those folders use them', async () => {
    // As the app does it: one string rclone has not seen before for the batch's vault folders (spec 2.1).
    const named = (p: string): string => `gcrypt,remote="gdrive,description=scan-15:vault":${p}`
    const calls: [string, Record<string, unknown> | undefined][] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      calls.push([p, params])
      return daemon.rc(p, params)
    }) as RcCaller
    const vaultSide = (from: number): [string, unknown][] =>
      calls.slice(from).filter(([, q]) => String(q?.fs).startsWith('gcrypt')).map(([p, q]) => [p, q?.fs])

    // Upload: into the receiving folder, from two parent folders (two groups, one string).
    const p1 = path.join(tmp, 't15', 'p1')
    const p2 = path.join(tmp, 't15', 'p2')
    const fresh = put(path.join(p1, 'fresh.txt'), 'hello')
    const there = put(path.join(p1, 'there.txt'), 'already')
    const other = put(path.join(p2, 'other.txt'), 'o')
    // Same content at another time: the content check (a separate rclone) is given the batch's string as well.
    const same = put(path.join(p1, 'same.txt'), 'same content', OLD)
    await toVault(there, 't15/there.txt')
    await inVault('t15/same.txt', 'same content', FIXED)
    const { checker, asked } = recordingChecker()
    const up = await scanBatch(rc, 'gcrypt', batch('up', [fresh, there, other, same], 't15'), checker, undefined, named)
    expect(up.groups.map((g) => [g.srcFs, g.dstFs])).toEqual([
      [p1, named('t15')],
      [p2, named('t15')]
    ])
    expect(sorted(up.newFiles)).toEqual(['fresh.txt', 'other.txt'])
    expect(sorted(up.identical)).toEqual(['same.txt', 'there.txt'])
    expect(asked).toEqual([[{ local: 'same.txt', vault: 'same.txt', size: 12 }]])
    // Whether the folder is there is still asked from the top of the vault; it is listed by the batch's string.
    expect(vaultSide(0)).toEqual([
      ['operations/stat', 'gcrypt:'],
      ['operations/list', named('t15')]
    ])

    // Download: the picks are looked at and listed in their folder by the batch's string.
    await inVault('t15dl/docs/a.txt', 'alpha', FIXED)
    const out = path.join(tmp, 't15-out')
    const from = calls.length
    const down = await scanBatch(rc, 'gcrypt', batch('down', ['t15dl/docs'], out), noCheck, undefined, named)
    expect(down.groups.map((g) => [g.srcFs, g.dstFs])).toEqual([[named('t15dl'), out]])
    expect(down.newFiles).toEqual(['docs/a.txt'])
    expect(vaultSide(from)).toEqual([
      ['operations/stat', named('t15dl')],
      ['operations/list', named('t15dl')]
    ])

    // Without it, the plain strings as before.
    const plain = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['t15dl/docs'], out), noCheck)
    expect(plain.groups.map((g) => [g.srcFs, g.dstFs])).toEqual([['gcrypt:t15dl', out]])
  }, 60000)
})

describe('v12.2 C: a second scan of a batch reuses its content verdicts', () => {
  const OTHER = new Date('2022-03-04T05:06:07Z')

  /** The pairs each call of the checker was asked about, as sorted PC-side names. */
  const askedNames = (asked: ContentPair[][]): string[][] => asked.map((pairs) => pairs.map((p) => p.local).sort())

  /**
   * A folder `name` with two files whose vault twins have the same size and another time (one with the same content,
   * one with other content), a new file and a file that is the same by its time.
   */
  async function conflictFolder(name: string): Promise<string[]> {
    const dir = path.join(tmp, name)
    const sources = [
      put(path.join(dir, 'same.txt'), 'twin content', OLD),
      put(path.join(dir, 'edited.txt'), 'final draft!', OLD),
      put(path.join(dir, 'fresh.txt'), 'fresh'),
      put(path.join(dir, 'kept.txt'), 'kept', FIXED)
    ]
    await inVault(`${name}/same.txt`, 'twin content', FIXED)
    await inVault(`${name}/edited.txt`, 'first draft!', FIXED)
    await inVault(`${name}/kept.txt`, 'kept', FIXED)
    return sources
  }

  it('nothing changed: the listing and the stats are read again, the content is not compared again, and no progress is counted', async () => {
    const sources = await conflictFolder('c1')
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    const seen: [number, number][] = []
    const first = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c1'), checker, (d, t) => seen.push([d, t]), undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt']])
    expect(seen.at(-1)).toEqual([2, 2])
    expect([first.identical.sort(), first.conflicts, first.newFiles]).toEqual([['kept.txt', 'same.txt'], ['edited.txt'], ['fresh.txt']])

    // The second scan (after the answer to the conflict question) lists and stats afresh...
    const calls: string[] = []
    const rc = ((p: string, params?: Record<string, unknown>) => {
      calls.push(p)
      return daemon.rc(p, params)
    }) as RcCaller
    const seenAgain: [number, number][] = []
    const second = await scanBatch(rc, 'gcrypt', batch('up', sources, 'c1'), noCheck, (d, t) => seenAgain.push([d, t]), undefined, undefined, verdicts)
    expect(calls.filter((p) => p === 'operations/list')).toHaveLength(1)
    // ...the receiving folder and each of the four picked files...
    expect(calls.filter((p) => p === 'operations/stat')).toHaveLength(5)
    // ...and gives the same answer, the conflict included, without a comparison (noCheck throws when called).
    expect([second.identical.sort(), second.conflicts, second.newFiles]).toEqual([['kept.txt', 'same.txt'], ['edited.txt'], ['fresh.txt']])
    expect(seenAgain).toEqual([])
  }, 60000)

  it('a PC file with another modified time is compared again, alone, and the progress counts only it', async () => {
    const sources = await conflictFolder('c2')
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c2'), checker, undefined, undefined, undefined, verdicts)
    // The content changes too, but keeps its length: only the time shows it.
    put(sources[0], 'TWIN CONTENT', OTHER)
    const seen: [number, number][] = []
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c2'), checker, (d, t) => seen.push([d, t]), undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['same.txt']])
    expect(seen[0]).toEqual([0, 1])
    expect(seen.at(-1)).toEqual([1, 1])
    // The old verdict ('the same') is not used: the file now differs.
    expect([r.identical, r.conflicts.sort()]).toEqual([['kept.txt'], ['edited.txt', 'same.txt']])
  }, 60000)

  it('a vault file with another modified time is compared again, alone', async () => {
    const sources = await conflictFolder('c3')
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c3'), checker, undefined, undefined, undefined, verdicts)
    // Someone stores the PC's content in the vault meanwhile, under another time.
    await inVault('c3/edited.txt', 'final draft!', OTHER)
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c3'), checker, undefined, undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['edited.txt']])
    expect([r.identical.sort(), r.conflicts]).toEqual([['edited.txt', 'kept.txt', 'same.txt'], []])
  }, 60000)

  it('both sizes changed alike with both times as before: compared again', async () => {
    const sources = await conflictFolder('c4')
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c4'), checker, undefined, undefined, undefined, verdicts)
    put(sources[0], 'twin content, longer', OLD)
    await inVault('c4/same.txt', 'TWIN CONTENT, LONGER', FIXED)
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c4'), checker, undefined, undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['same.txt']])
    expect(r.conflicts.sort()).toEqual(['edited.txt', 'same.txt'])
  }, 60000)

  it('one size changed: a conflict by its size as ever, without a comparison, and its old verdict is forgotten', async () => {
    const sources = await conflictFolder('c5')
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c5'), checker, undefined, undefined, undefined, verdicts)
    expect(verdicts.size).toBe(2)
    put(sources[0], 'twin content with more', OLD)
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c5'), noCheck, undefined, undefined, undefined, verdicts)
    expect(asked).toHaveLength(1)
    expect(r.conflicts.sort()).toEqual(['edited.txt', 'same.txt'])
    // Only the pair still judged by its content is remembered.
    expect(verdicts.size).toBe(1)
    // Back at its old size and time, with other content: nothing says it is the file that was compared, so it is compared.
    put(sources[0], 'TWIN CONTENT', OLD)
    const back = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c5'), checker, undefined, undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['same.txt']])
    expect(back.conflicts.sort()).toEqual(['edited.txt', 'same.txt'])
  }, 60000)

  it('a scan without a place for verdicts compares every time, as before', async () => {
    const sources = await conflictFolder('c6')
    const { checker, asked } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c6'), checker)
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c6'), checker)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['edited.txt', 'same.txt']])
  }, 60000)

  it('a comparison that fails leaves the verdicts as they were', async () => {
    const sources = await conflictFolder('c7')
    const verdicts: Verdicts = new Map()
    const { checker } = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c7'), checker, undefined, undefined, undefined, verdicts)
    const before = new Map(verdicts)
    fs.utimesSync(sources[0], OTHER, OTHER)
    await expect(scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'c7'), noCheck, undefined, undefined, undefined, verdicts)).rejects.toThrow(
      'the content check must not run'
    )
    expect(verdicts).toEqual(before)
  }, 60000)

  it('a download reuses its verdicts the same way: the PC file is the receiving side', async () => {
    const out = path.join(tmp, 'c8-out')
    await inVault('c8/same.txt', 'twin content', FIXED)
    await inVault('c8/edited.txt', 'vault draft!', FIXED)
    put(path.join(out, 'same.txt'), 'twin content', OLD)
    put(path.join(out, 'edited.txt'), 'local draft!', OLD)
    const verdicts: Verdicts = new Map()
    const { checker, asked } = recordingChecker()
    const first = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['c8/same.txt', 'c8/edited.txt'], out), checker, undefined, undefined, undefined, verdicts)
    expect([first.identical, first.conflicts]).toEqual([['same.txt'], ['edited.txt']])
    const second = await scanBatch(daemon.rc, 'gcrypt', batch('down', ['c8/same.txt', 'c8/edited.txt'], out), noCheck, undefined, undefined, undefined, verdicts)
    expect([second.identical, second.conflicts]).toEqual([['same.txt'], ['edited.txt']])
    // The PC file (here the receiving side) changes its time: compared again, alone.
    fs.utimesSync(path.join(out, 'same.txt'), OTHER, OTHER)
    await scanBatch(daemon.rc, 'gcrypt', batch('down', ['c8/same.txt', 'c8/edited.txt'], out), checker, undefined, undefined, undefined, verdicts)
    expect(askedNames(asked)).toEqual([['edited.txt', 'same.txt'], ['same.txt']])
  }, 60000)
})

describe('content check', () => {
  it('the content check runs rclone with an explicit --config that is a temporary copy, and removes the copy', async () => {
    const dir = path.join(tmp, 't12')
    put(path.join(dir, 'x.txt'), 'x marks', OLD)
    await inVault('t12/x.txt', 'x marks')
    const tmpDir = path.join(tmp, 't12-tmp')
    fs.mkdirSync(tmpDir)
    const commands: Record<string, unknown>[] = []
    let copyWhileRunning = ''
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/command') {
        commands.push(params!)
        const arg = params!.arg as string[]
        copyWhileRunning = fs.readFileSync(arg[arg.indexOf('--config') + 1], 'utf8')
      }
      return daemon.rc(p, params)
    }) as RcCaller

    const same = await cryptcheckChecker(rc, tmpDir)(dir, 'gcrypt:t12', [{ local: 'x.txt', vault: 'x.txt', size: 7 }])

    expect(same).toEqual(new Set(['x.txt']))
    expect(commands).toHaveLength(1)
    expect(commands[0].command).toBe('cryptcheck')
    expect(commands[0]._async).toBe(true)
    const arg = commands[0].arg as string[]
    expect(arg.slice(0, 3)).toEqual([dir, 'gcrypt:t12', '--one-way'])
    // A small file: rclone's own number of checkers.
    expect(arg).not.toContain('--checkers')
    const config = arg[arg.indexOf('--config') + 1]
    expect(path.dirname(path.resolve(config))).toBe(path.resolve(tmpDir))
    expect(path.resolve(config).toLowerCase()).not.toBe(path.resolve(conf).toLowerCase())
    expect(copyWhileRunning).toContain('[gcrypt]')
    expect(copyWhileRunning).toBe(fs.readFileSync(conf, 'utf8'))
    for (const flag of ['--files-from-raw', '--combined']) {
      expect(path.dirname(path.resolve(arg[arg.indexOf(flag) + 1]))).toBe(path.resolve(tmpDir))
    }
    expect(fs.readdirSync(tmpDir)).toEqual([])

    // Also when the run itself fails.
    const failing = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/command') throw new Error('rclone went away')
      return daemon.rc(p, params)
    }) as RcCaller
    await expect(
      cryptcheckChecker(failing, tmpDir)(dir, 'gcrypt:t12', [{ local: 'x.txt', vault: 'x.txt', size: 7 }])
    ).rejects.toThrow('rclone went away')
    expect(fs.readdirSync(tmpDir)).toEqual([])
  }, 60000)

  it('a content check that can not run is an error, not a list of conflicts', async () => {
    const dir = path.join(tmp, 't13')
    put(path.join(dir, 'x.txt'), 'x')
    const tmpDir = path.join(tmp, 't13-tmp')
    fs.mkdirSync(tmpDir)

    await expect(
      cryptcheckChecker(daemon.rc, tmpDir)(dir, 'nosuchremote:t13', [{ local: 'x.txt', vault: 'x.txt', size: 1 }])
    ).rejects.toThrow(/nosuchremote/)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  }, 60000)

  it('files of 16 MiB and more are compared one at a time, in a run after the smaller ones', async () => {
    // The files themselves are small: the sizes of the pairs split them.
    const dir = path.join(tmp, 't22')
    const pairs = [
      { local: 'big1.bin', vault: 'big1.bin', size: 16 * MiB },
      { local: 'small.txt', vault: 'small.txt', size: 10 },
      { local: 'edge.txt', vault: 'edge.txt', size: 16 * MiB - 1 },
      { local: 'big2.bin', vault: 'big2.bin', size: 20 * MiB }
    ]
    for (const p of pairs) put(path.join(dir, p.local), `content of ${p.local}`)
    await daemon.rc('sync/copy', { srcFs: dir, dstFs: 'gcrypt:t22' })
    // Each run's flags, and its file list as it is when the run starts.
    const runs: { arg: string[]; listed: string[] }[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/command') {
        const arg = params!.arg as string[]
        const list = fs.readFileSync(arg[arg.indexOf('--files-from-raw') + 1], 'utf8')
        runs.push({ arg, listed: list.split('\n').filter(Boolean).sort() })
      }
      return daemon.rc(p, params)
    }) as RcCaller

    const same = await cryptcheckChecker(rc, checkTmp)(dir, 'gcrypt:t22', pairs)

    expect(same).toEqual(new Set(['big1.bin', 'small.txt', 'edge.txt', 'big2.bin']))
    expect(runs.map((r) => r.listed)).toEqual([
      ['edge.txt', 'small.txt'],
      ['big1.bin', 'big2.bin']
    ])
    expect(runs[0].arg).not.toContain('--checkers')
    const i = runs[1].arg.indexOf('--checkers')
    expect(runs[1].arg.slice(i, i + 2)).toEqual(['--checkers', '1'])
    expect(ONE_AT_A_TIME_BYTES).toBe(16 * 1024 * 1024)
  }, 60000)

  it('a long list is checked in one run, and its progress rises as files finish and ends at the total', async () => {
    const dir = path.join(tmp, 't15')
    const rels: string[] = []
    for (let i = 0; i < 250; i++) {
      rels.push(`many/f${i}.txt`)
      put(path.join(dir, 'many', `f${i}.txt`), `file number ${i}`)
    }
    await daemon.rc('sync/copy', { srcFs: path.join(dir, 'many'), dstFs: 'gcrypt:t15/many' })
    for (const rel of rels) fs.utimesSync(path.join(dir, rel), OLD, OLD)
    // One of them differs after all.
    put(path.join(dir, 'many', 'f7.txt'), 'file number X', OLD)
    let runs = 0
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/command') runs++
      return daemon.rc(p, params)
    }) as RcCaller
    const progress: number[] = []

    const pairs = rels.map((rel) => ({ local: rel, vault: rel, size: fs.statSync(path.join(dir, rel)).size }))

    const same = await cryptcheckChecker(rc, checkTmp)(dir, 'gcrypt:t15', pairs, (done) => progress.push(done))

    expect(same.size).toBe(249)
    expect(same.has('many/f7.txt')).toBe(false)
    expect(runs).toBe(1)
    expect(progress.at(-1)).toBe(250)
    expect(progress).toEqual([...progress].sort((x, y) => x - y))
  }, 90000)

  it('while big files are compared, progress rises file by file', async () => {
    const dir = path.join(tmp, 't23')
    const pairs = await bigFiles(dir, 't23')
    const progress: number[] = []

    const same = await cryptcheckChecker(daemon.rc, checkTmp, { pollMs: 20 })(dir, 'gcrypt:t23', pairs, (done) =>
      progress.push(done)
    )

    expect(same.size).toBe(4)
    expect(progress.at(-1)).toBe(4)
    expect(progress.some((d) => d > 0 && d < 4)).toBe(true)
    expect(progress).toEqual([...progress].sort((x, y) => x - y))
  }, 60000)

  it('shouldStop stops the cryptcheck job: job/stop is sent, the job ends, the check rejects and leaves no temporary file', async () => {
    const dir = path.join(tmp, 't24')
    const pairs = await bigFiles(dir, 't24')
    const tmpDir = path.join(tmp, 't24-tmp')
    fs.mkdirSync(tmpDir)
    let started: { jobid: number } | undefined
    const stops: unknown[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'job/stop') stops.push(params!.jobid)
      const r = await daemon.rc(p, params)
      if (p === 'core/command') started = r
      return r
    }) as RcCaller
    // Stopped as soon as the first file is done.
    let stop = false

    const check = cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(
      dir,
      'gcrypt:t24',
      pairs,
      (done) => {
        if (done >= 1) stop = true
      },
      () => stop
    )

    await expect(check).rejects.toThrow('같은 파일인지 비교를 멈췄습니다.')
    expect(stops).toEqual([started!.jobid])
    expect((await daemon.rc<{ finished: boolean }>('job/status', { jobid: started!.jobid })).finished).toBe(true)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  }, 60000)

  it('a check that has to stop sends no job/stop when the job under its number is another rclone process', async () => {
    const dir = path.join(tmp, 't27')
    const pairs = await bigFiles(dir, 't27')
    const tmpDir = path.join(tmp, 't27-tmp')
    fs.mkdirSync(tmpDir)
    let stop = false
    const stops: unknown[] = []
    /** Whether the job was really still running at each status read after the check had to stop. */
    const runningWhenStopping: boolean[] = []
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'job/stop') stops.push(params!.jobid)
      const r = await daemon.rc(p, params)
      if (p !== 'job/status' || !stop) return r
      runningWhenStopping.push(!(r as { finished: boolean }).finished)
      // From now on another rclone process answers: the job under that number is not the check's.
      return { ...r, executeId: 'another' }
    }) as RcCaller

    const check = cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(
      dir,
      'gcrypt:t27',
      pairs,
      (done) => {
        if (done >= 1) stop = true
      },
      () => stop
    )

    await expect(check).rejects.toThrow('같은 파일인지 비교를 멈췄습니다.')
    expect(stops).toEqual([])
    expect(runningWhenStopping[0]).toBe(true)
  }, 60000)

  it('a check whose job the answering rclone does not have fails with the restart sentence', async () => {
    const dir = path.join(tmp, 't25')
    put(path.join(dir, 'x.txt'), 'x marks', OLD)
    await inVault('t25/x.txt', 'x marks')
    const tmpDir = path.join(tmp, 't25-tmp')
    fs.mkdirSync(tmpDir)
    const restarted: RcCaller[] = [
      // It has no job of that number.
      (async (p: string, params?: Record<string, unknown>) => {
        if (p === 'job/status') throw new RcError('job not found', 500, 'job/status')
        return daemon.rc(p, params)
      }) as RcCaller,
      // The job of that number belongs to another rclone process.
      (async (p: string, params?: Record<string, unknown>) => {
        const r = await daemon.rc(p, params)
        return p === 'job/status' ? { ...r, executeId: 'another' } : r
      }) as RcCaller
    ]

    for (const rc of restarted) {
      await expect(
        cryptcheckChecker(rc, tmpDir)(dir, 'gcrypt:t25', [{ local: 'x.txt', vault: 'x.txt', size: 7 }])
      ).rejects.toThrow('같은 파일인지 비교하지 못했습니다: rclone 이 다시 시작되었습니다.')
      expect(fs.readdirSync(tmpDir)).toEqual([])
    }
  }, 60000)

  it('progress reaches the total even for a pair spelled differently on each side', async () => {
    const dir = path.join(tmp, 't26')
    put(path.join(dir, 'Report.TXT'), 'quarterly report', OLD)
    await inVault('t26/report.txt', 'quarterly report')
    const progress: number[] = []

    const same = await cryptcheckChecker(daemon.rc, checkTmp)(
      dir,
      'gcrypt:t26',
      [{ local: 'Report.TXT', vault: 'report.txt', size: 16 }],
      (done) => progress.push(done)
    )

    expect(same).toEqual(new Set(['Report.TXT']))
    expect(progress.at(-1)).toBe(1)
  }, 60000)

  it('a check notices that it has to stop within a tenth of a second, however far apart its status reads are', async () => {
    const dir = path.join(tmp, 't28')
    const pairs = await bigFiles(dir, 't28')
    const tmpDir = path.join(tmp, 't28-tmp')
    fs.mkdirSync(tmpDir)
    let reads = 0
    let stopSentAt = 0
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'job/stop') stopSentAt = Date.now()
      const r = await daemon.rc(p, params)
      if (p === 'job/status') reads++
      return r
    }) as RcCaller
    let stop = false
    // Status reads 10 seconds apart.
    const check = cryptcheckChecker(rc, tmpDir, { pollMs: 10_000 })(dir, 'gcrypt:t28', pairs, undefined, () => stop)
    while (reads < 1) await new Promise((r) => setTimeout(r, 5))

    const stoppedAt = Date.now()
    stop = true

    await expect(check).rejects.toThrow('같은 파일인지 비교를 멈췄습니다.')
    expect(stopSentAt).toBeGreaterThan(0)
    expect(stopSentAt - stoppedAt).toBeLessThan(500)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  }, 60000)

  it('a check that has to stop once a run has finished does not start its next run', async () => {
    // The sizes of the pairs split them into two runs; the files themselves are small.
    const dir = path.join(tmp, 't29')
    const pairs = [
      { local: 'small.txt', vault: 'small.txt', size: 10 },
      { local: 'big.bin', vault: 'big.bin', size: 16 * MiB }
    ]
    for (const p of pairs) put(path.join(dir, p.local), `content of ${p.local}`)
    await daemon.rc('sync/copy', { srcFs: dir, dstFs: 'gcrypt:t29' })
    const tmpDir = path.join(tmp, 't29-tmp')
    fs.mkdirSync(tmpDir)
    let commands = 0
    let stop = false
    const rc = (async (p: string, params?: Record<string, unknown>) => {
      if (p === 'core/command') commands++
      const r = await daemon.rc(p, params)
      // The batch has to stop just as the run of the small files has finished.
      if (p === 'job/status' && (r as { finished: boolean }).finished) stop = true
      return r
    }) as RcCaller

    const check = cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(dir, 'gcrypt:t29', pairs, undefined, () => stop)

    await expect(check).rejects.toThrow('같은 파일인지 비교를 멈췄습니다.')
    expect(commands).toBe(1)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  }, 60000)

  describe('failed status reads', () => {
    const setupT = async (name: string) => {
      const dir = path.join(tmp, name)
      put(path.join(dir, 'x.txt'), 'x marks', OLD)
      await inVault(`${name}/x.txt`, 'x marks')
      const tmpDir = path.join(tmp, `${name}-tmp`)
      fs.mkdirSync(tmpDir)
      return { dir, tmpDir }
    }
    const pair = [{ local: 'x.txt', vault: 'x.txt', size: 7 }]
    /** An rc whose first `n` job/status reads fail. */
    const failFirst = (n: number) => {
      let failed = 0
      const rc = (async (p: string, params?: Record<string, unknown>) => {
        if (p === 'job/status' && failed < n) {
          failed++
          throw new Error(`status read ${failed} failed`)
        }
        return daemon.rc(p, params)
      }) as RcCaller
      return rc
    }

    it('a content check survives 4 failed status reads in a row', async () => {
      const { dir, tmpDir } = await setupT('t30')
      const plain = await cryptcheckChecker(daemon.rc, tmpDir, { pollMs: 20 })(dir, 'gcrypt:t30', pair)

      const same = await cryptcheckChecker(failFirst(4), tmpDir, { pollMs: 20 })(dir, 'gcrypt:t30', pair)

      expect(same).toEqual(plain)
      expect(same).toEqual(new Set(['x.txt']))
      expect(fs.readdirSync(tmpDir)).toEqual([])
    }, 60000)

    it('a content check fails on the 5th failed read in a row', async () => {
      const { dir, tmpDir } = await setupT('t31')

      await expect(
        cryptcheckChecker(failFirst(5), tmpDir, { pollMs: 20 })(dir, 'gcrypt:t31', pair)
      ).rejects.toThrow('status read 5 failed')
      expect(fs.readdirSync(tmpDir)).toEqual([])
    }, 60000)

    it('C22: on the 5th failed read in a row the cryptcheck job is stopped before the check fails with that read\'s error', async () => {
      const { dir, tmpDir } = await setupT('t33')
      let failed = 0
      let started: { jobid: number } | undefined
      const stops: unknown[] = []
      const afterFailures: string[] = []
      const rc = (async (p: string, params?: Record<string, unknown>) => {
        if (p === 'job/status' && failed < 5) {
          failed++
          throw new Error(`status read ${failed} failed`)
        }
        if (failed >= 5) afterFailures.push(p)
        if (p === 'job/stop') stops.push(params!.jobid)
        const r = await daemon.rc(p, params)
        if (p === 'core/command') started = r
        // The first read that works shows the job still running, as a long comparison would be.
        if (p === 'job/status' && afterFailures.filter((x) => x === 'job/status').length === 1) return { ...r, finished: false }
        return r
      }) as RcCaller

      await expect(cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(dir, 'gcrypt:t33', pair)).rejects.toThrow('status read 5 failed')

      // Looked at, found running, stopped; and it has ended.
      expect(afterFailures.slice(0, 2)).toEqual(['job/status', 'job/stop'])
      expect(stops).toEqual([started!.jobid])
      expect((await daemon.rc<{ finished: boolean }>('job/status', { jobid: started!.jobid })).finished).toBe(true)
      expect(fs.readdirSync(tmpDir)).toEqual([])
    }, 60000)

    it('C22: a stop that fails too leaves the original error', async () => {
      const { dir, tmpDir } = await setupT('t34')
      let failed = 0
      // Every status read fails from the first on, and so does job/stop: rclone does not answer for the job at all.
      const rc = (async (p: string, params?: Record<string, unknown>) => {
        if (p === 'job/status') throw new Error(`status read ${++failed} failed`)
        if (p === 'job/stop') throw new Error('stop failed')
        return daemon.rc(p, params)
      }) as RcCaller

      await expect(cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(dir, 'gcrypt:t34', pair)).rejects.toThrow('status read 5 failed')
    }, 60000)

    it('a restarted rclone still ends the check at once', async () => {
      const { dir, tmpDir } = await setupT('t32')
      let reads = 0
      const rc = (async (p: string, params?: Record<string, unknown>) => {
        const r = await daemon.rc(p, params)
        if (p === 'job/status') {
          reads++
          return { ...r, executeId: 'another' }
        }
        return r
      }) as RcCaller

      await expect(cryptcheckChecker(rc, tmpDir, { pollMs: 20 })(dir, 'gcrypt:t32', pair)).rejects.toThrow(
        '같은 파일인지 비교하지 못했습니다: rclone 이 다시 시작되었습니다.'
      )
      expect(reads).toBe(1)
      expect(fs.readdirSync(tmpDir)).toEqual([])
    }, 60000)
  })
})

// v13 B3: verdicts kept across batches, the question about files that differ in the date only, and the level's flags.
describe('v13 B3: remembered verdicts and files that differ in the date only', () => {
  /** A folder of files that are in the vault with the same name and size and another date; `differ` of them have other content. */
  async function dated(name: string, count: number, differ: number[] = []): Promise<string> {
    const dir = path.join(tmp, name)
    for (let i = 0; i < count; i++) {
      put(path.join(dir, `f${i}.txt`), `content ${i}`, OLD)
      await inVault(`${name}/f${i}.txt`, differ.includes(i) ? `CONTENT ${i}` : `content ${i}`, FIXED)
    }
    return dir
  }

  function memoryStore(): { store: VerdictStore; kept: Map<string, boolean>; asked: PairValues[] } {
    const kept = new Map<string, boolean>()
    const asked: PairValues[] = []
    const key = (v: PairValues): string => JSON.stringify([v.localPath, v.vaultPath, v.localSize, v.vaultSize, v.localModTime, v.vaultModTime])
    return {
      kept,
      asked,
      store: {
        get: (v) => {
          asked.push(v)
          return kept.get(key(v))
        },
        set: (v, same) => void kept.set(key(v), same)
      }
    }
  }

  it('a compared pair is kept with its two places, sizes and times, and a later batch does not compare it again', async () => {
    const dir = await dated('v13a', 3, [1])
    const { store, kept } = memoryStore()
    const first = recordingChecker()
    const r1 = await scanBatch(daemon.rc, 'gcrypt', batch('up', [dir], 'v13a-parent'), first.checker, undefined, undefined, undefined, undefined, { store })
    // Not there yet under that target: all new, nothing compared, nothing kept.
    expect([r1.newFiles.length, first.asked.length, kept.size]).toEqual([3, 0, 0])

    const r2 = await scanBatch(daemon.rc, 'gcrypt', batch('up', [path.join(dir, 'f0.txt'), path.join(dir, 'f1.txt'), path.join(dir, 'f2.txt')], 'v13a'), first.checker, undefined, undefined, undefined, undefined, { store })
    expect(sorted(r2.identical)).toEqual(['f0.txt', 'f2.txt'])
    expect(r2.conflicts).toEqual(['f1.txt'])
    expect(first.asked.flat().length).toBe(3)
    expect(kept.size).toBe(3)
    const keys = [...kept.keys()].map((k) => JSON.parse(k) as unknown[])
    // The PC's full path and the vault's path, never a bare name.
    expect(keys.map((k) => k[0]).sort()).toEqual([0, 1, 2].map((i) => path.resolve(dir, `f${i}.txt`)))
    expect(keys.map((k) => k[1]).sort()).toEqual(['v13a/f0.txt', 'v13a/f1.txt', 'v13a/f2.txt'])
    expect([...kept.values()].filter((same) => same).length).toBe(2)

    // Another batch (a new scan, no verdicts of its own): the store answers, the check does not run.
    const r3 = await scanBatch(daemon.rc, 'gcrypt', batch('up', [path.join(dir, 'f0.txt'), path.join(dir, 'f1.txt'), path.join(dir, 'f2.txt')], 'v13a'), noCheck, undefined, undefined, undefined, undefined, { store })
    expect(sorted(r3.identical)).toEqual(['f0.txt', 'f2.txt'])
    expect(r3.conflicts).toEqual(['f1.txt'])

    // A file that changed since (another time) is not the pair that was compared.
    fs.utimesSync(path.join(dir, 'f0.txt'), new Date(OLD.getTime() + 60_000), new Date(OLD.getTime() + 60_000))
    const again = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', [path.join(dir, 'f0.txt'), path.join(dir, 'f1.txt'), path.join(dir, 'f2.txt')], 'v13a'), again.checker, undefined, undefined, undefined, undefined, { store })
    expect(again.asked.flat().map((p) => p.local)).toEqual(['f0.txt'])
  }, 60000)

  it("'same': files that differ in the date only are skipped as already there - not compared, not kept as a verdict, nothing to send", async () => {
    const dir = await dated('v13b', 3, [2])
    put(path.join(dir, 'new.txt'), 'new')
    const { store, kept } = memoryStore()
    const found: { pairs: number; bytes: number }[] = []
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', ['f0.txt', 'f1.txt', 'f2.txt', 'new.txt'].map((n) => path.join(dir, n)), 'v13b'), noCheck, undefined, undefined, undefined, undefined, {
      store,
      dateOnly: (f) => {
        found.push(f)
        return 'same'
      }
    })
    expect(found).toEqual([{ pairs: 3, bytes: 3 * 'content 0'.length }])
    // Also the one whose content differs: it is taken for the same file, so it is skipped, never overwritten.
    expect(sorted(r.identical)).toEqual(['f0.txt', 'f1.txt', 'f2.txt'])
    expect(r.conflicts).toEqual([])
    expect(r.newFiles).toEqual(['new.txt'])
    expect(r.dateOnlyAsk).toBeUndefined()
    // v13.7 (review M2): they are named as taken for the same without a comparison.
    expect(sorted(r.assumedSame ?? [])).toEqual(['f0.txt', 'f1.txt', 'f2.txt'])
    // A guess is no verdict: a later 'compare' still compares.
    expect(kept.size).toBe(0)
  }, 60000)

  it('ask: the scan stops before it compares, with the count and the seconds; pairs with a kept verdict are not counted', async () => {
    const dir = await dated('v13c', 4, [3])
    const sources = [0, 1, 2, 3].map((i) => path.join(dir, `f${i}.txt`))
    const { store } = memoryStore()
    // f0 was compared by an earlier batch.
    const early = recordingChecker()
    await scanBatch(daemon.rc, 'gcrypt', batch('up', [sources[0]], 'v13c'), early.checker, undefined, undefined, undefined, undefined, { store })
    expect(early.asked.flat().length).toBe(1)

    const found: { pairs: number; bytes: number }[] = []
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'v13c'), noCheck, undefined, undefined, undefined, undefined, {
      store,
      dateOnly: (f) => {
        found.push(f)
        return { ask: { count: f.pairs, seconds: 123 } }
      }
    })
    expect(found.map((f) => f.pairs)).toEqual([3])
    expect(r.dateOnlyAsk).toEqual({ count: 3, seconds: 123 })

    // Answered 'compare': the three are compared, f0 is not.
    const later = recordingChecker()
    const done = await scanBatch(daemon.rc, 'gcrypt', batch('up', sources, 'v13c'), later.checker, undefined, undefined, undefined, undefined, { store, dateOnly: () => 'compare' })
    expect(later.asked.flat().map((p) => p.local).sort()).toEqual(['f1.txt', 'f2.txt', 'f3.txt'])
    expect(sorted(done.identical)).toEqual(['f0.txt', 'f1.txt', 'f2.txt'])
    expect(done.conflicts).toEqual(['f3.txt'])
    expect(done.dateOnlyAsk).toBeUndefined()
    // Compared (or a kept verdict): none of them is a guess.
    expect(done.assumedSame).toBeUndefined()
  }, 60000)

  it('nothing to compare: the setting is not asked at all', async () => {
    const dir = path.join(tmp, 'v13d')
    const fresh = put(path.join(dir, 'fresh.txt'), 'fresh')
    let asked = 0
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [fresh], 'v13d'), noCheck, undefined, undefined, undefined, undefined, {
      dateOnly: () => {
        asked++
        return 'same'
      }
    })
    expect([asked, r.newFiles]).toEqual([0, ['fresh.txt']])
  }, 60000)

  it("the comparison of small files runs with the level's flags, given the number of pairs", async () => {
    const dir = await dated('v13e', 3, [0])
    const seen: number[] = []
    const check = cryptcheckChecker(daemon.rc, checkTmp, {
      flags: (pairs) => {
        seen.push(pairs)
        return ['--checkers', '32', '--drive-pacer-min-sleep', '50ms', '--drive-pacer-burst', '100']
      }
    })
    const r = await scanBatch(daemon.rc, 'gcrypt', batch('up', [0, 1, 2].map((i) => path.join(dir, `f${i}.txt`)), 'v13e'), check)
    expect(seen).toEqual([3])
    expect(sorted(r.identical)).toEqual(['f1.txt', 'f2.txt'])
    expect(r.conflicts).toEqual(['f0.txt'])
  }, 60000)
})
