// v13.9 A: the playback cache's settings, environment and place rules (pure), its disk work (a temp folder), the start
// check's line, the diagnostics' view of the new settings, and the card's texts.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CACHE_SUBDIR,
  DEFAULT_CACHE_MAX_GB,
  PLACE_MIN_FREE,
  cacheEnv,
  cacheMaxAge,
  cacheMaxGB,
  cacheRootOf,
  chosenPlace,
  driveKindOf,
  letterOf,
  placeRefusal,
  placeWords,
  plainRemote,
  samePathKey,
  startPlace,
  within,
  type PlaceFacts
} from '../src/main/vault/playbackCache'
import { PROBE_PREFIX, cacheBytes, dirtyRecords, dropIfNoFiles, onDiskBytes, partsOf, removeParts, usableRoot, usableRootTimed } from '../src/main/vault/cacheDisk'
import { cacheDirs } from '../src/main/vault/interrupted'
import { verdicts, type CheckFacts } from '../src/main/safety/startCheck'
import { settingsLines } from '../src/main/safety/diagnostics'
import { STATE_FILES } from '../src/main/safety/stateFiles'
import {
  CACHE_AGE_CHOICES,
  CACHE_MAX_CHOICES,
  canUseDefault,
  clearConfirm,
  freeLine,
  middlePath,
  placeLine,
  usageLine
} from '../src/renderer/src/screens/cacheView'
import type { PlaybackCacheView } from '../src/shared/types'

const GB = 1024 ** 3

describe('playback cache settings', () => {
  it('old settings (no fields) read as 10 GB, 1 hour, rclone’s own place', () => {
    expect(cacheMaxGB({})).toBe(DEFAULT_CACHE_MAX_GB)
    expect(DEFAULT_CACHE_MAX_GB).toBe(10)
    expect(cacheMaxAge({})).toBe('1h')
    expect(chosenPlace({})).toBeNull()
  })

  it('values outside the choices read as the defaults; 0 is no limit', () => {
    expect(cacheMaxGB({ playbackCacheMaxGB: 7 })).toBe(10)
    expect(cacheMaxGB({ playbackCacheMaxGB: 0 })).toBe(0)
    expect(cacheMaxGB({ playbackCacheMaxGB: 50 })).toBe(50)
    expect(cacheMaxAge({ playbackCacheMaxAge: '2d' as never })).toBe('1h')
    expect(cacheMaxAge({ playbackCacheMaxAge: '7d' })).toBe('7d')
    expect(chosenPlace({ playbackCacheDir: 'relative\\dir' })).toBeNull()
    expect(chosenPlace({ playbackCacheDir: 'E:\\Cache' })).toBe('E:\\Cache')
  })

  it('the environment: size and age always, the folder only when one is chosen', () => {
    expect(cacheEnv({ root: null, maxGB: 10, maxAge: '1h' })).toEqual({ RCLONE_VFS_CACHE_MAX_SIZE: '10G', RCLONE_VFS_CACHE_MAX_AGE: '1h' })
    expect(cacheEnv({ root: 'E:\\x\\CloudVault-cache', maxGB: 0, maxAge: '7d' })).toEqual({
      RCLONE_CACHE_DIR: 'E:\\x\\CloudVault-cache',
      RCLONE_VFS_CACHE_MAX_SIZE: 'off',
      RCLONE_VFS_CACHE_MAX_AGE: '168h'
    })
    expect(cacheEnv({ root: null, maxGB: 5, maxAge: '1d' }).RCLONE_VFS_CACHE_MAX_AGE).toBe('24h')
  })

  it('a chosen folder gets our own subfolder', () => {
    expect(cacheRootOf('E:\\')).toBe('E:\\CloudVault-cache')
    expect(cacheRootOf('E:\\Media')).toBe(`E:\\Media\\${CACHE_SUBDIR}`)
  })

  it('paths compare without \\\\?\\, case or a trailing separator', () => {
    expect(samePathKey('\\\\?\\C:\\A\\b\\')).toBe(samePathKey('c:\\a\\B'))
    expect(within('C:\\a\\vfs\\gcrypt\\x', 'C:\\A\\vfs')).toBe(true)
    expect(within('C:\\a\\vfsx', 'C:\\a\\vfs')).toBe(false)
    expect(letterOf('e:\\x')).toBe('E:')
    expect(letterOf('\\\\srv\\share')).toBeNull()
  })

  it('app.log words name the kind and the letter, never the path', () => {
    expect(placeWords(null, false)).toBe('기본 위치')
    expect(placeWords('E:\\Private Name\\CloudVault-cache', true)).toBe('고른 위치 (E:)')
  })

  it('PowerShell’s DriveType text', () => {
    expect(driveKindOf('Network\r\n')).toBe('network')
    expect(driveKindOf('Fixed')).toBe('fixed')
    expect(driveKindOf('NoRootDirectory')).toBe('none')
    expect(driveKindOf('')).toBe('unknown')
  })
})

describe('a chosen place', () => {
  const ok: PlaceFacts = {
    chosen: 'E:\\Cache',
    mountLetters: ['X:'],
    currentRoot: 'C:\\Users\\u\\AppData\\Local\\rclone',
    vaultRemote: 'gcrypt',
    drive: 'fixed',
    freeBytes: 100 * GB,
    writable: true
  }

  it('a local drive with room is taken', () => {
    expect(placeRefusal(ok)).toBeNull()
    // Nothing is refused on a guess.
    expect(placeRefusal({ ...ok, drive: 'unknown', freeBytes: null })).toBeNull()
  })

  it('refuses the vault’s letter and any rclone mount', () => {
    expect(placeRefusal({ ...ok, chosen: 'x:\\Folder' })).toContain('X:')
    expect(placeRefusal({ ...ok, chosen: 'Q:\\', mountLetters: ['X:', 'Q:'] })).toContain('Q:')
  })

  it('refuses a network drive, a UNC path, a CD drive', () => {
    expect(placeRefusal({ ...ok, drive: 'network' })).toContain('네트워크')
    expect(placeRefusal({ ...ok, chosen: '\\\\server\\share\\c' })).toContain('네트워크')
    expect(placeRefusal({ ...ok, drive: 'cdrom' })).toContain('쓸 수 없습니다')
  })

  it('refuses a drive with less than 5 GB free, and a folder that can not be written', () => {
    expect(placeRefusal({ ...ok, freeBytes: PLACE_MIN_FREE - 1 })).toContain('5GB')
    expect(placeRefusal({ ...ok, writable: false })).toContain('쓸 수 없습니다')
  })

  it('review S4: refuses the place in use, and any place inside the other, either way', () => {
    expect(placeRefusal({ ...ok, chosen: 'E:\\Cache', currentRoot: 'E:\\Cache\\CloudVault-cache' })).toContain('이미')
    expect(placeRefusal({ ...ok, chosen: 'C:\\Users\\u\\AppData\\Local\\rclone\\vfs\\gcrypt\\x' })).toContain('겹치는')
    expect(placeRefusal({ ...ok, chosen: 'C:\\Users\\u\\AppData\\Local\\rclone\\vfsMeta' })).toContain('겹치는')
    // The new CloudVault-cache would sit inside rclone's own root.
    expect(placeRefusal({ ...ok, chosen: 'C:\\Users\\u\\AppData\\Local\\rclone' })).toContain('겹치는')
    // The current root inside the new one's tree (the review's E:\z case).
    expect(placeRefusal({ ...ok, chosen: 'E:\\z', currentRoot: 'E:\\z\\CloudVault-cache\\vfs\\gcrypt\\inner' })).toContain('겹치는')
    expect(placeRefusal({ ...ok, chosen: 'E:\\z', currentRoot: 'E:\\z\\CloudVault-cache\\x' })).toContain('겹치는')
    // Side by side is fine.
    expect(placeRefusal({ ...ok, chosen: 'E:\\z', currentRoot: 'E:\\y\\CloudVault-cache' })).toBeNull()
    expect(placeRefusal({ ...ok, chosen: 'E:\\z', currentRoot: 'E:\\zz\\CloudVault-cache' })).toBeNull()
  })

  it('review N3: refuses a removable drive', () => {
    expect(placeRefusal({ ...ok, drive: 'removable' })).toContain('이동식')
  })
})

describe('review S3: the remote name', () => {
  it('only a plain name', () => {
    expect(plainRemote('gcrypt')).toBe(true)
    for (const bad of ['', ' ', '.', '..', '..\\..\\Foo', 'a/b', 'a\\b', 'x:', 'C:', undefined, 3]) expect(plainRemote(bad)).toBe(false)
  })

  it('no part path is made (so nothing removed) through a bad name', () => {
    expect(() => partsOf('C:\\r', '')).toThrow()
    expect(() => partsOf('C:\\r', '..\\..\\Foo')).toThrow()
    expect(() => removeParts('C:\\r', '..')).toThrow()
    expect(partsOf('C:\\r', 'gcrypt')).toEqual({ files: path.join('C:\\r', 'vfs', 'gcrypt'), meta: path.join('C:\\r', 'vfsMeta', 'gcrypt') })
  })
})

describe('the place at start', () => {
  const yes = async (): Promise<boolean> => true
  const no = async (): Promise<boolean> => false

  it('no chosen place: rclone’s own, no fallback', async () => {
    expect(await startPlace({ mountPoint: 'X:' }, yes)).toEqual({ root: null, fellBack: false })
  })

  it('a usable chosen place is used', async () => {
    expect(await startPlace({ mountPoint: 'X:', playbackCacheDir: 'E:\\C' }, yes)).toEqual({ root: 'E:\\C\\CloudVault-cache', fellBack: false })
  })

  it('a place that can not be used (drive gone, throws, on the vault’s letter, a network path) falls back for this run', async () => {
    expect(await startPlace({ mountPoint: 'X:', playbackCacheDir: 'E:\\C' }, no)).toEqual({ root: null, fellBack: true })
    expect(
      await startPlace({ mountPoint: 'X:', playbackCacheDir: 'E:\\C' }, async () => {
        throw new Error('gone')
      })
    ).toEqual({ root: null, fellBack: true })
    expect(await startPlace({ mountPoint: 'X:', playbackCacheDir: 'X:\\C' }, yes)).toEqual({ root: null, fellBack: true })
    // Review N3: a UNC place is not even tried.
    let tried = false
    const r = await startPlace({ mountPoint: 'X:', playbackCacheDir: '\\\\server\\share\\c' }, async () => {
      tried = true
      return true
    })
    expect(r).toEqual({ root: null, fellBack: true })
    expect(tried).toBe(false)
  })
})

describe('the cache on disk', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'cv-cache-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const put = (rel: string, data: string | Buffer): void => {
    const p = path.join(dir, rel)
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, data)
  }

  it('allocated size where the system tells it, else the size', () => {
    expect(onDiskBytes({ size: 1000, blocks: 8 })).toBe(4096)
    expect(onDiskBytes({ size: 1000, blocks: 0 })).toBe(0)
    expect(onDiskBytes({ size: 1000 })).toBe(1000)
  })

  it('counts our remote’s vfs and vfsMeta only', async () => {
    put('vfs/gcrypt/a/one.bin', Buffer.alloc(100_000, 1))
    put('vfs/gcrypt/two.asar', Buffer.alloc(50_000, 1))
    put('vfsMeta/gcrypt/a/one.bin', '{"Dirty":false}')
    put('vfsMeta/gcrypt/two.asar', '{"Dirty":false}')
    put('vfs/other/big.bin', Buffer.alloc(500_000, 1))
    const r = await cacheBytes(dir, 'gcrypt')
    expect(r.files).toBe(2)
    expect(r.bytes).toBeGreaterThan(0)
    expect(r.bytes).toBeLessThan(500_000)
    expect(await cacheBytes(path.join(dir, 'none'), 'gcrypt')).toEqual({ bytes: 0, files: 0 })
  })

  it('a record that may still upload, or can not be read, counts as dirty', () => {
    const dirs = cacheDirs(dir, 'gcrypt')
    expect(dirtyRecords(dirs)).toBe(0)
    put('vfsMeta/gcrypt/clean', '{"Dirty":false,"Size":3}')
    expect(dirtyRecords(dirs)).toBe(0)
    put('vfsMeta/gcrypt/sub/dirty', '{"Dirty":true,"Size":3}')
    put('vfsMeta/gcrypt/broken', '\0\0\0')
    put('vfsMeta/gcrypt/odd', '{"Size":3}')
    expect(dirtyRecords(dirs)).toBe(3)
  })

  it('removes our remote’s parts and nothing else; empty folders of our own go only when asked', () => {
    const root = path.join(dir, CACHE_SUBDIR)
    mkdirSync(root)
    const at = (rel: string): string => path.join(CACHE_SUBDIR, rel)
    put(at('vfs/gcrypt/a.bin'), 'x')
    put(at('vfsMeta/gcrypt/a.bin'), '{}')
    removeParts(root, 'gcrypt')
    expect(existsSync(cacheDirs(root, 'gcrypt').files)).toBe(false)
    // Kept while in use (not asked to drop empties).
    expect(existsSync(root)).toBe(true)
    put(at('vfs/other/keep.bin'), 'x')
    put(at('vfs/gcrypt/b.bin'), 'x')
    removeParts(root, 'gcrypt', { dropEmpty: true })
    expect(existsSync(path.join(root, 'vfs', 'other', 'keep.bin'))).toBe(true)
    expect(existsSync(root)).toBe(true)
    rmSync(path.join(root, 'vfs', 'other'), { recursive: true })
    removeParts(root, 'gcrypt', { dropEmpty: true })
    expect(existsSync(root)).toBe(false)
  })

  it('rclone’s own place keeps its folders: only our remote’s parts go', () => {
    put('vfs/gcrypt/a.bin', 'x')
    put('vfs/other/b.bin', 'x')
    put('webgui/x', 'x')
    removeParts(dir, 'gcrypt', { dropEmpty: true })
    expect(existsSync(path.join(dir, 'vfs', 'gcrypt'))).toBe(false)
    expect(existsSync(path.join(dir, 'vfs', 'other', 'b.bin'))).toBe(true)
    expect(existsSync(path.join(dir, 'webgui', 'x'))).toBe(true)
  })

  it('a usable root is made and written; a root under a file is not', () => {
    expect(usableRoot(path.join(dir, 'new', CACHE_SUBDIR))).toBe(true)
    put('afile', 'x')
    expect(usableRoot(path.join(dir, 'afile', CACHE_SUBDIR))).toBe(false)
  })

  it('the start’s probe: async, false for a root under a file, false when late', async () => {
    expect(await usableRootTimed(path.join(dir, 'later', CACHE_SUBDIR))).toBe(true)
    put('afile2', 'x')
    expect(await usableRootTimed(path.join(dir, 'afile2', CACHE_SUBDIR))).toBe(false)
    expect(await usableRootTimed(path.join(dir, 'slow', CACHE_SUBDIR), 0)).toBe(false)
  })

  it('review M1: a folder goes only when no file at all is in it', () => {
    const root = path.join(dir, CACHE_SUBDIR)
    // Empty folders and a cut-off probe: removed.
    mkdirSync(path.join(root, 'vfs', 'gcrypt'), { recursive: true })
    mkdirSync(path.join(root, 'vfsMeta', 'gcrypt'), { recursive: true })
    writeFileSync(path.join(root, `${PROBE_PREFIX}1-2`), 'x')
    expect(dropIfNoFiles(root)).toBe(true)
    expect(existsSync(root)).toBe(false)
    // A file the mount wrote (even a clean record): everything stays.
    put(path.join(CACHE_SUBDIR, 'vfs', 'gcrypt', 'a.bin'), 'data')
    put(path.join(CACHE_SUBDIR, 'vfsMeta', 'gcrypt', 'a.bin'), '{"Dirty":false}')
    expect(dropIfNoFiles(root)).toBe(false)
    expect(existsSync(path.join(root, 'vfs', 'gcrypt', 'a.bin'))).toBe(true)
    // A probe-like name deeper down is a real file.
    rmSync(root, { recursive: true })
    put(path.join(CACHE_SUBDIR, 'vfs', `${PROBE_PREFIX}x`), 'x')
    expect(dropIfNoFiles(root)).toBe(false)
    expect(dropIfNoFiles(path.join(dir, 'never-there'))).toBe(true)
  })
})

describe('the start check and the diagnostics', () => {
  const clean: CheckFacts = {
    rclone: { version: 'v1.76.0' },
    conf: { known: true, present: true, remotes: ['gdrive', 'gcrypt'] },
    confCopyHasVault: true,
    wants: { vault: 'gcrypt', drive: 'gdrive' },
    files: STATE_FILES.map((f) => ({ name: f.name, state: 'ok' as const, bytes: 10 })),
    heal: [],
    healed: [],
    winfsp: true,
    drive: { letter: 'X:', mounted: true, exists: true },
    writable: { profile: true, cache: true },
    disk: { level: 'ok', drive: 'C:', freeBytes: 100 * GB },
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
    backups: { count: 5, newestAt: 1, newestGoodAt: 1, rcloneConfCopies: 5 }
  }

  it('a fallback at start is a 주의 line; otherwise no line', () => {
    expect(verdicts(clean).some((l) => l.id === 'cache-place')).toBe(false)
    expect(verdicts({ ...clean, cacheFellBack: false }).some((l) => l.id === 'cache-place')).toBe(false)
    const l = verdicts({ ...clean, cacheFellBack: true }).find((x) => x.id === 'cache-place')!
    expect(l.verdict).toBe('warn')
    expect(l.text).toContain('기본 위치')
  })

  it('the diagnostics show the place as set or not, never the path', () => {
    const lines = settingsLines({ playbackCacheDir: 'E:\\Secret Folder', playbackCacheMaxGB: 20, playbackCacheMaxAge: '1d' })
    expect(lines).toEqual(['playbackCacheDir: (정해짐)', 'playbackCacheMaxGB: 20', 'playbackCacheMaxAge: 1d'])
    expect(lines.join('\n')).not.toContain('Secret')
  })
})

describe('the card’s texts', () => {
  const view: PlaybackCacheView = {
    root: 'C:\\Users\\u\\AppData\\Local\\rclone',
    chosen: false,
    freeBytes: 120 * GB,
    maxGB: 10,
    maxAge: '1h',
    fellBack: null,
    busy: null
  }

  it('the choices of the design', () => {
    expect(CACHE_MAX_CHOICES.map((c) => c.label)).toEqual(['5GB', '10GB', '20GB', '50GB', '제한 없음'])
    expect(CACHE_MAX_CHOICES.map((c) => c.value)).toEqual([5, 10, 20, 50, 0])
    expect(CACHE_AGE_CHOICES.map((c) => c.label)).toEqual(['1시간', '1일', '7일'])
  })

  it('the place and its drive’s room', () => {
    expect(placeLine(null)).toBe('')
    expect(placeLine(view)).toBe('C:\\Users\\u\\AppData\\Local\\rclone (기본 위치)')
    expect(placeLine({ ...view, chosen: true, root: 'E:\\M\\CloudVault-cache' })).toBe('E:\\M\\CloudVault-cache')
    expect(placeLine({ ...view, root: null })).toBe('확인하지 못했습니다')
    expect(freeLine(view)).toBe('C: 남은 공간 120 GB')
    expect(freeLine({ ...view, root: '\\\\?\\e:\\x' })).toContain('E: ')
    expect(freeLine({ ...view, freeBytes: null })).toBe('')
  })

  it('[기본 위치로] only when a place is chosen or a saved one fell back', () => {
    expect(canUseDefault(view)).toBe(false)
    expect(canUseDefault({ ...view, chosen: true })).toBe(true)
    expect(canUseDefault({ ...view, fellBack: '…' })).toBe(true)
    expect(canUseDefault(null)).toBe(false)
  })

  it('a long place is shortened in the middle (the tooltip keeps it whole)', () => {
    const long = 'E:\\' + '아주긴폴더이름'.repeat(8) + '\\하위\\CloudVault-cache'
    const short = middlePath(long)
    expect(short.length).toBe(56)
    expect(short.startsWith('E:\\')).toBe(true)
    expect(short.endsWith('CloudVault-cache')).toBe(true)
    expect(short).toContain('…')
    expect(middlePath('C:\\a')).toBe('C:\\a')
    expect(placeLine({ ...view, chosen: true, root: long })).toBe(short)
  })

  it('the size line', () => {
    expect(usageLine(null)).toBe('세는 중…')
    expect(usageLine({ bytes: null, files: null })).toBe('크기를 확인하지 못했습니다')
    expect(usageLine({ bytes: 0, files: 0 })).toBe('비어 있음')
    expect(usageLine({ bytes: 3 * 1024 ** 2, files: 4 })).toBe('3.00 MB (파일 4개)')
  })

  it('the clear question says the drive goes away', () => {
    expect(clearConfirm('X:')).toContain('X: 가 잠깐 끊겼다가')
  })
})
