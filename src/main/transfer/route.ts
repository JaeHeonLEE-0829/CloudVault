// Where each file of a pre-check goes: the rules of a run (new files, replace, skip, keepBoth).
import type { RcCaller } from '../rclone/client'
import { NameSet, freeName, pairKey } from './names'
import type { ScanFile, ScanGroup, ScanResult } from './scan'
import type { TransferBatch } from '../../shared/types'

/** A file a run sends: to `to` when that is not its own path, overwriting what is there only if `overwrite`. */
export type Send = { g: ScanGroup; f: ScanFile; to?: string; overwrite: boolean }

/** What a run does with the files of its pre-check (route()). */
export type Routed = { sends: Send[]; unsent: ScanFile[]; ask: ScanFile[] }

type Item = { Size: number; IsDir: boolean; ModTime?: string }

/** A file at a recorded 'keepBoth' name is the batch's own when its time is within this much of the file to send. */
const SAME_FILE_MS = 2000

/**
 * Whether the file at a recorded 'keepBoth' name is the one the batch sent there: its size, and its modification time
 * within SAME_FILE_MS (a copy keeps the time; another file of the same size seldom has it). A receiving side that
 * gives no time is judged by the size alone.
 */
function sentBefore(item: Item, f: ScanFile): boolean {
  if (item.IsDir || item.Size !== f.size) return false
  const there = item.ModTime ? Date.parse(item.ModTime) : Number.NaN
  const mine = Date.parse(f.modTime)
  if (Number.isNaN(there) || Number.isNaN(mine)) return true
  return Math.abs(there - mine) <= SAME_FILE_MS
}

/** Whether two batch targets name the same folder (by the pairing rule, so a doubt counts as the same). */
export function sameTarget(a: string, b: string): boolean {
  const key = (t: string): string => pairKey(t.replace(/^[\\/]+|[\\/]+$/g, ''))
  return key(a) === key(b)
}

/** The receiving side's item at `remote`, or null. */
export async function statItem(rc: RcCaller, fs: string, remote: string): Promise<Item | null> {
  const r = await rc<{ item?: Item | null }>('operations/stat', { fs, remote, opt: { noMimeType: true } })
  return r.item ?? null
}

/**
 * What this run does with each file. New files go to their receiving path and overwrite nothing. Conflicts
 * go as the user chose, and for 'skip' and 'keepBoth' the same choice holds for a conflict the pre-check
 * finds only now. 'replace' overwrites only the files of the list that was answered: any other conflict is
 * left as it is and asked about once the rest is sent. 'skip' counts each file it skips once, however often
 * the batch runs. 'keepBoth' sends each conflict under a free name, recorded before anything is sent.
 * `unsent`: files that had to be sent and will not be; `ask`: conflicts to ask about (again).
 */
export async function route(
  batch: TransferBatch,
  scan: ScanResult,
  o: { others: () => TransferBatch[]; stat: (fs: string, remote: string) => Promise<Item | null> }
): Promise<Routed> {
  const byRel = new Map<string, { g: ScanGroup; f: ScanFile }>()
  for (const g of scan.groups) for (const f of g.files) byRel.set(f.rel, { g, f })
  // The files 'skip' has skipped stay skipped, even one that is no longer a conflict.
  const skipped = new Set(batch.policy === 'skip' ? batch.conflicts : [])
  const sends: Send[] = []
  for (const rel of scan.newFiles) {
    const { g, f } = byRel.get(rel)!
    if (!skipped.has(rel)) sends.push({ g, f, to: f.dstRel, overwrite: false })
  }
  const unsent: ScanFile[] = []
  const ask: ScanFile[] = []
  const conflicts = scan.conflicts.map((rel) => byRel.get(rel)!)
  switch (batch.policy) {
    case 'skip':
      for (const { f } of conflicts) {
        if (skipped.has(f.rel)) continue
        ;(batch.conflicts ??= []).push(f.rel)
        batch.skipped++
        batch.plannedBytes = Math.max(0, batch.plannedBytes - f.size)
      }
      break
    case 'replace': {
      const answered = new Set(batch.conflicts)
      for (const { g, f } of conflicts) {
        if (answered.has(f.rel)) sends.push({ g, f, to: f.dstRel, overwrite: true })
        else ask.push(f)
      }
      break
    }
    case 'keepBoth':
      await keepBoth(batch, scan, conflicts, sends, unsent, o)
      break
    default:
      // No answer this queue knows (a state file from elsewhere): nothing is decided for the conflicts.
      for (const { f } of conflicts) ask.push(f)
  }
  return { sends, unsent, ask }
}

/**
 * 'keepBoth': each conflicting file goes beside the file it conflicts with, under the first free name
 * "name (n).ext", n = 2, 3 ... Free means that by the pairing rule nothing on the receiving side (no file and no
 * folder), no file of this batch and no name the batch chose before has it. A later run uses the recorded names as
 * they are. A file whose recorded name holds a file of its size and time was sent by an earlier run (sentBefore);
 * one whose recorded name holds anything else is unsent (no third name is made up for it).
 */
async function keepBoth(
  batch: TransferBatch,
  scan: ScanResult,
  conflicts: { g: ScanGroup; f: ScanFile }[],
  sends: Send[],
  unsent: ScanFile[],
  o: { others: () => TransferBatch[]; stat: (fs: string, remote: string) => Promise<Item | null> }
): Promise<void> {
  const exactly = new Set(scan.existing)
  const existing = new NameSet(scan.existing)
  const taken = new NameSet(scan.existing)
  // A folder holds its name as a file does: rclone can not write a file where a folder is.
  for (const dir of scan.existingDirs) taken.add(dir)
  for (const g of scan.groups) for (const f of g.files) taken.add(f.dstRel ?? f.rel)
  // Names recorded by this batch and by every other batch sending into the same folder, sent or not yet:
  // two batches with one name would each count the other's file as their own.
  for (const other of o.others()) {
    if (other !== batch && (other.direction !== batch.direction || !sameTarget(other.target, batch.target))) continue
    for (const name of Object.values(other.keepBothNames ?? {})) taken.add(name)
  }
  for (const { g, f } of conflicts) {
    const at = f.dstRel ?? f.rel
    // The pre-check listed every folder in which it found a file. Another folder (one where only a file of
    // this batch goes) is asked.
    const listed = existing.has(at)
    const recorded = batch.keepBothNames ?? {}
    let name = Object.hasOwn(recorded, f.rel) ? recorded[f.rel] : undefined
    if (name === undefined) {
      name = await freeName(at, taken, async (n) => !listed && !!(await o.stat(g.dstFs, n)))
      taken.add(name)
      // A computed key: a file named "__proto__" is recorded like any other.
      batch.keepBothNames = { ...batch.keepBothNames, [f.rel]: name }
    } else if (!listed || exactly.has(name)) {
      // stat reads the vault's plain size, not the encrypted one.
      const item = await o.stat(g.dstFs, name)
      if (item) {
        if (!sentBefore(item, f)) unsent.push(f)
        continue
      }
    } else if (existing.has(name)) {
      // Another spelling of the name is there: not what this batch wrote.
      unsent.push(f)
      continue
    }
    sends.push({ g, f, to: name, overwrite: false })
  }
}
