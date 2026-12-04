import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openVault, type VaultFixture } from './transfer-fixture'
import {
  checkFolderName,
  checkName,
  FOLDER_NAME_BAD,
  FOLDER_NAME_EMPTY,
  FOLDER_NAME_LONG,
  makeBrowserFolder,
  makeVaultFolder,
  NAME_BAD
} from '../src/main/vault/mkdir'
import { listFs } from '../src/main/vault/mount'

let v: VaultFixture
beforeAll(async () => {
  v = await openVault('cloudvault-mkdir-')
}, 60_000)
afterAll(async () => {
  await v?.close()
})

const make = (parent: string, name: string) =>
  makeVaultFolder({ rc: v.daemon.rc, fs: 'gcrypt:', parent, name, protectedRemotes: [] })
const names = async (p: string): Promise<string[]> => (await listFs(v.daemon.rc, 'gcrypt:', p, true)).map((e) => e.name)

describe('makeVaultFolder', () => {
  it('makes a new folder under the parent and lists it after', async () => {
    await make('', 'Parent')
    const r = await make('Parent', 'Child')
    expect(r).toEqual({ path: 'Parent/Child', existed: false })
    expect(await names('Parent')).toEqual(['Child'])
  })

  it('returns the existing folder for the same name in another case or NFD spelling, making none', async () => {
    await make('', 'Photos')
    await make('', '한글')
    const before = (await names('')).length
    expect(await make('', 'photos')).toEqual({ path: 'Photos', existed: true })
    expect(await make('', '한글'.normalize('NFD'))).toEqual({ path: '한글', existed: true })
    expect((await names('')).length).toBe(before)
  })

  it("makes a folder at the top ('' parent)", async () => {
    const r = await make('', 'TopLevel')
    expect(r).toEqual({ path: 'TopLevel', existed: false })
    expect(await names('')).toContain('TopLevel')
  })
})

describe('checkFolderName', () => {
  it("trims and refuses '', '  ', 'a/b', 'a\\b', '.', '..', 201 chars", () => {
    expect(checkFolderName('  새 폴더 ')).toBe('새 폴더')
    expect(() => checkFolderName('')).toThrow(FOLDER_NAME_EMPTY)
    expect(() => checkFolderName('  ')).toThrow(FOLDER_NAME_EMPTY)
    expect(() => checkFolderName(5)).toThrow(FOLDER_NAME_EMPTY)
    expect(() => checkFolderName('a/b')).toThrow(FOLDER_NAME_BAD)
    expect(() => checkFolderName('a\\b')).toThrow(FOLDER_NAME_BAD)
    expect(() => checkFolderName('.')).toThrow(FOLDER_NAME_BAD)
    expect(() => checkFolderName('..')).toThrow(FOLDER_NAME_BAD)
    expect(() => checkFolderName('a'.repeat(201))).toThrow(FOLDER_NAME_LONG)
    expect(checkFolderName('a'.repeat(200))).toHaveLength(200)
  })

  // v12 (C56): a control character inside the name (U+0000-U+001F, U+007F) is refused with the 'cannot be used' text,
  // for a new folder and for a rename (a file's name has its own text).
  it('refuses a name with a control character in it', () => {
    for (const c of ['\u0000', '\u0001', '\u0007', '\t', '\n', '\r', '\u001f', '\u007f']) {
      expect(() => checkFolderName(`새${c}폴더`)).toThrow(FOLDER_NAME_BAD)
      expect(() => checkName(`a${c}b.txt`, true)).toThrow(FOLDER_NAME_BAD)
      expect(() => checkName(`a${c}b.txt`, false)).toThrow(NAME_BAD)
    }
    // The characters next to the range are ordinary ones.
    expect(checkFolderName('a b')).toBe('a b')
    expect(checkFolderName('a\u0080b')).toBe('a\u0080b')
    expect(checkName('a~b.txt', false)).toBe('a~b.txt')
  })
})

describe('makeBrowserFolder', () => {
  const browse = (parent: string, name: string) => makeBrowserFolder({ rc: v.daemon.rc, fs: 'gcrypt:', parent, name, protectedRemotes: [] })

  it('makes a folder in the parent and at the top', async () => {
    await v.inVault('BrowseP/f.txt', 'x')
    expect(await browse('BrowseP', 'Made')).toEqual({ path: 'BrowseP/Made' })
    expect(await names('BrowseP')).toEqual(['Made'])
    expect(await browse('', 'BrowseTop')).toEqual({ path: 'BrowseTop' })
    expect(await names('')).toContain('BrowseTop')
    // A parent that is not there yet counts as empty, as in makeVaultFolder.
    expect(await browse('BrowseNew', 'Deep')).toEqual({ path: 'BrowseNew/Deep' })
  })

  it("refuses a same name in another case, a file's or a folder's (같은 이름이 이미 있습니다: Photos)", async () => {
    await v.inVault('BrowseQ/Photos/p.txt', 'p')
    await v.inVault('BrowseQ/Notes.txt', 'n')
    await expect(browse('BrowseQ', 'photos')).rejects.toThrow('같은 이름이 이미 있습니다: Photos')
    await expect(browse('BrowseQ', 'notes.TXT')).rejects.toThrow('같은 이름이 이미 있습니다: Notes.txt')
    expect(await listFs(v.daemon.rc, 'gcrypt:', 'BrowseQ').then((l) => l.map((e) => e.name).sort())).toEqual(['Notes.txt', 'Photos'])
  })
})
