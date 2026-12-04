// Forming batches from picked sources, and the one checked entry for local paths to upload (the window's
// drag-and-drop today, the Explorer right-click later).
import type { TransferBatch, TransferDirection } from '../../shared/types'
import { pairKey } from './names'

export const BAD_LOCAL_PATHS = '올릴 항목의 경로가 올바르지 않습니다.'
export const DRIVE_ROOT_REFUSED = (root: string): string => `드라이브 전체(${root})는 올릴 수 없습니다.`
export const QUITTING = 'CloudVault 를 끄는 중입니다.'

const DRIVE_ROOT = /^[A-Za-z]:[\\/]*$/
const UNC_ROOT = /^\\\\[^\\/]+[\\/][^\\/]+[\\/]*$/
const DRIVE_ABS = /^[A-Za-z]:[\\/]/
const UNC_ABS = /^\\\\[^\\/]+[\\/][^\\/]+[\\/]/

/** 'F:\', 'F:/', 'F:' or '\\server\share' (with or without a trailing slash). Pure string check. */
export function isDriveRoot(p: string): boolean {
  return DRIVE_ROOT.test(p) || UNC_ROOT.test(p)
}

/** 'C:\...' (or 'C:/...') or '\\server\share\...', no NUL. Pure string check. */
export function isAbsoluteWindowsPath(p: string): boolean {
  return !p.includes('\0') && (DRIVE_ABS.test(p) || UNC_ABS.test(p))
}

/** For the window's drop: a non-empty array of absolute paths, no drive root; deduped (case-insensitive, first kept). */
export function checkLocalPaths(p: unknown): string[] {
  if (!Array.isArray(p) || p.length === 0) throw new Error(BAD_LOCAL_PATHS)
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of p) {
    if (typeof item !== 'string' || item.includes('\0')) throw new Error(BAD_LOCAL_PATHS)
    if (isDriveRoot(item)) throw new Error(DRIVE_ROOT_REFUSED(item))
    if (!isAbsoluteWindowsPath(item)) throw new Error(BAD_LOCAL_PATHS)
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/**
 * One batch per call, except that picks whose names pair (pairKey) go into separate batches: within one
 * batch they would be sent to the same receiving path.
 */
export function formBatches(
  direction: TransferDirection,
  sources: string[],
  target: string,
  nameOf: (p: string) => string,
  now: number,
  newId: () => string
): TransferBatch[] {
  const parts: { sources: string[]; names: Set<string> }[] = []
  for (const source of sources) {
    const key = pairKey(nameOf(source))
    let part = parts.find((q) => !q.names.has(key))
    if (!part) parts.push((part = { sources: [], names: new Set() }))
    part.sources.push(source)
    part.names.add(key)
  }
  return parts.map(
    ({ sources }): TransferBatch => ({
      id: newId(),
      direction,
      sources,
      target,
      name: sources.length === 1 ? nameOf(sources[0]) : `${nameOf(sources[0])} 외 ${sources.length - 1}개`,
      status: 'waiting',
      plannedFiles: 0,
      plannedBytes: 0,
      doneFiles: 0,
      doneBytes: 0,
      skipped: 0,
      failed: 0,
      failedNames: [],
      speed: 0,
      eta: null,
      createdAt: now
    })
  )
}
