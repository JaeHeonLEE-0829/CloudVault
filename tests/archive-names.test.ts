// v13.7: which vault files are archives, the volumes of a split set, and the menu line `압축 풀기…`.
import { describe, expect, it } from 'vitest'
import { archiveName, extractMenu, LATER_VOLUME, MANY_FOLDERS, NOT_ARCHIVE, pickedArchives, volumesOf, WRAP_NAME_TEXT, wrapNameOf, wrapNameProblem } from '../src/shared/archiveNames'

describe('archiveName', () => {
  it('knows single archives and the first volumes of sets', () => {
    expect(archiveName('a.zip')).toMatchObject({ kind: 'zip', base: 'a', style: 'single', index: 1 })
    expect(archiveName('사진 모음.7Z')).toMatchObject({ kind: '7z', base: '사진 모음', style: 'single', index: 1 })
    expect(archiveName('x.rar')).toMatchObject({ kind: 'rar', style: 'single', index: 1 })
    expect(archiveName('x.part1.rar')).toMatchObject({ kind: 'rar', base: 'x', suffix: '.part1.rar', style: 'part', index: 1 })
    expect(archiveName('x.part01.rar')).toMatchObject({ style: 'part', index: 1 })
    expect(archiveName('x.part001.rar')).toMatchObject({ style: 'part', index: 1 })
    expect(archiveName('x.7z.001')).toMatchObject({ kind: '7z', base: 'x', style: 'split', index: 1 })
    expect(archiveName('x.zip.001')).toMatchObject({ kind: 'zip', style: 'split', index: 1 })
  })

  it('knows later volumes', () => {
    expect(archiveName('x.part2.rar')).toMatchObject({ index: 2 })
    expect(archiveName('x.part10.rar')).toMatchObject({ index: 10 })
    expect(archiveName('x.7z.002')).toMatchObject({ index: 2 })
    expect(archiveName('x.zip.013')).toMatchObject({ index: 13 })
    expect(archiveName('x.r00')).toMatchObject({ kind: 'rar', style: 'old', index: 2 })
    expect(archiveName('x.R07')).toMatchObject({ style: 'old', index: 9 })
  })

  it('takes nothing else', () => {
    for (const n of ['a.txt', 'a.tar.gz', 'zip', '.zip', 'a.zipx', 'a.001', 'a.part0.rar', 'a.7z.000', 'a.s01', 'a.r1', '']) expect(archiveName(n)).toBeNull()
  })
})

describe('volumesOf', () => {
  const folder = ['x.part1.rar', 'x.part2.rar', 'x.part3.rar', 'y.part1.rar', 'X.PART4.RAR', 'x.7z.001', 'x.7z.002', 'x.rar', 'x.r00', 'x.r01', 'other.txt']
  it('lists a set in order, other sets and families left out', () => {
    expect(volumesOf('x.part1.rar', folder)).toEqual({ volumes: ['x.part1.rar', 'x.part2.rar', 'x.part3.rar', 'X.PART4.RAR'], missing: null })
    expect(volumesOf('x.7z.001', folder)).toEqual({ volumes: ['x.7z.001', 'x.7z.002'], missing: null })
    expect(volumesOf('x.rar', folder)).toEqual({ volumes: ['x.rar', 'x.r00', 'x.r01'], missing: null })
    expect(volumesOf('y.part1.rar', folder)).toEqual({ volumes: ['y.part1.rar'], missing: null })
  })

  it('a single archive is a set of one', () => {
    expect(volumesOf('a.zip', ['a.zip', 'a.zip.001'])).toEqual({ volumes: ['a.zip'], missing: null })
    expect(volumesOf('a.7z', ['a.7z', 'a.7z.001'])).toEqual({ volumes: ['a.7z'], missing: null })
    expect(volumesOf('solo.rar', ['solo.rar'])).toEqual({ volumes: ['solo.rar'], missing: null })
  })

  it('names the first missing volume, in the set’s own numbering', () => {
    expect(volumesOf('x.part01.rar', ['x.part01.rar', 'x.part02.rar', 'x.part04.rar'])).toEqual({ volumes: ['x.part01.rar', 'x.part02.rar'], missing: 'x.part03.rar' })
    expect(volumesOf('x.7z.001', ['x.7z.001', 'x.7z.003'])).toEqual({ volumes: ['x.7z.001'], missing: 'x.7z.002' })
    expect(volumesOf('x.rar', ['x.rar', 'x.r01'])).toEqual({ volumes: ['x.rar'], missing: 'x.r00' })
  })

  it('compares names as the vault does (NFC, case)', () => {
    const nfd = '한글'.normalize('NFD')
    expect(volumesOf('한글.7z.001', ['한글.7z.001', `${nfd}.7Z.002`]).volumes).toHaveLength(2)
  })
})

it('review pass 2: wrapNameProblem — one rule for the typed folder name, for both sides', () => {
  const { empty, bad, windows, long } = WRAP_NAME_TEXT
  const cases: [unknown, string | null][] = [
    ['사진 모음', null],
    ['  사진  ', null],
    ['a.b', null],
    ['CONTENT', null],
    ['com10', null],
    ['', empty],
    ['   ', empty],
    [undefined, empty],
    ['.', bad],
    ['..', bad],
    ['a/b', bad],
    ['a\\b', bad],
    ['a\u0001b', bad],
    ['a\tb', bad],
    ['a:b', windows],
    ['a*b', windows],
    ['a?b', windows],
    ['a"b', windows],
    ['a<b', windows],
    ['a>b', windows],
    ['a|b', windows],
    ['끝.', windows],
    ['con', windows],
    ['NUL.txt', windows],
    ['com1', windows],
    ['LPT9.tar.gz', windows],
    ['conin$', windows],
    ['가'.repeat(200), null],
    ['가'.repeat(201), long]
  ]
  for (const [name, want] of cases) expect([name, wrapNameProblem(name)]).toEqual([name, want])
  // The existing wording of the window and of the vault's own folder names is kept.
  expect(empty).toBe('폴더 이름을 입력해 주세요.')
  expect(long).toBe('폴더 이름은 200자를 넘을 수 없습니다.')
})

it('wrapNameOf drops the archive suffix', () => {
  expect(wrapNameOf('사진.zip')).toBe('사진')
  expect(wrapNameOf('x.part01.rar')).toBe('x')
  expect(wrapNameOf('x.7z.001')).toBe('x')
  expect(wrapNameOf('a.b.c.7z')).toBe('a.b.c')
})

describe('pickedArchives and the menu line', () => {
  const f = (p: string) => ({ path: p, isDir: false })
  it('keeps first volumes, drops later volumes of a picked set, refuses one alone', () => {
    expect(pickedArchives([f('d/x.part1.rar'), f('d/x.part2.rar'), f('d/a.zip')])).toEqual({ archives: ['d/x.part1.rar', 'd/a.zip'], refusal: null })
    expect(pickedArchives([f('d/x.part2.rar')])).toEqual({ archives: [], refusal: LATER_VOLUME })
    expect(pickedArchives([f('d/x.r00'), f('d/x.rar')])).toEqual({ archives: ['d/x.rar'], refusal: null })
    expect(pickedArchives([f('a.zip'), f('b/c.zip')]).refusal).toBe(MANY_FOLDERS)
    expect(pickedArchives([f('a.zip'), { path: 'b', isDir: true }]).refusal).toBe(NOT_ARCHIVE)
  })

  it('shows the line for archives only; a later volume alone shows it disabled with the reason', () => {
    expect(extractMenu([f('a.zip'), f('b.7z')])).toEqual({ show: true, enabled: true })
    expect(extractMenu([f('a.txt')])).toEqual({ show: false, enabled: false })
    expect(extractMenu([])).toEqual({ show: false, enabled: false })
    expect(extractMenu([{ path: 'x.zip', isDir: true }])).toEqual({ show: false, enabled: false })
    expect(extractMenu([f('x.7z.002')])).toEqual({ show: true, enabled: false, reason: LATER_VOLUME })
  })
})
