// Where the bin (recycleBin.ts) gets its vault from: the vault remote's Drive connection and the Drive id of the vault
// folder, read from the app's own rclone. Refuses every shape the bin was not measured on.
import type { RcCaller } from '../rclone/client'
import type { DriveCreds } from '../drive/api'
import { readDriveCreds } from '../drive/creds'
import { BinError, type BinVault } from './recycleBin'
import { RESTORE_REFUSAL, restoreRefusal, trashSource, vaultRootId, type RestoreContext } from './trash'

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

/** Why a line of the bin may not be restored / deleted for good now: the rules of v12.4, in the bin's words. */
export const BIN_REFUSAL = {
  restore: {
    badPath: '보관함 안의 경로가 올바르지 않습니다.',
    busy: '이전이나 검증이 도는 동안에는 복원할 수 없습니다.',
    transfersUnknown: '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.',
    transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 복원해 주세요.',
    pendingDelete: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 복원해 주세요.'
  },
  delete: {
    badPath: '보관함 안의 경로가 올바르지 않습니다.',
    busy: '이전이나 검증이 도는 동안에는 완전히 삭제할 수 없습니다.',
    transfersUnknown: '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.',
    transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 삭제해 주세요.',
    pendingDelete: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 삭제해 주세요.'
  }
} as const

/**
 * The check the bin asks before each item is changed: migration or verification busy, an unfinished transfer or a
 * pending delete that overlaps the item's vault path. (That one run goes at a time is the bin's own rule.)
 */
export function binRefusal(path: string, what: 'restore' | 'delete', ctx: Omit<RestoreContext, 'restoring'>): string | null {
  const why = restoreRefusal(path, { ...ctx, restoring: false })
  if (why === null) return null
  const key = (Object.keys(BIN_REFUSAL.restore) as (keyof typeof BIN_REFUSAL.restore)[]).find((k) => RESTORE_REFUSAL[k] === why)
  return BIN_REFUSAL[what][key ?? 'busy']
}
