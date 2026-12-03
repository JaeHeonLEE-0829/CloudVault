// Reading the list file the Explorer handler wrote into the app's inbox. The file is the app's own; the paths in it are
// the user's and are never touched here.
import fs from 'node:fs'
import path from 'node:path'
import { LIST_HEADER } from '../../shared/shellContract'

export const MAX_LIST_BYTES = 4 * 1024 * 1024
export const LIST_TOO_BIG = '고른 항목이 너무 많습니다. 폴더를 골라 올리거나 나눠서 올려 주세요.'
export const LIST_UNREADABLE = '우클릭으로 고른 항목을 읽지 못했습니다.'

const DAY_MS = 24 * 3600 * 1000

function removeQuietly(f: string): void {
  try {
    fs.unlinkSync(f)
  } catch {
    // already gone or locked: the stale-inbox sweep gets it later
  }
}

/** Only a file directly inside inboxDir (by real path), at most MAX_LIST_BYTES, first line LIST_HEADER. Returns the non-empty lines after it.
 *  A file directly inside the inbox is removed whatever the outcome; any other file is refused and left alone (the app never
 *  deletes a file a command line merely names). Throws LIST_TOO_BIG / LIST_UNREADABLE. */
export function readUploadList(file: string, inboxDir: string): string[] {
  let real: string
  try {
    const realInbox = fs.realpathSync.native(inboxDir)
    real = fs.realpathSync.native(file)
    if (path.dirname(real).toLowerCase() !== realInbox.toLowerCase()) throw new Error(LIST_UNREADABLE)
    if (!fs.statSync(real).isFile()) throw new Error(LIST_UNREADABLE)
  } catch {
    throw new Error(LIST_UNREADABLE)
  }
  try {
    if (fs.statSync(real).size > MAX_LIST_BYTES) throw new Error(LIST_TOO_BIG)
    const text = fs.readFileSync(real, 'utf8').replace(/^﻿/, '')
    const lines = text.split(/\r?\n/)
    if (lines[0] !== LIST_HEADER) throw new Error(LIST_UNREADABLE)
    return lines.slice(1).filter((l) => l !== '')
  } catch (e) {
    if (e instanceof Error && e.message === LIST_TOO_BIG) throw e
    throw new Error(LIST_UNREADABLE)
  } finally {
    removeQuietly(real)
  }
}

/** Removes inbox files older than maxAgeMs (default 24 h); returns how many. */
export function clearStaleInbox(inboxDir: string, nowMs: number, maxAgeMs: number = DAY_MS): number {
  let names: string[]
  try {
    names = fs.readdirSync(inboxDir)
  } catch {
    return 0
  }
  let n = 0
  for (const name of names) {
    const f = path.join(inboxDir, name)
    try {
      const st = fs.statSync(f)
      if (!st.isFile() || nowMs - st.mtimeMs <= maxAgeMs) continue
      fs.unlinkSync(f)
      n++
    } catch {
      // skip what cannot be read or removed
    }
  }
  return n
}
