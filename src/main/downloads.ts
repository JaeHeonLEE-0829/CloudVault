// Where vault items were downloaded to on this PC (v13 A3): downloads.json in the app's data folder. One record per
// picked item of a download batch; the newest of a vault path wins. Pure rules here, and the file's read and save.
// Nothing of a record ever goes to app.log.
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { toLocalName, toLocalSegments } from './vault/rcloneNames'
import type { DownloadMarks } from '../shared/types'

/** `path`: the vault path that was picked. `local`: where it is on this PC. `at`: when the batch ended (epoch ms). */
export type DownloadRecord = { path: string; isDir: boolean; local: string; at: number }

export const DOWNLOADS_MAX = 5000
export const DOWNLOAD_GONE = '받은 폴더가 지금은 없습니다.'

const win = path.win32

/** The PC path of a picked vault item downloaded into `target` (`as`: the name a 'keep both' answer gave it). */
export function localOf(target: string, vaultPath: string, as?: string): string {
  const name = as ?? vaultPath.slice(vaultPath.lastIndexOf('/') + 1)
  return win.join(target, toLocalName(name))
}

/** Adds records; an older record of the same vault path goes, and beyond DOWNLOADS_MAX the oldest go. */
export function recordDownloads(list: readonly DownloadRecord[], fresh: readonly DownloadRecord[]): DownloadRecord[] {
  if (fresh.length === 0) return list as DownloadRecord[]
  const byPath = new Map<string, DownloadRecord>()
  for (const r of fresh) byPath.set(r.path, r)
  const next = list.filter((r) => !byPath.has(r.path))
  next.push(...byPath.values())
  return next.length > DOWNLOADS_MAX ? next.slice(next.length - DOWNLOADS_MAX) : next
}

/** Without the record of a vault path (the same list when there is none). */
export function dropRecord(list: DownloadRecord[], vaultPath: string): DownloadRecord[] {
  return list.some((r) => r.path === vaultPath) ? list.filter((r) => r.path !== vaultPath) : list
}

/**
 * After the app moved or renamed `from` to `to` in the vault: the records of it and of what is under it follow (the
 * copies on this PC stay where they are). A record that was at a new path goes: that place now holds the moved item.
 * The same list when no record is concerned.
 */
export function applyVaultMove(list: DownloadRecord[], from: string, to: string): DownloadRecord[] {
  if (from === '' || to === '' || from === to) return list
  const under = `${from}/`
  const moved = (p: string): string | null => (p === from ? to : p.startsWith(under) ? `${to}/${p.slice(under.length)}` : null)
  if (!list.some((r) => moved(r.path) !== null)) return list
  const taken = new Set<string>()
  for (const r of list) {
    const m = moved(r.path)
    if (m !== null) taken.add(m)
  }
  const next: DownloadRecord[] = []
  for (const r of list) {
    const m = moved(r.path)
    if (m !== null) next.push({ ...r, path: m })
    else if (!taken.has(r.path)) next.push(r)
  }
  return next
}

/**
 * Where a vault item is on this PC: by its own record, else by the record of the nearest folder above it and the way
 * from there. `root`: the vault path of that record; `rootLocal`: its PC path.
 */
export function lookUp(list: readonly DownloadRecord[], vaultPath: string): { root: string; local: string; rootLocal: string } | null {
  if (vaultPath === '') return null
  const byPath = new Map(list.map((r) => [r.path, r]))
  const own = byPath.get(vaultPath)
  if (own) return { root: own.path, local: own.local, rootLocal: own.local }
  for (let at = vaultPath.lastIndexOf('/'); at > 0; at = vaultPath.lastIndexOf('/', at - 1)) {
    const above = byPath.get(vaultPath.slice(0, at))
    if (above === undefined) continue
    if (!above.isDir) return null
    return { root: above.path, local: win.join(above.local, ...toLocalSegments(vaultPath.slice(at + 1))), rootLocal: above.local }
  }
  return null
}

/** For the vault folder on display: the PC folder its content is in, and the PC folder of each item downloaded by itself. */
export function marksForFolder(list: readonly DownloadRecord[], dir: string): DownloadMarks {
  const under = lookUp(list, dir)?.local ?? null
  const own: Record<string, string> = {}
  if (under === null) {
    const prefix = dir === '' ? '' : `${dir}/`
    for (const r of list) {
      if (r.path.startsWith(prefix) && r.path.length > prefix.length && !r.path.includes('/', prefix.length)) own[r.path] = win.dirname(r.local)
    }
  }
  return { under, own }
}

/** The same for single items of any folders (search results, favourites). */
export function marksForPaths(list: readonly DownloadRecord[], paths: readonly string[]): DownloadMarks {
  const own: Record<string, string> = {}
  for (const p of paths) {
    const found = lookUp(list, p)
    if (found) own[p] = win.dirname(found.local)
  }
  return { under: null, own }
}

/** The records of downloads.json; anything that is not such a file is no record, a broken record is dropped. */
export function parseDownloads(raw: unknown): DownloadRecord[] {
  const r = raw as { version?: unknown; records?: unknown } | null | undefined
  if (!r || typeof r !== 'object' || r.version !== 1 || !Array.isArray(r.records)) return []
  const ok: DownloadRecord[] = []
  for (const x of r.records as unknown[]) {
    const v = x as Partial<DownloadRecord> | null
    if (!v || typeof v !== 'object' || typeof v.path !== 'string' || v.path === '' || typeof v.local !== 'string' || v.local === '') continue
    if (typeof v.isDir !== 'boolean') continue
    ok.push({ path: v.path, isDir: v.isDir, local: v.local, at: typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0 })
  }
  return recordDownloads([], ok)
}

/** Atomic save (as transfers.json): write `<file>.tmp`, flush it, swap it in. */
export function saveJsonFile(file: string, content: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, JSON.stringify(content))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}
