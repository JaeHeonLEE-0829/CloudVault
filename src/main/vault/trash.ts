// Reading the Google Drive trash of the vault, folder by folder and by Drive id, and the pure helpers around a
// restore. The fs strings and commands come from commands.ts (trashViewFs).
import type { RcCaller } from '../rclone/client'
import { trashViewFs, type TrashSource } from '../rclone/commands'
import { isVaultPath } from '../transfer/paths'
import { pairKey } from '../transfer/scan'
import type { PendingDelete, TransferBatch, TrashCrumb, TrashEntry, TrashStatus } from '../../shared/types'
import { isFalseOption, overlaps, unfinishedVaultPaths } from './remove'

export const TRASH_UNAVAILABLE = {
  noTrash: '이 보관함은 휴지통을 쓰지 않도록 설정되어 있어 되살릴 수 없습니다.',
  notDrive: '휴지통 보기는 Google Drive 보관함에서만 쓸 수 있습니다.',
  shape: '보관함 설정의 모양이 예상과 달라 휴지통 보기를 쓸 수 없습니다.',
  config: 'Google Drive 설정을 읽지 못해 휴지통을 볼 수 없습니다.'
} as const

export const TRASH_ERROR = {
  folderGone: '그 폴더는 지금 보관함에 없습니다. 보관함 맨 위에서 찾아 주세요.',
  noRoot: '보관함 폴더를 Google Drive 에서 찾지 못했습니다.'
} as const

export const RESTORE_REFUSAL = {
  badPath: '보관함 안의 경로가 올바르지 않습니다.',
  busy: '이전이나 검증이 도는 동안에는 되살릴 수 없습니다.',
  // As DELETE_REFUSAL.transfersUnknown (remove.ts): transfers.json could not be read.
  transfersUnknown: '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.',
  transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 되살려 주세요.',
  pendingDelete: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 되살려 주세요.',
  running: '다른 것을 되살리는 중입니다. 끝난 뒤에 다시 눌러 주세요.'
} as const

/** Why nothing may be deleted for good now (v12.4): the rules of RESTORE_REFUSAL in a delete's words, and its own two. */
export const PURGE_REFUSAL = {
  badPath: '보관함 안의 경로가 올바르지 않습니다.',
  busy: '이전이나 검증이 도는 동안에는 완전히 지울 수 없습니다.',
  transfersUnknown: '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.',
  transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 지워 주세요.',
  pendingDelete: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 지워 주세요.',
  restoring: '되살리는 중입니다. 끝난 뒤에 다시 눌러 주세요.',
  running: '다른 것을 지우는 중입니다. 끝난 뒤에 다시 눌러 주세요.'
} as const

/** Why ONE chosen line was not deleted for good. */
export const PURGE_ERROR = {
  duplicate: '같은 이름이 여럿이라 지금은 완전히 지울 수 없습니다. Google Drive 휴지통에서 지워 주세요.',
  gone: '휴지통의 그 폴더에서 찾지 못했습니다 (이미 지워졌거나 되살려졌습니다).',
  live: '지금 보관함에 있는 폴더는 완전히 지울 수 없습니다.',
  kind: '파일인지 폴더인지가 화면과 달라 지우지 않았습니다. 새로 고친 뒤 다시 해 주세요.',
  changed: '휴지통이 그 사이에 바뀌어 지우지 않았습니다. 새로 고친 뒤 다시 해 주세요.',
  notEmpty: '폴더 안에 아직 휴지통으로 표시되지 않은 것이 있습니다. 잠시 뒤 다시 해 주세요.',
  notVerified: '지웠는지 확인하지 못했습니다 (휴지통에 아직 보입니다). 잠시 뒤 다시 해 주세요.',
  noReason: '완전히 지우지 못했습니다 (rclone 이 사유를 알려 주지 않았습니다).',
  stopped: '완전히 삭제를 멈췄습니다.',
  badRequest: '지울 항목이 올바르지 않습니다.'
} as const

type Dump = Record<string, Record<string, string> | undefined>

/** Reads the config. Throws an Error whose message is one of TRASH_UNAVAILABLE. */
export async function trashSource(rc: RcCaller, vaultRemote: string): Promise<TrashSource> {
  let dump: Dump | undefined
  try {
    dump = await rc<Dump>('config/dump')
  } catch {
    throw new Error(TRASH_UNAVAILABLE.config)
  }
  const crypt = dump?.[vaultRemote]
  if (!crypt || crypt.type !== 'crypt') throw new Error(TRASH_UNAVAILABLE.shape)
  const m = /^([^:/\\,"]+):(.*)$/.exec(typeof crypt.remote === 'string' ? crypt.remote : '')
  if (!m) throw new Error(TRASH_UNAVAILABLE.shape)
  const driveRemote = m[1]
  const vaultFolder = m[2].replace(/^\/+|\/+$/g, '')
  // A one-letter name is a Windows drive letter to rclone, not a remote.
  if (driveRemote.length === 1 || vaultFolder === '' || !isVaultPath(vaultFolder)) throw new Error(TRASH_UNAVAILABLE.shape)
  const drive = dump?.[driveRemote]
  if (!drive) throw new Error(TRASH_UNAVAILABLE.shape)
  if (drive.type !== 'drive') throw new Error(TRASH_UNAVAILABLE.notDrive)
  if (isFalseOption(drive.use_trash)) throw new Error(TRASH_UNAVAILABLE.noTrash)
  return { vaultRemote, driveRemote, vaultFolder }
}

/** Never rejects. */
export async function trashStatus(rc: RcCaller, vaultRemote: string): Promise<TrashStatus> {
  try {
    await trashSource(rc, vaultRemote)
    return { available: true }
  } catch (e) {
    return { available: false, reason: e instanceof Error ? e.message : TRASH_UNAVAILABLE.config }
  }
}

export async function vaultRootId(rc: RcCaller, src: TrashSource): Promise<string> {
  const r = await rc<{ item?: { ID?: unknown; IsDir?: unknown } | null }>('operations/stat', { fs: `${src.driveRemote}:`, remote: src.vaultFolder })
  const item = r?.item
  if (!item || typeof item.ID !== 'string' || item.IsDir !== true) throw new Error(TRASH_ERROR.noRoot)
  return item.ID
}

/** The Drive id of a path that is in the vault now, or null when there is none. `path` is never ''. */
export async function liveItem(rc: RcCaller, vaultRemote: string, path: string): Promise<{ id: string; isDir: boolean; size: number } | null> {
  return itemAt(rc, `${vaultRemote}:`, path)
}

/** What is at `remote` inside the folder `fs` names now (an id, its kind and size), or null when there is nothing with an id. */
export async function itemAt(rc: RcCaller, fs: string, remote: string): Promise<{ id: string; isDir: boolean; size: number } | null> {
  const r = await rc<{ item?: { ID?: unknown; IsDir?: unknown; Size?: unknown } | null }>('operations/stat', { fs, remote })
  const item = r?.item
  if (!item || typeof item.ID !== 'string') return null
  const size = typeof item.Size === 'number' && Number.isFinite(item.Size) && item.Size >= 0 ? item.Size : 0
  return { id: item.ID, isDir: item.IsDir === true, size }
}

/** Nonces handed out so far by this process. */
let nonces = 0

/**
 * A value for an fs string rclone has not seen before (freshVaultFs, freshVaultTopFs and the restore builders, spec 2.1): the time and a
 * count, in the rule's alphabet, never the same twice in one process. It is 21 characters long, so restoreReason hides it
 * like an id wherever rclone's text quotes it.
 */
export function freshNonce(): string {
  return `cv-${Date.now().toString(36).padStart(9, '0')}-${(++nonces).toString(36).padStart(8, '0')}`
}

/** rclone's answer when a listing reaches a folder that is not there (spec 2.1). */
export function isDirNotFound(e: unknown): boolean {
  return /directory not found/i.test(e instanceof Error ? e.message : String(e))
}

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
const timeOf = (s: string): number => {
  const t = Date.parse(s)
  return Number.isNaN(t) ? 0 : t
}

/** Pure: the lines of the trash view from rclone's listing and the ids of the folders that are live. */
export function trashEntries(
  listed: { ID?: unknown; Name?: unknown; IsDir?: unknown; Size?: unknown; ModTime?: unknown }[],
  liveDirIds: ReadonlySet<string>
): TrashEntry[] {
  const entries: TrashEntry[] = []
  for (const l of listed) {
    if (typeof l.ID !== 'string' || typeof l.Name !== 'string') continue
    const isDir = l.IsDir === true
    entries.push({
      id: l.ID,
      name: l.Name,
      isDir,
      size: typeof l.Size === 'number' && Number.isFinite(l.Size) && l.Size >= 0 ? l.Size : 0,
      modTime: typeof l.ModTime === 'string' ? l.ModTime : '',
      live: isDir && liveDirIds.has(l.ID)
    })
  }
  // Live folders, then folders in the trash, then files; by name, equal names latest change first.
  const rank = (e: TrashEntry): number => (e.isDir ? (e.live ? 0 : 1) : 2)
  return entries.sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name) || timeOf(b.modTime) - timeOf(a.modTime))
}

export async function listTrash(rc: RcCaller, src: TrashSource, dirId: string): Promise<TrashEntry[]> {
  // Both fs strings are built (and the id checked) before rclone is asked anything.
  const trashedFs = trashViewFs({ ...src, dirId, trashed: true })
  const liveFs = trashViewFs({ ...src, dirId, trashed: false })
  type Listed = { list?: { ID?: unknown; Name?: unknown; IsDir?: unknown; Size?: unknown; ModTime?: unknown }[] }
  const [trashed, live] = await Promise.all([
    rc<Listed>('operations/list', { fs: trashedFs, remote: '', opt: { noMimeType: true } }),
    rc<Listed>('operations/list', { fs: liveFs, remote: '', opt: { dirsOnly: true, noMimeType: true, noModTime: true } })
  ])
  const liveIds = new Set<string>()
  for (const l of live?.list ?? []) if (typeof l.ID === 'string' && l.IsDir === true) liveIds.add(l.ID)
  return trashEntries(trashed?.list ?? [], liveIds)
}

export async function openTrash(rc: RcCaller, src: TrashSource, path: string): Promise<{ crumbs: TrashCrumb[]; entries: TrashEntry[] }> {
  if (!isVaultPath(path)) throw new Error(RESTORE_REFUSAL.badPath)
  const crumbs: TrashCrumb[] = [{ id: await vaultRootId(rc, src), name: '보관함', live: true }]
  const parts = path === '' ? [] : path.split('/')
  for (let i = 0; i < parts.length; i++) {
    const item = await liveItem(rc, src.vaultRemote, parts.slice(0, i + 1).join('/'))
    if (!item || !item.isDir) throw new Error(TRASH_ERROR.folderGone)
    crumbs.push({ id: item.id, name: parts[i], live: true })
  }
  return { crumbs, entries: await listTrash(rc, src, crumbs[crumbs.length - 1].id) }
}

/** `이름 (되살림).확장자`, then `(되살림 2)`, `(되살림 3)` …: the first that is not in `taken` (compared with pairKey). */
export function restoreName(name: string, taken: Iterable<string>): string {
  const used = new Set<string>()
  for (const t of taken) used.add(pairKey(t))
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 1; ; n++) {
    const candidate = `${stem} (${n === 1 ? '되살림' : `되살림 ${n}`})${ext}`
    if (!used.has(pairKey(candidate))) return candidate
  }
}

export type RestoreContext = {
  migrationBusy: boolean
  verifyRunning: boolean
  batches: TransferBatch[]
  /** The transfer list could not be read (the queue's 'unreadable' mode): `batches` is empty without meaning it. */
  transfersUnknown?: boolean
  pendingDeletes: PendingDelete[]
  restoring: boolean
}

/** Why nothing may be restored to `path` now, or null. Checked in the order of RESTORE_REFUSAL. */
export function restoreRefusal(path: string, ctx: RestoreContext): string | null {
  if (path === '' || !isVaultPath(path)) return RESTORE_REFUSAL.badPath
  if (ctx.migrationBusy || ctx.verifyRunning) return RESTORE_REFUSAL.busy
  if (ctx.transfersUnknown) return RESTORE_REFUSAL.transfersUnknown
  if (unfinishedVaultPaths(ctx.batches).some((p) => overlaps(path, p))) return RESTORE_REFUSAL.transfer
  if (ctx.pendingDeletes.some((d) => overlaps(path, d.path))) return RESTORE_REFUSAL.pendingDelete
  if (ctx.restoring) return RESTORE_REFUSAL.running
  return null
}
