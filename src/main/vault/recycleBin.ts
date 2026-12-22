// The bin (v13 bundle C): what is in the vault's trash on Google Drive as one flat list, restored and deleted for good
// BY FILE ID through the Drive API (drive/api.ts) — rclone can not name one of two items of the same name (item 12).
//
// The guard: no item is changed or deleted unless a look made right before (the item and every folder above it, each
// asked from Drive by id) proves it is in the trash, inside the vault folder, and not the vault folder or a folder above
// it (recycleBinRules.ts writeRefusal). A look that fails or proves nothing writes nothing. `files.emptyTrash` is never
// called: emptying is deleting the lines the caller names, one by one, each behind the same guard.
//
// No electron import; everything it touches comes in through RecycleBinDeps. Log lines carry numbers and codes only.
import { EventEmitter } from 'node:events'
import type { RcCaller } from '../rclone/client'
import { DriveApi, DriveError, DriveStopped, FOLDER_MIME, isDriveId, type DriveFile } from '../drive/api'
import type { BinDeleteResult, BinLine, BinListing, BinProgress, BinRestoreResult, BinRestored, BinRunning } from '../../shared/recycleBin'
import { BinNames } from './recycleBinNames'
import { nameKey, placeOf, plainSize, restoredName, writeRefusal, type Chain, type FolderFact, type WriteRefusal } from './recycleBinRules'

export const BIN_ERROR = {
  noVault: '보관함 폴더를 Google Drive에서 찾지 못했습니다.',
  unsupported: '이 보관함 구성에서는 휴지통을 쓸 수 없습니다.',
  badRequest: '고른 항목이 올바르지 않습니다. 목록을 새로 고친 뒤 다시 해 주세요.',
  tooMany: '한 번에 20,000개까지만 할 수 있습니다. 항목을 나누어 골라 다시 해 주세요.',
  running: '휴지통 작업이 이미 진행 중입니다. 끝난 뒤에 다시 해 주세요.',
  outside: '보관함의 휴지통에 있는 항목이 아니어서 건드리지 않았습니다.',
  notTrashed: '휴지통에 있는 항목이 아닙니다. 목록을 새로 고쳐 주세요.',
  gone: '이미 휴지통에 없는 항목입니다. 목록을 새로 고쳐 주세요.',
  parentTrashed: '원래 폴더가 휴지통에 있습니다. 그 폴더를 먼저 복원해 주세요.',
  settling: 'Google Drive가 아직 폴더를 복원하는 중입니다. 잠시 뒤에 다시 해 주세요.',
  movedAway: '복원하는 사이에 원래 폴더가 휴지통으로 들어가 항목이 Google Drive 맨 위로 옮겨졌습니다. Google Drive에서 확인해 주세요.',
  notVerified: '삭제를 확인하지 못했습니다. 목록을 새로 고쳐 확인해 주세요.',
  stopped: '작업을 멈췄습니다.',
  failed: '휴지통 작업을 하지 못했습니다. 잠시 뒤에 다시 해 주세요.'
} as const

export type BinErrorKind = keyof typeof BIN_ERROR

/** An error whose message is one of BIN_ERROR: fit for the screen and the log as it is. */
export class BinError extends Error {
  constructor(public kind: BinErrorKind) {
    super(BIN_ERROR[kind])
    this.name = 'BinError'
  }
}

/** What may reach the screen: the bin's and the Drive calls' own fixed sentences; anything else becomes one fixed sentence. */
export function binScreenError(e: unknown): Error {
  return e instanceof BinError || e instanceof DriveError ? e : new BinError('failed')
}

export type BinVault = { vaultRemote: string; rootId: string }

export type RecycleBinDeps = {
  api: DriveApi
  rc: () => RcCaller
  /** The vault remote and the Drive id of the vault folder, read anew for every list and run. */
  vault: () => Promise<BinVault>
  /** Why the item at this vault path may not be restored / deleted now, or null. Asked right before each item is changed. */
  refusal?: (vaultPath: string, what: 'restore' | 'delete') => string | null
  /** When the app itself put this id in the trash (epoch ms), if it knows: Google gives no time on My Drive. */
  deletedAt?: (id: string) => number | undefined
  /** A line came back (its vault path as it is now). */
  onRestored?: (r: BinRestored) => void
  /** A line is gone for good. */
  onDeleted?: (r: { id: string; path: string; isDir: boolean }) => void
  appLog?: (line: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** More unknown folders than this are read in one pass over all folders instead of one by one (default 150). */
  lookupLimit?: number
  /** Looks, `settleMs` apart, while Google is still taking what is under a restored folder out of the trash (default 10 × 1.5 s). */
  settleTries?: number
  settleMs?: number
  /** Looks that leave it to Google to bring back what is under a restored folder, before the bin does it itself (default 3). */
  graceTries?: number
}

type Candidate = { file: DriveFile; at: number | null }
type Nested = { id: string; parent: string | null; depth: number }
type Scan = { listing: BinListing; nested: Map<string, Nested[]>; known: Map<string, FolderFact | null> }
type VaultFacts = { vaultRemote: string; id: string; above: Set<string> }
type Outcome<T> = { ok: T } | { fail: string } | { gone: true }

const AT_ONCE = 3
const MOST = 20000
const DEEPEST = 60
const PROOF_AGE_MS = 3000
/** For this long a listing is checked against a look at the item itself for what the bin has just changed: Google's search lags by seconds. */
const DOUBT_MS = 3 * 60 * 1000

const factOf = (f: DriveFile | null): FolderFact | null =>
  // `trashed` here means put in the trash ITSELF: Google flags what is under a folder late, in both directions.
  f === null || !f.isFolder || f.parents.length > 1 ? null : { parent: f.parents[0] ?? null, name: f.name, trashed: f.explicitlyTrashed, explicit: f.explicitlyTrashed }

async function pool<T>(items: readonly T[], width: number, work: (item: T, index: number) => Promise<void>, more: () => boolean = () => true): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length && more()) {
      const i = next++
      await work(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
}

export class RecycleBin extends EventEmitter {
  private run: BinRunning | null = null
  private runEnd: Promise<void> | null = null
  private stopAsked = false
  private names: { remote: string; names: BinNames } | null = null
  /** What this bin restored or deleted, and when. */
  private touched = new Map<string, number>()
  /**
   * Folders this bin took out of the trash, and when. Google brings back what is under such a folder only afterwards,
   * one by one, and until then still answers "in the trash" for it — by itself too, when it was deleted separately.
   * For DOUBT_MS nothing under such a folder is deleted for good (review S2).
   */
  private cameBack = new Map<string, number>()

  constructor(private deps: RecycleBinDeps) {
    super()
  }

  running(): BinRunning | null {
    return this.run ? { ...this.run } : null
  }

  /** Lets the items under way end and starts no further one. Resolves when the run has ended. */
  async stop(): Promise<void> {
    if (!this.run) return
    this.stopAsked = true
    await this.runEnd
  }

  // ---- reading ----

  /** Everything in the vault's trash, one line per thing that was deleted. */
  async list(o: { signal?: AbortSignal; onProgress?: (p: BinProgress) => void } = {}): Promise<BinListing> {
    try {
      const vault = await this.vaultFacts(o.signal)
      const scan = await this.scan(vault, o.signal, o.onProgress)
      const l = scan.listing
      this.log(`bin list: lines ${l.lines.length}, scanned ${l.scanned}, pages ${l.pages}, ms ${l.ms}`)
      return l
    } catch (e) {
      this.log(`bin list: failed (${codeOf(e)})`)
      throw binScreenError(e)
    }
  }

  private namesOf(vaultRemote: string): BinNames {
    if (this.names?.remote !== vaultRemote) this.names = { remote: vaultRemote, names: new BinNames(this.deps.rc, vaultRemote) }
    return this.names.names
  }

  /** The vault folder as Drive has it now, and the ids of the folders above it. */
  private async vaultFacts(signal?: AbortSignal): Promise<VaultFacts> {
    let v: BinVault
    try {
      v = await this.deps.vault()
    } catch (e) {
      throw e instanceof BinError ? e : new BinError('noVault')
    }
    if (!isDriveId(v.rootId)) throw new BinError('noVault')
    const root = await this.deps.api.get(v.rootId, { signal })
    if (root === null || !root.isFolder || root.trashed || root.parents.length > 1) throw new BinError('noVault')
    const above = new Set<string>()
    let cur: string | undefined = root.parents[0]
    for (let depth = 0; cur !== undefined && depth < DEEPEST; depth++) {
      if (above.has(cur) || cur === v.rootId) throw new BinError('noVault')
      above.add(cur)
      const f: DriveFile | null = await this.deps.api.get(cur, { signal })
      cur = f?.parents[0]
    }
    return { vaultRemote: v.vaultRemote, id: v.rootId, above }
  }

  private async scan(vault: VaultFacts, signal?: AbortSignal, onProgress?: (p: BinProgress) => void): Promise<Scan> {
    const api = this.deps.api
    const now = this.deps.now ?? Date.now
    const started = now()
    const stopped = (): void => {
      if (signal?.aborted) throw new DriveStopped()
    }
    const candidates: Candidate[] = []
    const known = new Map<string, FolderFact | null>()
    let scanned = 0
    let pages = 0
    // Only what was put in the trash itself; the whole trash (filtered here) where Google does not take that term.
    let q = 'explicitlyTrashed = true'
    let pageToken: string | undefined
    for (;;) {
      stopped()
      let page: { files: DriveFile[]; nextPageToken?: string }
      try {
        page = await api.list({ q, pageToken }, { signal })
      } catch (e) {
        if (e instanceof DriveError && e.kind === 'badRequest' && pages === 0 && q !== 'trashed = true') {
          q = 'trashed = true'
          continue
        }
        throw e
      }
      pages++
      scanned += page.files.length
      for (const f of page.files) {
        if (!f.explicitlyTrashed || !f.trashed || f.parents.length !== 1 || f.id === vault.id || vault.above.has(f.id)) continue
        candidates.push({ file: f, at: f.trashedAt ?? this.deps.deletedAt?.(f.id) ?? null })
        if (f.isFolder) known.set(f.id, factOf(f))
      }
      onProgress?.({ scanned, lines: candidates.length })
      pageToken = page.nextPageToken
      if (pageToken === undefined) break
    }

    // What this bin has just restored or deleted may still be listed as it was: a look at the item itself decides.
    for (const [id, at] of this.touched) if (now() - at > DOUBT_MS) this.touched.delete(id)
    const doubted = candidates.filter((c) => this.touched.has(c.file.id))
    if (doubted.length > 0) {
      const stale = new Set<string>()
      await pool(doubted, 6, async (c) => {
        const f = await api.get(c.file.id, { signal })
        if (f === null || !f.trashed || !f.explicitlyTrashed) stale.add(c.file.id)
        else this.touched.delete(c.file.id)
      })
      for (let i = candidates.length - 1; i >= 0; i--) if (stale.has(candidates[i].file.id)) candidates.splice(i, 1)
    }

    // The folders above each one, up to the vault folder (or to where it shows that it is not the vault's).
    const limit = this.deps.lookupLimit ?? 150
    let allRead = false
    for (let round = 0; round < DEEPEST * 2; round++) {
      stopped()
      const missing = new Set<string>()
      for (const c of candidates) {
        const p = placeOf(c.file.parents[0], vault.id, known)
        if ('missing' in p) missing.add(p.missing)
      }
      if (missing.size === 0) break
      if (!allRead && missing.size > limit) {
        allRead = true
        let token: string | undefined
        do {
          stopped()
          const page = await api.list({ q: `mimeType = '${FOLDER_MIME}'`, pageToken: token }, { signal })
          pages++
          for (const f of page.files) if (!known.has(f.id)) known.set(f.id, factOf(f))
          token = page.nextPageToken
        } while (token !== undefined)
        continue
      }
      await pool([...missing], 6, async (id) => {
        known.set(id, isDriveId(id) ? factOf(await api.get(id, { signal })) : null)
      })
    }

    const stored = new Set<string>()
    const placed: { c: Candidate; top: string | null; names: string[] }[] = []
    for (const c of candidates) {
      const p = placeOf(c.file.parents[0], vault.id, known)
      if (!('inVault' in p) || !p.inVault) continue
      placed.push({ c, top: p.top, names: p.names })
      stored.add(c.file.name)
      for (const n of p.names) stored.add(n)
    }
    stopped()
    const plain = await this.namesOf(vault.vaultRemote).decode(stored)
    const lines: BinLine[] = []
    const nested = new Map<string, Nested[]>()
    for (const { c, top, names } of placed) {
      const f = c.file
      if (top !== null) {
        const list = nested.get(top) ?? []
        list.push({ id: f.id, parent: f.parents[0] ?? null, depth: names.length })
        nested.set(top, list)
        continue
      }
      const name = plain.get(f.name) ?? null
      const folders = names.map((n) => plain.get(n) ?? null)
      if (name === null || folders.some((n) => n === null)) continue
      lines.push({ id: f.id, name, isDir: f.isFolder, folder: folders.join('/'), deletedAt: c.at, size: f.isFolder ? null : plainSize(f.size), nested: 0 })
    }
    for (const l of lines) l.nested = nested.get(l.id)?.length ?? 0
    return { listing: { lines, scanned, pages, ms: now() - started }, nested, known }
  }

  // ---- the guard ----

  /** The item and every folder above it, each asked from Drive now. */
  private async chainOf(id: string, vault: VaultFacts): Promise<Chain> {
    const api = this.deps.api
    const item = await api.get(id)
    const above: DriveFile[] = []
    if (item === null) return { item, above, reachedVault: false }
    let cur: DriveFile = item
    for (let depth = 0; depth < DEEPEST; depth++) {
      const parent = cur.parents.length === 1 ? cur.parents[0] : undefined
      if (parent === undefined || !isDriveId(parent) || vault.above.has(parent)) break
      const f = await api.get(parent)
      if (f === null) break
      above.push(f)
      if (f.id === vault.id) return { item, above, reachedVault: true }
      cur = f
    }
    return { item, above, reachedVault: false }
  }

  private refusalText(why: WriteRefusal): string {
    this.log(`bin: an item was not touched (${why})`)
    return BIN_ERROR[why === 'protected' ? 'outside' : why]
  }

  /** The vault's names of the folders from the top down to the item's parent, and the item's own; null when one is not the vault's. */
  private async plainOf(chain: Chain, vault: VaultFacts): Promise<{ folder: string; name: string } | null> {
    const item = chain.item
    if (item === null) return null
    const folders = chain.above.slice(0, -1).map((f) => f.name).reverse()
    const plain = await this.namesOf(vault.vaultRemote).decode([item.name, ...folders])
    const name = plain.get(item.name) ?? null
    const names = folders.map((n) => plain.get(n) ?? null)
    if (name === null || names.some((n) => n === null)) return null
    return { folder: names.join('/'), name }
  }

  private asked(path: string, what: 'restore' | 'delete'): string | null {
    return this.deps.refusal ? this.deps.refusal(path, what) : null
  }

  // ---- runs ----

  private checked(ids: unknown): string[] {
    if (Array.isArray(ids) && ids.length > MOST) throw new BinError('tooMany')
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isDriveId) || new Set(ids).size !== ids.length) throw new BinError('badRequest')
    return [...(ids as string[])]
  }

  private async exclusive<T>(kind: BinRunning['kind'], total: number, body: (vault: VaultFacts) => Promise<T>): Promise<T> {
    if (this.run) throw new BinError('running')
    this.run = { kind, done: 0, total }
    this.stopAsked = false
    let ended: () => void = () => undefined
    this.runEnd = new Promise<void>((r) => (ended = r))
    this.tell()
    try {
      return await body(await this.vaultFacts())
    } catch (e) {
      this.log(`bin ${kind}: failed (${codeOf(e)})`)
      throw binScreenError(e)
    } finally {
      this.run = null
      this.stopAsked = false
      this.tell()
      ended()
    }
  }

  private tell(): void {
    this.emit('update', { running: this.running() })
  }

  private step(more = 0): void {
    if (!this.run) return
    this.run.total += more
    if (more === 0) this.run.done++
    this.tell()
  }

  private log(line: string): void {
    try {
      this.deps.appLog?.(line)
    } catch {
      // The log must never break a run.
    }
  }

  private failText(kind: string, e: unknown): string {
    this.log(`bin ${kind}: an item failed (${codeOf(e)})`)
    return binScreenError(e).message
  }

  /** Deletes the named lines for good. */
  deleteForGood(ids: string[]): Promise<BinDeleteResult> {
    return this.deleting('delete', ids)
  }

  /**
   * Empties the bin: deletes for good exactly the lines named (the caller passes the lines it shows), each behind the
   * guard. Never asks Drive for "everything in the trash" and never calls files.emptyTrash.
   */
  empty(ids: string[]): Promise<BinDeleteResult> {
    return this.deleting('empty', ids)
  }

  private async deleting(kind: 'delete' | 'empty', asked: string[]): Promise<BinDeleteResult> {
    const ids = this.checked(asked)
    return this.exclusive(kind, ids.length, async (vault) => {
      const out: (Outcome<true> | undefined)[] = new Array(ids.length).fill(undefined)
      await pool(
        ids,
        AT_ONCE,
        async (id, i) => {
          try {
            out[i] = await this.deleteOne(id, vault)
          } catch (e) {
            out[i] = { fail: this.failText(kind, e) }
          }
          this.step()
        },
        () => !this.stopAsked
      )
      const r: BinDeleteResult = { requested: ids.length, doneIds: [], goneIds: [], failed: 0, stopped: 0 }
      out.forEach((o, i) => {
        if (o === undefined) r.stopped++
        else if ('ok' in o) r.doneIds.push(ids[i])
        else if ('gone' in o) r.goneIds.push(ids[i])
        else {
          r.failed++
          r.reason ??= o.fail
        }
      })
      this.log(`bin ${kind}: asked ${r.requested}, deleted ${r.doneIds.length}, already gone ${r.goneIds.length}, failed ${r.failed}, not started ${r.stopped}`)
      return r
    })
  }

  /** Whether this bin took the folder out of the trash within the doubt period. */
  private justBack(id: string): boolean {
    const at = this.cameBack.get(id)
    if (at === undefined) return false
    if ((this.deps.now ?? Date.now)() - at <= DOUBT_MS) return true
    this.cameBack.delete(id)
    return false
  }

  private async deleteOne(id: string, vault: VaultFacts): Promise<Outcome<true>> {
    const chain = await this.chainOf(id, vault)
    const why = writeRefusal('delete', id, chain, vault)
    if (why === 'gone') return { gone: true }
    if (why !== null) return { fail: this.refusalText(why) }
    // Under a folder that has just come back: Google may still be taking this very item out of the trash.
    if (chain.above.some((f) => this.justBack(f.id))) return { fail: this.refusalText('settling') }
    const plain = await this.plainOf(chain, vault)
    if (plain === null || chain.item === null) return { fail: BIN_ERROR.outside }
    const path = plain.folder === '' ? plain.name : `${plain.folder}/${plain.name}`
    const refused = this.asked(path, 'delete')
    if (refused !== null) return { fail: refused }
    const how = await this.deps.api.remove(id)
    if ((await this.deps.api.get(id)) !== null) return { fail: BIN_ERROR.notVerified }
    this.touched.set(id, (this.deps.now ?? Date.now)())
    if (how === 'gone') return { gone: true }
    try {
      this.deps.onDeleted?.({ id, path, isDir: chain.item.isFolder })
    } catch {
      // The caller's own trouble: the item is gone all the same.
    }
    return { ok: true }
  }

  /** Takes the named lines out of the trash, each where it was; a folder with what was deleted separately under it in the same run. */
  async restore(asked: string[]): Promise<BinRestoreResult> {
    const ids = this.checked(asked)
    return this.exclusive('restore', ids.length, async (vault) => {
      const run: RestoreRun = { vault, taken: new Map(), scan: null }
      const out: (Outcome<BinRestored> | undefined)[] = new Array(ids.length).fill(undefined)
      await pool(
        ids,
        AT_ONCE,
        async (id, i) => {
          try {
            out[i] = await this.restoreLine(id, run)
          } catch (e) {
            out[i] = { fail: this.failText('restore', e) }
          }
          this.step()
        },
        () => !this.stopAsked
      )
      const r: BinRestoreResult = { requested: ids.length, restored: [], failed: 0, stopped: 0 }
      for (const o of out) {
        if (o === undefined) r.stopped++
        else if ('ok' in o) r.restored.push(o.ok)
        else {
          r.failed++
          r.reason ??= 'fail' in o ? o.fail : BIN_ERROR.gone
        }
      }
      const sum = (pick: (x: BinRestored) => number): number => r.restored.reduce((n, x) => n + pick(x), 0)
      this.log(`bin restore: asked ${r.requested}, restored ${r.restored.length}, came with folders ${sum((x) => x.came)}, left in the bin ${sum((x) => x.left)}, failed ${r.failed}, not started ${r.stopped}`)
      return r
    })
  }

  private async restoreLine(id: string, run: RestoreRun): Promise<Outcome<BinRestored>> {
    // A folder: what belongs to it is read BEFORE it comes back (afterwards those are lines of their own).
    const first = await this.deps.api.get(id)
    let nested: Nested[] = []
    if (first?.isFolder && first.explicitlyTrashed) {
      run.scan ??= this.scan(run.vault)
      nested = (await run.scan).nested.get(id) ?? []
    }
    const own = await this.restoreOne(id, run)
    if (!('ok' in own)) return own
    const line: BinRestored = { ...own.ok, came: 0, left: 0, renamedUnder: 0 }
    if (nested.length > 0) {
      // Measured 2026-12-09: Google itself brings back everything under a folder that comes back, within seconds and
      // whenever it was deleted. So: look until each one is settled; what Google still leaves in the trash after a
      // few looks the bin takes out itself (parents first); what is back either way is counted as back.
      const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
      const pending = new Map(nested.map((n) => [n.id, n]))
      const back = new Map<string, Nested>()
      const settled = (n: Nested, isBack: boolean): void => {
        if (!pending.delete(n.id)) return
        if (isBack) {
          line.came++
          back.set(n.id, n)
          this.touched.set(n.id, (this.deps.now ?? Date.now)())
        }
        this.step()
      }
      this.step(nested.length)
      const tries = this.deps.settleTries ?? 10
      const grace = this.deps.graceTries ?? 3
      for (let round = 0; pending.size > 0 && round <= tries && !this.stopAsked; round++) {
        await sleep(this.deps.settleMs ?? 1500)
        const levels = [...new Set([...pending.values()].map((n) => n.depth))].sort((a, b) => a - b)
        for (const level of levels) {
          await pool(
            [...pending.values()].filter((n) => n.depth === level),
            AT_ONCE,
            async (n) => {
              try {
                const now = await this.deps.api.get(n.id)
                if (now === null) return settled(n, false)
                if (!now.trashed) return settled(n, true)
                if (round < grace) return
                const chain = await this.chainOf(n.id, run.vault)
                const why = writeRefusal('restore', n.id, chain, run.vault)
                if (why === 'notTrashed') return settled(n, true)
                if (why === 'gone' || why === 'outside' || why === 'protected') return settled(n, false)
                if (why === null) settled(n, 'ok' in (await this.restoreOne(n.id, run)))
              } catch (e) {
                this.failText('restore', e)
                settled(n, false)
              }
            },
            () => !this.stopAsked
          )
        }
      }
      for (const n of [...pending.values()]) settled(n, false)
      // The doubt period counts from the last look, not from the folder's own call.
      this.cameBack.set(id, (this.deps.now ?? Date.now)())
      line.left = nested.length - line.came
      try {
        line.renamedUnder = await this.renameDoubles(back, run)
      } catch (e) {
        this.failText('restore', e)
      }
    }
    try {
      this.deps.onRestored?.(line)
    } catch {
      // The caller's own trouble: the line is back all the same.
    }
    return { ok: line }
  }

  /**
   * Google brings back what is under a restored folder under the names it had: where that leaves two live items of
   * one name in a folder, those that came back (after the first holder of the name) get the (복원) name. Each rename
   * behind its own look: the item live, inside the vault, every folder above live.
   */
  private async renameDoubles(back: ReadonlyMap<string, Nested>, run: RestoreRun): Promise<number> {
    const api = this.deps.api
    const names = this.namesOf(run.vault.vaultRemote)
    let renamed = 0
    const folders = new Set<string>()
    for (const n of back.values()) if (n.parent !== null) folders.add(n.parent)
    for (const folder of folders) {
      if (this.stopAsked) break
      // Flags of a listing lag; its names do not. Live here: not put in the trash itself, or just come back.
      const live: { id: string; name: string }[] = []
      let token: string | undefined
      do {
        const page = await api.list({ q: `'${folder}' in parents`, pageToken: token })
        for (const f of page.files) if (!f.explicitlyTrashed || back.has(f.id)) live.push({ id: f.id, name: f.name })
        token = page.nextPageToken
      } while (token !== undefined)
      const plain = await names.decode(live.map((f) => f.name))
      const holders = new Map<string, string[]>()
      // Those that never were in the trash first: they keep their names.
      for (const f of [...live.filter((x) => !back.has(x.id)), ...live.filter((x) => back.has(x.id))]) {
        const n = plain.get(f.name) ?? null
        if (n !== null) holders.set(nameKey(n), [...(holders.get(nameKey(n)) ?? []), f.id])
      }
      for (const [key, ids] of [...holders]) {
        for (const id of ids.slice(1)) {
          if (!back.has(id)) continue
          const chain = await this.chainOf(id, run.vault)
          const why = writeRefusal('rename', id, chain, run.vault)
          if (why !== null || chain.item === null || chain.above[0]?.id !== folder) {
            this.log(`bin restore: a doubled name was left (${why ?? 'moved'})`)
            continue
          }
          const was = await this.plainOf(chain, run.vault)
          if (was === null || nameKey(was.name) !== key) continue
          const name = restoredName(was.name, holders.keys())
          const path = was.folder === '' ? name : `${was.folder}/${name}`
          if (this.asked(path, 'restore') !== null) continue
          holders.set(nameKey(name), [id])
          await api.update(id, { name: await names.encode(name) })
          renamed++
        }
      }
    }
    if (renamed > 0) this.log(`bin restore: doubled names given a new name ${renamed}`)
    return renamed
  }

  /** One item out of the trash, where it was; under a new name when its own is taken there. */
  private async restoreOne(id: string, run: RestoreRun): Promise<Outcome<Omit<BinRestored, 'came' | 'left' | 'renamedUnder'>>> {
    const api = this.deps.api
    const now = this.deps.now ?? Date.now
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const prove = async (): Promise<{ chain: Chain; why: WriteRefusal | null; at: number }> => {
      const tries = this.deps.settleTries ?? 10
      for (let n = 0; ; n++) {
        const chain = await this.chainOf(id, run.vault)
        const why = writeRefusal('restore', id, chain, run.vault)
        if (why !== 'settling' || n >= tries) return { chain, why, at: now() }
        await sleep(this.deps.settleMs ?? 1500)
      }
    }
    let proof = await prove()
    if (proof.why === 'gone') return { gone: true }
    if (proof.why !== null) return { fail: this.refusalText(proof.why) }
    const item = proof.chain.item
    const plain = await this.plainOf(proof.chain, run.vault)
    if (item === null || plain === null) return { fail: BIN_ERROR.outside }
    const pathOf = (name: string): string => (plain.folder === '' ? name : `${plain.folder}/${name}`)
    let refused = this.asked(pathOf(plain.name), 'restore')
    if (refused !== null) return { fail: refused }

    const parent = proof.chain.above[0].id
    const taken = await this.takenIn(parent, run)
    // In use: by another item — a listing may still show this one itself as live.
    const inUse = (key: string): boolean => [...(taken.get(key) ?? [])].some((other) => other !== id)
    let name = plain.name
    if (inUse(nameKey(name))) name = restoredName(name, [...taken.keys()].filter(inUse))
    taken.set(nameKey(name), (taken.get(nameKey(name)) ?? new Set()).add(id))
    const renamed = name !== plain.name
    let stored: string | undefined
    if (renamed) {
      refused = this.asked(pathOf(name), 'restore')
      if (refused !== null) return { fail: refused }
      stored = await this.namesOf(run.vault.vaultRemote).encode(name)
    }

    // The look must be of this moment: a folder above that went to the trash since would make Drive move the item away.
    if (now() - proof.at > PROOF_AGE_MS) {
      proof = await prove()
      if (proof.why === 'gone') return { gone: true }
      if (proof.why !== null) return { fail: this.refusalText(proof.why) }
      if (proof.chain.above[0].id !== parent) return { fail: BIN_ERROR.outside }
    }
    let after = await api.update(id, stored === undefined ? { trashed: false } : { trashed: false, name: stored })
    // An answer that names no folder says nothing about where the item is: a look at the item does (review N7).
    if (after.parents.length === 0) after = (await api.get(id)) ?? after
    if (after.parents.length !== 1 || after.parents[0] !== parent) {
      // Drive moved it (a folder above went to the trash in this very moment): back into its folder and into the trash.
      this.log('bin restore: an item was moved by Drive, putting it back')
      const from = after.parents[0]
      if (after.parents.length !== 1 || !isDriveId(from)) return { fail: BIN_ERROR.movedAway }
      try {
        const back = await api.update(id, { trashed: true, parent: { from, to: parent }, ...(renamed ? { name: item.name } : {}) })
        if (back.parents.length !== 1 || back.parents[0] !== parent || !back.trashed) return { fail: BIN_ERROR.movedAway }
      } catch (e) {
        this.log(`bin restore: putting it back failed (${codeOf(e)})`)
        return { fail: BIN_ERROR.movedAway }
      }
      return { fail: BIN_ERROR.parentTrashed }
    }
    this.touched.set(id, now())
    if (item.isFolder) this.cameBack.set(id, now())
    return { ok: { id, name, path: pathOf(name), isDir: item.isFolder, renamed } }
  }

  /** The names in use in a folder (as compared on a Windows drive), read once per run and kept up as items come back. */
  private takenIn(parent: string, run: RestoreRun): Promise<Map<string, Set<string>>> {
    let p = run.taken.get(parent)
    if (!p) {
      p = (async () => {
        // Not `trashed = false`: right after a folder came back Google still flags what is in it. What was not put in
        // the trash itself is in use.
        const live: { id: string; name: string }[] = []
        let token: string | undefined
        do {
          const page = await this.deps.api.list({ q: `'${parent}' in parents`, pageToken: token })
          for (const f of page.files) if (!f.explicitlyTrashed) live.push({ id: f.id, name: f.name })
          token = page.nextPageToken
        } while (token !== undefined)
        const plain = await this.namesOf(run.vault.vaultRemote).decode(live.map((f) => f.name))
        const byName = new Map<string, Set<string>>()
        for (const f of live) {
          const n = plain.get(f.name) ?? null
          if (n !== null) byName.set(nameKey(n), (byName.get(nameKey(n)) ?? new Set()).add(f.id))
        }
        return byName
      })()
      run.taken.set(parent, p)
    }
    return p
  }
}

type RestoreRun = { vault: VaultFacts; taken: Map<string, Promise<Map<string, Set<string>>>>; scan: Promise<Scan> | null }

/** A code for the log: never a message, which could carry a name. */
function codeOf(e: unknown): string {
  if (e instanceof DriveError) return `drive:${e.kind}`
  if (e instanceof BinError) return `bin:${e.kind}`
  return 'other'
}
