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
// A test can also make a read, a rename or a write fail: `fail` gets the call ('read' | 'rename' | 'write') and the
// path it acts on, and what it returns is thrown instead of doing the call.
const fsLog = vi.hoisted(() => ({
  calls: [] as string[],
  fds: new Map<number, string>(),
  fail: undefined as ((op: 'read' | 'rename' | 'write', path: string) => Error | undefined) | undefined
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const target = (t: unknown): string => (typeof t === 'number' ? (fsLog.fds.get(t) ?? `fd ${t}`) : String(t))
  const failing = (op: 'read' | 'rename' | 'write', path: string): void => {
    const e = fsLog.fail?.(op, path)
    if (e) throw e
  }
  const logged: Record<string, unknown> = {
    ...real,
    openSync: (...args: Parameters<typeof real.openSync>) => {
      const fd = real.openSync(...args)
      fsLog.fds.set(fd, String(args[0]))
      return fd
    },
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      failing('read', target(args[0]))
      return (real.readFileSync as (...a: unknown[]) => unknown)(...args)
    },
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      failing('write', target(args[0]))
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
      failing('rename', from)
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
  fsLog.fail = undefined
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** An error as Windows gives it for a file another program holds. */
const fsError = (code: string): Error => Object.assign(new Error(`${code}: resource busy or locked`), { code })

/** The loaded state; fails the test when the file counted as unreadable. */
function loaded(file: string): TransferState {
  const r = loadTransferState(file)
  if ('unreadable' in r) throw new Error('the state file counted as unreadable')
  return r.state
}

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
    expect(loadTransferState(file)).toEqual({ state: s })
  })

  it('saving leaves only the state file behind', () => {
    const file = path.join(dir, 'transfers.json')
    saveTransferState(file, emptyTransferState())
    saveTransferState(file, stateOf(batch('a', 'waiting')))
    expect(readdirSync(dir)).toEqual(['transfers.json'])
  })

  it('a missing or broken file loads as an empty state', () => {
    const file = path.join(dir, 'transfers.json')
    expect(loadTransferState(file)).toEqual({ state: emptyTransferState() })
    // A missing file is the first start, not a broken one: nothing is kept.
    expect(readdirSync(dir)).toEqual([])
    writeFileSync(file, '{ not json')
    expect(loadTransferState(file)).toEqual({ state: emptyTransferState() })
  })

  it('transfers.json unreadable (EBUSY/EPERM) at start: read again 5 times 200 ms apart, then unreadable, and the file is left alone', () => {
    const file = path.join(dir, 'transfers.json')
    saveTransferState(file, stateOf(batch('kept', 'waiting')))
    const before = readFileSync(file, 'utf8')
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      let reads = 0
      const waits: number[] = []
      fsLog.fail = (op, p) => (op === 'read' && p === file ? (reads++, fsError(code)) : undefined)
      fsLog.calls.length = 0

      expect(loadTransferState(file, { wait: (ms) => waits.push(ms) })).toEqual({ unreadable: true })

      expect(reads).toBe(5)
      expect(waits).toEqual([200, 200, 200, 200])
      // Nothing was renamed or written: neither the file nor a .bad beside it.
      expect(fsLog.calls).toEqual([])
      fsLog.fail = undefined
      expect(readdirSync(dir)).toEqual(['transfers.json'])
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })

  it('a read that fails at first and then works loads the state', () => {
    const file = path.join(dir, 'transfers.json')
    saveTransferState(file, stateOf(batch('kept', 'waiting')))
    let reads = 0
    fsLog.fail = (op, p) => (op === 'read' && p === file && ++reads <= 4 ? fsError('EBUSY') : undefined)

    const r = loadTransferState(file, { wait: () => undefined })

    expect(reads).toBe(5)
    expect('state' in r && r.state.batches.map((b) => b.id)).toEqual(['kept'])
  })

  it('only a missing file (ENOENT) is an empty list at once: it is not read again', () => {
    const file = path.join(dir, 'transfers.json')
    let reads = 0
    fsLog.fail = (op) => (op === 'read' ? (reads++, undefined) : undefined)
    const waits: number[] = []

    expect(loadTransferState(file, { wait: (ms) => waits.push(ms) })).toEqual({ state: emptyTransferState() })

    expect([reads, waits]).toEqual([1, []])
  })

  it('waits for real between the tries when no wait is given', () => {
    const file = path.join(dir, 'transfers.json')
    writeFileSync(file, '{}')
    fsLog.fail = (op, p) => (op === 'read' && p === file ? fsError('EBUSY') : undefined)
    const started = performance.now()

    expect(loadTransferState(file, { tries: 3, waitMs: 50 })).toEqual({ unreadable: true })

    expect(performance.now() - started).toBeGreaterThanOrEqual(90)
  })

  it('a broken state file that can not be moved to .bad is copied there; the empty state loads', () => {
    const file = path.join(dir, 'transfers.json')
    writeFileSync(file, '{ "batches": [ { "id": "a", "sta')
    fsLog.fail = (op, p) => (op === 'rename' && p === file ? fsError('EPERM') : undefined)

    expect(loadTransferState(file)).toEqual({ state: emptyTransferState() })

    expect(readFileSync(file + '.bad', 'utf8')).toBe('{ "batches": [ { "id": "a", "sta')
    // The next save may replace the broken file: its content is kept beside it.
    saveTransferState(file, stateOf(batch('new', 'waiting')))
    expect(readFileSync(file + '.bad', 'utf8')).toBe('{ "batches": [ { "id": "a", "sta')
  })

  it('a broken state file that can be neither moved nor copied to .bad counts as unreadable and stays as it is', () => {
    const file = path.join(dir, 'transfers.json')
    writeFileSync(file, 'broken')
    fsLog.fail = (op, p) => ((op === 'rename' && p === file) || (op === 'write' && p === file + '.bad') ? fsError('EPERM') : undefined)

    expect(loadTransferState(file)).toEqual({ unreadable: true })

    fsLog.fail = undefined
    expect(readdirSync(dir)).toEqual(['transfers.json'])
    expect(readFileSync(file, 'utf8')).toBe('broken')
  })

  it('never writes what is kept in memory only: the offline rest, the unreadable mark, a batch that is stopping', () => {
    const file = path.join(dir, 'transfers.json')
    const s: TransferState = { ...stateOf({ ...batch('a', 'running'), stopping: true }), offline: { retryAt: 123 }, unreadable: true }

    saveTransferState(file, s)

    const text = readFileSync(file, 'utf8')
    for (const word of ['offline', 'retryAt', 'unreadable', 'stopping']) expect(text).not.toContain(word)
    // The file's shape is v11's: exactly these keys.
    expect(Object.keys(JSON.parse(text))).toEqual(['batches', 'paused', 'blocked', 'limits'])
    // A file that names them anyway (written by hand) does not bring them back.
    writeFileSync(file, JSON.stringify({ ...s, batches: s.batches }))
    const back = loaded(file)
    expect([back.offline, back.unreadable, back.batches[0].stopping]).toEqual([undefined, undefined, undefined])
    expect(resetInterrupted(s).batches[0].stopping).toBeUndefined()
  })

  it('v13.3 P2: the step a batch is in is never written, and a restart drops it', () => {
    const file = path.join(dir, 'transfers.json')
    const s = stateOf({ ...batch('a', 'scanning'), stage: { kind: 'source', since: 5, count: 7 } })

    saveTransferState(file, s)

    expect(readFileSync(file, 'utf8')).not.toContain('stage')
    expect(s.batches[0].stage).toBeDefined()
    expect(resetInterrupted(s).batches[0].stage).toBeUndefined()
    expect(resetInterrupted(s).batches[0].status).toBe('waiting')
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

      expect(loadTransferState(file)).toEqual({ state: emptyTransferState() })
      saveTransferState(file, stateOf(batch('new', 'waiting')))

      expect(readFileSync(file + '.bad', 'utf8')).toBe(broken)
      expect(loaded(file).batches.map((b) => b.id)).toEqual(['new'])
    }
  })

  it('a newer broken state file replaces an older .bad', () => {
    const file = path.join(dir, 'transfers.json')
    writeFileSync(file + '.bad', 'older')
    writeFileSync(file, 'newer, also broken')

    expect(loadTransferState(file)).toEqual({ state: emptyTransferState() })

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
