// Renaming and moving vault items (spec 7-9): the checks, then rclone moves inside Google (no download, no re-upload, no trash).
// Everything is read and written through ONE top string (vaultTopFs), so a stale folder-id memory of the plain remote is not used.
// A folder goes by sync/move (server-side DirMove); when X: is this app's mount and both paths show on it as they are
// (Ruling 13), by a rename through X: instead, so the mount's own Fs flushes the old path's folder id itself.
import { waitJob, type RcCaller } from '../rclone/client'
import { pairKey } from '../transfer/names'
import { buildVaultMoveDir, buildVaultMoveFile, vaultTopFs, type FreshVault } from '../rclone/commands'
import { listFailed, withoutIds } from '../upload/pickerErrors'
import { xPathOf } from '../../shared/vaultNames'
import type { MoveResult } from '../../shared/types'
import { MOVE_TEXT, changeRefusal, moveProblems, moveTargetRefusal, notMovedText, sameNameTaken, sameNameText, type ChangeContext } from './changeRules'
import { checkName } from './mkdir'
import { forget, listFs } from './mount'

export type MoveDeps = {
  rc: RcCaller
  vaultRemote: string
  fresh: FreshVault | null
  protectedRemotes: string[]
  group?: string
  /** Ruling 13: set while X: is this app's mount. `rename` defaults to original-fs promises.rename in index.ts. */
  drive?: { letter: string; rename: (from: string, to: string) => Promise<void> }
}

export const renameFailed = (why: string): string => `이름을 바꾸지 못했습니다: ${withoutIds(why)}`
export const moveFailed = (why: string): string => `옮기지 못했습니다: ${withoutIds(why)}`
const JOB_POLL_MS = 200
/** When rclone fails a move without saying why. */
const NO_REASON = 'rclone 이 사유를 알려 주지 않았습니다'

const lastName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const join = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)
const messageOf = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e)

/** operations/fsinfo of `top` lists both Move and DirMove (spec 9): else rclone would copy and delete instead. */
export async function movesInside(rc: RcCaller, top: string): Promise<boolean> {
  const r = await rc<{ Features?: Record<string, boolean> }>('operations/fsinfo', { fs: top }).catch((e) => {
    throw new Error(withoutIds(messageOf(e)))
  })
  return r?.Features?.Move === true && r?.Features?.DirMove === true
}

/**
 * The vault's top string, after checking that it moves inside Google. What the builder or rclone throw gets `frame`
 * (no bare rclone or OS text for the user); the refusal that moving is not possible here is a sentence of its own.
 */
async function checkedTop(o: MoveDeps, frame: (why: string) => string): Promise<string> {
  try {
    const top = vaultTopFs(o.vaultRemote, o.fresh)
    if (!(await movesInside(o.rc, top))) throw new RefusalError(MOVE_TEXT.noServerMove)
    return top
  } catch (e) {
    if (e instanceof RefusalError) throw new Error(e.message)
    throw new Error(frame(messageOf(e)))
  }
}
class RefusalError extends Error {}

/** One folder of `top` as a list (not found is an error here; the caller decides what it means). */
async function listOf(rc: RcCaller, top: string, dir: string): Promise<{ name: string; isDir: boolean }[]> {
  try {
    return await listFs(rc, top, dir)
  } catch (e) {
    const why = messageOf(e)
    if (/directory not found/i.test(why)) throw e
    throw new Error(listFailed(why))
  }
}

/** Moves ONE item (its kind from the listing). Throws rclone's or the OS's reason. */
async function moveOne(o: MoveDeps, from: string, to: string, isDir: boolean): Promise<void> {
  if (!isDir) {
    const cmd = buildVaultMoveFile({ vaultRemote: o.vaultRemote, fresh: o.fresh, from, to, protectedRemotes: o.protectedRemotes, group: o.group })
    await o.rc(cmd.path, cmd.params)
    return
  }
  // A rename that only changes letter case or Unicode form is no job for X: (its case-insensitive lookup finds the
  // source itself as the target): it always goes by sync/move.
  if (o.drive && pairKey(from) !== pairKey(to)) {
    const xFrom = xPathOf(o.drive.letter, from)
    const xTo = xPathOf(o.drive.letter, to)
    if (xFrom !== null && xTo !== null) {
      await o.drive.rename(xFrom, xTo)
      return
    }
  }
  const cmd = buildVaultMoveDir({ vaultRemote: o.vaultRemote, fresh: o.fresh, from, to, protectedRemotes: o.protectedRemotes, group: o.group })
  const { jobid } = await o.rc<{ jobid: number }>(cmd.path, cmd.params)
  const st = await waitJob(o.rc, jobid, { pollMs: JOB_POLL_MS })
  if (!st.success) throw new Error(st.error || NO_REASON)
}

/**
 * Drops rclone's Fs memory (folder path -> Drive id included), so the app's gcrypt: listings and the next X: mount do not
 * use an old path's id. A mounted X: is not broken by it: crypt's Shutdown passes on to the wrapped remote, which Drive and
 * local do not implement. A failure is ignored.
 */
async function clearFsCache(rc: RcCaller): Promise<void> {
  try {
    await rc('fscache/clear')
  } catch {
    /* nothing remembered, or rclone is away */
  }
}

/** Renames one item in place; returns its new path. A name equal to the old one does nothing. */
export async function renameVaultItem(o: MoveDeps & { path: string; isDir: boolean; newName: string; ctx: ChangeContext }): Promise<{ path: string }> {
  const refused = changeRefusal(o.path, o.ctx, 'rename')
  if (refused !== null) throw new Error(refused)
  const name = checkName(o.newName, o.isDir)
  const oldName = lastName(o.path)
  if (name === oldName) return { path: o.path }
  const top = await checkedTop(o, renameFailed)
  const parent = parentOf(o.path)
  let entries: { name: string; isDir: boolean }[]
  try {
    entries = await listOf(o.rc, top, parent)
  } catch (e) {
    if (/directory not found/i.test(messageOf(e))) throw new Error(MOVE_TEXT.itemGone)
    throw e
  }
  const item = entries.find((e) => e.name === oldName)
  if (!item) throw new Error(MOVE_TEXT.itemGone)
  const taken = sameNameTaken(entries, name, oldName)
  if (taken !== null) throw new Error(sameNameText(taken))
  const newPath = join(parent, name)
  try {
    await moveOne(o, o.path, newPath, item.isDir)
  } catch (e) {
    throw new Error(renameFailed(messageOf(e)))
  } finally {
    // Once it was sent, the folder's remembered listing is dropped whether the rename went through or broke off part
    // way (a folder may be half renamed then). Neither call throws, so the reason of a failure is not lost.
    await forget(o.rc, o.vaultRemote, parent)
    if (item.isDir) await clearFsCache(o.rc)
  }
  return { path: newPath }
}

/**
 * Moves the items (all in one folder) into `target`: nothing moves unless every one can; stops at the first failure.
 * `onProgress` is told after each item that went, when there are two or more (one item, a folder too, goes in one step);
 * what it throws is ignored.
 */
export async function moveVaultItems(
  o: MoveDeps & { paths: string[]; target: string; ctx: ChangeContext; onProgress?: (done: number, total: number) => void }
): Promise<MoveResult> {
  const refused = moveTargetRefusal(o.paths, o.target, o.ctx)
  if (refused !== null) throw new Error(refused)
  const top = await checkedTop(o, moveFailed)
  const from = parentOf(o.paths[0])
  const fromList = await listOf(o.rc, top, from).catch((e) => {
    if (/directory not found/i.test(messageOf(e))) return []
    throw e
  })
  const targetList = await listOf(o.rc, top, o.target).catch((e) => {
    if (/directory not found/i.test(messageOf(e))) throw new Error(MOVE_TEXT.targetGone)
    throw e
  })
  const items = o.paths.map((p) => ({ path: p, isDir: fromList.find((e) => e.name === lastName(p))?.isDir ?? null }))
  const problems = moveProblems({ items, target: o.target, targetEntries: targetList, ctx: o.ctx })
  if (problems.length > 0) throw new Error(notMovedText(problems, items.length))
  let moved = 0
  // What was handed to rclone (or X:), the item that failed included: a folder that failed part way has moved some of
  // what is in it.
  let sent = 0
  let sentDir = false
  let failed: MoveResult['failed']
  try {
    for (const item of items) {
      sent++
      if (item.isDir === true) sentDir = true
      try {
        await moveOne(o, item.path, join(o.target, lastName(item.path)), item.isDir === true)
      } catch (e) {
        failed = { name: lastName(item.path), error: withoutIds(messageOf(e)) }
        break
      }
      moved++
      if (items.length >= 2) {
        try {
          o.onProgress?.(moved, items.length)
        } catch {
          /* the one who asked is gone; the move goes on */
        }
      }
    }
  } finally {
    // The same tidying after a failure as after a success: both folders' remembered listings go.
    if (sent > 0) {
      await forget(o.rc, o.vaultRemote, from)
      await forget(o.rc, o.vaultRemote, o.target)
      if (sentDir) await clearFsCache(o.rc)
    }
  }
  return failed ? { moved, total: items.length, failed } : { moved: items.length, total: items.length }
}
