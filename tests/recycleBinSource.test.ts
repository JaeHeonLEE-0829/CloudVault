// Where the bin gets its vault from (recycleBinSource.ts).
import { describe, expect, it } from 'vitest'
import type { RcCaller } from '../src/main/rclone/client'
import { BIN_ERROR } from '../src/main/vault/recycleBin'
import { binCreds, binVault } from '../src/main/vault/recycleBinSource'

const ID = 'VAULTxxxxxxxxxxxxxxxxxxxxxxx'
function rcOf(over: { crypt?: Record<string, string>; drive?: Record<string, string>; stat?: unknown } = {}): RcCaller {
  return (async (path: string) => {
    if (path === 'config/dump') {
      return {
        gcrypt: { type: 'crypt', remote: 'gdrive:vault', password: 'x', ...over.crypt },
        gdrive: { type: 'drive', client_id: 'cid', client_secret: 'sec', token: JSON.stringify({ refresh_token: 'rt' }), team_drive: '', ...over.drive }
      }
    }
    if (path === 'operations/stat') return over.stat === undefined ? { item: { ID, IsDir: true } } : over.stat
    throw new Error('unexpected ' + path)
  }) as RcCaller
}
const failure = async (p: Promise<unknown>): Promise<string> => p.then(() => 'did not fail', (e: Error) => e.message)

describe('binVault', () => {
  it('gives the vault remote, the Drive remote and the vault folder’s id', async () => {
    expect(await binVault(rcOf(), 'gcrypt')).toEqual({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', rootId: ID })
    expect(await binCreds(rcOf(), 'gcrypt')).toEqual({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'rt' })
  })

  it('refuses what the bin was not measured on, in one fixed sentence', async () => {
    const shapes: { crypt?: Record<string, string>; drive?: Record<string, string> }[] = [
      { drive: { team_drive: '0AAbbCCddEEff' } },
      { drive: { root_folder_id: 'abc' } },
      { drive: { type: 's3' } },
      { crypt: { filename_encryption: 'off' } },
      { crypt: { filename_encryption: 'obfuscate' } },
      { crypt: { directory_name_encryption: 'false' } },
      { crypt: { remote: 'gdrive:' } }
    ]
    for (const over of shapes) {
      expect(await failure(binVault(rcOf(over), 'gcrypt'))).toBe(BIN_ERROR.unsupported)
    }
    expect(await failure(binVault(rcOf(), 'other'))).toBe(BIN_ERROR.unsupported)
  })

  it('tells when the vault folder is not there', async () => {
    expect(await failure(binVault(rcOf({ stat: { item: null } }), 'gcrypt'))).toBe(BIN_ERROR.noVault)
  })
})
