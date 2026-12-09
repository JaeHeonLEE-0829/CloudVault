// Where the bin (recycleBin.ts) gets its vault from: the vault remote's Drive connection and the Drive id of the vault
// folder, read from the app's own rclone. Refuses every shape the bin was not measured on.
import type { RcCaller } from '../rclone/client'
import type { DriveCreds } from '../drive/api'
import { readDriveCreds } from '../drive/creds'
import { BinError, type BinVault } from './recycleBin'
import { trashSource, vaultRootId } from './trash'

type Dump = Record<string, Record<string, string> | undefined>

const isOff = (v: string | undefined): boolean => v !== undefined && /^(false|0|no|off)$/i.test(v.trim())

/**
 * The vault remote, the Drive remote under it and the vault folder's id. Throws BinError 'unsupported' for anything but
 * a standard crypt remote (names and folder names encrypted) over a folder of a My Drive connection — a shared drive has
 * other rules for its trash — and 'noVault' when the folder is not there.
 */
export async function binVault(rc: RcCaller, vaultRemote: string): Promise<BinVault & { driveRemote: string }> {
  let driveRemote: string
  let rootId: string
  try {
    const src = await trashSource(rc, vaultRemote)
    const dump = await rc<Dump>('config/dump')
    const crypt = dump?.[vaultRemote] ?? {}
    const drive = dump?.[src.driveRemote] ?? {}
    const mode = crypt.filename_encryption ?? 'standard'
    if (mode !== 'standard' || isOff(crypt.directory_name_encryption)) throw new Error('shape')
    if ((drive.team_drive ?? '') !== '' || (drive.root_folder_id ?? '') !== '' || (drive.service_account_file ?? '') !== '') throw new Error('shape')
    driveRemote = src.driveRemote
    try {
      rootId = await vaultRootId(rc, src)
    } catch {
      throw new BinError('noVault')
    }
  } catch (e) {
    throw e instanceof BinError ? e : new BinError('unsupported')
  }
  return { vaultRemote, driveRemote, rootId }
}

/** The Drive connection's own client and sign-in for drive/api.ts (null: it has no client of its own). */
export async function binCreds(rc: RcCaller, vaultRemote: string): Promise<DriveCreds | null> {
  const src = await trashSource(rc, vaultRemote)
  return readDriveCreds(rc, src.driveRemote)
}
