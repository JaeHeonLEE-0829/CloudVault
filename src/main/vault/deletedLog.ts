// deleted.json: what the app deleted from the vault lately (so that it can be restored without searching), and the
// folder restore that was cut short. Read leniently, written atomically as xdrive.json is.
import { EventEmitter } from 'node:events'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { DeletedItem, RestoreMarker, TrashRecent } from '../../shared/types'

export const DELETED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
export const DELETED_MAX = 200

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function asItem(v: any): DeletedItem | null {
  if (!v || typeof v !== 'object') return null
  if (typeof v.path !== 'string' || typeof v.name !== 'string' || typeof v.isDir !== 'boolean' || !isNum(v.at)) return null
  if (v.id !== undefined && typeof v.id !== 'string') return null
  if (v.size !== undefined && !isNum(v.size)) return null
  const item: DeletedItem = { path: v.path, name: v.name, isDir: v.isDir, at: v.at }
  if (v.id !== undefined) item.id = v.id
  if (v.size !== undefined) item.size = v.size
  return item
}

function asMarker(v: any): RestoreMarker | null {
  if (!v || typeof v !== 'object') return null
  if (typeof v.id !== 'string' || typeof v.path !== 'string' || typeof v.name !== 'string' || !isNum(v.at)) return null
  return { id: v.id, path: v.path, name: v.name, at: v.at }
}

/** The saved record; an empty one when the file is missing or does not read as one. Items of the wrong shape are dropped. */
function load(file: string): { items: DeletedItem[]; restoring: RestoreMarker | null } {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && typeof raw === 'object' && Array.isArray(raw.items)) {
      const items = raw.items.map(asItem).filter((i: DeletedItem | null): i is DeletedItem => i !== null)
      return { items, restoring: asMarker(raw.restoring) }
    }
    if (raw && typeof raw === 'object') return { items: [], restoring: asMarker(raw.restoring) }
  } catch {
    /* missing or damaged: nothing was kept */
  }
  return { items: [], restoring: null }
}

/** Atomic save: write `<file>.tmp`, flush it to disk, then swap it in. */
function save(file: string, data: { items: DeletedItem[]; restoring: RestoreMarker | null }): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, JSON.stringify({ version: 1, ...data }, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/**
 * The record of one delete (spec 4.2): named by the last part of its path (not by what the window called it), with the
 * Drive id and size read right before the delete only when that was a thing of the same kind (file / folder) — another
 * thing's id must never vouch for what was deleted.
 */
export function deletedRecord(d: { path: string; isDir: boolean }, live: { id: string; isDir: boolean; size: number } | null): Omit<DeletedItem, 'at'> {
  const record: Omit<DeletedItem, 'at'> = { path: d.path, name: d.path.slice(d.path.lastIndexOf('/') + 1), isDir: d.isDir }
  if (live && live.isDir === d.isDir) {
    record.id = live.id
    record.size = live.size
  }
  return record
}

/** What the app deleted from the vault lately (so that it can be restored without searching), and the folder restore that was cut short. Emits 'update'. */
export class DeletedLog extends EventEmitter {
  private items: DeletedItem[]
  private restoring: RestoreMarker | null

  constructor(private file: string, private now: () => number = Date.now) {
    super()
    const saved = load(file)
    this.items = saved.items
    // A restore cut short more than 30 days ago can not be taken up again (Google has emptied that trash by now):
    // its marker is dropped when the record is loaded, as the deleted items of that age are left out.
    const m = saved.restoring
    this.restoring = m !== null && m.at >= this.now() - DELETED_KEEP_MS ? m : null
  }

  /** Items of the last 30 days, newest first. */
  recent(): TrashRecent {
    return { items: this.fresh(), restoring: this.restoring }
  }

  /** When the app deleted the item with this Drive id (epoch ms), if it is on record. */
  atOf(id: string): number | undefined {
    return this.fresh().find((i) => i.id === id)?.at
  }

  add(item: Omit<DeletedItem, 'at'>): void {
    this.items = [{ ...item, at: this.now() }, ...this.fresh()].slice(0, DELETED_MAX)
    this.changed()
  }

  /** Takes out every item with this Drive id. */
  remove(id: string): void {
    this.items = this.items.filter((i) => i.id !== id)
    this.changed()
  }

  setRestoring(m: RestoreMarker | null): void {
    this.restoring = m
    this.changed()
  }

  /** The vault was made anew: nothing of the old one may be restored into it (its files are under other passwords). */
  clear(): void {
    this.items = []
    this.restoring = null
    this.changed()
  }

  private fresh(): DeletedItem[] {
    const limit = this.now() - DELETED_KEEP_MS
    return this.items.filter((i) => i.at >= limit)
  }

  private changed(): void {
    try {
      save(this.file, { items: this.items, restoring: this.restoring })
    } catch {
      /* the record stays in memory: a delete or a restore does not fail because it could not be written down */
    }
    this.emit('update', this.recent())
  }
}
