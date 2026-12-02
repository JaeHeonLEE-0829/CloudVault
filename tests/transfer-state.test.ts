import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransferBatch, TransferDirection, TransferState, TransferStatus } from '../src/shared/types'
import {
  clearFinished,
  emptyTransferState,
  loadTransferState,
  moveToFront,
  nextWaiting,
  resetInterrupted,
  saveTransferState
} from '../src/main/transfer/state'

// node:fs passes every call through; writes, flushes and renames are logged by the path they act on, so a test
// can see in which order a save does them (a flush has no other visible effect).
const fsLog = vi.hoisted(() => ({ calls: [] as string[], fds: new Map<number, string>() }))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const target = (t: unknown): string => (typeof t === 'number' ? (fsLog.fds.get(t) ?? `fd ${t}`) : String(t))
  const logged: Record<string, unknown> = {
    ...real,
    openSync: (...args: Parameters<typeof real.openSync>) => {
      const fd = real.openSync(...args)
      fsLog.fds.set(fd, String(args[0]))
      return fd
    },
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      fsLog.calls.push(`write ${target(args[0])}`)
      real.writeFileSync(...args)
    },
    writeSync: (...args: Parameters<typeof real.writeSync>) => {
      fsLog.calls.push(`write ${target(args[0])}`)
      return (real.writeSync as (...a: unknown[]) => number)(...args)
    },
    fsyncSync: (fd: number) => {
      fsLog.calls.push(`fsync ${target(fd)}`)
      real.fsyncSync(fd)
    },
    renameSync: (from: string, to: string) => {
      fsLog.calls.push(`rename ${from} -> ${to}`)
      real.renameSync(from, to)
    }
  }
  return { ...logged, default: logged }
})

function batch(id: string, status: TransferStatus, direction: TransferDirection = 'up'): TransferBatch {
  return {
    id,
    direction,
    sources: ['C:\\a'],
    target: '',
    name: id,
    status,
    plannedFiles: 0,
    plannedBytes: 0,
    doneFiles: 0,
    doneBytes: 0,
    skipped: 0,
    failed: 0,
    failedNames: [],
    speed: 0,
    eta: null,
    createdAt: 1
  }
}

function stateOf(...batches: TransferBatch[]): TransferState {
  return { ...emptyTransferState(), batches }
}

const ids = (s: TransferState): string[] => s.batches.map((b) => b.id)

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'cv-transfer-state-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('transfer state', () => {
  it('saves and loads the same state', () => {
    const file = path.join(dir, 'transfers.json')
    const s: TransferState = {
      batches: [{ ...batch('a', 'asking'), conflicts: ['x/y.txt'], checking: { done: 1, total: 2 } }],
      paused: true,
      blocked: { up: 'needs-login' },
      quotaRetryAt: 123,
      limits: { uploadMBps: 5 }
    }
    saveTransferState(file, s)
    expect(loadTransferState(file)).toEqual(s)
  })

  it('saving leaves only the state file behind', () => {
    const file = path.join(dir, 'transfers.json')
    saveTransferState(file, emptyTransferState())
    saveTransferState(file, stateOf(batch('a', 'waiting')))
    expect(readdirSync(dir)).toEqual(['transfers.json'])
  })

  it('a missing or broken file loads as an empty state', () => {
    const file = path.join(dir, 'transfers.json')
    expect(loadTransferState(file)).toEqual(emptyTransferState())
    // A missing file is the first start, not a broken one: nothing is kept.
    expect(readdirSync(dir)).toEqual([])
    writeFileSync(file, '{ not json')
    expect(loadTransferState(file)).toEqual(emptyTransferState())
  })

  it('saving flushes the temporary file to disk before it takes the place of the state file', () => {
    const file = path.join(dir, 'transfers.json')
    const tmp = file + '.tmp'
    fsLog.calls.length = 0

    saveTransferState(file, stateOf(batch('a', 'running')))

    expect(fsLog.calls.filter((c) => c.includes(tmp))).toEqual([`write ${tmp}`, `fsync ${tmp}`, `rename ${tmp} -> ${file}`])
  })

  it('a state file that does not read as a state is kept as <file>.bad, an empty state loads, and the next save leaves it alone', () => {
    const file = path.join(dir, 'transfers.json')
    // What a power cut can leave (an empty or a zero-filled file), half a file, and JSON that is no state.
    for (const broken of ['', '\0'.repeat(4096), '{ "batches": [ { "id": "a", "sta', 'null']) {
      writeFileSync(file, broken)

      expect(loadTransferState(file)).toEqual(emptyTransferState())
      saveTransferState(file, stateOf(batch('new', 'waiting')))

      expect(readFileSync(file + '.bad', 'utf8')).toBe(broken)
      expect(loadTransferState(file).batches.map((b) => b.id)).toEqual(['new'])
    }
  })

  it('a newer broken state file replaces an older .bad', () => {
    const file = path.join(dir, 'transfers.json')
    writeFileSync(file + '.bad', 'older')
    writeFileSync(file, 'newer, also broken')

    expect(loadTransferState(file)).toEqual(emptyTransferState())

    expect(readFileSync(file + '.bad', 'utf8')).toBe('newer, also broken')
  })

  it('resetInterrupted turns running and scanning back into waiting (speed 0, eta null, no checking) and keeps asking, done, failed and cancelled as they are', () => {
    const busy = { speed: 9, eta: 4, checking: { done: 1, total: 3 } }
    const s = stateOf(
      { ...batch('r', 'running'), ...busy },
      { ...batch('s', 'scanning'), ...busy },
      batch('q', 'asking'),
      batch('d', 'done'),
      batch('f', 'failed'),
      batch('c', 'cancelled')
    )
    const before = JSON.stringify(s)
    const out = resetInterrupted(s)
    expect(JSON.stringify(s)).toBe(before)
    expect(out.batches.map((b) => b.status)).toEqual(['waiting', 'waiting', 'asking', 'done', 'failed', 'cancelled'])
    for (const b of out.batches.slice(0, 2)) {
      expect(b.speed).toBe(0)
      expect(b.eta).toBeNull()
      expect(b.checking).toBeUndefined()
    }
  })

  it('never writes the files of the moment to disk and drops them from a batch it resets', () => {
    const file = path.join(dir, 'transfers.json')
    const s = emptyTransferState()
    s.batches.push({ ...batch('a', 'running'), current: [{ name: 'a.bin', percent: 40 }], currentMore: 2 })
    saveTransferState(file, s)
    expect(readFileSync(file, 'utf8')).not.toContain('current')
    const reset = resetInterrupted(s)
    expect([reset.batches[0].current, reset.batches[0].currentMore]).toEqual([undefined, undefined])
  })

  it('nextWaiting returns the first waiting batch of that direction only', () => {
    const s = stateOf(
      batch('u-run', 'running', 'up'),
      batch('d1', 'waiting', 'down'),
      batch('u1', 'waiting', 'up'),
      batch('u2', 'waiting', 'up')
    )
    expect(nextWaiting(s, 'up')?.id).toBe('u1')
    expect(nextWaiting(s, 'down')?.id).toBe('d1')
    expect(nextWaiting(stateOf(batch('x', 'done')), 'up')).toBeUndefined()
  })

  it('moveToFront moves a waiting batch before the other waiting batches of its direction; a running or finished batch does not move', () => {
    const s = stateOf(
      batch('u-run', 'running', 'up'),
      batch('u1', 'waiting', 'up'),
      batch('d1', 'waiting', 'down'),
      batch('u2', 'waiting', 'up'),
      batch('u-done', 'done', 'up')
    )
    const out = moveToFront(s, 'u2')
    expect(ids(s)).toEqual(['u-run', 'u1', 'd1', 'u2', 'u-done'])
    expect(nextWaiting(out, 'up')?.id).toBe('u2')
    expect(nextWaiting(out, 'down')?.id).toBe('d1')
    expect(ids(out).sort()).toEqual(ids(s).sort())
    expect(ids(moveToFront(s, 'u-run'))).toEqual(ids(s))
    expect(ids(moveToFront(s, 'u-done'))).toEqual(ids(s))
  })

  it('moveToFront on the batch that is already first in its lane changes nothing', () => {
    const s = stateOf(
      batch('d1', 'waiting', 'down'),
      batch('u-run', 'running', 'up'),
      batch('u1', 'waiting', 'up'),
      batch('d2', 'waiting', 'down'),
      batch('u2', 'waiting', 'up')
    )
    expect(moveToFront(s, 'u1')).toBe(s)
    expect(moveToFront(s, 'd1')).toBe(s)
    expect(ids(s)).toEqual(['d1', 'u-run', 'u1', 'd2', 'u2'])
  })

  it('clearFinished removes done, failed and cancelled batches only', () => {
    const s = stateOf(
      batch('w', 'waiting'),
      batch('r', 'running'),
      batch('q', 'asking'),
      batch('sc', 'scanning'),
      batch('d', 'done'),
      batch('f', 'failed'),
      batch('c', 'cancelled')
    )
    expect(ids(clearFinished(s))).toEqual(['w', 'r', 'q', 'sc'])
    expect(s.batches).toHaveLength(7)
  })
})
