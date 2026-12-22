// v13.7: the pure rules of extraction (archiveRules.ts).
import { describe, expect, it } from 'vitest'
import {
  batchVerdict,
  collisionPairs,
  collisionText,
  diskLowText,
  HIDDEN,
  KEPT,
  keptSummary,
  notLanded,
  receiveRoomText,
  landedCheck,
  extractEnd,
  windowsPiece,
  writtenPieces,
  type ArchiveEntry,
  type LandedFile,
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

it('never tries a password on an empty file: 1 in 256 wrong ones would pass its one-byte check', () => {
  const empty: ArchiveEntry = { path: 'empty', isDir: false, size: 0, encrypted: true }
  expect(listFacts([empty, { path: 'full', isDir: false, size: 9, encrypted: true }]).probe).toBe('full')
  // Only empty ones: the whole archive is tried instead.
  expect(listFacts([empty])).toMatchObject({ encrypted: true, probe: null })
})

it('receiveRoomText: each archive needs room for itself, not for all together; the ones that do not fit are named', () => {
  const GB = 1024 ** 3
  const room = { margin: 2 * GB, free: 10 * GB, drive: 'C:' }
  const six = (name: string): { name: string; bytes: number } => ({ name, bytes: 6 * GB })
  expect(receiveRoomText([six('a.zip'), six('b.zip'), six('c.zip')], room)).toBeNull()
  expect(receiveRoomText([six('a.zip'), { name: 'big.7z', bytes: 9 * GB }], room)).toBe(
    'C: 드라이브에 빈 공간이 부족해 받을 수 없는 압축 파일이 있습니다: ‘big.7z’ (필요 11.0GB). 남은 공간 10.0GB.'
  )
  expect(receiveRoomText([1, 2, 3, 4, 5].map((i) => ({ name: `${i}.zip`, bytes: 9 * GB })), room)).toContain('‘3.zip’ (필요 11.0GB) 외 2개.')
  expect(receiveRoomText([{ name: 'big.7z', bytes: 9 * GB }], room)).toMatch(/부족해 받지 않았습니다/)
  expect(receiveRoomText([six('a.zip')], { ...room, free: null })).toBeNull()
})

it('codepageOf, lastPercent, saysWrongPassword', () => {
  expect([codepageOf('auto'), codepageOf('ko'), codepageOf('ja'), codepageOf('utf8')]).toEqual([null, 949, 932, 65001])
  expect(lastPercent('  0M Scan\r  0%\r 35% 2\r 71% 3 - a.txt\r')).toBe(71)
  expect(lastPercent('nothing')).toBeNull()
  // A name after the percent may hold one of its own.
  expect(lastPercent('\r 12% 3 - 할인 90%.jpg\r')).toBe(12)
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
  it('takes the line after System ERROR, and has texts for 7 and 8', () => {
    expect(sevenZipReason('\r\nSystem ERROR:\r\nNot enough space\r\n', { code: 2, hide: [] })).toBe('압축을 풀지 못했습니다: Not enough space')
    expect(sevenZipReason('', { code: 2, hide: [] })).toBe('압축을 풀지 못했습니다 (7-Zip 2).')
    expect(sevenZipReason('x', { code: 8, hide: [] })).toBe('메모리가 부족해 풀지 못했습니다.')
  })
  it('review note 5: a word holding the password goes whole as one fixed token; a short password is not searched for', () => {
    const long = sevenZipReason('ERROR: Data Error : dir\\x비번1234y.txt next', { code: 2, hide: [], password: '비번1234' })
    expect(long).toBe(`압축을 풀지 못했습니다: Data Error : ${HIDDEN} next`)
    // The same token whatever the length of the password or of the word.
    expect(sevenZipReason('ERROR: a abcdefghij b', { code: 2, hide: [], password: 'cdef' })).toBe(`압축을 풀지 못했습니다: a ${HIDDEN} b`)
    // A password with a space: the whole run around it.
    expect(sevenZipReason('ERROR: x 비밀 번호 y', { code: 2, hide: [], password: '비밀 번호' })).toBe(`압축을 풀지 못했습니다: x ${HIDDEN} y`)
    // Under four characters nothing is masked: `a` or `Data` in the text would otherwise give it away.
    expect(sevenZipReason('ERROR: Data Error : a.txt', { code: 2, hide: [], password: 'a' })).toBe('압축을 풀지 못했습니다: Data Error : a.txt')
    expect(sevenZipReason('ERROR: x <가림> y', { code: 2, hide: [], password: '<가림>' })).toBe(`압축을 풀지 못했습니다: x ${HIDDEN} y`)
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
      expect(uploadOutcome(['1', '2'], of([b('1'), b('2', { status })]), {}).kind).toBe('going')
    }
  })
  it('done: every file sent or skipped as identical; a batch seen done and gone since counts by its verdict', () => {
    expect(uploadOutcome(['1', '2'], of([b('1'), b('2', { plannedFiles: 4, doneFiles: 1, skipped: 3 })]), {})).toEqual({ kind: 'done', planned: 5, short: null })
    expect(uploadOutcome(['1'], of([b('1', { policy: 'skip', conflicts: [] })]), {})).toEqual({ kind: 'done', planned: 1, short: null })
    expect(uploadOutcome(['1'], of([b('1', { policy: 'keepBoth', conflicts: ['a'] })]), {})).toEqual({ kind: 'done', planned: 1, short: null })
    expect(uploadOutcome(['1'], of([]), { 1: { status: 'done', planned: 7, short: null } })).toEqual({ kind: 'done', planned: 7, short: null })
  })
  it('review M2: what fell short of arriving, in the order skipped on the answer, assumed the same, not sent', () => {
    const skip = b('1', { plannedFiles: 3, doneFiles: 2, skipped: 1, policy: 'skip', conflicts: ['a.txt'] })
    const assumed = b('2', { plannedFiles: 3, doneFiles: 0, skipped: 3, assumedSame: 2 })
    const unsent = b('3', { plannedFiles: 3, doneFiles: 1, skipped: 1 })
    expect(batchVerdict(skip)).toEqual({ status: 'done', planned: 3, short: 'skipped' })
    expect(batchVerdict(assumed)).toEqual({ status: 'done', planned: 3, short: 'assumed' })
    expect(batchVerdict(unsent)).toEqual({ status: 'done', planned: 3, short: 'unsent' })
    expect(uploadOutcome(['2', '3', '1'], of([skip, assumed, unsent]), {})).toEqual({ kind: 'done', planned: 9, short: 'skipped' })
    expect(uploadOutcome(['3', '2'], of([assumed, unsent]), {})).toEqual({ kind: 'done', planned: 6, short: 'assumed' })
    expect(batchVerdict(b('4', { status: 'running' }))).toBeNull()
    // Review pass 2 (N2): a rerun's guess is counted as sent by an earlier run (skipped 0) — the mark alone says so.
    expect(batchVerdict(b('5', { plannedFiles: 2, doneFiles: 2, skipped: 0, assumedSame: 1 }))).toEqual({ status: 'done', planned: 2, short: 'assumed' })
    // The answer 'same' to the date-only question is a guess too, whatever run it applied to.
    expect(batchVerdict(b('6', { plannedFiles: 2, doneFiles: 2, dateOnlyAnswer: 'same' }))).toEqual({ status: 'done', planned: 2, short: 'assumed' })
    expect(batchVerdict(b('7', { plannedFiles: 2, doneFiles: 2, dateOnlyAnswer: 'compare' }))).toEqual({ status: 'done', planned: 2, short: null })
  })
  it('names why it failed; no batch at all is never done', () => {
    expect(uploadOutcome(['1'], of([b('1', { status: 'failed', failed: 2 })]), {})).toEqual({ kind: 'failed', why: 'failed' })
    expect(uploadOutcome(['1'], of([b('1', { failed: 1 })]), {})).toEqual({ kind: 'failed', why: 'failed' })
    expect(uploadOutcome(['1'], of([b('1', { status: 'cancelled' })]), {})).toEqual({ kind: 'failed', why: 'cancelled' })
    expect(uploadOutcome(['1'], of([]), {})).toEqual({ kind: 'failed', why: 'gone' })
    expect(uploadOutcome([], of([]), {})).toEqual({ kind: 'failed', why: 'gone' })
  })
  it('needsTemp: under way or failed', () => {
    expect(needsTemp(b('1', { status: 'failed' }))).toBe(true)
    expect(needsTemp(b('1', { status: 'waiting' }))).toBe(true)
    expect(needsTemp(b('1'))).toBe(false)
    expect(needsTemp(b('1', { status: 'cancelled' }))).toBe(false)
    expect(needsTemp(undefined)).toBe(false)
  })
})

it('doneSummary, keptSummary, diskLowText', () => {
  expect(doneSummary({ files: 12, trashed: true })).toBe('풀었습니다 · 파일 12개 · 압축 파일은 휴지통으로 보내도록 예약했습니다 (되돌리거나 그 전에 앱을 끄면 남습니다)')
  expect(doneSummary({ files: 1, trashed: false })).toBe('풀었습니다 · 파일 1개')
  expect(keptSummary({ files: 3, why: KEPT.incomplete })).toBe('풀었습니다 · 파일 3개 · 압축 안의 일부를 풀지 못해 압축 파일을 남겨 두었습니다')
  expect(SUMMARY.interrupted).toBe('앱이 꺼져 중단되었습니다. 다시 시도해 주세요.')
  expect(diskLowText({ drive: 'C:', margin: 2 * 1024 ** 3, free: 1024 ** 3 })).toBe('C: 드라이브의 빈 공간이 2.0GB 아래로 줄어 푸는 것을 멈췄습니다 (남은 공간 1.0GB).')
})

describe('review M1: what 7-Zip writes on Windows, collisions, and what landed', () => {
  it('windowsPiece follows 7-Zip 26.06 as measured', () => {
    const cases: [string, string][] = [
      ['con.txt', '_con.txt'],
      ['CON', '_CON'],
      ['aux.tar.gz', '_aux.tar.gz'],
      ['com0.txt', '_com0.txt'],
      ['lpt9', '_lpt9'],
      ['LPT10.txt', 'LPT10.txt'],
      ['a:b.txt', 'a_b.txt'],
      ['a<b', 'a_b'],
      ['a"b', 'a_b'],
      ['a|b', 'a_b'],
      ['a?b', 'a_b'],
      ['a*b', 'a_b'],
      ['ctl\u0001x', 'ctl_x'],
      ['tab\tx', 'tab_x'],
      ['trail.', 'trail_'],
      ['trail3. ', 'trail3__'],
      ['dots...', 'dots___'],
      ['fw？.txt', 'fw？.txt'],
      ['ok.txt', 'ok.txt']
    ]
    for (const [from, to] of cases) expect(windowsPiece(from)).toBe(to)
    expect(writtenPieces('sub.\\x.txt')).toEqual(['sub_', 'x.txt'])
  })

  const f = (p: string, size = 1): ArchiveEntry => ({ path: p, isDir: false, size, encrypted: false })
  const d = (p: string): ArchiveEntry => ({ path: p, isDir: true, size: 0, encrypted: false })
  it('collisionPairs: letter case, a path listed twice, names 7-Zip makes one, a file where a folder goes; folders merge', () => {
    expect(collisionPairs([f('x\\a.h'), f('x\\A.h'), f('x\\b.h')])).toBe(1)
    expect(collisionPairs([f('dup.txt'), f('dup.txt'), f('dup.txt')])).toBe(2)
    expect(collisionPairs([f('a:b'), f('a_b'), f('a?b')])).toBe(2)
    expect(collisionPairs([f('docs'), f('Docs\\x.txt')])).toBe(1)
    expect(collisionPairs([d('A'), d('a'), f('A\\x.txt'), f('a\\y.txt')])).toBe(0)
    // Review pass 2 (N1): NTFS keeps NFC and NFD apart, but the vault pairs them: refused too (also inside folders).
    expect(collisionPairs([f('한글.txt'.normalize('NFC')), f('한글.txt'.normalize('NFD'))])).toBe(1)
    expect(collisionPairs([f(`${'폴더'.normalize('NFC')}\\a.txt`), f(`${'폴더'.normalize('NFD')}\\a.txt`)])).toBe(1)
    expect(collisionPairs([f(`${'폴더'.normalize('NFC')}\\a.txt`), f(`${'폴더'.normalize('NFD')}\\b.txt`)])).toBe(0)
    expect(collisionText(2)).toBe('이 PC 에서는 이름이 겹치는 파일이 압축 안에 있어 풀지 않았습니다 (2쌍).')
  })

  it('notLanded: each listed file under its written path with its size, matched by the exact name the folder lists', () => {
    const landed: LandedFile[] = [
      { pieces: ['top', 'a.txt'], size: 5 },
      { pieces: ['top', '_con.txt'], size: 2 },
      { pieces: ['TOP2', 'x.txt'], size: 1 }
    ]
    expect(notLanded([d('top'), f('top\\a.txt', 5), f('top\\con.txt', 2)], landed)).toBe(0)
    // Another letter case of the file itself did not land (NTFS would answer a stat for it).
    expect(notLanded([f('top\\A.txt', 5)], landed)).toBe(1)
    // A wrong size, a file missing, one landed file for two listed ones.
    expect(notLanded([f('top\\a.txt', 6)], landed)).toBe(1)
    expect(notLanded([f('top\\gone.txt', 1)], landed)).toBe(1)
    expect(notLanded([f('top\\a.txt', 5), f('top\\a.txt', 5)], landed)).toBe(1)
    // Folders that differ in letter case only are one folder on Windows.
    expect(notLanded([f('top2\\x.txt', 1)], landed)).toBe(0)
  })

  it('review pass 2 (N4): landedCheck names the files that landed with another size (never uploaded under their name)', () => {
    const cut: LandedFile = { pieces: ['top', 'big.bin'], size: 10 }
    const ok: LandedFile = { pieces: ['top', 'a.txt'], size: 5 }
    expect(landedCheck([f('top\\big.bin', 999), f('top\\a.txt', 5)], [cut, ok])).toEqual({ missing: 1, wrongSize: [cut] })
    // A landed file another listed entry of its size answers for is not one of them (a path listed twice).
    expect(landedCheck([f('top\\a.txt', 9), f('top\\a.txt', 5)], [ok])).toEqual({ missing: 1, wrongSize: [] })
    expect(landedCheck([f('top\\gone.txt', 1)], [ok])).toEqual({ missing: 1, wrongSize: [] })
  })

  it('review pass 2 (N4): an exit 1 with no warning of 7-Zip’s own is an extraction ended from outside', () => {
    expect(extractEnd(1, '\r\n 35% 2\r', '')).toBe('cut')
    expect(extractEnd(1, 'WARNINGS:\r\nThere are data after the end of archive\r\n', '')).toBe('warnings')
    expect(extractEnd(1, '', 'WARNING: Cannot set the time\r\n')).toBe('warnings')
    expect(extractEnd(0, 'Everything is Ok\r\n', '')).toBe('clean')
    // Review pass 3: an entry's name in a progress line is not a warning (clean stays clean, a kill stays a kill).
    expect(extractEnd(0, '\r 80% 4 - docs\\warning.txt\r 90% 5 - WARNINGS: old.md\rEverything is Ok\r\n', '')).toBe('clean')
    expect(extractEnd(1, '\r 35% 2 - Warnings: 3.txt\r', '')).toBe('cut')
    expect(extractEnd(0, 'Everything is Ok\r\n\r\nWarnings: 1\r\n', '')).toBe('warnings')
    // 7-Zip's own warning with exit 0 (data after the end of the archive was not extracted): not clean either.
    expect(extractEnd(0, 'WARNINGS:\r\nThere are data after the end of archive\r\n', '')).toBe('warnings')
    expect(keptSummary({ files: 4, why: KEPT.incomplete, dropped: 1 })).toBe('풀었습니다 · 파일 4개 · 압축 안의 일부를 풀지 못해 압축 파일을 남겨 두었습니다 · 크기가 맞지 않는 파일 1개는 올리지 않았습니다')
  })
})
