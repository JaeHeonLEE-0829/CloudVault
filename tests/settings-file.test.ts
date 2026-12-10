// v13.4 (sandbox review FAIL 2): a settings.json that does not read is never written over with the defaults by the app
// on its own; it comes back from the newest backup at start (safety-service.test.ts), else the defaults stay in memory
// until the user changes a setting.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { maySave, readSettings, writeSettings } from '../src/main/settingsFile'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-settings-'))
  dirs.push(d)
  return d
}
const DEFAULTS = { mountPoint: 'X:', vaultRemote: 'gcrypt', autoMount: false }

describe('reading settings.json', () => {
  it('missing: the defaults (a first start)', () => {
    expect(readSettings(path.join(tmp(), 'settings.json'), DEFAULTS)).toEqual({ value: DEFAULTS, state: 'missing' })
  })
  it('readable: the file over the defaults', () => {
    const f = path.join(tmp(), 'settings.json')
    fs.writeFileSync(f, JSON.stringify({ mountPoint: 'Y:', extra: 1 }))
    expect(readSettings(f, DEFAULTS)).toEqual({ value: { ...DEFAULTS, mountPoint: 'Y:', extra: 1 }, state: 'ok' })
  })
  it('cut off, empty, zero-filled, garbage, or not an object: broken (the defaults, and a copy of them)', () => {
    const f = path.join(tmp(), 'settings.json')
    for (const bytes of ['{"mountPoint":"Y:", "vault', '', '\0\0\0\0', 'zz', '[1,2]', 'null', '7']) {
      fs.writeFileSync(f, bytes)
      const r = readSettings(f, DEFAULTS)
      expect(r.state).toBe('broken')
      expect(r.value).toEqual(DEFAULTS)
      expect(r.value).not.toBe(DEFAULTS)
    }
  })
})

describe('saving while the file did not read', () => {
  it('only a change the user made writes; the app’s own saves do not', () => {
    expect(maySave({ held: true, byUser: false })).toBe(false)
    expect(maySave({ held: true, byUser: true })).toBe(true)
    expect(maySave({ held: false, byUser: false })).toBe(true)
  })

  it('the flow of index.ts: a broken file stays byte for byte through the app’s own saves, then the user’s change writes', () => {
    const f = path.join(tmp(), 'settings.json')
    const broken = '{"mountPoint":"Y:","vaultRem'
    fs.writeFileSync(f, broken)
    const read = readSettings(f, DEFAULTS)
    let held = read.state === 'broken'
    const settings = { ...read.value }
    const save = (byUser: boolean): void => {
      if (!maySave({ held, byUser })) return
      writeSettings(f, settings)
      held = false
    }
    // A window moved, a folder remembered, the quota read at start…
    save(false)
    save(false)
    expect(fs.readFileSync(f, 'utf8')).toBe(broken)
    // The user sets the drive letter.
    settings.mountPoint = 'Y:'
    save(true)
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ ...DEFAULTS, mountPoint: 'Y:' })
    // From then on the file is the app's again.
    save(false)
    expect(fs.existsSync(`${f}.tmp`)).toBe(false)
  })
})
