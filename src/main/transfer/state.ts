// Persistent state of the transfer manager (transfers.json) and the pure functions that edit it.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TransferBatch, TransferDirection, TransferState } from '../../shared/types'

export function emptyTransferState(): TransferState {
  return { batches: [], paused: false, blocked: {}, limits: {} }
}

/**
 * The saved state; an empty one when there is no file yet. A file that does not read as a state (a power cut can
 * leave it empty or zero-filled) is kept as `<file>.bad`, replacing an older one, so the next save does not
 * destroy it; an empty state loads all the same.
 */
export function loadTransferState(file: string): TransferState {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    // Missing (the first start), or not readable at all: there is nothing to keep.
    return emptyTransferState()
  }
  try {
    const raw = JSON.parse(text) as Partial<TransferState> | null
    if (raw && typeof raw === 'object' && Array.isArray(raw.batches)) {
      return { ...emptyTransferState(), ...raw, batches: raw.batches }
    }
  } catch {
    /* kept below */
  }
  try {
    renameSync(file, file + '.bad')
  } catch {
    /* it stays where it is */
  }
  return emptyTransferState()
}

/**
 * Atomic save: write `<path>.tmp`, flush it to disk, then swap it in. Without the flush a power cut soon after
 * the swap can leave the state file empty or zero-filled. The files a batch is sending at the moment are not
 * written: they mean nothing once the batch has stopped running.
 */
export function saveTransferState(file: string, s: TransferState): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = openSync(tmp, 'w')
  const batches = s.batches.map(({ current: _current, currentMore: _currentMore, ...b }) => b)
  try {
    writeFileSync(fd, JSON.stringify({ ...s, batches }, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/** After a restart nothing is really running: running/scanning batches wait again. */
export function resetInterrupted(s: TransferState): TransferState {
  return {
    ...s,
    batches: s.batches.map((b) => {
      if (b.status !== 'running' && b.status !== 'scanning') return b
      const { checking: _checking, current: _current, currentMore: _currentMore, ...rest } = b
      return { ...rest, status: 'waiting', speed: 0, eta: null }
    })
  }
}

export function nextWaiting(s: TransferState, dir: TransferDirection): TransferBatch | undefined {
  return s.batches.find((b) => b.direction === dir && b.status === 'waiting')
}

/**
 * Puts a waiting batch before the first waiting batch of its direction. Anything else stays put, and so does a
 * batch that is already first: then the input itself is returned.
 */
export function moveToFront(s: TransferState, id: string): TransferState {
  const batch = s.batches.find((b) => b.id === id)
  if (!batch || batch.status !== 'waiting' || nextWaiting(s, batch.direction) === batch) return s
  const rest = s.batches.filter((b) => b.id !== id)
  const at = rest.findIndex((b) => b.direction === batch.direction && b.status === 'waiting')
  const batches = [...rest.slice(0, at < 0 ? rest.length : at), batch, ...rest.slice(at < 0 ? rest.length : at)]
  return { ...s, batches }
}

export function clearFinished(s: TransferState): TransferState {
  const finished = new Set(['done', 'failed', 'cancelled'])
  return { ...s, batches: s.batches.filter((b) => !finished.has(b.status)) }
}
