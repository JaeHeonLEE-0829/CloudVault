// The pure rules of the bin (v13 bundle C): sizes, names, which deletes belong together, where a trashed item stands,
// and the look right before a write.
import { describe, expect, it } from 'vitest'
import type { DriveFile } from '../src/main/drive/api'
import { encryptedSize } from '../src/main/transfer/counting'
import { placeOf, plainSize, restoredName, sameRun, writeRefusal, type Chain, type FolderFact } from '../src/main/vault/recycleBinRules'

describe('plainSize: the size of a file from the size Drive stores', () => {
  it('turns encryptedSize back, around every block border', () => {
    const B = 65536
    for (const size of [0, 1, 2, 15, 16, 17, 100, B - 1, B, B + 1, 2 * B - 1, 2 * B, 2 * B + 1, 10 * B, 10 * B + 5, 1_000_000_007, 50 * 1024 ** 3 + 3]) {
      expect(plainSize(encryptedSize(size))).toBe(size)
    }
  })

  it('known values, worked out by hand', () => {
    expect(plainSize(32)).toBe(0)
    expect(plainSize(32 + 1 + 16)).toBe(1)
    expect(plainSize(70064)).toBe(70000)
    expect(plainSize(32 + 65536 + 16)).toBe(65536)
    expect(plainSize(32 + 65552 + 17)).toBe(65537)
  })

  it('has no answer for a size no encrypted file can have, or for none', () => {
    for (const bad of [null, -1, 0, 31, 33, 32 + 16, 32 + 65552 + 16, 1.5, Number.NaN]) expect(plainSize(bad)).toBeNull()
  })
})

describe('restoredName: the name a restored item gets when its own is taken', () => {
  it('puts (복원) before the extension, then counts from 2', () => {
    expect(restoredName('사진.jpg', ['사진.jpg'])).toBe('사진 (복원).jpg')
    expect(restoredName('사진.jpg', ['사진.jpg', '사진 (복원).jpg'])).toBe('사진 (복원 2).jpg')
    expect(restoredName('사진.jpg', ['사진.jpg', '사진 (복원).jpg', '사진 (복원 2).jpg'])).toBe('사진 (복원 3).jpg')
  })

  it('a folder or a name without an extension gets it at the end; a leading dot starts no extension', () => {
    expect(restoredName('폴더', ['폴더'])).toBe('폴더 (복원)')
    expect(restoredName('.env', ['.env'])).toBe('.env (복원)')
    expect(restoredName('a.tar.gz', [])).toBe('a.tar (복원).gz')
  })

  it('compares names as Windows does: case and the way Hangul is composed do not make two names', () => {
    expect(restoredName('A.txt', ['a.TXT', 'a (복원).txt'])).toBe('A (복원 2).txt')
    expect(restoredName('한.txt', ['한 (복원).txt'.normalize('NFD')])).toBe('한 (복원 2).txt')
  })
})

describe('sameRun: which separately deleted items went with the folder', () => {
  const MIN = 60_000
  const at = (id: string, minutes: number | null) => ({ id, at: minutes === null ? null : 1_000_000_000 + minutes * MIN })
  const ids = (xs: { id: string }[]): string[] => xs.map((x) => x.id).sort()
  const folderAt = 1_000_000_000 + 100 * MIN

  it('walks back from the folder while each gap is five minutes or less, and stops at the first longer one', () => {
    const items = [at('a', 99), at('b', 95), at('c', 90), at('d', 84), at('e', 83)]
    expect(ids(sameRun(folderAt, items, 5 * MIN))).toEqual(['a', 'b', 'c'])
  })

  it('a first gap that is too long leaves everything in the bin', () => {
    expect(sameRun(folderAt, [at('a', 94), at('b', 93)], 5 * MIN)).toEqual([])
  })

  it('exactly the gap still belongs; one millisecond more does not', () => {
    expect(ids(sameRun(folderAt, [at('a', 95)], 5 * MIN))).toEqual(['a'])
    expect(sameRun(folderAt, [{ id: 'a', at: folderAt - 5 * MIN - 1 }], 5 * MIN)).toEqual([])
  })

  it('an item without a time counts as in the run and breaks no chain', () => {
    const items = [at('a', 98), at('n', null), at('old', 10)]
    expect(ids(sameRun(folderAt, items, 5 * MIN))).toEqual(['a', 'n'])
  })

  it('an item marked later than the folder (the clocks of two calls) is in the run', () => {
    expect(ids(sameRun(folderAt, [at('late', 100.01), at('a', 97)], 5 * MIN))).toEqual(['a', 'late'])
  })

  it('a folder without a time takes everything with it', () => {
    expect(ids(sameRun(null, [at('a', 1), at('b', null)], 5 * MIN))).toEqual(['a', 'b'])
  })
})

const VAULT = 'VAULT'
const fact = (parent: string | null, name: string, trashed = false, explicit = false): FolderFact => ({ parent, name, trashed, explicit })

describe('placeOf: where an item stands, from the folders above it', () => {
  it('directly in the vault folder: inside, nothing trashed above, no folder names', () => {
    expect(placeOf(VAULT, VAULT, new Map())).toEqual({ inVault: true, top: null, names: [] })
  })

  it('collects the folder names from the top down', () => {
    const known = new Map<string, FolderFact | null>([
      ['A', fact(VAULT, 'a')],
      ['B', fact('A', 'b')]
    ])
    expect(placeOf('B', VAULT, known)).toEqual({ inVault: true, top: null, names: ['a', 'b'] })
  })

  it('names the top-most trashed folder above, however the ones below it are flagged', () => {
    const known = new Map<string, FolderFact | null>([
      ['A', fact(VAULT, 'a')],
      ['T', fact('A', 't', true, true)],
      // Google has not flagged this one yet.
      ['L', fact('T', 'l', false, false)],
      ['X', fact('L', 'x', true, true)]
    ])
    expect(placeOf('X', VAULT, known)).toMatchObject({ inVault: true, top: 'T' })
    expect(placeOf('L', VAULT, known)).toMatchObject({ inVault: true, top: 'T' })
    expect(placeOf('A', VAULT, known)).toMatchObject({ inVault: true, top: null })
  })

  it('asks for the first folder it does not know', () => {
    const known = new Map<string, FolderFact | null>([['B', fact('A', 'b')]])
    expect(placeOf('B', VAULT, known)).toEqual({ missing: 'A' })
  })

  it('outside: the chain ends without reaching the vault folder, a folder is not there, or there is no parent', () => {
    const known = new Map<string, FolderFact | null>([
      ['ROOT', fact(null, 'My Drive')],
      ['O', fact('ROOT', 'other')],
      ['GONE', null]
    ])
    expect(placeOf('O', VAULT, known)).toEqual({ inVault: false })
    expect(placeOf('ROOT', VAULT, known)).toEqual({ inVault: false })
    expect(placeOf('GONE', VAULT, known)).toEqual({ inVault: false })
    expect(placeOf(null, VAULT, known)).toEqual({ inVault: false })
  })

  it('a chain that turns in a circle is outside, not an endless walk', () => {
    const known = new Map<string, FolderFact | null>([
      ['A', fact('B', 'a')],
      ['B', fact('A', 'b')]
    ])
    expect(placeOf('A', VAULT, known)).toEqual({ inVault: false })
  })
})

const file = (id: string, parent: string | null, o: Partial<DriveFile> = {}): DriveFile => ({
  id,
  name: id.toLowerCase(),
  parents: parent === null ? [] : [parent],
  isFolder: false,
  trashed: false,
  explicitlyTrashed: false,
  trashedAt: null,
  size: 48,
  ...o
})
const dir = (id: string, parent: string | null, o: Partial<DriveFile> = {}): DriveFile => file(id, parent, { isFolder: true, size: null, ...o })
const vault = { id: VAULT, above: new Set(['ROOT']) }
const vaultDir = dir(VAULT, 'ROOT')
const TRASHED = { trashed: true, explicitlyTrashed: true }

describe('writeRefusal: the look right before a write', () => {
  const chain = (item: DriveFile | null, above: DriveFile[], reached = true): Chain => ({ item, above, reachedVault: reached })

  it('lets a trashed item inside the vault be restored and deleted', () => {
    const c = chain(file('X', 'A', TRASHED), [dir('A', VAULT), vaultDir])
    expect(writeRefusal('restore', 'X', c, vault)).toBeNull()
    expect(writeRefusal('delete', 'X', c, vault)).toBeNull()
  })

  it('never the vault folder itself or a folder above it, whatever the look says', () => {
    const lying = chain(dir(VAULT, 'A', TRASHED), [dir('A', VAULT), vaultDir])
    for (const what of ['restore', 'delete'] as const) {
      expect(writeRefusal(what, VAULT, lying, vault)).toBe('protected')
      expect(writeRefusal(what, 'ROOT', chain(dir('ROOT', 'A', TRASHED), [dir('A', VAULT), vaultDir]), vault)).toBe('protected')
    }
  })

  it('never an item that is live', () => {
    const c = chain(file('X', 'A'), [dir('A', VAULT), vaultDir])
    expect(writeRefusal('delete', 'X', c, vault)).toBe('notTrashed')
    expect(writeRefusal('restore', 'X', c, vault)).toBe('notTrashed')
  })

  it('never an item whose chain does not reach the vault folder', () => {
    const c = chain(file('X', 'O', TRASHED), [dir('O', 'ROOT'), dir('ROOT', null)], false)
    expect(writeRefusal('delete', 'X', c, vault)).toBe('outside')
    expect(writeRefusal('restore', 'X', c, vault)).toBe('outside')
  })

  it('an item that is not there is gone', () => {
    expect(writeRefusal('delete', 'X', chain(null, [], false), vault)).toBe('gone')
  })

  it('never an item with two parents, or one whose look answers for another id', () => {
    const two = chain(file('X', 'A', { ...TRASHED, parents: ['A', 'O'] }), [dir('A', VAULT), vaultDir])
    expect(writeRefusal('delete', 'X', two, vault)).toBe('outside')
    const other = chain(file('Y', 'A', TRASHED), [dir('A', VAULT), vaultDir])
    expect(writeRefusal('delete', 'X', other, vault)).toBe('outside')
  })

  it('a chain whose links do not fit is outside', () => {
    const broken = chain(file('X', 'A', TRASHED), [dir('B', VAULT), vaultDir])
    expect(writeRefusal('delete', 'X', broken, vault)).toBe('outside')
    const noVault = chain(file('X', 'A', TRASHED), [dir('A', VAULT)])
    expect(writeRefusal('delete', 'X', noVault, vault)).toBe('outside')
  })

  it('nothing is written while the vault folder itself is in the trash', () => {
    const c = chain(file('X', VAULT, TRASHED), [dir(VAULT, 'ROOT', TRASHED)])
    expect(writeRefusal('delete', 'X', c, vault)).toBe('outside')
    expect(writeRefusal('restore', 'X', c, vault)).toBe('outside')
  })

  it('a delete does not mind a trashed folder above; a restore does (Drive would move the item out of its folder)', () => {
    const c = chain(file('X', 'T', TRASHED), [dir('T', 'A', TRASHED), dir('A', VAULT), vaultDir])
    expect(writeRefusal('delete', 'X', c, vault)).toBeNull()
    expect(writeRefusal('restore', 'X', c, vault)).toBe('parentTrashed')
    // The folder right above is not flagged yet, the one above that is in the trash.
    const lag = chain(file('X', 'L', TRASHED), [dir('L', 'T'), dir('T', VAULT, TRASHED), vaultDir])
    expect(writeRefusal('restore', 'X', lag, vault)).toBe('parentTrashed')
  })

  it('a restore waits while Google is still taking a folder above out of the trash', () => {
    const c = chain(file('X', 'L', TRASHED), [dir('L', 'A', { trashed: true }), dir('A', VAULT), vaultDir])
    expect(writeRefusal('restore', 'X', c, vault)).toBe('settling')
  })

  it('a restore of an item that is only in the trash through a folder that no longer is waits too', () => {
    const c = chain(file('X', 'A', { trashed: true }), [dir('A', VAULT), vaultDir])
    expect(writeRefusal('restore', 'X', c, vault)).toBe('settling')
    expect(writeRefusal('delete', 'X', c, vault)).toBeNull()
  })
})
