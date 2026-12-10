// Self-heal of a state file found broken at start (v13.4 S1). Only a file that opens but does not parse ('bad': empty,
// zero-filled, cut off) heals: one that another program holds ('unreadable') is not broken, and its store reads it again
// later; one that parses but is of another shape ('other': another build wrote it) is left alone, as jsonStore.ts does. A file whose loss is
// harmless to redo ('auto') is put back from the newest backup in which it read, with a notice; settings and the other
// 'ask' files only after the user's click (safety:heal, which restarts the app). The broken bytes are always kept beside
// the file (`.bad`, `.bad2`, … — keepBadCopy of jsonStore.ts), before anything else can save over them.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { keepBadCopy } from '../jsonStore'
import { writeFlushed } from './files'
import type { FileScan, HealClass } from './stateFiles'
import { stateFile } from './stateFiles'

/**
 * `repeat`: these very broken bytes were met at an earlier start already (review S2): no new attempt to put the file back
 * by itself and no new notice; the start check still lists it (as 주의 when it has no button).
 */
export type HealChoice = { name: string; heal: HealClass; action: 'auto' | 'ask' | 'none'; from: { id: string; at: number } | null; repeat?: true }

/**
 * What to do about each broken file: 'auto' (an 'auto' file with a good copy), 'ask' (an 'ask' file with a good copy:
 * the start check offers the button), 'none' (no good copy: the start check says so). Files that are fine, missing or
 * only held by another program are not listed.
 */
export function healChoices(scan: readonly FileScan[], goodCopy: (name: string) => { id: string; at: number } | null): HealChoice[] {
  const out: HealChoice[] = []
  for (const f of scan) {
    if (f.state !== 'bad') continue
    const sf = stateFile(f.name)
    if (!sf) continue
    const from = goodCopy(f.name)
    out.push({ name: f.name, heal: sf.heal, action: from === null ? 'none' : sf.heal, from })
  }
  return out
}

/** Keeps the bytes of a broken file beside it (`.bad`…); true when they are there now. Never throws. */
export function keepBroken(profile: string, name: string): boolean {
  const file = path.join(profile, name)
  try {
    return keepBadCopy(file, readFileSync(file))
  } catch {
    return false
  }
}

/**
 * Puts `bytes` in place of a broken state file: the broken bytes are kept first (no copy, no heal), then the good copy
 * goes in by tmp + rename. True when it was done.
 */
export function putBack(profile: string, name: string, bytes: Buffer): boolean {
  if (!keepBroken(profile, name)) return false
  try {
    // Flushed: a power cut right after must not leave the file broken again (review N8).
    writeFlushed(path.join(profile, name), bytes, '.heal-tmp')
    return true
  } catch {
    return false
  }
}
