// v13.7: the pure rules of extraction (archiveRules.ts).
import { describe, expect, it } from 'vitest'
import {
  codepageOf,
  doneSummary,
  lastPercent,
  listFacts,
  localVolumeName,
  needsTemp,
  newJobId,
  JOB_ID,
  parseSlt,
  roomText,
  saysWrongPassword,
  sevenZipReason,
  SUMMARY,
  topShape,
  unsafeEntry,
  uploadOutcome
} from '../src/main/archive/archiveRules'
import type { TransferBatch } from '../src/shared/types'

describe('parseSlt', () => {
  it('reads zip blocks (Folder line) and 7z blocks (Attributes only), skipping a prompt line', () => {
    const zip = 'Path = top\r\nFolder = +\r\nSize = 0\r\nAttributes = D\r\nEncrypted = -\r\n\r\nPath = top\\a.txt\r\nFolder = -\r\nSize = 10\r\nAttributes = A\r\nEncrypted = +\r\nComment = \r\n\r\n'
    expect(parseSlt(zip)).toEqual([
      { path: 'top', isDir: true, size: 0, encrypted: false },
      { path: 'top\\a.txt', isDir: false, size: 10, encrypted: true }
    ])
    const sevenZ = '\r\nEnter password (will not be echoed):\r\nPath = src\r\nSize = 0\r\nAttributes = D\r\nEncrypted = -\r\n\r\nPath = src\\한글.txt\r\nSize = 8\r\nAttributes = A -rw-r--r--\r\nEncrypted = +\r\n'
    expect(parseSlt(sevenZ)).toEqual([
      { path: 'src', isDir: true, size: 0, encrypted: false },
      { path: 'src\\한글.txt', isDir: false, size: 8, encrypted: true }
    ])
  })

  it('an empty value written without its space is still a key', () => {
    expect(parseSlt('Path = a\nAttributes =\nSize = 3\n')).toEqual([{ path: 'a', isDir: false, size: 3, encrypted: false }])
  })
})

describe('unsafeEntry', () => {
  it('refuses entries that would leave the folder', () => {
    for (const p of ['..\\x', '../x', 'sub\\..\\..\\x', 'a/../b', '\\abs', '/abs', 'C:\\x', 'c:x', 'sub\\D:\\x', 'a:b.txt']) expect(unsafeEntry(p)).toBe(true)
  })
  it('lets ordinary names pass, dots in names included', () => {
    for (const p of ['a', 'a\\b.txt', '..a', 'a..', 'x\\...\\y', 'con.txt', '한글\\파일.txt', 'ab:c']) expect(unsafeEntry(p)).toBe(false)
  })
})

it('listFacts counts, finds encryption and the smallest encrypted file to try a password on', () => {
  const f = listFacts([
    { path: 'd', isDir: true, size: 0, encrypted: false },
    { path: 'd\\big', isDir: false, size: 900, encrypted: true },
    { path: 'd\\small', isDir: false, size: 3, encrypted: true },
    { path: 'd\\w*ld', isDir: false, size: 1, encrypted: true },
    { path: '..\\x', isDir: false, size: 5, encrypted: false }
  ])
  expect(f).toEqual({ files: 4, folders: 1, bytes: 909, encrypted: true, unsafe: 1, probe: 'd\\small' })
})

it('codepageOf, lastPercent, saysWrongPassword', () => {
  expect([codepageOf('auto'), codepageOf('ko'), codepageOf('ja'), codepageOf('utf8')]).toEqual([null, 949, 932, 65001])
  expect(lastPercent('  0M Scan\r  0%\r 35% 2\r 71% 3 - a.txt\r')).toBe(71)
  expect(lastPercent('nothing')).toBeNull()
  expect(saysWrongPassword('ERROR: Wrong password : a.txt')).toBe(true)
  expect(saysWrongPassword('ERROR: x.7z : Cannot open encrypted archive. Wrong password?')).toBe(true)
  expect(saysWrongPassword('ERROR: Data Error : a.txt')).toBe(false)
})

describe('sevenZipReason', () => {
  const tmp = 'C:\\Users\\u\\AppData\\Roaming\\cloudvault\\extract-tmp\\abc123'
  it('keeps the ERROR lines without the folders of this PC, with the archive’s own name back', () => {
    const r = sevenZipReason(`\r\nERROR: ${tmp}\\a\\a.7z : Cannot open the file as archive\r\n\r\n`, {
      code: 2,
      hide: [tmp, `${tmp}\\a`, 'C:\\Users\\u\\AppData\\Roaming\\cloudvault'],
      rename: [['a.7z', '사진.7z']]
    })
    expect(r).toBe('압축을 풀지 못했습니다: 사진.7z : Cannot open the file as archive')
    expect(r).not.toContain('abc123')
  })
  it('renames only a whole name', () => {
    expect(sevenZipReason('ERROR: Data Error : data.7z', { code: 2, hide: [], rename: [['a.7z', 'b.7z']] })).toBe('압축을 풀지 못했습니다: Data Error : data.7z')
  })
  it('takes the line after System ERROR, never shows the password, and has texts for 7 and 8', () => {
    expect(sevenZipReason('\r\nSystem ERROR:\r\nNot enough space\r\n', { code: 2, hide: [] })).toBe('압축을 풀지 못했습니다: Not enough space')
    expect(sevenZipReason('ERROR: oops 비번123 here', { code: 2, hide: [], password: '비번123' })).not.toContain('비번123')
    expect(sevenZipReason('', { code: 2, hide: [] })).toBe('압축을 풀지 못했습니다 (7-Zip 2).')
    expect(sevenZipReason('x', { code: 8, hide: [] })).toBe('메모리가 부족해 풀지 못했습니다.')
  })
})

it('roomText refuses only on a known shortfall, the stop margin included', () => {
  const GB = 1024 ** 3
  expect(roomText({ need: GB, margin: 2 * GB, free: 3 * GB, drive: 'C:', verb: '받지' })).toBeNull()
  expect(roomText({ need: GB, margin: 2 * GB, free: null, drive: 'C:', verb: '받지' })).toBeNull()
  expect(roomText({ need: GB, margin: 2 * GB, free: 2.5 * GB, drive: 'C:', verb: '풀지' })).toBe('C: 드라이브에 빈 공간이 부족해 풀지 않았습니다 (필요 3.0GB, 남은 공간 2.5GB).')
})

it('topShape, localVolumeName, newJobId', () => {
  expect(topShape([])).toBe('empty')
  expect(topShape([{ name: 'a', isDir: true }])).toBe('folder')
  expect(topShape([{ name: 'a', isDir: false }])).toBe('many')
  expect(topShape([{ name: 'a', isDir: true }, { name: 'b', isDir: true }])).toBe('many')
  expect(localVolumeName('.part01.rar')).toBe('a.part01.rar')
  for (let i = 0; i < 50; i++) expect(newJobId()).toMatch(JOB_ID)
})

describe('uploadOutcome', () => {
  const b = (id: string, over: Partial<TransferBatch> = {}): TransferBatch => ({
    id,
    direction: 'up',
    sources: [],
    target: '',
    name: id,
    status: 'done',
    plannedFiles: 1,
    plannedBytes: 1,
    doneFiles: 1,
    doneBytes: 1,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 0,
    ...over
  })
  const of = (list: TransferBatch[]) => (id: string) => list.find((x) => x.id === id)
  it('goes on while any batch is under way', () => {
    for (const status of ['waiting', 'scanning', 'asking', 'running'] as const) {
      expect(uploadOutcome(['1', '2'], of([b('1'), b('2', { status })]), new Set()).kind).toBe('going')
    }
  })
  it('is done only when every batch is done without failures or skips on the answer', () => {
    expect(uploadOutcome(['1', '2'], of([b('1'), b('2', { skipped: 3 })]), new Set())).toEqual({ kind: 'done' })
    expect(uploadOutcome(['1'], of([b('1', { policy: 'skip', conflicts: [] })]), new Set())).toEqual({ kind: 'done' })
    expect(uploadOutcome(['1'], of([b('1', { policy: 'keepBoth', conflicts: ['a'] })]), new Set())).toEqual({ kind: 'done' })
    expect(uploadOutcome(['1'], of([]), new Set(['1']))).toEqual({ kind: 'done' })
  })
  it('names why the archive stays', () => {
    expect(uploadOutcome(['1'], of([b('1', { status: 'failed', failed: 2 })]), new Set())).toEqual({ kind: 'failed', why: 'failed' })
    expect(uploadOutcome(['1'], of([b('1', { failed: 1 })]), new Set())).toEqual({ kind: 'failed', why: 'failed' })
    expect(uploadOutcome(['1'], of([b('1', { status: 'cancelled' })]), new Set())).toEqual({ kind: 'failed', why: 'cancelled' })
    expect(uploadOutcome(['1'], of([b('1', { policy: 'skip', conflicts: ['a.txt'] })]), new Set())).toEqual({ kind: 'failed', why: 'skipped' })
    expect(uploadOutcome(['1'], of([]), new Set())).toEqual({ kind: 'failed', why: 'gone' })
  })
  it('needsTemp: under way or failed', () => {
    expect(needsTemp(b('1', { status: 'failed' }))).toBe(true)
    expect(needsTemp(b('1', { status: 'waiting' }))).toBe(true)
    expect(needsTemp(b('1'))).toBe(false)
    expect(needsTemp(b('1', { status: 'cancelled' }))).toBe(false)
    expect(needsTemp(undefined)).toBe(false)
  })
})

it('doneSummary', () => {
  expect(doneSummary({ files: 12, trashed: true, warnings: false })).toBe('풀었습니다 · 파일 12개 · 압축 파일은 휴지통으로')
  expect(doneSummary({ files: 3, trashed: false, kept: '그사이 바뀌어', warnings: true })).toBe('풀었습니다 · 파일 3개 · 압축 파일은 그대로 두었습니다 (그사이 바뀌어) · 경고가 있었습니다')
  expect(doneSummary({ files: 1, trashed: false, warnings: false })).toBe('풀었습니다 · 파일 1개')
  expect(SUMMARY.interrupted).toBe('앱이 꺼져 중단되었습니다. 다시 시도해 주세요.')
})
