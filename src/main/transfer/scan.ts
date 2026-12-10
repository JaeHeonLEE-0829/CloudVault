// Pre-transfer scan: pairs the files being sent with what the receiving side already holds, and sorts each
// one into new / identical / conflict. Read-only: it lists and stats through rclone and, for files whose
// size matches but whose time does not, runs `rclone cryptcheck`, which reads only the vault file's header.
// That comparison is an rclone job followed file by file: files of 16 MiB and more are compared one at a
// time after the smaller ones, and the job is stopped when its batch has to stop.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { joinFs } from '../rclone/commands'
import { sleep, type JobStatus, type RcCaller } from '../rclone/client'
import { statusReader, stopJob, type Job } from '../rclone/job'
import type { PairValues, VerdictStore } from './compared'
import { pairKey } from './names'
import { cryptcheckBase } from './tempfiles'
import type { TransferBatch } from '../../shared/types'

/**
 * `rel`: '/'-separated path relative to the batch, as named on the sending side.
 * `dstRel`: where the file goes on the receiving side when that differs from `rel` — each path component
 * spelled as it already is there (a file that pairs goes exactly where its counterpart is).
 */
export type ScanFile = { rel: string; size: number; modTime: string; dstRel?: string }

/**
 * Picked items that share a parent folder. `emptyDirs`: folders without any file to create on the receiving
 * side, spelled as the receiving side already spells their parents; folders already there are left out.
 */
export type ScanGroup = { srcFs: string; dstFs: string; files: ScanFile[]; emptyDirs: string[] }

export type ScanResult = {
  groups: ScanGroup[]
  /** newFiles + identical + conflicts = every file being sent (sending-side rels). */
  newFiles: string[]
  identical: string[]
  conflicts: string[]
  /**
   * v13.7 (review M2): the part of `identical` taken as identical without a comparison (the date-only rule said 'same').
   * Absent when there is none.
   */
  assumedSame?: string[]
  /** Files seen on the receiving side, named as they are there. */
  existing: string[]
  /** Folders seen on the receiving side, named as they are there ('keepBoth' takes no new name a folder has). */
  existingDirs: string[]
  /** Picked items (by name) that are no longer on the sending side. Not counted in the totals. */
  missing: string[]
  totalFiles: number
  totalBytes: number
  /**
   * The scan stopped to ask (v13 B3): this many files have the name and size of their counterpart and another date,
   * and comparing their content is expected to take this long. Nothing of such a result is sent or counted: the batch
   * asks, and its next scan goes on by the answer.
   */
  dateOnlyAsk?: DateOnlyQuestion
}

/** The question of a long comparison: how many pairs differ in their date only, and the seconds comparing them is expected to take. */
export type DateOnlyQuestion = { count: number; seconds: number }

/**
 * What a scan may be given beside its verdicts (v13 B3).
 * `store`: the verdicts kept across batches and restarts (compared.ts): a pair found there with exactly its sizes and
 * times is not compared again; every pair the scan compares is written there.
 * `dateOnly`: asked once, when pairs are left that would have to be compared: 'compare' compares them, 'same' takes
 * them for identical without comparing (they are skipped: nothing is overwritten, nothing deleted, and no verdict is
 * kept for them), and a question makes the scan return at once with `dateOnlyAsk`. Without it: 'compare'.
 */
export type ScanExtras = {
  store?: VerdictStore
  dateOnly?: (found: { pairs: number; bytes: number }) => 'compare' | 'same' | { ask: DateOnlyQuestion }
  /**
   * v13.3 P2: the step the scan is in, with what it has counted so far (no count: nothing is known yet). 'target': the
   * receiving side's entries read; 'source': the sending side's files found. Called after every listing it makes, so
   * the caller thins it out.
   */
  stage?: (kind: 'target' | 'source', count?: number) => void
}

/**
 * One file on each side, relative to `localRoot` / `vaultRoot`, each named as it is on its side. `size`: the
 * sending side's size (only files of the same size on both sides are compared).
 */
export type ContentPair = { local: string; vault: string; size: number }

/**
 * Returns the `local` paths whose content equals the paired vault file. `onProgress` gets the number of pairs
 * compared so far, rising as files are done. Once `shouldStop` holds, the comparison is stopped and the check
 * rejects.
 */
export type ContentChecker = (
  localRoot: string,
  vaultRoot: string,
  pairs: ContentPair[],
  onProgress?: (done: number) => void,
  shouldStop?: () => boolean
) => Promise<Set<string>>

/**
 * What a content comparison found for one pair, with the four values of the two files it compared: a later scan of
 * the same batch uses it only for a pair that still has exactly these (the sizes, and the times as rclone gave them,
 * letter for letter). Anything else is compared again.
 */
export type Verdict = { localSize: number; localModTime: string; vaultSize: number; vaultModTime: string; same: boolean }

/**
 * The verdicts of a batch's latest scan, by pair (verdictKey). The queue keeps one per batch in memory (timing.ts):
 * never saved, and dropped when the batch ends.
 */
export type Verdicts = Map<string, Verdict>

/** A pair's place in Verdicts: the sending path and the receiving path it is compared with (both relative to the batch). */
const verdictKey = (sendingRel: string, receivingRel: string): string => JSON.stringify([sendingRel, receivingRel])

export { pairKey } from './names'

/** An entry of operations/list and operations/stat. */
type RcItem = { Path: string; Name: string; Size: number; ModTime: string; IsDir: boolean }

/** Files of the same size whose times differ by at most this much are the same file. */
const SAME_TIME_MS = 1000

/** Files of at least this size are compared one at a time, in a cryptcheck run after the smaller ones. */
export const ONE_AT_A_TIME_BYTES = 16 * 1024 * 1024

/** How often a content check reads its job's status and result file. */
const CHECK_POLL_MS = 1000

/** How soon a content check notices that it has to stop, between two reads of its job's status. */
const STOP_LOOK_MS = 100

/** How long a stopped content check waits for its job to end. */
const STOP_WAIT_MS = 2000

const STOPPED = '같은 파일인지 비교를 멈췄습니다.'

const trimSlashes = (p: string): string => p.replace(/^\/+|\/+$/g, '')

const toFile = (e: RcItem): ScanFile => ({ rel: e.Path, size: e.Size, modTime: e.ModTime })

async function stat(rc: RcCaller, fs: string, remote: string): Promise<RcItem | null> {
  const r = await rc<{ item: RcItem | null }>('operations/stat', { fs, remote, opt: { noMimeType: true } })
  return r.item ?? null
}

async function list(rc: RcCaller, fs: string, remote: string, recurse: boolean): Promise<RcItem[]> {
  const r = await rc<{ list?: RcItem[] }>('operations/list', { fs, remote, opt: { recurse, noMimeType: true } })
  return r.list ?? []
}

/** Finds an item by its exact name first, otherwise by the pairing rule. Linear in the number of items. */
function indexByName<T>(items: T[], nameOf: (t: T) => string): (name: string) => T | undefined {
  const exact = new Map<string, T>()
  const paired = new Map<string, T>()
  for (const t of items) {
    exact.set(nameOf(t), t)
    const key = pairKey(nameOf(t))
    if (!paired.has(key)) paired.set(key, t)
  }
  return (name) => exact.get(name) ?? paired.get(pairKey(name))
}

/** 'a/b/c' -> ['a/b', 'c']; 'c' -> ['', 'c']. */
function splitVaultPath(p: string): [string, string] {
  const clean = trimSlashes(p)
  const i = clean.lastIndexOf('/')
  return i < 0 ? ['', clean] : [clean.slice(0, i), clean.slice(i + 1)]
}

/**
 * Entries directly inside the receiving folder, or none when it does not exist yet. Whether it exists is
 * asked with operations/stat first: listing a missing folder fails and leaves an ERROR line in rclone's log.
 */
async function receivingEntries(rc: RcCaller, vaultRemote: string, batch: TransferBatch, dstFs: string): Promise<RcItem[]> {
  if (batch.direction === 'up') {
    const target = trimSlashes(batch.target)
    if (!target) return listVaultRoot(rc, dstFs)
    if (!(await stat(rc, `${vaultRemote}:`, target))?.IsDir) return []
  } else {
    const parent = path.dirname(batch.target)
    if (parent !== batch.target && !(await stat(rc, parent, path.basename(batch.target)))?.IsDir) return []
  }
  return list(rc, dstFs, '', false)
}

/**
 * The vault root has no parent to stat it from, and it does not exist before the first upload. That one
 * case is told by the listing's error.
 */
async function listVaultRoot(rc: RcCaller, fs: string): Promise<RcItem[]> {
  try {
    return await list(rc, fs, '', false)
  } catch (e) {
    if (/directory not found/i.test(String((e as Error)?.message))) return []
    throw e
  }
}

const parentOf = (rel: string): string => rel.slice(0, Math.max(rel.lastIndexOf('/'), 0))
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)
const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name)

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const values = map.get(key)
  if (values) values.push(value)
  else map.set(key, [value])
}

/**
 * Receiving-side spelling of a folder path: each component as the receiving side already has it (the exact
 * name, else the first with the same pairKey), else as sent.
 */
function folderSpeller(dirs: string[]): (rel: string) => string {
  const namesIn = new Map<string, string[]>()
  for (const d of dirs) pushTo(namesIn, parentOf(d), baseOf(d))
  const lookups = new Map<string, (name: string) => string | undefined>()
  for (const [parent, names] of namesIn) lookups.set(parent, indexByName(names, (n) => n))
  return (rel) => {
    let out = ''
    if (rel) for (const part of rel.split('/')) out = joinRel(out, lookups.get(out)?.(part) ?? part)
    return out
  }
}

/**
 * Download only: vault files beside the picks, or inside folders beside them, whose top-level name is another
 * spelling of a picked name (the vault can hold both spellings).
 */
async function otherSpellings(rc: RcCaller, srcFs: string, picked: string[]): Promise<Set<string>> {
  const pickedNames = new Set(picked)
  const keys = new Set(picked.map(pairKey))
  const out = new Set<string>()
  for (const e of await list(rc, srcFs, '', false)) {
    if (pickedNames.has(e.Path) || !keys.has(pairKey(e.Path))) continue
    if (!e.IsDir) out.add(e.Path)
    else for (const f of await list(rc, srcFs, e.Path, true)) if (!f.IsDir) out.add(f.Path)
  }
  return out
}

/** Folders of a picked folder (itself included) that hold no file at any depth. */
function emptyFolders(picked: string, entries: RcItem[]): string[] {
  const withFiles = new Set<string>()
  for (const e of entries) {
    if (e.IsDir) continue
    let p = e.Path
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/')) {
      p = p.slice(0, i)
      if (withFiles.has(p)) break
      withFiles.add(p)
    }
  }
  const dirs = [picked, ...entries.filter((e) => e.IsDir).map((e) => e.Path)]
  return dirs.filter((d) => !withFiles.has(d))
}

/**
 * `folderFs` names a vault folder (the upload's receiving folder, the download's sending folders): the app gives each
 * batch strings rclone has not seen before, so that a folder deleted and made again since is found as it is now.
 * `shouldStop` is looked at before each group and goes to the content check: once it holds, the scan rejects.
 *
 * `verdicts`: what the batch's earlier scans found by comparing content (v12.2 C). Everything is still listed and
 * stat-ed afresh; only a pair whose two sizes and two times are exactly those of its verdict is not compared again,
 * and `onChecking` counts only the pairs that are. The scan leaves in it the verdicts of the pairs it judged by
 * content, old and new: what was changed, sent or removed meanwhile is forgotten.
 */
export async function scanBatch(
  rc: RcCaller,
  vaultRemote: string,
  batch: TransferBatch,
  check: ContentChecker,
  onChecking?: (done: number, total: number) => void,
  folderFs: (path: string) => string = (p) => joinFs(vaultRemote, p),
  shouldStop?: () => boolean,
  verdicts?: Verdicts,
  extras: ScanExtras = {}
): Promise<ScanResult> {
  const up = batch.direction === 'up'
  const dstFs = up ? folderFs(trimSlashes(batch.target)) : batch.target

  const picks = new Map<string, string[]>()
  /** Download: the vault folder behind each sending string (the strings are the batch's own and say nothing lasting). */
  const vaultParents = new Map<string, string>()
  for (const source of batch.sources) {
    const [parent, name] = up ? [path.dirname(source), path.basename(source)] : splitVaultPath(source)
    const fs = up ? parent : folderFs(parent)
    if (!up) vaultParents.set(fs, parent)
    pushTo(picks, fs, name)
  }

  // Receiving side: the folder's own entries, plus the contents of every folder that pairs with a picked one
  // (the receiving side can hold two spellings of one folder name).
  extras.stage?.('target')
  const top = await receivingEntries(rc, vaultRemote, batch, dstFs)
  const received: ScanFile[] = []
  const receivedDirs: string[] = []
  const addReceived = (e: RcItem): void => {
    if (e.IsDir) receivedDirs.push(e.Path)
    else received.push(toFile(e))
  }
  const topDirsByKey = new Map<string, string[]>()
  for (const e of top) {
    addReceived(e)
    if (e.IsDir) pushTo(topDirsByKey, pairKey(e.Path), e.Path)
  }
  const listedDirs = new Set<string>()
  const targetCount = (): number => received.length + receivedDirs.length
  /** Files found on the sending side so far. */
  let found = 0
  // A step is announced when its work starts (no count yet: the row shows the seconds) and given its count after.
  extras.stage?.('target', targetCount() || undefined)

  const scanned: { group: ScanGroup; picked: string[]; empty: string[] }[] = []
  const missing: string[] = []
  for (const [srcFs, names] of picks) {
    // A scan that has to stop starts no further group.
    if (shouldStop?.()) throw new Error(STOPPED)
    const group: ScanGroup = { srcFs, dstFs, files: [], emptyDirs: [] }
    const s = { group, picked: [] as string[], empty: [] as string[] }
    for (const name of names) {
      extras.stage?.('source', found || undefined)
      const item = await stat(rc, srcFs, name)
      if (!item) {
        missing.push(name)
        continue
      }
      s.picked.push(name)
      if (!item.IsDir) {
        s.group.files.push(toFile(item))
        extras.stage?.('source', ++found)
        continue
      }
      // Loops rather than push(...list): a folder can hold more files than a call takes arguments.
      const entries = await list(rc, srcFs, name, true)
      for (const e of entries) if (!e.IsDir) s.group.files.push(toFile(e))
      for (const e of entries) if (!e.IsDir) found++
      extras.stage?.('source', found)
      for (const d of emptyFolders(name, entries)) s.empty.push(d)
      for (const peer of topDirsByKey.get(pairKey(name)) ?? []) {
        if (listedDirs.has(peer)) continue
        listedDirs.add(peer)
        extras.stage?.('target', targetCount() || undefined)
        for (const e of await list(rc, dstFs, peer, true)) addReceived(e)
        extras.stage?.('target', targetCount())
      }
    }
    // A group whose picks are all gone has nothing to send.
    if (s.picked.length) scanned.push(s)
  }

  const peerOf = indexByName(received, (f) => f.rel)
  const spellFolder = folderSpeller(receivedDirs)
  const receivedRels = new Set(received.map((f) => f.rel))
  const receivedDirKeys = new Set(receivedDirs.map(pairKey))
  for (const { group, empty } of scanned) {
    for (const d of empty) if (!receivedDirKeys.has(pairKey(d))) group.emptyDirs.push(spellFolder(d))
  }

  // One file per name (by pairKey) is classified: the one named exactly as on the receiving side, else the
  // first. Sending both would put two spellings side by side (NFC/NFD on NTFS, both in the vault) or let one
  // overwrite the other (letter case on NTFS). Preferring the exact name also means a content comparison
  // never lists the name of another file being sent.
  const classified = new Map<string, ScanFile>()
  for (const { group } of scanned) {
    for (const f of group.files) {
      const key = pairKey(f.rel)
      const first = classified.get(key)
      if (!first || (!receivedRels.has(first.rel) && receivedRels.has(f.rel))) classified.set(key, f)
    }
  }

  const result: ScanResult = {
    groups: scanned.map((s) => s.group),
    newFiles: [],
    identical: [],
    conflicts: [],
    existing: received.map((f) => f.rel),
    existingDirs: receivedDirs,
    missing,
    totalFiles: 0,
    totalBytes: 0
  }
  /** A file that pairs goes exactly where its counterpart is; a new one into its folders' receiving spelling. */
  const receivingPath = (f: ScanFile): string =>
    peerOf(f.rel)?.rel ?? joinRel(spellFolder(parentOf(f.rel)), baseOf(f.rel))
  /** A pair to judge by its content: `key` and `values` are its place in the verdicts and what a verdict must match. */
  type Pending = { rel: string; pair: ContentPair; key: string; values: Omit<Verdict, 'same'>; stored: PairValues }
  const toCheck = scanned.map(({ group }) => {
    const pending: Pending[] = []
    // Where the two sides of this group really are: the PC folder, and the vault folder by its path.
    const localRoot = up ? group.srcFs : batch.target
    const vaultRoot = up ? trimSlashes(batch.target) : (vaultParents.get(group.srcFs) ?? '')
    for (const f of group.files) {
      result.totalFiles++
      result.totalBytes += f.size
      const peer = peerOf(f.rel)
      // Another spelling of a classified name is written where the classified file goes: "replace" then
      // overwrites that one file and "keep both" names its copy after it, never adding a second spelling.
      const chosen = classified.get(pairKey(f.rel))!
      const dstRel = receivingPath(chosen)
      if (dstRel !== f.rel) f.dstRel = dstRel
      if (chosen !== f) result.conflicts.push(f.rel)
      else if (!peer) result.newFiles.push(f.rel)
      else if (peer.size !== f.size) result.conflicts.push(f.rel)
      else if (Math.abs(Date.parse(peer.modTime) - Date.parse(f.modTime)) <= SAME_TIME_MS) result.identical.push(f.rel)
      // `f` is the sending side's file in both directions.
      else {
        const [local, vault] = up ? [f, peer] : [peer, f]
        pending.push({
          rel: f.rel,
          pair: { local: local.rel, vault: vault.rel, size: f.size },
          key: verdictKey(f.rel, peer.rel),
          values: { localSize: local.size, localModTime: local.modTime, vaultSize: vault.size, vaultModTime: vault.modTime },
          stored: {
            localPath: path.resolve(localRoot, local.rel),
            vaultPath: joinRel(vaultRoot, vault.rel),
            localSize: local.size,
            vaultSize: vault.size,
            localModTime: local.modTime,
            vaultModTime: vault.modTime
          }
        })
      }
    }
    return pending
  })

  // Download: a comparison's file list names the PC spelling too, which also admits a vault file of that
  // spelling beside the picks. A pair that could be answered for by such a file is asked about instead.
  for (const [i, { group, picked }] of scanned.entries()) {
    if (up || !toCheck[i].some((p) => p.pair.local !== p.pair.vault)) continue
    const others = await otherSpellings(rc, group.srcFs, picked)
    toCheck[i] = toCheck[i].filter((p) => {
      if (p.pair.local === p.pair.vault || !others.has(p.pair.local)) return true
      result.conflicts.push(p.rel)
      return false
    })
  }

  // Same size, other time: the content decides. A pair an earlier scan of the batch compared, and whose two sizes and
  // two times are still exactly those, keeps that verdict; the others are compared, one checker call per group.
  // A scan that has to stop judges nothing: its batch may already be scanned again, with the same verdicts.
  if (shouldStop?.()) throw new Error(STOPPED)
  // A pair no longer judged by its content (changed in size, sent, gone) loses its verdict first: should it come back
  // with its old sizes and times, nothing says it is the file that was compared.
  if (verdicts) {
    const judged = new Set(toCheck.flatMap((pending) => pending.map((p) => p.key)))
    for (const key of [...verdicts.keys()]) if (!judged.has(key)) verdicts.delete(key)
  }
  /** The verdict a pair already has: the batch's own from an earlier scan, else the kept one of any earlier comparison. */
  const answers = new Map<Pending, boolean>()
  for (const pending of toCheck) {
    for (const p of pending) {
      const v = verdicts?.get(p.key)
      const same = v && sameValues(v, p.values) ? v.same : extras.store?.get(p.stored)
      if (same !== undefined) answers.set(p, same)
    }
  }
  const fresh = toCheck.map((pending) => pending.filter((p) => !answers.has(p)))
  const total = fresh.reduce((n, pending) => n + pending.length, 0)
  // Pairs are left to compare: compared, taken for the same, or asked about first (v13 B3).
  let assumeSame = false
  if (total && extras.dateOnly) {
    const bytes = fresh.reduce((n, pending) => pending.reduce((m, p) => m + p.pair.size, n), 0)
    const decision = extras.dateOnly({ pairs: total, bytes })
    if (decision === 'same') assumeSame = true
    else if (decision !== 'compare') return { ...result, dateOnlyAsk: decision.ask }
  }
  if (total && !assumeSame) onChecking?.(0, total)
  let base = 0
  for (const [i, pending] of toCheck.entries()) {
    if (!pending.length) continue
    for (const p of pending) {
      const same = answers.get(p)
      if (same !== undefined) (same ? result.identical : result.conflicts).push(p.rel)
    }
    const compare = fresh[i]
    if (!compare.length) continue
    if (assumeSame) {
      // Skipped as files that are already there. No verdict is kept: nothing was compared. v13.7: and they are named as
      // such (an archive job keeps its archive for them).
      for (const p of compare) {
        result.identical.push(p.rel)
        ;(result.assumedSame ??= []).push(p.rel)
      }
      continue
    }
    const g = scanned[i].group
    const [localRoot, vaultRoot] = up ? [g.srcFs, g.dstFs] : [g.dstFs, g.srcFs]
    const offset = base
    const pairs = compare.map((p) => p.pair)
    const same = await check(localRoot, vaultRoot, pairs, (done) => onChecking?.(offset + done, total), shouldStop)
    const kept: { values: PairValues; same: boolean }[] = []
    for (const p of compare) {
      const isSame = same.has(p.pair.local)
      ;(isSame ? result.identical : result.conflicts).push(p.rel)
      // Kept as soon as its group is compared: a scan cut short in a later group does not lose it.
      verdicts?.set(p.key, { ...p.values, same: isSame })
      kept.push({ values: p.stored, same: isSame })
    }
    const store = extras.store
    if (store?.setAll) store.setAll(kept)
    else for (const k of kept) store?.set(k.values, k.same)
    base += compare.length
  }
  return result
}

const sameValues = (a: Omit<Verdict, 'same'>, b: Omit<Verdict, 'same'>): boolean =>
  a.localSize === b.localSize && a.localModTime === b.localModTime && a.vaultSize === b.vaultSize && a.vaultModTime === b.vaultModTime

/** Last line of rclone's output without its timestamp. */
function lastLine(output: string | undefined): string {
  const line = (output ?? '').trim().split(/\r?\n/).pop() ?? ''
  return line.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /, '')
}

const RESTARTED = '같은 파일인지 비교하지 못했습니다: rclone 이 다시 시작되었습니다.'

/**
 * Compares content with `rclone cryptcheck`, run by the daemon as a separate process (an async job of
 * core/command). That process gets a temporary copy of the daemon's config through `--config`: without the flag it
 * would read the user's own rclone.conf, and with the real file it could rewrite it (token refresh). The temporary
 * files are removed; one that a cryptcheck still running holds is left for the queue's next start().
 *
 * Files under ONE_AT_A_TIME_BYTES are compared first, by rclone's default number of checkers: for them fetching
 * each vault file's header is most of the time, so several at once go faster. The others follow in a run of their
 * own with `--checkers 1`: for them reading is most of the time, and a hard disk reads one file at a time faster.
 *
 * cryptcheck writes a line to its `--combined` file as each file is done. The job's status and that file are read
 * every `pollMs` (default CHECK_POLL_MS), and each PC-side name seen there for the first time is one more pair
 * done. Once `shouldStop` holds (it is looked at every STOP_LOOK_MS), the job is stopped and the check rejects; a
 * run that has not started yet is not started.
 *
 * The file list holds both names of each pair, and `--ignore-case-sync` lets rclone pair them across letter
 * case (it already pairs across Unicode normalization). rclone reports a pair under its local name.
 */
export function cryptcheckChecker(
  rc: RcCaller,
  tmpDir: string,
  opts: {
    pollMs?: number
    /**
     * The flags of the run that compares the small files, by the number of its pairs (perf.ts: `--checkers` and the
     * Drive pacer of the performance level). Without it rclone's own, as before v13.
     */
    flags?: (pairs: number) => string[]
  } = {}
): ContentChecker {
  const pollMs = opts.pollMs ?? CHECK_POLL_MS
  return async (localRoot, vaultRoot, pairs, onProgress, shouldStop) => {
    const same = new Set<string>()
    if (!pairs.length) return same
    mkdirSync(tmpDir, { recursive: true })
    const base = cryptcheckBase(tmpDir)
    const config = `${base}.conf`
    const filesFrom = `${base}-files.txt`
    const combined = `${base}-result.txt`
    try {
      const paths = await rc<{ config: string }>('config/paths')
      copyFileSync(paths.config, config)
      /** Pairs that the runs before this one compared. */
      let doneBefore = 0
      for (const oneAtATime of [false, true]) {
        const run = pairs.filter((p) => (p.size >= ONE_AT_A_TIME_BYTES) === oneAtATime)
        if (!run.length) continue
        // A check that has to stop starts no further cryptcheck.
        if (shouldStop?.()) throw new Error(STOPPED)
        const names = new Set(run.flatMap((p) => [p.local, p.vault]))
        writeFileSync(filesFrom, [...names].map((name) => `${name}\n`).join(''), 'utf8')
        rmSync(combined, { force: true })
        // Flags go in `arg`: `opt` turns into `--key value` pairs, which breaks flags without a value.
        const job = await rc<Job>('core/command', {
          command: 'cryptcheck',
          arg: [
            localRoot,
            vaultRoot,
            '--one-way',
            '--ignore-case-sync',
            ...(oneAtATime ? ['--checkers', '1'] : (opts.flags?.(run.length) ?? [])),
            '--files-from-raw',
            filesFrom,
            '--combined',
            combined,
            '--config',
            config
          ],
          returnType: 'COMBINED_OUTPUT',
          _async: true
        })
        const wanted = new Set(run.map((p) => p.local))
        const seen = new Set<string>()
        const readStatus = statusReader(rc, job)
        let st: JobStatus
        let result: string | undefined
        for (;;) {
          if (shouldStop?.()) {
            // Waits a little for the job to end, so that it lets go of its files; how it ends does not matter.
            await stopJob(rc, job, { waitMs: STOP_WAIT_MS, pollMs: 100 })
            throw new Error(STOPPED)
          }
          // A failed read is 'retry' (read again after the next interval); the 5th in a row throws. 'gone' is never tolerated.
          let read: Awaited<ReturnType<typeof readStatus>>
          try {
            read = await readStatus()
          } catch (e) {
            // The job may still be reading the disk: it is stopped before the check fails. Whether the stop works or
            // not, the check fails with the read's error.
            await stopJob(rc, job, { waitMs: STOP_WAIT_MS, pollMs: 100 }).catch(() => undefined)
            throw e
          }
          // rclone was started again: it does not have the job, or numbered it for another process.
          if (read === 'gone') throw new Error(RESTARTED)
          if (read !== 'retry') {
            st = read
            // Read after the status: once the job has finished, its result is complete.
            result = existsSync(combined) ? readFileSync(combined, 'utf8') : undefined
            const before = seen.size
            for (const line of (result ?? '').split(/\r?\n/)) if (wanted.has(line.slice(2))) seen.add(line.slice(2))
            if (seen.size !== before) onProgress?.(doneBefore + seen.size)
            if (st.finished) break
          }
          // The next read comes after pollMs, but a stop is noticed within STOP_LOOK_MS.
          const next = performance.now() + pollMs
          while (performance.now() < next && !shouldStop?.()) await sleep(Math.min(STOP_LOOK_MS, next - performance.now()))
        }
        // cryptcheck also exits with an error when it finds differences; only a missing result means it did not run.
        if (result === undefined) {
          throw new Error(`같은 파일인지 비교하지 못했습니다: ${st.error || lastLine(st.output?.result)}`)
        }
        for (const line of result.split(/\r?\n/)) {
          // '= path' is the same content; '*', '-', '+' and '!' lines are not.
          if (line.startsWith('= ') && wanted.has(line.slice(2))) same.add(line.slice(2))
        }
        // The whole run is done, also a pair that rclone did not name by its PC-side name.
        doneBefore += run.length
        onProgress?.(doneBefore)
      }
      return same
    } finally {
      for (const f of [config, filesFrom, combined]) {
        try {
          rmSync(f, { force: true })
        } catch {
          /* held by a cryptcheck that has not ended yet (Windows): the queue's next start() removes it */
        }
      }
    }
  }
}
