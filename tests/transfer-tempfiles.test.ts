import { mkdirSync, mkdtempSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CRYPTCHECK_CONF,
  OWN_TEMP_FILE,
  clearOwnTempFiles,
  cryptcheckBase,
  listFilePath
} from '../src/main/transfer/tempfiles'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'cv-tempfiles-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('tempfiles', () => {
  it('listFilePath and cryptcheckBase names match OWN_TEMP_FILE', () => {
    const dir = tmp()
    const list = listFilePath(dir, 'transfer-1b2c3d4e-0a1b-4c2d-8e3f-123456789abc', 3)
    expect(path.dirname(list)).toBe(dir)
    expect(OWN_TEMP_FILE.test(path.basename(list))).toBe(true)
    const base = cryptcheckBase(dir)
    expect(path.dirname(base)).toBe(dir)
    for (const suffix of ['.conf', '-files.txt', '-result.txt']) {
      expect(OWN_TEMP_FILE.test(path.basename(base + suffix))).toBe(true)
    }
    expect(path.basename(base)).toMatch(/^cryptcheck-[0-9a-f]{12}$/)
    expect(cryptcheckBase(dir)).not.toBe(base)
  })

  it('cryptcheck config names match CRYPTCHECK_CONF', () => {
    const conf = path.basename(cryptcheckBase(tmp()) + '.conf')
    expect(CRYPTCHECK_CONF.test(conf)).toBe(true)
    expect(CRYPTCHECK_CONF.test(conf.replace('.conf', '-files.txt'))).toBe(false)
  })

  it('clearOwnTempFiles removes only own names', () => {
    const dir = tmp()
    const base = cryptcheckBase(dir)
    const own = [listFilePath(dir, 'transfer-abc-def', 0), base + '.conf', base + '-files.txt', base + '-result.txt']
    for (const f of own) writeFileSync(f, 'x')
    writeFileSync(path.join(dir, 'x.txt'), 'keep')
    // A folder with an own-looking name stays too.
    mkdirSync(path.join(dir, 'cryptcheck-ab12.conf'))
    clearOwnTempFiles(dir)
    for (const f of own) expect(existsSync(f)).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['cryptcheck-ab12.conf', 'x.txt'])
    // A folder that is not there is not an error.
    expect(() => clearOwnTempFiles(path.join(dir, 'missing'))).not.toThrow()
  })
})
