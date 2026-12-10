// settings.json: read, and written atomically (v13.4). A file that is there but does not read as settings (cut off by a
// power cut, garbage, not an object) is never written over by the app on its own (sandbox review FAIL 2): the app runs on
// the defaults in memory, and only a change the user makes writes the file again (the broken bytes are kept beside it
// by the safety nets: settings.json.bad). safety/service.ts first tries to put it back from the newest backup.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type SettingsRead<T> = { value: T; state: 'ok' | 'missing' | 'broken' }

/** The settings in `file` over `defaults`. 'missing': not there (a first start); 'broken': there, but not settings. */
export function readSettings<T extends object>(file: string, defaults: T): SettingsRead<T> {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'
    return { value: { ...defaults }, state: missing ? 'missing' : 'broken' }
  }
  try {
    const raw = JSON.parse(text) as unknown
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { value: { ...defaults, ...(raw as object) }, state: 'ok' }
  } catch {
    /* below */
  }
  return { value: { ...defaults }, state: 'broken' }
}

/** Written beside, flushed and swapped in: a power cut leaves the old settings or the new ones. */
export function writeSettings(file: string, value: unknown): void {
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
 * Whether a save may write the file now. While the file found at start did not read (`held`), only a save the user asked
 * for by changing a setting writes; the app's own saves (window places, remembered folders, the quota it read, …) do
 * not, so the defaults in memory never replace the user's file by themselves.
 */
export function maySave(o: { held: boolean; byUser: boolean }): boolean {
  return !o.held || o.byUser
}
