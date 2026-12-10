// Small file helpers of the safety nets (v13.4): an atomic JSON write and a lenient read. Synchronous on purpose: they
// run at start before anything else reads the profile, and their files are a few hundred bytes.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Writes `<file>.tmp`, flushes it and swaps it in: a power cut leaves the old file or the new one, never half of one. */
export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/**
 * Writes `bytes` beside `file`, flushes them and swaps them in (a live state file put back by a restore or a heal: a
 * power cut right after must not leave it zero-filled). Throws when it could not be done; the old file then stays.
 */
export function writeFlushed(file: string, bytes: Buffer, tmpSuffix = '.safety-tmp'): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}${tmpSuffix}`
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

/** The parsed content; undefined when the file is not there, does not open or does not parse. Never throws. */
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** Removes a file; never throws (it may be gone already). */
export function removeFile(file: string): void {
  try {
    rmSync(file, { force: true })
  } catch {
    /* held open for a moment (antivirus, the indexer): the next start looks again */
  }
}

/** Stops this thread for `ms` (a short wait between two reads at start, before anything else runs). */
export function blockFor(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
