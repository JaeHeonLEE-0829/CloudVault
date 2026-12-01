// Persistent state of the transfer manager (transfers.json) and the pure functions that edit it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TransferBatch, TransferDirection, TransferState } from '../../shared/types'

export function emptyTransferState(): TransferState {
  return { batches: [], paused: false, blocked: {}, limits: {} }
}

export function loadTransferState(file: string): TransferState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<TransferState> | null
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.batches)) return emptyTransferState()
    return { ...emptyTransferState(), ...raw, batches: raw.batches }
  } catch {
    return emptyTransferState()
  }
}

/** Atomic save: write `<path>.tmp`, then swap it in. */
export function saveTransferState(file: string, s: TransferState): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(s, null, 2))
  renameSync(tmp, file)
}

/** After a restart nothing is really running: running/scanning batches wait again. */
export function resetInterrupted(s: TransferState): TransferState {
  return {
    ...s,
    batches: s.batches.map((b) => {
      if (b.status !== 'running' && b.status !== 'scanning') return b
      const { checking: _checking, ...rest } = b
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
