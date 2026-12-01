// Pre-transfer scan: pairs the files being sent with what the receiving side already holds, and sorts each
// one into new / identical / conflict. Read-only: it lists and stats through rclone and, for files whose
// size matches but whose time does not, runs `rclone cryptcheck`, which reads only the vault file's header.
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { joinFs } from '../rclone/commands'
import type { RcCaller } from '../rclone/client'
import type { TransferBatch } from '../../shared/types'

/** `rel`: '/'-separated path relative to the batch, as named on the sending side. */
export type ScanFile = { rel: string; size: number; modTime: string }

/** Picked items that share a parent folder. */
export type ScanGroup = { srcFs: string; dstFs: string; files: ScanFile[]; emptyDirs: string[] }

export type ScanResult = {
  groups: ScanGroup[]
  /** newFiles + identical + conflicts = every file being sent (sending-side rels). */
  newFiles: string[]
  identical: string[]
  conflicts: string[]
  /** Files seen on the receiving side, named as they are there. */
  existing: string[]
  /** Picked items (by name) that are no longer on the sending side. Not counted in the totals. */
  missing: string[]
  totalFiles: number
  totalBytes: number
}

/** One file on each side, relative to `localRoot` / `vaultRoot`, each named as it is on its side. */
export type ContentPair = { local: string; vault: string }

/** Returns the `local` paths whose content equals the paired vault file. */
export type ContentChecker = (
  localRoot: string,
  vaultRoot: string,
  pairs: ContentPair[],
  onProgress?: (done: number) => void
) => Promise<Set<string>>

/** One side is always local Windows, so rclone pairs names after NFC normalization, ignoring letter case. */
export function pairKey(rel: string): string {
  return rel.normalize('NFC').toLowerCase()
}

/** An entry of operations/list and operations/stat. */
type RcItem = { Path: string; Name: string; Size: number; ModTime: string; IsDir: boolean }

/** Files of the same size whose times differ by at most this much are the same file. */
const SAME_TIME_MS = 1000

/** Paths given to one cryptcheck run; progress is reported after each run. */
const CHECK_CHUNK = 200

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

export async function scanBatch(
  rc: RcCaller,
  vaultRemote: string,
  batch: TransferBatch,
  check: ContentChecker,
  onChecking?: (done: number, total: number) => void
): Promise<ScanResult> {
  const up = batch.direction === 'up'
  const dstFs = up ? joinFs(vaultRemote, trimSlashes(batch.target)) : batch.target

  const picks = new Map<string, string[]>()
  for (const source of batch.sources) {
    const [parent, name] = up ? [path.dirname(source), path.basename(source)] : splitVaultPath(source)
    const srcFs = up ? parent : joinFs(vaultRemote, parent)
    const names = picks.get(srcFs) ?? []
    names.push(name)
    picks.set(srcFs, names)
  }

  // Receiving side: the folder's own entries, plus the contents of each folder that pairs with a picked one.
  const top = await receivingEntries(rc, vaultRemote, batch, dstFs)
  const received = top.filter((e) => !e.IsDir).map(toFile)
  const dirOf = indexByName(top.filter((e) => e.IsDir), (e) => e.Path)
  const listedDirs = new Set<string>()

  const groups: ScanGroup[] = []
  const missing: string[] = []
  for (const [srcFs, names] of picks) {
    const group: ScanGroup = { srcFs, dstFs, files: [], emptyDirs: [] }
    for (const name of names) {
      const item = await stat(rc, srcFs, name)
      if (!item) {
        missing.push(name)
        continue
      }
      if (!item.IsDir) {
        group.files.push(toFile(item))
        continue
      }
      // Loops rather than push(...list): a folder can hold more files than a call takes arguments.
      const entries = await list(rc, srcFs, name, true)
      for (const e of entries) if (!e.IsDir) group.files.push(toFile(e))
      for (const d of emptyFolders(name, entries)) group.emptyDirs.push(d)
      const peer = dirOf(name)
      if (peer && !listedDirs.has(peer.Path)) {
        listedDirs.add(peer.Path)
        for (const e of await list(rc, dstFs, peer.Path, true)) if (!e.IsDir) received.push(toFile(e))
      }
    }
    // A group whose picks are all gone has nothing to send.
    if (group.files.length || group.emptyDirs.length) groups.push(group)
  }

  const result: ScanResult = {
    groups,
    newFiles: [],
    identical: [],
    conflicts: [],
    existing: received.map((f) => f.rel),
    missing,
    totalFiles: 0,
    totalBytes: 0
  }
  const peerOf = indexByName(received, (f) => f.rel)
  const toCheck = groups.map((g) => {
    const sendingRels = new Set(g.files.map((f) => f.rel))
    const comparedPeers = new Set<string>()
    const pending: { rel: string; pair: ContentPair }[] = []
    for (const f of g.files) {
      result.totalFiles++
      result.totalBytes += f.size
      const peer = peerOf(f.rel)
      if (!peer) result.newFiles.push(f.rel)
      else if (peer.size !== f.size) result.conflicts.push(f.rel)
      else if (Math.abs(Date.parse(peer.modTime) - Date.parse(f.modTime)) <= SAME_TIME_MS) result.identical.push(f.rel)
      else if ((peer.rel !== f.rel && sendingRels.has(peer.rel)) || comparedPeers.has(peer.rel)) {
        // Two spellings of this name are being sent (the vault can hold both): the paired file's name is
        // also another file being sent, or the paired file is already compared with another one. A
        // comparison lists both names of a pair for both sides and answers by local name, so it could meet
        // or decide for the other file. Ask rather than guess.
        result.conflicts.push(f.rel)
      } else {
        comparedPeers.add(peer.rel)
        pending.push({ rel: f.rel, pair: up ? { local: f.rel, vault: peer.rel } : { local: peer.rel, vault: f.rel } })
      }
    }
    return pending
  })

  // Same size, other time: compare the content, one checker call per group.
  const total = toCheck.reduce((n, pending) => n + pending.length, 0)
  if (total) onChecking?.(0, total)
  let base = 0
  for (const [i, pending] of toCheck.entries()) {
    if (!pending.length) continue
    const g = groups[i]
    const [localRoot, vaultRoot] = up ? [g.srcFs, g.dstFs] : [g.dstFs, g.srcFs]
    const offset = base
    const pairs = pending.map((p) => p.pair)
    const same = await check(localRoot, vaultRoot, pairs, (done) => onChecking?.(offset + done, total))
    for (const p of pending) (same.has(p.pair.local) ? result.identical : result.conflicts).push(p.rel)
    base += pending.length
  }
  return result
}

/** Last line of rclone's output without its timestamp. */
function lastLine(output: string | undefined): string {
  const line = (output ?? '').trim().split(/\r?\n/).pop() ?? ''
  return line.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /, '')
}

/**
 * Compares content with `rclone cryptcheck`, run by the daemon as a separate process. That process gets a
 * temporary copy of the daemon's config through `--config`: without the flag it would read the user's own
 * rclone.conf, and with the real file it could rewrite it (token refresh). Every temporary file is removed.
 *
 * The file list holds both names of each pair, and `--ignore-case-sync` lets rclone pair them across letter
 * case (it already pairs across Unicode normalization). rclone reports a pair under its local name.
 */
export function cryptcheckChecker(rc: RcCaller, tmpDir: string): ContentChecker {
  return async (localRoot, vaultRoot, pairs, onProgress) => {
    const same = new Set<string>()
    if (!pairs.length) return same
    mkdirSync(tmpDir, { recursive: true })
    const base = path.join(tmpDir, `cryptcheck-${randomBytes(6).toString('hex')}`)
    const config = `${base}.conf`
    const filesFrom = `${base}-files.txt`
    const combined = `${base}-result.txt`
    try {
      const paths = await rc<{ config: string }>('config/paths')
      copyFileSync(paths.config, config)
      for (let i = 0; i < pairs.length; i += CHECK_CHUNK) {
        const chunk = pairs.slice(i, i + CHECK_CHUNK)
        const names = new Set(chunk.flatMap((p) => [p.local, p.vault]))
        writeFileSync(filesFrom, [...names].map((name) => `${name}\n`).join(''), 'utf8')
        rmSync(combined, { force: true })
        // Flags go in `arg`: `opt` turns into `--key value` pairs, which breaks flags without a value.
        const out = await rc<{ error?: boolean; result?: string }>('core/command', {
          command: 'cryptcheck',
          arg: [
            localRoot,
            vaultRoot,
            '--one-way',
            '--ignore-case-sync',
            '--files-from-raw',
            filesFrom,
            '--combined',
            combined,
            '--config',
            config
          ],
          returnType: 'COMBINED_OUTPUT'
        })
        // cryptcheck also exits with an error when it finds differences; only a missing result means it did not run.
        if (!existsSync(combined)) throw new Error(`같은 파일인지 비교하지 못했습니다: ${lastLine(out.result)}`)
        const wanted = new Set(chunk.map((p) => p.local))
        for (const line of readFileSync(combined, 'utf8').split(/\r?\n/)) {
          // '= path' is the same content; '*', '-', '+' and '!' lines are not.
          if (line.startsWith('= ') && wanted.has(line.slice(2))) same.add(line.slice(2))
        }
        onProgress?.(i + chunk.length)
      }
      return same
    } finally {
      for (const f of [config, filesFrom, combined]) rmSync(f, { force: true })
    }
  }
}
