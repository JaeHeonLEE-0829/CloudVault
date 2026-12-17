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

export function hideImages(text: string): string {
  if (!ANY.test(text)) return text
  return text
    .split('\n')
    .map((l) => (ANY.test(l) ? l.replace(LINE, (_m, head: string | undefined) => `${head ?? ''}<이름>`) : l))
    .join('\n')
}

/** Once per profile: the logs older versions left in `dir` are cleaned in place. Never throws. */
export function hideImagesInOldLogs(dir: string): void {
  const done = path.join(dir, '.images-hidden')
  try {
    if (existsSync(done)) return
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.log'))) {
      const file = path.join(dir, name)
      const before = readFileSync(file, 'utf8')
      const after = hideImages(before)
      if (after !== before) writeFileSync(file, after)
    }
    writeFileSync(done, '')
  } catch {
    /* logging must never break the app: tried again at the next start */
  }
}
