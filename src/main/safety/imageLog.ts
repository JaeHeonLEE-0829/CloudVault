// v13.15: no trace of a picture in any log (app.log, crash.log, rclone.log, the diagnostics file). The name, the path and
// the content go before a line is written; the placeholder is the one every name gets, so the line does not even say
// that it was a picture.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { KIND_EXTENSIONS } from '../../shared/fileKinds'

const PICTURE = `(?:\\.(?:${KIND_EXTENSIONS.image.join('|')})(?![\\p{L}\\p{N}])|data:image/[^\\s"')]*)`
const ANY = new RegExp(PICTURE, 'iu')
// A name may hold spaces and signs: everything goes from the line's first ': ' to the last picture in it.
const LINE = new RegExp(`^((?:(?!${PICTURE}).)*?: )?.*${PICTURE}`, 'iu')

/** The names of what the user hid (hidden.json) go the same way, with what lies below a hidden folder. */
const hiddenNames = new Set<string>()
let hidden: RegExp | null = null

/** Adds names no log may hold from now on. A short number is left out: it would take times and counts with it. */
export function keepOutOfLogs(names: readonly string[]): void {
  const before = hiddenNames.size
  for (const n of names) if (n !== '' && !/^\d{1,4}$/.test(n)) hiddenNames.add(n)
  if (hiddenNames.size === before) return
  // The longest first: a name may begin like another.
  const any = [...hiddenNames].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  hidden = new RegExp(`(?<![\\p{L}\\p{N}])(?:${any.join('|')})(?![\\p{L}\\p{N}])(?:/.*?(?=: |['"’]|$))?`, 'gmu')
}

export function hideImages(line: string): string {
  const text = hidden ? line.replace(hidden, '<이름>') : line
  if (!ANY.test(text)) return text
  return text
    .split('\n')
    .map((l) => (ANY.test(l) ? l.replace(LINE, (_m, head: string | undefined) => `${head ?? ''}<이름>`) : l))
    .join('\n')
}

/** Cleans the logs in `dir` in place: what was written before a name was hidden. */
function cleanLogs(dir: string): void {
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.log'))) {
    const file = path.join(dir, name)
    const before = readFileSync(file, 'utf8')
    const after = hideImages(before)
    if (after !== before) writeFileSync(file, after)
  }
}

/** Items were just hidden: their names go from the logs written so far, too. Never throws. */
export function hideInLogs(dir: string): void {
  try {
    cleanLogs(dir)
  } catch {
    /* hiding must not fail on a log that can not be written */
  }
}

/** Once per profile: the logs older versions left in `dir` are cleaned in place. Never throws. */
export function hideImagesInOldLogs(dir: string): void {
  const done = path.join(dir, '.images-hidden')
  try {
    if (existsSync(done)) return
    cleanLogs(dir)
    writeFileSync(done, '')
  } catch {
    /* logging must never break the app: tried again at the next start */
  }
}
