// Deletes chosen lines of ONE folder's trash view for good (v12.4), one after the other. What must never happen: that
// anything but the chosen line goes — another trashed item of the same name, an item that is in the vault now, a live
// folder itself, anything outside the vault folder. So:
// - right before each delete the trash of the folder the line was shown in is read again by that folder's Drive id, and
//   the line must be there with the same id, not live, of the same kind (purgePlan);
// - rclone can only delete by name (commands.ts tells what the real Drive did): a file whose name is there once goes by
//   name after one more look that the name answers with its id; a file whose name is there twice is renamed by its id
//   first; a folder is emptied through an fs rooted at its own id and then removed by name — and only when no other
//   folder or file of that folder's trash view has its name, otherwise it is not deleted (PURGE_ERROR.duplicate);
// - it is never called deleted when it is not: the trash is read again afterwards (rclone answers ok without deleting
//   a folder that still holds something).
// One request at a time. A stop lets the item under way end (a folder takes three calls) and takes no further one.
// No file name goes to app.log, and no rclone text leaves here unscreened (it holds Drive ids).
import { EventEmitter } from 'node:events'
import { waitJob, type RcCaller } from '../rclone/client'
import {
  buildTrashPurgeDir,
  buildTrashPurgeFile,
  buildTrashPurgeInside,
  buildTrashPurgeRename,
  buildTrashPurgeRenamed,
  purgeTempName,
  trashPurgeDriveFs,
  trashPurgeFs,
  type RcCommand,
  type TrashPurge,
  type TrashSource
} from '../rclone/commands'
import { isVaultPath } from '../transfer/paths'
import type { PurgeItem, PurgeRequest, PurgeResult, PurgeRunning, TrashEntry } from '../../shared/types'
import { TrashError, restoreReason, RESTORE_ERROR } from './restore'
import { PURGE_ERROR, PURGE_REFUSAL, RESTORE_REFUSAL, freshNonce, itemAt, listTrash, restoreRefusal, type RestoreContext } from './trash'

export { PURGE_ERROR, PURGE_REFUSAL }

/** At most this many lines in one request (the window sends what is picked in one folder). */
export const PURGE_MAX = 2000
/** At most this many passes over the folders inside one trashed folder (one is enough unless names are doubled in it). */
const DIR_PASSES = 20

const AS_PURGE: ReadonlyMap<string, string> = new Map<string, string>([
  [RESTORE_REFUSAL.badPath, PURGE_REFUSAL.badPath],
  [RESTORE_REFUSAL.busy, PURGE_REFUSAL.busy],
  [RESTORE_REFUSAL.transfersUnknown, PURGE_REFUSAL.transfersUnknown],
  [RESTORE_REFUSAL.transfer, PURGE_REFUSAL.transfer],
  [RESTORE_REFUSAL.pendingDelete, PURGE_REFUSAL.pendingDelete],
  [RESTORE_REFUSAL.running, PURGE_REFUSAL.restoring]
])

/**
 * Why the line at this vault path may not be deleted for good now, or null: the rules of a restore (restoreRefusal, in
 * its order; `restoring` is a restore that runs), then that another delete for good runs.
 */
export function purgeRefusal(path: string, ctx: RestoreContext & { purging: boolean }): string | null {
  const why = restoreRefusal(path, ctx)
  if (why !== null) return AS_PURGE.get(why) ?? why
  return ctx.purging ? PURGE_REFUSAL.running : null
}

export type PurgePlan =
  /** 'name': a file whose name is there once. 'rename': a file whose name is there more than once. 'folder': a trashed folder whose name is there once. */
  | { ok: true; entry: TrashEntry; how: 'name' | 'rename' | 'folder' }
  | { ok: false; reason: string }

/**
 * The look right before a delete. `lines`: the trash view of the folder the line was shown in, read now by that folder's
 * id — so a line found in it is in that folder, and is in the trash unless it is a live folder.
 */
export function purgePlan(lines: readonly TrashEntry[], item: { id: string; isDir: boolean }): PurgePlan {
  const entry = lines.find((l) => l.id === item.id)
  if (!entry) return { ok: false, reason: PURGE_ERROR.gone }
  if (entry.live) return { ok: false, reason: PURGE_ERROR.live }
  if (entry.isDir !== item.isDir) return { ok: false, reason: PURGE_ERROR.kind }
  const once = lines.filter((l) => l.name === entry.name).length === 1
  if (entry.isDir) return once ? { ok: true, entry, how: 'folder' } : { ok: false, reason: PURGE_ERROR.duplicate }
  return { ok: true, entry, how: once ? 'name' : 'rename' }
}

export function purgeLogLine(requested: number, done: number, ms: number): string {
  return `휴지통 완전 삭제: ${requested}개 요청, ${done}개 지움 (${ms}ms)`
}

/** rclone's reason for the screen: a folder that still holds something, else as a restore's (ids and encrypted names hidden). */
export function purgeReason(raw: string | undefined): string {
  const text = typeof raw === 'string' ? raw : ''
  if (/not empty/i.test(text)) return PURGE_ERROR.notEmpty
  const reason = restoreReason(text)
  return reason === RESTORE_ERROR.noReason ? PURGE_ERROR.noReason : reason
}

export type PurgerDeps = {
  rc: () => RcCaller
  source: () => Promise<TrashSource>
  protectedRemotes: () => Promise<string[]>
  /** Why the line at this vault path may not be deleted now, or null (that another delete runs is the purger's own rule). */
  refusal: (path: string) => string | null
  /** What the app deleted lately: a line that is gone for good leaves it. */
  log: { remove: (id: string) => void }
  appLog: (line: string) => void
  now?: () => number
  pollMs?: number
  nonce?: () => string
}

const DRIVE_ID = /^[A-Za-z0-9_-]{8,}$/
const isName = (name: unknown): name is string => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\\]/.test(name)
const joinPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

/** The request as it must be: one folder (its id and vault path), 1..PURGE_MAX lines of it, each id once and never the folder's own. */
function checked(req: PurgeRequest | null | undefined): PurgeRequest | null {
  if (!req || typeof req.parentId !== 'string' || !DRIVE_ID.test(req.parentId) || !isVaultPath(req.dir)) return null
  if (!Array.isArray(req.items) || req.items.length === 0 || req.items.length > PURGE_MAX) return null
  const ids = new Set<string>()
  const items: PurgeItem[] = []
  for (const i of req.items) {
    if (!i || typeof i.id !== 'string' || !DRIVE_ID.test(i.id) || typeof i.isDir !== 'boolean' || !isName(i.name)) return null
    if (i.id === req.parentId || ids.has(i.id)) return null
    ids.add(i.id)
    items.push({ id: i.id, isDir: i.isDir, name: i.name })
  }
  return { parentId: req.parentId, dir: req.dir, items }
}

type Run = { running: PurgeRunning; stopping: boolean; ended: Promise<void> }

/** Deletes lines of the trash view for good. Emits 'update' with `{ running: PurgeRunning | null }`. */
export class TrashPurger extends EventEmitter {
  private current: Run | null = null

  constructor(private deps: PurgerDeps) {
    super()
  }

  running(): PurgeRunning | null {
    return this.current ? { ...this.current.running } : null
  }

  async purge(request: PurgeRequest): Promise<PurgeResult> {
    const req = checked(request)
    if (req === null) throw new TrashError(PURGE_ERROR.badRequest)
    if (this.current) throw new TrashError(PURGE_REFUSAL.running)
    const now = this.deps.now ?? Date.now
    const started = now()
    let ended = (): void => undefined
    const run: Run = { running: { done: 0, total: req.items.length }, stopping: false, ended: new Promise<void>((r) => (ended = r)) }
    this.current = run
    this.update()
    const doneIds: string[] = []
    let bytes: number | undefined = 0
    let reason: string | undefined
    try {
      let ready: { rc: RcCaller; src: TrashSource; protectedRemotes: string[] } | undefined
      for (const item of req.items) {
        try {
          if (run.stopping) throw new TrashError(PURGE_ERROR.stopped)
          const why = this.deps.refusal(joinPath(req.dir, item.name))
          if (why !== null) throw new TrashError(why)
          ready ??= { rc: this.deps.rc(), src: await this.deps.source(), protectedRemotes: await this.deps.protectedRemotes() }
          const entry = await this.one(ready.rc, { ...ready.src, protectedRemotes: ready.protectedRemotes, nonce: (this.deps.nonce ?? freshNonce)() }, req.parentId, item)
          doneIds.push(item.id)
          if (entry.isDir) bytes = undefined
          else if (bytes !== undefined) bytes += entry.size
          try {
            this.deps.log.remove(item.id)
          } catch {
            // It is gone; only the list of what the app deleted still names it.
          }
        } catch (e) {
          reason ??= e instanceof TrashError ? e.message : purgeReason(e instanceof Error ? e.message : undefined)
        }
        run.running = { ...run.running, done: run.running.done + 1 }
        this.update()
      }
    } finally {
      this.current = null
      ended()
      this.update()
    }
    try {
      this.deps.appLog(purgeLogLine(req.items.length, doneIds.length, now() - started))
    } catch {
      // The deletes stand.
    }
    const result: PurgeResult = { requested: req.items.length, done: doneIds.length, failed: req.items.length - doneIds.length, doneIds }
    if (doneIds.length > 0 && bytes !== undefined) result.bytes = bytes
    if (reason !== undefined && result.failed > 0) result.reason = reason
    return result
  }

  /** The item under way ends; no further one is taken (the app is quitting). */
  async stop(): Promise<void> {
    const run = this.current
    if (!run) return
    run.stopping = true
    await run.ended
  }

  /** Deletes ONE line for good and returns it as the trash showed it right before. Throws why it was not deleted. */
  private async one(rc: RcCaller, o: TrashPurge, parentId: string, item: PurgeItem): Promise<TrashEntry> {
    const plan = purgePlan(await listTrash(rc, o, parentId), item)
    if (!plan.ok) throw new TrashError(plan.reason)
    const { entry } = plan
    // Every command is built (and checked) before anything is sent.
    if (plan.how === 'name') {
      const cmd = buildTrashPurgeFile({ ...o, dirId: parentId, name: entry.name })
      // The same look-up the delete makes: the name must answer with the chosen id.
      const at = await itemAt(rc, trashPurgeFs({ ...o, dirId: parentId }), entry.name)
      if (!at || at.isDir || at.id !== entry.id) throw new TrashError(PURGE_ERROR.changed)
      await rc(cmd.path, cmd.params)
    } else if (plan.how === 'rename') {
      const rename = buildTrashPurgeRename({ ...o, dirId: parentId, fileId: entry.id })
      const remove = buildTrashPurgeRenamed({ ...o, dirId: parentId })
      const look = trashPurgeDriveFs({ ...o, dirId: parentId })
      await rc(rename.path, rename.params)
      const at = await itemAt(rc, look, purgeTempName(o.nonce))
      if (!at || at.isDir || at.id !== entry.id) throw new TrashError(PURGE_ERROR.changed)
      await rc(remove.path, remove.params)
    } else {
      const [files, dirs] = buildTrashPurgeInside({ ...o, dirId: entry.id })
      const self = buildTrashPurgeDir({ ...o, dirId: parentId, name: entry.name })
      await this.job(rc, files)
      await this.job(rc, dirs)
      // rclone finds a folder by its name, so of two folders of one name inside it a pass takes one (seen on the real
      // Drive): the folders go again, each pass by a string of its own, while some are left and the last pass took some.
      let left = await this.foldersIn(rc, o, entry.id)
      for (let pass = 1; left > 0 && pass < DIR_PASSES; pass++) {
        await this.job(rc, buildTrashPurgeInside({ ...o, nonce: this.nonce(), dirId: entry.id })[1])
        const now = await this.foldersIn(rc, o, entry.id)
        if (now >= left) break
        left = now
      }
      await rc(self.path, self.params)
    }
    const after = await listTrash(rc, o, parentId)
    if (after.some((l) => l.id === entry.id)) throw new TrashError(PURGE_ERROR.notVerified)
    return entry
  }

  private nonce(): string {
    return (this.deps.nonce ?? freshNonce)()
  }

  /** How many folders are under the trashed folder `dirId` now, as Drive has it (a string rclone has not seen). */
  private async foldersIn(rc: RcCaller, o: TrashPurge, dirId: string): Promise<number> {
    const fs = trashPurgeDriveFs({ ...o, nonce: this.nonce(), dirId })
    const answer = await rc<{ list?: unknown[] }>('operations/list', { fs, remote: '', opt: { recurse: true, dirsOnly: true, noMimeType: true, noModTime: true } })
    return Array.isArray(answer?.list) ? answer.list.length : 0
  }

  /** Sends a job and waits for its end; it is not cut short (a folder half emptied would stay). Throws rclone's reason, screened. */
  private async job(rc: RcCaller, cmd: RcCommand): Promise<void> {
    const { jobid } = await rc<{ jobid: number }>(cmd.path, cmd.params)
    const st = await waitJob(rc, jobid, { pollMs: this.deps.pollMs ?? 500 })
    if (!st.success) throw new TrashError(purgeReason(st.error))
  }

  /** Tells each listener on its own: one that throws must not change what is deleted. */
  private update(): void {
    const payload = { running: this.running() }
    for (const listener of this.rawListeners('update')) {
      try {
        Reflect.apply(listener, this, [payload])
      } catch {
        // What runs is what it is.
      }
    }
  }
}
