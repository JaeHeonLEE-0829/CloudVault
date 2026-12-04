// Shared setup of the transfer tests: a real `rclone rcd` on a temporary config, as in e2e.test.ts:
//   gdrive (alias -> local folder)  plays Google Drive
//   gcrypt (crypt -> gdrive:vault)  is the encrypted vault
// Other local folders stand in for the user's PC. Files are put into the vault with a synchronous
// operations/copyfile, which keeps their modification time.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import * as setup from '../src/main/setup'
import type { Settings } from '../src/shared/types'

export const settings: Settings = {
  sourceRemote: 'src',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: false,
  extraProtected: []
}

/** A date clearly older than any file written by this run. */
export const OLD = new Date('2020-01-02T03:04:05Z')
/** A fixed date given to both sides when a test wants them to agree. */
export const FIXED = new Date('2024-05-06T07:08:09Z')

/** Writes a local file (creating its folders); `mtime` sets its modification time. */
export function put(file: string, content: string | Buffer, mtime?: Date): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  if (mtime) fs.utimesSync(file, mtime, mtime)
  return file
}

export type VaultFixture = {
  /** Temporary folder of this test file (on C:), removed by `close`. */
  tmp: string
  /** The daemon's rclone.conf. */
  conf: string
  daemon: RcloneDaemon
  /** Copies a local file into the vault at `vaultPath`, keeping its modification time. */
  toVault(localFile: string, vaultPath: string): Promise<void>
  /** Puts a file with this content (and time) into the vault, by way of a staging folder. */
  inVault(vaultPath: string, content: string | Buffer, mtime?: Date): Promise<void>
  close(): Promise<void>
}

/** Starts a daemon with the fake cloud and the vault. `prefix` names the temporary folder. */
export async function openVault(prefix: string): Promise<VaultFixture> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const conf = path.join(tmp, 'rclone.conf')
  const drive = path.join(tmp, 'drive')
  fs.mkdirSync(drive)
  fs.writeFileSync(conf, '')
  const daemon = new RcloneDaemon({ configPath: conf, env: { RCLONE_BWLIMIT: 'off' } })
  await daemon.start()
  await daemon.rc('config/create', { name: 'gdrive', type: 'alias', parameters: { remote: drive } })
  await setup.createVault(daemon.rc, settings, {})

  let staged = 0
  const toVault = async (localFile: string, vaultPath: string): Promise<void> => {
    await daemon.rc('operations/copyfile', {
      srcFs: path.dirname(localFile),
      srcRemote: path.basename(localFile),
      dstFs: 'gcrypt:',
      dstRemote: vaultPath
    })
  }
  return {
    tmp,
    conf,
    daemon,
    toVault,
    inVault: (vaultPath, content, mtime) => toVault(put(path.join(tmp, 'stage', `s${++staged}`), content, mtime), vaultPath),
    close: async () => {
      await daemon.stop()
      // Windows can hold a file for a moment after rclone has gone (antivirus, the indexer).
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}
