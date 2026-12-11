// Persistent state of the transfer manager (transfers.json) and the pure functions that edit it.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TransferBatch, TransferDirection, TransferState } from '../../shared/types'
import { FOCUS_MAX } from '../../shared/landed'

export function emptyTransferState(): TransferState {
  return { batches: [], paused: false, blocked: {}, limits: {} }
}

/** How often a state file that is there but does not open is read before it counts as unreadable, and how far apart. */
export const LOAD_TRIES = 5
export const LOAD_RETRY_MS = 200

/** What loading gives: the state, or that the file is there and could not be read (nothing may be written over it). */
export type LoadedState = { state: TransferState } | { unreadable: true }

/** Stops this thread for `ms`: the queue loads its state before anything else can run. */
function blockFor(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** What is kept in memory only never comes back from a file, whoever wrote it. */
function withoutUnsaved(s: TransferState): TransferState {
  const { offline: _offline, unreadable: _unreadable, held: _held, ...rest } = s
  return { ...rest, batches: s.batches.map(({ stopping: _stopping, ...b }) => b) }
}

/**
 * The saved state. Only a file that is not there (the first start) is an empty state at once. A file that is there but
 * does not open (another program holds it) is read again, `tries` times in all (default LOAD_TRIES) `waitMs` apart
 * (default LOAD_RETRY_MS); when none works the answer is 'unreadable', and the file is left as it is: an empty state
 * would be saved over the real one.
 *
 * A file that opens but does not read as a state (a power cut can leave it empty or zero-filled) is kept as
 * `<file>.bad`, replacing an older one, so the next save does not destroy it: moved there, or copied when it can not
 * be moved; an empty state loads then. When it can be neither moved nor copied it counts as unreadable too.
 */
export function loadTransferState(
  file: string,
  o: { tries?: number; waitMs?: number; wait?: (ms: number) => void } = {}
): LoadedState {
  const tries = o.tries ?? LOAD_TRIES
  let text: string
  for (let tried = 1; ; tried++) {
    try {
      text = readFileSync(file, 'utf8')
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { state: emptyTransferState() }
      if (tried >= tries) return { unreadable: true }
      ;(o.wait ?? blockFor)(o.waitMs ?? LOAD_RETRY_MS)
    }
  }
  try {
    const raw = JSON.parse(text) as Partial<TransferState> | null
    if (raw && typeof raw === 'object' && Array.isArray(raw.batches)) {
      return { state: withoutUnsaved({ ...emptyTransferState(), ...raw, batches: raw.batches }) }
    }
  } catch {
    /* kept below */
  }
  try {
    renameSync(file, file + '.bad')
  } catch {
    try {
      writeFileSync(file + '.bad', text)
    } catch {
      // Neither moved nor copied: the next save would destroy the only copy.
      return { unreadable: true }
    }
  }
  return { state: emptyTransferState() }
}

/**
 * Atomic save: write `<path>.tmp`, flush it to disk, then swap it in. Without the flush a power cut soon after
 * the swap can leave the state file empty or zero-filled. What means nothing after a restart is not written: the files
 * a batch is sending at the moment, that it is being cancelled, the rest for a lost connection, the unreadable mark, the
 * batches safe mode holds back (v13.4).
 * The file's shape is the same as before those existed.
 */
export function saveTransferState(file: string, s: TransferState): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = openSync(tmp, 'w')
  const { offline: _offline, unreadable: _unreadable, held: _held, ...rest } = s
  // v13.11 (review S3): a batch's landed top items, at most FOCUS_MAX.
  const batches = s.batches.map(({ current: _current, currentMore: _currentMore, stopping: _stopping, stage: _stage, ...b }) =>
    Array.isArray(b.tops) && b.tops.length > FOCUS_MAX ? { ...b, tops: b.tops.slice(0, FOCUS_MAX) } : b
  )
  try {
    writeFileSync(fd, JSON.stringify({ ...rest, batches }, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/**
 * v13.11 (review S3): the state as the windows get it: without the batches' landed top items (only main reads them,
 * for 앱에서 열기 / 탐색기에서 열기), so the progress sent several times a second does not carry them.
 */
export function stateForWindows(s: TransferState): TransferState {
  if (!s.batches.some((b) => b.tops !== undefined)) return s
  return { ...s, batches: s.batches.map(({ tops: _tops, ...b }) => b) }
}

/** After a restart nothing is really running: running/scanning batches wait again. */
export function resetInterrupted(s: TransferState): TransferState {
  return {
    ...s,
    batches: s.batches.map((b) => {
      if (b.status !== 'running' && b.status !== 'scanning') return b
      const { checking: _checking, current: _current, currentMore: _currentMore, stopping: _stopping, stage: _stage, ...rest } = b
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
