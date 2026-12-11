// v13.11: the vault items a row of the transfer list put into its folder, under the names they got there, so that the
// row's 앱에서 열기 / 탐색기에서 열기 can point at them. Taken from what the batch or job itself recorded, never guessed
// from a source name. Pure; used by main and the renderer.
import type { ExtractJob, TransferBatch, VaultJob } from './types'

/** At most this many items are focused (a job of a million files must not send a million paths). */
export const FOCUS_MAX = 1000

const trimSlashes = (p: string): string => p.replace(/^\/+|\/+$/g, '')
const joinVault = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`)
const lastName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

/**
 * An upload batch's top-level items as they landed: `tops` as recorded when it was queued, a top-level file that
 * 'keepBoth' sent under another name by that name (keepBothNames: keyed by the path inside the batch, which is the name
 * itself at the top). A download, or a batch queued before v13.11 (no `tops`): none.
 */
export function batchTops(b: Pick<TransferBatch, 'direction' | 'target' | 'tops' | 'keepBothNames'>): string[] {
  if (b.direction !== 'up' || !Array.isArray(b.tops)) return []
  const folder = trimSlashes(b.target)
  const renamed = b.keepBothNames ?? {}
  return b.tops.slice(0, FOCUS_MAX).map((p) => {
    const name = lastName(p)
    const other = Object.hasOwn(renamed, name) ? renamed[name] : undefined
    return typeof other === 'string' && other !== '' && !other.includes('/') ? joinVault(folder, other) : p
  })
}

/** An ended move job: the picked items that arrived (as recorded when it ended). */
export function moveTops(j: Pick<VaultJob, 'arrived'>): string[] {
  return (j.arrived ?? []).slice(0, FOCUS_MAX)
}

/**
 * An extract job: what it put at the top of its folder: `tops` (v13.11), else for a job that went up as one folder (its
 * own or the wrap folder) that folder. Loose entries of an older job are not known: none.
 */
export function extractTops(j: Pick<ExtractJob, 'folder' | 'upload' | 'tops'>): string[] {
  if (Array.isArray(j.tops)) return j.tops.slice(0, FOCUS_MAX)
  if (j.upload && j.upload.shape !== 'loose') return [joinVault(trimSlashes(j.folder), j.upload.name)]
  return []
}

/** The vault path of an item named `name` (a vault name) put into `folder`. */
export function landedPath(folder: string, name: string): string {
  return joinVault(trimSlashes(folder), name)
}
