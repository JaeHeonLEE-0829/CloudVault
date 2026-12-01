import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { applyBwLimit, bwlimitRate } from '../src/main/transfer/bwlimit'

describe('bwlimitRate', () => {
  it('builds the UPLOAD:DOWNLOAD rate string', () => {
    expect(bwlimitRate({})).toBe('off')
    expect(bwlimitRate({ uploadMBps: 5 })).toBe('5M:off')
    expect(bwlimitRate({ downloadMBps: 10 })).toBe('off:10M')
    expect(bwlimitRate({ uploadMBps: 2.5, downloadMBps: 0 })).toBe('2.5M:off')
    expect(bwlimitRate({ uploadMBps: 5, downloadMBps: 10 })).toBe('5M:10M')
  })

  it('treats zero, negative and NaN as no limit', () => {
    expect(bwlimitRate({ uploadMBps: -1, downloadMBps: NaN })).toBe('off')
  })
})

describe('applyBwLimit', () => {
  let tmp: string
  let daemon: RcloneDaemon

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-bwlimit-'))
    const conf = path.join(tmp, 'rclone.conf')
    fs.writeFileSync(conf, '')
    daemon = new RcloneDaemon({ configPath: conf })
    await daemon.start()
  }, 60000)

  afterAll(async () => {
    await daemon?.stop()
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('sets the upload limit on the running daemon and clears it again', async () => {
    await applyBwLimit(daemon.rc, { uploadMBps: 5 })
    const set = await daemon.rc('core/bwlimit')
    expect(set.bytesPerSecondTx).toBe(5 * 1024 * 1024)
    expect(set.bytesPerSecondRx).toBeLessThan(0)

    await applyBwLimit(daemon.rc, {})
    const off = await daemon.rc('core/bwlimit')
    expect(off.bytesPerSecondTx).toBeLessThan(0)
    expect(off.bytesPerSecondRx).toBeLessThan(0)
  })
})
