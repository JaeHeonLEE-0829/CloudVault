// What the main process did not expect (v13.4 S2): uncaught exceptions and unhandled rejections are written to app.log
// (one line) and to crash.log (with the stack, bounded), and the app keeps running. Nothing here quits the app.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hideImages } from './imageLog'

/** crash.log is cut back to its last CRASH_LOG_KEEP bytes once it passes CRASH_LOG_MAX. */
export const CRASH_LOG_MAX = 512 * 1024
export const CRASH_LOG_KEEP = 256 * 1024
/** At most this much of one stack is written. */
const STACK_MAX = 8 * 1024

export type CrashKind = 'uncaughtException' | 'unhandledRejection' | 'startup' | 'renderer' | 'child'

/** The error's name and message (one line, at most 500 characters): never the arguments of a call. */
export function errorLine(err: unknown): string {
  const e = err as { name?: unknown; message?: unknown } | null
  const name = typeof e?.name === 'string' && e.name ? e.name : typeof err
  const message = e && typeof e === 'object' && 'message' in e ? String(e.message) : String(err)
  return `${name}: ${message}`.replace(/\s+/g, ' ').slice(0, 500)
}

/** A crash.log entry: time, kind, the error line, and the stack when there is one. */
export function crashEntry(kind: CrashKind, err: unknown, at: Date): string {
  const stack = (err as { stack?: unknown } | null)?.stack
  const body = typeof stack === 'string' && stack ? stack.slice(0, STACK_MAX) : errorLine(err)
  return `=== ${at.toISOString()} ${kind}\n${body}\n`
}

/**
 * Errors that only say a window (or its page) went away while something was sent to it: they are written to the logs,
 * but they are no reason to tell the user that something unexpected happened.
 */
export function isWindowGone(err: unknown): boolean {
  return /Render frame was disposed|Object has been destroyed|WebContents was destroyed|frame was removed/i.test(errorLine(err))
}

/** Appends to `file`, cutting it back to the last `keep` bytes (from a line start) when it passes `max`. Never throws. */
export function appendBounded(file: string, text: string, max = CRASH_LOG_MAX, keep = CRASH_LOG_KEEP): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, hideImages(text))
    if (statSync(file).size <= max) return
    const all = readFileSync(file)
    let tail = all.subarray(Math.max(0, all.length - keep))
    const nl = tail.indexOf(0x0a)
    if (nl >= 0) tail = tail.subarray(nl + 1)
    writeFileSync(file, tail)
  } catch {
    /* logging must never break the app */
  }
}
