// The index service (spec 7): fills the name index, keeps it right, saves it.
//
//  - first build: when no usable saved index exists, the whole vault is read (the top folder, then one recursive list per
//    top folder, so the memory peak is the size of one top folder);
//  - every change the app makes reaches the index at once (`changed`); while a build runs, they are also written down and
//    applied on the new index before it replaces the old one (the search uses the old index until then);
//  - a folder the user opens fits its entries to the listing (`fitFolder`);
//  - once a day (when transfers are idle) the vault is read again; a changed index is saved every 10 minutes.
import { EventEmitter } from 'node:events'
import { isCompanionName } from '../../shared/liteCopy'
import fs from 'node:fs'
import path from 'node:path'
import type { DirEntry, FavoriteInfo, FolderPreview, IndexStatus, PropertiesView, SearchResult } from '../../shared/types'
import { waitJob, type RcCaller } from '../rclone/client'
import { RECENT_MS, type VaultChange } from '../vault/recentChanges'
import { INDEX_FILE, loadIndex, saveIndex } from './indexFile'
import { NameIndex } from './nameIndex'

export const DAILY_MS = 86_400_000
/** The daily check and the save of a changed index. */
export const TICK_MS = 600_000
export const REFRESH_DELAY_MS = 10_000
/** While there is no usable index and the last build failed: how long after the failure the tick tries again. */
export const FIRST_RETRY_MS = 1_800_000
/** At most this many refresh lists run at once; the rest wait their turn. */
const REFRESH_PARALLEL = 2

/** A refresh that waits for its time, keyed by the folder it lists. */
type PendingRefresh = { where: string; recursive: boolean; wanted: Set<string>; timer: NodeJS.Timeout }

export type IndexDeps = {
  rc: () => RcCaller
  vaultRemote: () => string
  /** path.join(userData, 'index') */
  dir: string
  transfersIdle: () => boolean
  pending: () => readonly { path: string; isDir: boolean }[]
  log: (line: string) => void
  now?: () => number
  /** How often a running list job is asked how it goes (tests make it short). */
  pollMs?: number
  /** Gives the main process a turn between chunks of a large ingest (tests count it). */
  yieldTurn?: () => Promise<void>
}

/** A large list is put in chunks of this many items, with a turn for the rest of the app between them. */
export const INGEST_CHUNK = 5_000
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const lastPiece = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}
const joinPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)

class Stopped extends Error {}

/** `${vaultRemote}|${what the remote points at}`: tells whether a saved index belongs to this vault. Reads no other field. */
export async function vaultIdentity(rc: RcCaller, vaultRemote: string): Promise<string> {
  const dump = await rc<Record<string, Record<string, unknown> | undefined>>('config/dump')
  const target = dump?.[vaultRemote]?.remote
  if (typeof target !== 'string' || target === '') throw new Error('보관함 설정을 찾을 수 없습니다.')
  return `${vaultRemote}|${target}`
}

type RcItem = { Path?: string; Name?: string; Size?: number; ModTime?: string; IsDir?: boolean }

/** When each path was last named by a change (path -> ms); the oldest come first. */
class Stamps {
  private readonly m = new Map<string, number>()
  set(p: string, at: number): void {
    this.m.delete(p)
    this.m.set(p, at)
    // Only the last two minutes matter: the oldest entries are dropped when they are met at the front.
    for (const [k, v] of this.m) {
      if (at - v < RECENT_MS) break
      this.m.delete(k)
    }
  }
  /** Drops the path and everything below it. */
  forget(p: string): void {
    const prefix = p + '/'
    for (const k of [...this.m.keys()]) if (k === p || k.startsWith(prefix)) this.m.delete(k)
  }
  /** True when the path, or a folder above it, was named within RECENT_MS before `now`. */
  covers(p: string, now: number): boolean {
    for (let q = p; ; q = parentOf(q)) {
      const at = this.m.get(q)
      if (at !== undefined && now - at < RECENT_MS) return true
      if (q === '') return false
    }
  }
  clear(): void {
    this.m.clear()
  }
}

export class IndexService extends EventEmitter {
  private active: NameIndex | null = null
  private builtAt = 0
  private identity = ''
  private dirty = false

  private building = false
  private buildCount = 0
  /** True from the start of a build until the new index replaces the old one. */
  private queueing = false
  private queued: { c: VaultChange; at: number }[] = []
  private stopRequested = false
  private buildPromise: Promise<void> | null = null
  private lastBuildAt = 0
  private failure: string | null = null
  private failedAt = 0
  /** True from `start` until the saved index is loaded (or the first build takes over): no build may begin meanwhile. */
  private loading = false
  /** [색인 새로 고침] was pressed while the saved index was being read: the build begins when the reading ends. */
  private rebuildWanted = false

  private started: Promise<void> | null = null
  /** Counted up by `forget`: a step that began before it must not touch the state afterwards. */
  private generation = 0
  private timer: NodeJS.Timeout | null = null
  /** Refreshes waiting for their time (by the folder they list), those due and waiting for a free place, and those running. */
  private readonly pendingRefresh = new Map<string, PendingRefresh>()
  private refreshQueue: { where: string; recursive: boolean; wanted: Set<string> }[] = []
  private refreshRunning = 0
  private saving: Promise<void> = Promise.resolve()

  /** What the app made or moved in (protected from `fitFolder`), and what it removed (not put back by a refresh). */
  private readonly made = new Stamps()
  private readonly removed = new Stamps()

  constructor(private readonly deps: IndexDeps) {
    super()
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  status(): IndexStatus {
    const has = this.active ? { count: this.active.size, builtAt: this.builtAt } : null
    if (this.building) return { state: 'building', count: this.buildCount, has }
    // A rebuild that waits for the saved index to be read already shows as one that runs.
    if (this.rebuildWanted) return { state: 'building', count: 0, has }
    if (this.failure !== null) return { state: 'failed', reason: this.failure, has }
    if (this.active) return { state: 'ready', count: this.active.size, builtAt: this.builtAt }
    return { state: 'none' }
  }

  private emitUpdate(): void {
    try {
      this.emit('update', this.status())
    } catch (e: any) {
      this.deps.log(`색인 알림 실패: ${String(e?.message ?? e)}`)
    }
  }

  start(): Promise<void> {
    if (!this.started) {
      // Changes that arrive before the saved index is read are kept: they go on it, or the first build replays them.
      this.loading = true
      this.queueing = true
      this.queued = []
      this.started = this.load().catch((e: any) => {
        this.loading = false
        // The failure is shown instead; the button works again from here.
        this.rebuildWanted = false
        if (!this.building) {
          this.queueing = false
          this.queued = []
        }
        this.fail(e)
      })
      if (!this.timer) {
        this.timer = setInterval(() => void this.tick(), TICK_MS)
        this.timer.unref?.()
      }
    }
    return this.started
  }

  /** Reads the saved index when it is this vault's; otherwise the first build begins (it runs on, unawaited). */
  private async load(): Promise<void> {
    const gen = this.generation
    const identity = await vaultIdentity(this.deps.rc(), this.deps.vaultRemote())
    if (gen !== this.generation || this.stopRequested) return
    let loaded: Awaited<ReturnType<typeof loadIndex>> = null
    try {
      loaded = await loadIndex(this.deps.dir, identity)
    } catch (e: any) {
      // A real I/O error: the file is as good as broken.
      this.deps.log(`색인 파일을 읽지 못해 새로 만듭니다: ${String(e?.message ?? e)}`)
    }
    if (gen !== this.generation || this.stopRequested) return
    if (loaded) {
      this.identity = identity
      this.active = loaded.index
      this.builtAt = loaded.head.builtAt
      this.dirty = false
      // What changed while the file was read goes on the loaded index (nothing awaits between here and the end).
      for (const q of this.queued) loaded.index.apply(q.c, q.at)
      if (this.queued.length > 0) this.dirty = true
      this.queued = []
      this.queueing = false
      this.loading = false
      // A rebuild asked for meanwhile begins now (its own update tells the windows); otherwise the index is ready.
      if (this.rebuildWanted) {
        this.rebuildWanted = false
        this.startBuild()
      } else this.emitUpdate()
      return
    }
    // Absent, another vault's, or broken: whatever is there goes.
    await this.deleteFiles()
    if (gen !== this.generation || this.stopRequested) return
    // The first build takes over the queue: its journal replays what changed so far. It is also the rebuild that may
    // have been asked for meanwhile.
    this.loading = false
    this.rebuildWanted = false
    this.startBuild()
  }

  private async deleteFiles(): Promise<void> {
    const file = path.join(this.deps.dir, INDEX_FILE)
    for (const f of [file, file + '.tmp']) await fs.promises.rm(f, { recursive: true, force: true }).catch(() => undefined)
  }

  /** [색인 새로 고침]. While the saved index is still being read it is remembered and begins when the reading ends. */
  rebuild(): IndexStatus {
    if (this.loading && !this.building) {
      if (!this.rebuildWanted) {
        this.rebuildWanted = true
        this.emitUpdate()
      }
    } else this.startBuild()
    return this.status()
  }

  private startBuild(): void {
    // Not while a build runs or the saved index is still being read.
    if (this.building || this.loading) return
    this.building = true
    this.buildCount = 0
    this.queueing = true
    // `queued` is empty here, except for changes made before the saved index could be read: those stay.
    this.failure = null
    this.lastBuildAt = this.now()
    const gen = this.generation
    this.buildPromise = this.runBuild(gen).finally(() => {
      this.buildPromise = null
    })
    this.emitUpdate()
  }

  private async runBuild(gen: number): Promise<void> {
    const startedAt = this.now()
    try {
      const rc = this.deps.rc()
      const remote = this.deps.vaultRemote()
      const identity = await vaultIdentity(rc, remote)
      const next = new NameIndex()
      const put = (it: RcItem, folder: string): void => {
        const name = it.Name ?? lastPiece(it.Path ?? '')
        // v13.19: lightweight copies belong to their original; they are never items of the search index.
        if (isCompanionName(name)) return
        const isDir = !!it.IsDir
        next.put(
          it.Path ?? joinPath(folder, name),
          { name, isDir, size: isDir ? 0 : Math.max(0, it.Size ?? 0), modTime: it.ModTime ?? '' },
          startedAt
        )
      }
      this.checkStop(gen)
      const top = await rc<{ list: RcItem[] }>('operations/list', { fs: `${remote}:`, remote: '', opt: { noMimeType: true } })
      this.checkStop(gen)
      const folders: string[] = []
      let n = 0
      for (const it of top.list ?? []) {
        put(it, '')
        if (it.IsDir) folders.push(it.Path ?? it.Name ?? '')
        if (++n % INGEST_CHUNK === 0) await this.turn(gen)
      }
      this.buildCount = next.size
      this.emitUpdate()
      for (const folder of folders) {
        this.checkStop(gen)
        const job = await rc<{ jobid: number }>('operations/list', {
          fs: `${remote}:`,
          remote: folder,
          opt: { recurse: true, noMimeType: true },
          _config: { UseListR: true },
          _async: true
        })
        const st = await waitJob(rc, job.jobid, {
          pollMs: this.deps.pollMs ?? 500,
          shouldStop: () => this.stopRequested || gen !== this.generation
        })
        if (st.stopped) throw new Stopped()
        if (!st.success) {
          // Renamed, moved or deleted since the top was listed: gone from here (the journal puts a moved one at its new place), not a failed build.
          if (/directory not found/i.test(st.error ?? '')) {
            next.remove(folder)
            continue
          }
          throw new Error(st.error || 'rclone 목록 읽기 실패')
        }
        let k = 0
        for (const it of (st.output?.list as RcItem[] | undefined) ?? []) {
          put(it, folder)
          if (++k % INGEST_CHUNK === 0) await this.turn(gen)
        }
        this.buildCount = next.size
        this.emitUpdate()
      }
      this.checkStop(gen)
      // What the app changed meanwhile goes on top of what was read, then the new index replaces the old one.
      // The journal may grow while it is replayed (changes arrive between chunks): the loop reads its length afresh, and
      // nothing awaits between its end and the swap, so no change is missed.
      for (let i = 0; i < this.queued.length; i++) {
        const { c, at } = this.queued[i]
        // Moved out of a folder not read yet into one already read: neither listing showed it, so its new place is read again.
        if (c.kind === 'move' && !next.entry(c.from) && !next.hasFolder(c.from)) this.refreshSubtree(c.to, c.isDir)
        next.apply(c, at)
        if ((i + 1) % INGEST_CHUNK === 0) await this.turn(gen)
      }
      this.queued = []
      this.queueing = false
      this.active = next
      this.identity = identity
      this.builtAt = this.now()
      this.dirty = true
      // A save that fails is logged and tried again at the next tick: the index itself is good.
      await this.saveNow().catch(() => undefined)
      this.building = false
      this.emitUpdate()
    } catch (e: any) {
      this.queueing = false
      this.queued = []
      this.building = false
      if (e instanceof Stopped || gen !== this.generation) {
        // A build that was cut short leaves nothing behind (the old index, if any, stays as it was).
        if (gen === this.generation) this.emitUpdate()
        return
      }
      this.fail(e)
    }
  }

  /** A turn for the rest of the app; a stop or forget that came meanwhile ends the build. */
  private async turn(gen: number): Promise<void> {
    await (this.deps.yieldTurn ?? nextTurn)()
    this.checkStop(gen)
  }

  private checkStop(gen: number): void {
    if (this.stopRequested || gen !== this.generation) throw new Stopped()
  }

  private fail(e: any): void {
    const first = String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 200)
    this.failure = first
    this.failedAt = this.now()
    this.deps.log(`색인 만들기 실패: ${first}`)
    this.emitUpdate()
  }

  /** The app changed the vault. */
  changed(c: VaultChange): void {
    const at = this.now()
    if (c.kind === 'add') {
      // Back again (restored, uploaded over a delete): the delete no longer speaks for it or what is below it.
      this.removed.forget(c.entry.path)
      this.made.set(c.entry.path, at)
    } else if (c.kind === 'move') {
      this.removed.forget(c.to)
      this.made.set(c.to, at)
      this.removed.set(c.from, at)
    } else this.removed.set(c.path, at)
    this.absorb(c, at)
  }

  private absorb(c: VaultChange, at: number): void {
    if (this.active) {
      this.active.apply(c, at)
      this.dirty = true
    }
    if (this.queueing) this.queued.push({ c, at })
  }

  fitFolder(dir: string, listing: readonly DirEntry[], startedAt: number): void {
    const ix = this.active
    if (!ix) return
    const now = this.now()
    // A listing that lags behind a delete must not bring the deleted item back: what the app removed lately is left out.
    const fresh = listing.filter((e) => !this.removed.covers(e.path, now))
    ix.fitFolder(dir, fresh, startedAt, now, (p) => this.made.covers(p, now))
    this.dirty = true
  }

  /** A little later: a folder -> its recursive list, a file -> its folder's list. Only puts. */
  refreshSubtree(p: string, isDir: boolean): void {
    // A refresh is keyed by the folder it lists (a file -> its parent, non-recursive; a folder -> itself, recursive).
    const where = isDir ? p : parentOf(p)
    const waiting = this.pendingRefresh.get(where)
    if (waiting) {
      // The same list is already due: a recursive one replaces a non-recursive one, a file joins the files wanted.
      if (isDir) waiting.recursive = true
      else waiting.wanted.add(p)
      return
    }
    const timer = setTimeout(() => {
      this.pendingRefresh.delete(where)
      this.refreshQueue.push({ where, recursive: job.recursive, wanted: job.wanted })
      this.pumpRefresh()
    }, REFRESH_DELAY_MS)
    timer.unref?.()
    const job: PendingRefresh = { where, recursive: isDir, wanted: new Set(isDir ? [] : [p]), timer }
    this.pendingRefresh.set(where, job)
  }

  /** Starts the waiting refreshes, at most REFRESH_PARALLEL at a time. */
  private pumpRefresh(): void {
    while (this.refreshRunning < REFRESH_PARALLEL && this.refreshQueue.length > 0) {
      const job = this.refreshQueue.shift()!
      this.refreshRunning++
      this.refresh(job.where, job.recursive, job.wanted)
        .catch((e: any) => this.deps.log(`색인 고치기 실패: ${String(e?.message ?? e)}`))
        .finally(() => {
          this.refreshRunning--
          this.pumpRefresh()
        })
    }
  }

  private async refresh(where: string, recursive: boolean, wanted: ReadonlySet<string>): Promise<void> {
    if (!this.active && !this.queueing) return
    const gen = this.generation
    const remote = this.deps.vaultRemote()
    const r = await this.deps.rc()<{ list: RcItem[] }>('operations/list', {
      fs: `${remote}:`,
      remote: where,
      opt: recursive ? { recurse: true, noMimeType: true } : { noMimeType: true },
      ...(recursive ? { _config: { UseListR: true } } : {})
    })
    if (gen !== this.generation) return
    const at = this.now()
    let n = 0
    for (const it of r.list ?? []) {
      // A turn for the rest of the app between chunks; a forget meanwhile ends it.
      if (++n % INGEST_CHUNK === 0) {
        await (this.deps.yieldTurn ?? nextTurn)()
        if (gen !== this.generation) return
      }
      const name = it.Name ?? lastPiece(it.Path ?? '')
      if (isCompanionName(name)) continue
      const full = it.Path ?? joinPath(where, name)
      // A file listed in the folder of the ones that were uploaded is not what this refresh is for.
      if (!recursive && !wanted.has(full)) continue
      // What the app removed since then is not put back by a list that may be older than the delete.
      if (this.removed.covers(full, at)) continue
      const isD = !!it.IsDir
      this.absorb(
        {
          kind: 'add',
          entry: { name, path: full, isDir: isD, size: isD ? 0 : Math.max(0, it.Size ?? 0), modTime: it.ModTime ?? '' }
        },
        at
      )
    }
  }

  /** The first pictures and videos of each folder (at most `max`; a folder with none of its own takes them from its subfolders, two levels deep); a folder with none, and every folder while there is no index, is left out. */
  previews(paths: readonly string[], max: number): FolderPreview[] {
    const ix = this.active
    if (!ix) return []
    const out: FolderPreview[] = []
    for (const p of paths) {
      const items = ix.previewDeep(p, max)
      if (items.length > 0) out.push({ path: p, items })
    }
    return out
  }

  /**
   * v13.5 P2: the properties window's numbers: what the index knows of each path ('' = the top), the combined count of
   * them all (NameIndex.totals), and the index's state (null totals while there is none). No Drive call.
   */
  properties(paths: readonly string[]): PropertiesView {
    const ix = this.active
    const items: PropertiesView['items'] = {}
    for (const p of paths) {
      if (!ix) items[p] = null
      else if (p === '') items[p] = { isDir: true, size: 0, modTime: '' }
      else {
        const e = ix.entry(p)
        items[p] = e ? { isDir: e.isDir, size: e.size, modTime: e.modTime } : ix.hasFolder(p) ? { isDir: true, size: 0, modTime: '' } : null
      }
    }
    return { index: this.status(), items, totals: ix ? ix.totals(paths) : null }
  }

  /** What the index knows of each path: its size and date, or null when it holds no such item. `known` false: no index. */
  info(paths: readonly string[]): FavoriteInfo {
    const ix = this.active
    const items: FavoriteInfo['items'] = {}
    if (!ix) return { known: false, items }
    for (const p of paths) {
      const e = ix.entry(p)
      items[p] = e ? { size: e.size, modTime: e.modTime } : null
    }
    return { known: true, items }
  }

  /** v13.10 A: `under` keeps the search inside that vault folder ('' : the whole vault). */
  search(query: string, under = ''): SearchResult {
    const ix = this.active
    if (!ix) return { ready: false, total: 0, hits: [] }
    const pending = this.deps.pending()
    let hidden: (p: string) => boolean = () => false
    if (pending.length > 0) {
      const all = new Set<string>()
      const dirs = new Set<string>()
      for (const d of pending) {
        all.add(d.path)
        if (d.isDir) dirs.add(d.path)
      }
      hidden = (p) => {
        if (all.has(p)) return true
        for (let q = parentOf(p); q !== ''; q = parentOf(q)) if (dirs.has(q)) return true
        return false
      }
    }
    return { ready: true, ...ix.search(query, hidden, under) }
  }

  /** One check: saves a changed index; starts the daily rebuild when it is due and the transfers rest. */
  async tick(): Promise<void> {
    try {
      await this.saveNow()
    } catch (e: any) {
      this.deps.log(`색인 저장 실패: ${String(e?.message ?? e)}`)
    }
    try {
      if (!this.started || this.building || this.loading || this.stopRequested) return
      if (this.active === null && this.failure !== null) {
        // No usable index and the last build failed: try again 30 minutes after the failure, not a day.
        if (this.now() - this.failedAt < FIRST_RETRY_MS) return
        if (!this.deps.transfersIdle()) return
        this.startBuild()
        return
      }
      if (this.now() - Math.max(this.builtAt, this.lastBuildAt) <= DAILY_MS) return
      if (!this.deps.transfersIdle()) return
      this.startBuild()
    } catch (e: any) {
      this.deps.log(`색인 하루 한 번 확인 실패: ${String(e?.message ?? e)}`)
    }
  }

  /** Saves the index when it changed; saves never overlap. */
  private saveNow(): Promise<void> {
    const run = this.saving.then(async () => {
      const ix = this.active
      if (!ix || !this.dirty) return
      this.dirty = false
      try {
        await saveIndex(this.deps.dir, { identity: this.identity, builtAt: this.builtAt }, ix)
      } catch (e: any) {
        // Tried again at the next tick.
        this.dirty = true
        this.deps.log(`색인 저장 실패: ${String(e?.message ?? e)}`)
        throw e
      }
    })
    this.saving = run.catch(() => undefined)
    return run
  }

  private clearTimers(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const j of this.pendingRefresh.values()) clearTimeout(j.timer)
    this.pendingRefresh.clear()
    this.refreshQueue = []
  }

  /** The vault was reset: stop, empty, delete the file. */
  async forget(): Promise<void> {
    this.generation++
    this.stopRequested = true
    this.clearTimers()
    await this.started?.catch(() => undefined)
    await this.buildPromise?.catch(() => undefined)
    await this.saving
    this.active = null
    this.builtAt = 0
    this.dirty = false
    this.building = false
    this.loading = false
    this.rebuildWanted = false
    this.queueing = false
    this.queued = []
    this.failure = null
    this.failedAt = 0
    this.lastBuildAt = 0
    this.made.clear()
    this.removed.clear()
    this.started = null
    this.stopRequested = false
    await this.deleteFiles()
    this.emitUpdate()
  }

  /** Quit: a build stops (its job too; the first build leaves nothing), a changed index is saved. */
  async stop(): Promise<void> {
    this.stopRequested = true
    this.clearTimers()
    await this.started?.catch(() => undefined)
    await this.buildPromise?.catch(() => undefined)
    try {
      await this.saveNow()
    } catch {
      /* logged */
    }
  }
}
