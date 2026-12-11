// v13.11: the vault items a row of the transfer list put into its folder, under the names they got there, so that the
// row's 앱에서 열기 / 탐색기에서 열기 can point at them. Taken from what the batch or job itself recorded, never guessed
// from a source name. Pure; used by main and the renderer.
import type { ExtractJob, TransferBatch, VaultJob } from './types'

/** At most this many items are focused (a job of a million files must not send a million paths). */
export const FOCUS_MAX = 1000

const trimSlashes = (p: string): string => p.replace(/^\/+|\/+$/g, '')
const joinVault = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`)

/** The vault path of an item named `name` (a vault name) put into `folder`. */
export function landedPath(folder: string, name: string): string {
  return joinVault(trimSlashes(folder), name)
}

/**
 * Review S1: a file or an empty folder of an upload batch landed at `rel` (the path inside its target, as rclone wrote
 * it: a kept-both name, the receiving side's spelling): its top-level item joins the batch's `tops` (once, at most
 * FOCUS_MAX). Only what the batch really put there: skipped, same, failed and never-sent files are never told here.
 */
export function noteLanded(b: Pick<TransferBatch, 'direction' | 'target' | 'tops'>, rel: string): void {
  if (b.direction !== 'up') return
  const top = rel.replace(/\\/g, '/').replace(/^\/+/, '').split('/')[0]
  if (top === undefined || top === '' || top === '.' || top === '..') return
  const p = landedPath(b.target, top)
  const tops = b.tops ?? []
  if (tops.includes(p) || tops.length >= FOCUS_MAX) return
  b.tops = [...tops, p]
}

/** An upload batch's top-level items that landed (as recorded by noteLanded). A download, or nothing landed yet: none. */
export function batchTops(b: Pick<TransferBatch, 'direction' | 'tops'>): string[] {
  if (b.direction !== 'up' || !Array.isArray(b.tops)) return []
  return b.tops.slice(0, FOCUS_MAX)
}

/**
 * Review S2: the vault names an upload batch's sources take at the top of its folder, before anything is sent (what an
 * extract job must not take for its new folder). `toVault`: the vault name of a local name (rclone's local backend reads
 * `a？b` as `a?b`; main's fromLocalName). keepBothNames is keyed by the path inside the batch as rclone lists the
 * sending side — the vault-style name, not the local one — and its values are vault names as the queue writes them.
 */
export function batchNames(b: Pick<TransferBatch, 'sources' | 'keepBothNames'>, toVault: (local: string) => string): string[] {
  const renamed = b.keepBothNames ?? {}
  return b.sources.map((s) => {
    const name = toVault(s.slice(Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/')) + 1))
    return Object.hasOwn(renamed, name) ? renamed[name] : name
  })
}

/** An ended move job: the picked items that arrived (as recorded when it ended). */
export function moveTops(j: Pick<VaultJob, 'arrived'>): string[] {
  return (j.arrived ?? []).slice(0, FOCUS_MAX)
}

/**
 * An extract job: what it put at the top of its folder. While any of its batches is still in the list, what they really
 * put there (their landed tops, review S1); else what the job recorded (`tops`, its one folder for an older job).
 */
export function extractTops(
  j: Pick<ExtractJob, 'folder' | 'upload' | 'tops' | 'batches'>,
  batches: readonly Pick<TransferBatch, 'id' | 'direction' | 'tops'>[] = []
): string[] {
  const own = (j.batches ?? []).map((id) => batches.find((b) => b.id === id)).filter((b) => b !== undefined)
  if (own.length > 0) return [...new Set(own.flatMap((b) => batchTops(b)))].slice(0, FOCUS_MAX)
  if (Array.isArray(j.tops)) return j.tops.slice(0, FOCUS_MAX)
  if (j.upload && j.upload.shape !== 'loose') return [landedPath(j.folder, j.upload.name)]
  return []
}
