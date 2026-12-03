// Names of the temporary files the transfer code creates in the app's temp folder, and their cleanup.
import { randomBytes } from 'node:crypto'
import { readdirSync, rmSync, type Dirent } from 'node:fs'
import path from 'node:path'

/** Names of the temporary files the file lists (send.ts) and cryptcheckChecker (scan.ts) create. */
export const OWN_TEMP_FILE = /^(transfer-[0-9a-f-]+-\d+\.txt|cryptcheck-[0-9a-f]+(\.conf|-files\.txt|-result\.txt))$/

/** The name of a cryptcheck run's config file (a process matcher is built from it). */
export const CRYPTCHECK_CONF = /^cryptcheck-[0-9a-f]+\.conf$/i

/** The nth file list of a run's group. Named as OWN_TEMP_FILE expects, so start() can remove it after a crash. */
export function listFilePath(tmpDir: string, group: string, n: number): string {
  return path.join(tmpDir, `${group}-${n}.txt`)
}

/** The common path of one cryptcheck run's files (`.conf`, `-files.txt`, `-result.txt` are added to it). */
export function cryptcheckBase(tmpDir: string): string {
  return path.join(tmpDir, `cryptcheck-${randomBytes(6).toString('hex')}`)
}

/** Removes the temporary files a crash left behind. Nothing else in the folder is touched. */
export function clearOwnTempFiles(dir: string): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile() || !OWN_TEMP_FILE.test(e.name)) continue
    try {
      rmSync(path.join(dir, e.name), { force: true })
    } catch {
      /* still in use: it does no harm, and the next start tries again */
    }
  }
}
