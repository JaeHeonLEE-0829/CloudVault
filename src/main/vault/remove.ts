// Deleting from the vault: when a path may not be deleted now, what a delete would remove and where it goes, and
// sending the delete. The commands themselves come from commands.ts (buildVaultDeleteFile / buildVaultPurge).
import { win32 } from 'node:path'
import { waitJob, type RcCaller } from '../rclone/client'
import { buildVaultDeleteFile, buildVaultPurge } from '../rclone/commands'
import { isVaultPath } from '../transfer/paths'
import { pairKey } from '../transfer/scan'
import type { TransferBatch, TransferStatus } from '../../shared/types'

export const DELETE_REFUSAL = {
  badPath: '보관함 안의 경로가 올바르지 않습니다.',
  root: '보관함 맨 위 전체는 지울 수 없습니다.',
  busy: '이전이나 검증이 도는 동안에는 지울 수 없습니다.',
  // transfers.json could not be read: a batch that is not shown may be waiting on any path. The same words for a
  // delete, a rename and a move (changeRules.ts finds nothing in them to reword).
  transfersUnknown: '전송 목록을 읽지 못해 지금은 할 수 없습니다. 잠시 뒤 다시 해 주세요.',
  transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 지워 주세요.',
  restoring: '휴지통에서 복원하는 중인 항목과 겹칩니다. 끝난 뒤에 지워 주세요.',
  // The three about the vault's drive name it by its letter as the user knows it ('X:').
  xdrive: (letter: string): string => `${letter} 드라이브에서 올리는 중인 파일이 있습니다. 다 올라간 뒤에 지워 주세요.`,
  // Explorer is still copying a file into the drive at or under the path (spec 3.1 D49). The same words for a delete,
  // a rename and a move (changeRules.ts finds nothing in them to reword).
  copying: (letter: string): string => `탐색기가 ${letter} 드라이브로 아직 복사하고 있는 파일이 있습니다. 복사가 끝난 뒤에 해 주세요.`,
  leftover: (letter: string): string =>
    `${letter} 드라이브에 아직 올라가지 않은 파일이 있습니다. ${letter} 를 연결해 다 올린 뒤에 지워 주세요.`
} as const

/** Why a delete, or the question before it, could not be carried out (not a refusal of the path). */
export const DELETE_ERROR = {
  config: 'Google Drive 설정(휴지통 사용 여부)을 읽지 못했습니다.',
  noReason: '삭제가 실패했습니다 (rclone 이 사유를 알려 주지 않았습니다).'
} as const

/** How long deleteInfo waits for the count before it answers without it. */
const COUNT_MS = 10_000
/** Deleting one folder is normally a single Drive call: a short poll keeps the screen's answer prompt. */
const PURGE_POLL_MS = 500

/** Batches that may still write (upload) or read (download) their vault paths. */
const UNFINISHED: TransferStatus[] = ['waiting', 'scanning', 'asking', 'running']

/** The normalised segments of a path (pairing rule); empty segments are dropped, so the root ('') has none. */
const segmentsOf = (p: string): string[] => pairKey(p).split('/').filter((s) => s !== '')

/** Same path, or one lies inside the other (compared segment by segment, NFC and case-insensitive). */
export function overlaps(a: string, b: string): boolean {
  const segments = segmentsOf
  const sa = segments(a)
  const sb = segments(b)
  const n = Math.min(sa.length, sb.length)
  for (let i = 0; i < n; i++) if (sa[i] !== sb[i]) return false
  return true
}

/** Built once per check from the paths to compare against: the normalised keys, and every proper ancestor of them. */
export type PendingIndex = { keys: Set<string>; ancestors: Set<string>; hasRoot: boolean }

export function pendingIndex(paths: Iterable<string>): PendingIndex {
  const keys = new Set<string>()
  const ancestors = new Set<string>()
  let hasRoot = false
  for (const p of paths) {
    const segs = segmentsOf(p)
    if (segs.length === 0) {
      hasRoot = true
      continue
    }
    keys.add(segs.join('/'))
    for (let i = 1; i < segs.length; i++) ancestors.add(segs.slice(0, i).join('/'))
  }
  return { keys, ancestors, hasRoot }
}

/** The same answer as `paths.some((p) => overlaps(p, path))`, in time proportional to the depth of `path`. */
export function overlapsAny(index: PendingIndex, path: string): boolean {
  const segs = segmentsOf(path)
  // The root lies above every path (and equals only the root): it overlaps whatever is indexed.
  if (segs.length === 0) return index.hasRoot || index.keys.size > 0
  if (index.hasRoot) return true
  let prefix = ''
  for (const s of segs) {
    prefix = prefix === '' ? s : `${prefix}/${s}`
    if (index.keys.has(prefix)) return true // equal, or an indexed path above it
  }
  return index.ancestors.has(prefix) // an indexed path lies inside it
}

const indexes = new WeakMap<object, PendingIndex>()
/** pendingIndex of a snapshot's paths, made once per `key`: thousands of paths checked against one long list (a merge, a big delete) must not compare every pair. */
export function indexOnce(key: object, paths: () => Iterable<string>): PendingIndex {
  let index = indexes.get(key)
  if (index === undefined) indexes.set(key, (index = pendingIndex(paths())))
  return index
}

export type DeleteContext = {
  migrationBusy: boolean
  verifyRunning: boolean
  batches: TransferBatch[]
  /** The transfer list could not be read (the queue's 'unreadable' mode): `batches` is empty without meaning it. */
  transfersUnknown?: boolean
  /**
   * `letter`: the drive as the user knows it ('X:'), for the texts. `queued`: vault paths in the drive's upload queue.
   * `copying`: vault paths of the files Explorer is still copying into the drive, as the watcher last saw them (not
   * capped). `leftover`: files a previous run left unsent (known only while not mounted).
   */
  xdrive: { mounted: boolean; letter: string; queued: string[]; copying: string[]; leftover: number }
  /** The vault path a restore from the Drive trash is writing to, or null (none runs). */
  restoring?: string | null
}

/** Vault paths a batch touches: where an upload puts each picked item (named as on the PC), or what a download reads. */
function vaultPathsOf(b: TransferBatch): string[] {
  if (b.direction === 'down') return b.sources
  return b.sources.map((source) => {
    // Upload sources are Windows paths.
    const name = win32.basename(source)
    return b.target === '' ? name : `${b.target}/${name}`
  })
}

/** Vault paths touched by the batches that are not finished. */
export function unfinishedVaultPaths(batches: TransferBatch[]): string[] {
  return batches.filter((b) => UNFINISHED.includes(b.status)).flatMap(vaultPathsOf)
}

export type RefusalReason = keyof typeof DELETE_REFUSAL

/** Which reason (a key of DELETE_REFUSAL) forbids `path` now, or null. Checked in the order of DELETE_REFUSAL. */
export function refusalReason(path: string, ctx: DeleteContext): RefusalReason | null {
  if (path === '') return 'root'
  if (!isVaultPath(path)) return 'badPath'
  if (ctx.migrationBusy || ctx.verifyRunning) return 'busy'
  if (ctx.transfersUnknown) return 'transfersUnknown'
  if (overlapsAny(indexOnce(ctx, () => unfinishedVaultPaths(ctx.batches)), path)) return 'transfer'
  if (ctx.restoring != null && overlaps(path, ctx.restoring)) return 'restoring'
  if (ctx.xdrive.mounted) {
    const { queued, copying } = ctx.xdrive
    if (overlapsAny(indexOnce(queued, () => queued), path)) return 'xdrive'
    if (overlapsAny(indexOnce(copying, () => copying), path)) return 'copying'
  } else if (ctx.xdrive.leftover > 0) {
    return 'leftover'
  }
  return null
}

/** The sentence of a reason; `letter` goes into the ones about the vault's drive. */
export function refusalText(reason: RefusalReason, letter: string): string {
  const text = DELETE_REFUSAL[reason]
  return typeof text === 'function' ? text(letter) : text
}

/** Why `path` may not be deleted now, or null. */
export function refusal(path: string, ctx: DeleteContext): string | null {
  const reason = refusalReason(path, ctx)
  return reason === null ? null : refusalText(reason, ctx.xdrive.letter)
}

/** `p`'s answer, or undefined when it fails or has not come within `ms`. Leaves no timer and no unhandled rejection. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))
  try {
    return await Promise.race([p.catch(() => undefined), late])
  } finally {
    clearTimeout(timer)
  }
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** `folderFs` names the folder that is counted (the app gives each delete dialog a string rclone has not seen before). */
async function countOf(
  rc: RcCaller,
  o: { vaultRemote: string; path: string; isDir: boolean; countMs?: number; folderFs?: (path: string) => string }
): Promise<{ files?: number; bytes?: number }> {
  const folderFs = o.folderFs ?? ((p: string) => `${o.vaultRemote}:${p}`)
  const asked = o.isDir
    ? rc<{ count?: number; bytes?: number }>('operations/size', { fs: folderFs(o.path) }).then((r) =>
        isCount(r?.count) && isCount(r?.bytes) ? { files: r.count, bytes: r.bytes } : {}
      )
    : rc<{ item: { Size?: number } | null }>('operations/stat', { fs: `${o.vaultRemote}:`, remote: o.path }).then((r) =>
        isCount(r?.item?.Size) ? { files: 1, bytes: r.item.Size } : {}
      )
  return (await within(asked, o.countMs ?? COUNT_MS)) ?? {}
}

/** The spellings rclone reads as false for a boolean option (Go's strconv.ParseBool). */
const FALSE_VALUES = ['0', 'f', 'F', 'false', 'FALSE', 'False']

/** Whether a boolean option's value reads as false for rclone. */
export function isFalseOption(value: string | undefined): boolean {
  return value !== undefined && FALSE_VALUES.includes(value)
}

/**
 * Whether the drive remote moves deleted files to the Drive trash (rclone's default) rather than deleting them for
 * good. Throws DELETE_ERROR.config when that can not be told: the config is unreadable or has no such remote.
 */
export async function usesTrash(rc: RcCaller, driveRemote: string): Promise<boolean> {
  let dump: Record<string, Record<string, string> | undefined> | undefined
  try {
    dump = await rc('config/dump')
  } catch (e) {
    const reason = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
    // With a reason after it, the sentence's full stop gives way to the colon.
    throw new Error(reason ? `${DELETE_ERROR.config.replace(/\.$/, '')}: ${reason}` : DELETE_ERROR.config)
  }
  const section = dump?.[driveRemote]
  if (!section) throw new Error(DELETE_ERROR.config)
  return !isFalseOption(section.use_trash)
}

/**
 * What deleting `path` would remove, and whether it goes to the Drive trash. The count is left out when rclone
 * can not give it within `countMs`, and not asked for at all with `count: false` (the screen asks for the trash
 * answer apart, so that a slow count never holds up the delete); failing to read the config rejects, since then
 * the screen can not say where deleted things go. The vault root and paths outside the vault are refused before
 * rclone is asked anything. A folder is counted through `folderFs` when it is given (spec 2.1: a string rclone has seen
 * may still lead to a folder that has since gone to the trash, and count it as empty).
 */
export async function deleteInfo(
  rc: RcCaller,
  o: { vaultRemote: string; driveRemote: string; path: string; isDir: boolean; countMs?: number; count?: boolean; folderFs?: (path: string) => string }
): Promise<{ files?: number; bytes?: number; trash: boolean }> {
  // Even when a caller forgets refusal(), the whole vault is never counted.
  if (o.path === '') throw new Error(DELETE_REFUSAL.root)
  if (!isVaultPath(o.path)) throw new Error(DELETE_REFUSAL.badPath)
  // The config first: when it can not be read, no count is started (nor its timer left running).
  const trash = await usesTrash(rc, o.driveRemote)
  if (o.count === false) return { trash }
  return { ...(await countOf(rc, o)), trash }
}

/** Deletes one file, or one folder with everything in it, and waits until it is gone. Throws rclone's reason when it fails. */
export async function deleteVaultPath(
  rc: RcCaller,
  o: { vaultRemote: string; path: string; isDir: boolean; protectedRemotes: string[] }
): Promise<void> {
  if (!o.isDir) {
    const cmd = buildVaultDeleteFile(o)
    await rc(cmd.path, cmd.params)
    return
  }
  const cmd = buildVaultPurge(o)
  const { jobid } = await rc<{ jobid: number }>(cmd.path, cmd.params)
  const st = await waitJob(rc, jobid, { pollMs: PURGE_POLL_MS })
  if (!st.success) throw new Error(st.error || DELETE_ERROR.noReason)
}
