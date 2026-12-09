// Renaming and moving vault items (spec 7-9): the checks, then rclone moves inside Google (no download, no re-upload, no trash).
// Everything is read and written through ONE top string (vaultTopFs), so a stale folder-id memory of the plain remote is not used.
// A folder goes by sync/move (server-side DirMove); when X: is this app's mount and both paths show on it as they are
// (Ruling 13), by a rename through X: instead, so the mount's own Fs flushes the old path's folder id itself.
// v13.1 B: a move with a choice keeps both ("이름 (1)") or merges folder onto folder. Every step still moves one item onto
// a name the destination does not have, so nothing is ever replaced; the only thing removed is a merged folder once a
// listing shows it empty, by rmdir (never a purge).
import { waitJob, type RcCaller } from '../rclone/client'
import { pairKey } from '../transfer/names'
import { buildVaultMoveDir, buildVaultMoveFile, buildVaultRmdir, vaultTopFs, type FreshVault } from '../rclone/commands'
import { listFailed, withoutIds } from '../upload/pickerErrors'
import { xPathOf } from '../../shared/vaultNames'
import type { MoveChoice, MoveClash, MoveDone, MoveReport, MoveResult } from '../../shared/types'
import {
  MOVE_TEXT,
  changeRefusal,
  isInside,
  keepBothName,
  moveClashes as clashesIn,
  moveProblems,
  moveTargetRefusal,
  notMovedListText,
  notMovedText,
  placeRefusal,
  sameNameTaken,
  sameNameText,
  type ChangeContext,
  type Problem
} from './changeRules'
import { checkName } from './mkdir'
import { forget, listFs } from './mount'
import type { VaultChange } from './recentChanges'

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

/** What a move tells the name index, the favourites and the rest: each item that went (by its real new path), and a merged folder removed. */
export type MoveChange = Extract<VaultChange, { kind: 'move' | 'remove' }>

type MoveAsk = MoveDeps & {
  paths: string[]
  target: string
  ctx: ChangeContext
  /** `moved` (a move with a choice only): files and folders that went so far, a merge's children included. */
  onProgress?: (done: number, total: number, moved?: number) => void
  /** v13.1: what to do with a name the target already has. Without it such an item is refused, as before. */
  choice?: MoveChoice
  /** Tests: the wait before an emptied folder that still lists what left it is listed again (RELIST_MS). */
  relistMs?: number
  /** The context as it is now, asked again before each step of a move with a choice (a merge can take long); else `ctx`. */
  liveCtx?: () => ChangeContext
  /** Told of each item that went and of a merged folder removed, as it happens; what it throws is ignored. */
  onChange?: (c: MoveChange) => void
  /**
   * v13.4 S6: the same request again after it was cut off. A picked item no longer in its folder went in the run that
   * was cut off (or was moved since): it is left out instead of refusing the whole move. Everything else is as for a
   * first run, every check included: a merge goes on from what is left in the folder being merged, and a picked folder
   * that was merged to the end is still removed once it lists empty.
   */
  resume?: boolean
}

type Entry = { name: string; isDir: boolean }

/** The folder of the picked items and both listings every move starts from. */
async function moveStart(o: MoveAsk): Promise<{ top: string; from: string; items: { path: string; isDir: boolean | null }[]; targetList: Entry[] }> {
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
  return { top, from, items, targetList }
}

const tell = (o: MoveAsk, c: MoveChange): void => {
  try {
    o.onChange?.(c)
  } catch {
    /* the listener's own trouble; the move goes on */
  }
}

/**
 * v13.1 B1: which picked items clash with a name in `target` (or with an earlier picked item there). Throws what would
 * refuse the move anyway (every rule but the clash), so the screen does not ask about a move that can not go.
 */
export async function moveClashes(o: MoveDeps & { paths: string[]; target: string; ctx: ChangeContext }): Promise<MoveClash[]> {
  const { items, targetList } = await moveStart(o)
  const problems = moveProblems({ items, target: o.target, targetEntries: targetList, ctx: o.ctx, sameName: 'allow' })
  if (problems.length > 0) throw new Error(notMovedText(problems, items.length))
  return clashesIn(items, targetList)
}

/**
 * Moves the items (all in one folder) into `target`: nothing moves unless every one can; stops at the first failure.
 * `onProgress` is told after each item that went, when there are two or more (one item, a folder too, goes in one step);
 * what it throws is ignored. With `choice` a name the target has is kept both or merged (moveWithChoice).
 */
export async function moveVaultItems(o: MoveAsk): Promise<MoveReport> {
  const start = await moveStart(o)
  const { top, from, targetList } = start
  // A resumed move (S6): what is no longer in the folder has gone already; nothing left is nothing to do.
  const items = o.resume === true ? start.items.filter((i) => i.isDir !== null) : start.items
  if (items.length === 0) return { moved: 0, total: 0 }
  if (o.choice !== undefined) return moveWithChoice(o, o.choice, top, from, items, targetList)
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
      const to = join(o.target, lastName(item.path))
      try {
        await moveOne(o, item.path, to, item.isDir === true)
      } catch (e) {
        failed = { name: lastName(item.path), error: withoutIds(messageOf(e)) }
        break
      }
      tell(o, { kind: 'move', from: item.path, to, isDir: item.isDir === true })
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

// ---- v13.1 B: a move with a choice (keep both / merge) ----

/** A step of a move with a choice that can not be taken: where (the path below the picked items' folder) and why. */
class Halt extends Error {
  constructor(
    readonly at: string,
    why: string
  ) {
    super(why)
  }
}

/** One walk over the picked items: a dry one (nothing is written; every reason not to move is gathered) or the move. */
type Walk = {
  dry: boolean
  problems: Problem[]
  done: MoveDone
  /** Folders a write reached: their remembered listings go afterwards. */
  touched: Set<string>
  /** Something was handed to rclone or X: (a move, or the rmdir of a merged folder). */
  wrote: boolean
  /** A folder moved or was merged: rclone's Fs memory of folder ids is cleared afterwards. */
  dirs: boolean
  /**
   * Review S2: ONE set of taken names per destination folder (by the folder's pair key) for the whole walk: every
   * listing of it adds to it, and so does every name this move put there. A later listing that lags behind cannot free
   * a name again.
   */
  taken: Map<string, Taken>
  /** Paths that left their folder in this walk (moved, or removed as an emptied merge source). */
  gone: Set<string>
}

/** The names of one destination folder by pair key: what it listed, then what this move put there. */
type Taken = Map<string, Entry>
const byName = (entries: readonly Entry[]): Entry[] => [...entries].sort((a, b) => a.name.localeCompare(b.name, 'ko') || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
/** Review N1: how long to wait before listing an emptied folder once more when it still shows only what left it. */
const RELIST_MS = 2000
const RELISTS = 2
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * v13.1 B1/B2. Each picked item goes under its own name when `target` does not have it; a folder onto a folder of that
 * name is merged when `choice` is 'merge'; any other clash goes under the first free `이름 (n)`. A merge places each child
 * of S into T the same way, in name order, and never into S or anything under S (the double folder: T is S's parent and
 * lists S); then S is removed by rmdir when a fresh listing shows it empty, else kept and named in the result.
 * First a dry walk over the same steps: a refusal (of S, T, each item and each new path) or a name that can not be used,
 * at any depth, stops the move before anything goes. Then the move, each level decided again from a fresh listing and
 * every refusal asked again of the context as it is then; right before each write the new path is looked up on the
 * drive itself (operations/stat), and a name taken meanwhile makes the item placed again (review S1). It stops at the
 * first step that fails or is refused, keeping what went (and the merged folders it left).
 */
async function moveWithChoice(
  o: MoveAsk,
  choice: MoveChoice,
  top: string,
  from: string,
  items: { path: string; isDir: boolean | null }[],
  targetList: Entry[]
): Promise<MoveReport> {
  const problems = moveProblems({ items, target: o.target, targetEntries: targetList, ctx: o.ctx, sameName: 'allow' })
  if (problems.length > 0) throw new Error(notMovedText(problems, items.length))
  const picked = items.map((i) => ({ path: i.path, name: lastName(i.path), isDir: i.isDir === true }))
  const ctxNow = (): ChangeContext => o.liveCtx?.() ?? o.ctx
  const below = (p: string): string => (from === '' ? p : p.slice(from.length + 1))
  const walkOf = (dry: boolean): Walk => ({
    dry,
    problems: [],
    done: { choice, items: 0, renamed: 0, merged: 0, kept: [] },
    touched: new Set(),
    wrote: false,
    dirs: false,
    taken: new Map(),
    gone: new Set()
  })
  // Picked items that went all the way (the result's `moved`), counted by the loop at the end.
  let moved = 0
  /** Review N4: told after every item that went, a merge's children included (`moved`: how many so far). */
  const progress = (w: Walk): void => {
    if (w.dry) return
    try {
      o.onProgress?.(moved, picked.length, w.done.items)
    } catch {
      /* the one who asked is gone; the move goes on */
    }
  }

  /** A dry walk notes why and goes on with the next step; the move stops here. */
  const halt = (w: Walk, path: string, why: string): void => {
    if (!w.dry) throw new Halt(below(path), why)
    w.problems.push({ name: below(path), reason: why })
  }

  /** The walk's one set of taken names of folder `dir`, with what a listing of it shows added (review S2). */
  const takenIn = (w: Walk, dir: string, listed: readonly Entry[]): Taken => {
    const key = pairKey(dir)
    let taken = w.taken.get(key)
    if (taken === undefined) {
      taken = new Map()
      w.taken.set(key, taken)
    }
    for (const e of listed) {
      const name = pairKey(e.name)
      if (!taken.has(name)) taken.set(name, { name: e.name, isDir: e.isDir })
    }
    return taken
  }

  /** One folder a merge reads; null when it could not be read (said through halt, on S). */
  const listing = async (w: Walk, dir: string, side: 'source' | 'target', S: string): Promise<Entry[] | null> => {
    try {
      return (await listOf(o.rc, top, dir)).map((e) => ({ name: e.name, isDir: e.isDir }))
    } catch (e) {
      const why = messageOf(e)
      if (!/directory not found/i.test(why)) halt(w, S, why)
      // A folder to merge into that a dry walk does not find: one an earlier item of this move would have put there.
      else if (side === 'target' && w.dry) return []
      else halt(w, S, side === 'source' ? MOVE_TEXT.itemGone : MOVE_TEXT.mergeGone)
      return null
    }
  }

  /**
   * What is at `path` on the drive now, asked of rclone at this moment (operations/stat reads the drive, never a
   * remembered listing); null when nothing is there.
   */
  const onDrive = async (path: string): Promise<Entry | null> => {
    const r = await o.rc<{ item?: { Name?: string; IsDir?: boolean } | null }>('operations/stat', { fs: top, remote: path })
    return r?.item ? { name: r.item.Name || lastName(path), isDir: r.item.IsDir === true } : null
  }

  /** After a folder moved or was removed: rclone forgets the folder ids it holds for `top`, so no later step uses an old one (review S3). */
  const folderStep = async (w: Walk): Promise<void> => {
    w.dirs = true
    await clearFsCache(o.rc)
  }

  /**
   * Moves `item` to `to` (a name `taken` does not have), once neither path is refused and the drive has nothing at
   * `to`; something there now counts as taken, and the item is placed again (another number, or a merge).
   */
  const send = async (w: Walk, item: Entry & { path: string }, to: string, taken: Taken, renamed: boolean, source: string): Promise<void> => {
    const ctx = ctxNow()
    const refused = changeRefusal(item.path, ctx, 'move') ?? changeRefusal(to, ctx, 'move')
    if (refused !== null) return halt(w, item.path, refused)
    if (!w.dry) {
      let there: Entry | null
      try {
        there = await onDrive(to)
      } catch (e) {
        throw new Halt(below(item.path), withoutIds(messageOf(e)))
      }
      if (there !== null) {
        taken.set(pairKey(there.name), there)
        return place(w, item, parentOf(to), taken, source)
      }
    }
    taken.set(pairKey(lastName(to)), { name: lastName(to), isDir: item.isDir })
    if (w.dry) return
    w.wrote = true
    w.touched.add(parentOf(item.path))
    w.touched.add(parentOf(to))
    try {
      await moveOne(o, item.path, to, item.isDir)
    } catch (e) {
      throw new Halt(below(item.path), withoutIds(messageOf(e)))
    } finally {
      // A folder that failed part way has moved some of what is in it: the ids go either way.
      if (item.isDir) await folderStep(w)
    }
    w.gone.add(item.path)
    w.done.items++
    if (renamed) w.done.renamed++
    tell(o, { kind: 'move', from: item.path, to, isDir: item.isDir })
    progress(w)
  }

  /** Puts `item` into `into`: under its own name when free, merged onto a folder of that name, else under `이름 (n)`. */
  const place = async (w: Walk, item: Entry & { path: string }, into: string, taken: Taken, source: string): Promise<void> => {
    const met = taken.get(pairKey(item.name))
    if (met === undefined) return send(w, item, join(into, item.name), taken, false, source)
    const there = join(into, met.name)
    if (choice === 'merge' && item.isDir && met.isDir && !isInside(there, source)) return merge(w, item.path, there, source)
    const name = keepBothName(item.name, item.isDir, (n) => taken.has(pairKey(n)))
    try {
      checkName(name, item.isDir)
    } catch (e) {
      return halt(w, item.path, MOVE_TEXT.noNumber(messageOf(e)))
    }
    return send(w, item, join(into, name), taken, true, source)
  }

  /** Merges folder S into folder T: every child of S placed into T, then S removed when it is empty. */
  const merge = async (w: Walk, S: string, T: string, source: string): Promise<void> => {
    const ctx = ctxNow()
    const refused = changeRefusal(S, ctx, 'move') ?? placeRefusal(T, ctx, 'move')
    if (refused !== null) return halt(w, S, refused)
    const children = await listing(w, S, 'source', S)
    if (children === null) return
    const there = await listing(w, T, 'target', S)
    if (there === null) return
    if (!w.dry) {
      w.dirs = true
      w.touched.add(S)
      w.touched.add(T)
    }
    const taken = takenIn(w, T, there)
    for (const c of byName(children)) await place(w, { name: c.name, isDir: c.isDir, path: join(S, c.name) }, T, taken, source)
    if (w.dry) return
    w.done.merged++
    await removeIfEmpty(w, S)
  }

  /**
   * S after everything in it went: removed by rmdir when nothing refuses it and a fresh listing shows it empty, else
   * kept. A listing that still shows only what left S in this walk (Drive catching up) is asked again (review N1).
   */
  const removeIfEmpty = async (w: Walk, S: string): Promise<void> => {
    const keep = (): void => void w.done.kept.push(S)
    if (changeRefusal(S, ctxNow(), 'move') !== null) return keep()
    let left: Entry[] = []
    for (let round = 0; round <= RELISTS; round++) {
      if (round > 0) await sleep(o.relistMs ?? RELIST_MS)
      try {
        left = await listOf(o.rc, top, S)
      } catch {
        return keep()
      }
      if (!left.every((e) => w.gone.has(join(S, e.name)))) return keep()
      if (left.length === 0) break
    }
    if (left.length > 0) return keep()
    try {
      const cmd = buildVaultRmdir({ vaultRemote: o.vaultRemote, fresh: o.fresh, path: S, protectedRemotes: o.protectedRemotes })
      w.wrote = true
      w.touched.add(parentOf(S))
      await o.rc(cmd.path, cmd.params)
    } catch {
      return keep()
    } finally {
      await folderStep(w)
    }
    w.gone.add(S)
    tell(o, { kind: 'remove', path: S, isDir: true })
  }

  // 1. The dry walk: nothing is written.
  const dry = walkOf(true)
  const dryTaken = takenIn(dry, o.target, targetList)
  for (const item of picked) await place(dry, item, o.target, dryTaken, item.path)
  if (dry.problems.length > 0) {
    // A problem inside a folder to merge is named by its path below the picked items' folder.
    throw new Error(dry.problems.some((p) => p.name.includes('/')) ? notMovedListText(dry.problems) : notMovedText(dry.problems, picked.length))
  }

  // 2. The move, from a fresh listing of the target.
  const fresh = await listOf(o.rc, top, o.target).catch((e) => {
    if (/directory not found/i.test(messageOf(e))) throw new Error(MOVE_TEXT.targetGone)
    throw e
  })
  const real = walkOf(false)
  const taken = takenIn(real, o.target, fresh)
  let failed: MoveResult['failed']
  try {
    for (const item of picked) {
      try {
        await place(real, item, o.target, taken, item.path)
      } catch (e) {
        failed = e instanceof Halt ? { name: e.at, error: e.message } : { name: item.name, error: withoutIds(messageOf(e)) }
        break
      }
      moved++
      progress(real)
    }
  } finally {
    // As after any move, a failure included: every folder a write reached loses its remembered listing.
    if (real.wrote) {
      for (const dir of new Set([from, o.target, ...real.touched])) await forget(o.rc, o.vaultRemote, dir)
      if (real.dirs) await clearFsCache(o.rc)
    }
  }
  const total = picked.length
  return failed ? { moved, total, failed, done: real.done } : { moved: total, total, done: real.done }
}
