// An obscured password can start with '-'. `rclone reveal` must still accept it.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import * as setup from '../src/main/setup'
import type { Settings } from '../src/shared/types'

const settings: Settings = {
  sourceRemote: 'src',
  driveRemote: 'gdrive',
  vaultRemote: 'gcrypt',
  vaultFolder: 'vault',
  mountPoint: 'X:',
  autoMount: false,
  recoveryKitSaved: false,
  extraProtected: []
}

let tmp: string
let daemon: RcloneDaemon

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'cloudvault-reveal-'))
  const conf = path.join(tmp, 'rclone.conf')
  writeFileSync(conf, '')
  daemon = new RcloneDaemon({ configPath: conf })
  await daemon.start()
  await daemon.rc('config/create', { name: 'gdrive', type: 'alias', parameters: { remote: tmp } })
}, 30000)

afterAll(async () => {
  await daemon?.stop()
  rmSync(tmp, { recursive: true, force: true })
})

it('exports the recovery kit when an obscured password begins with a dash', async () => {
  // Obscuring is randomised: keep going until one value starts with '-'.
  const obscure = (): string =>
    execFileSync(daemon.rclonePath, ['obscure', 'my vault password 1'], { encoding: 'utf8' }).trim()
  let dashed = ''
  for (let i = 0; i < 2000 && !dashed; i++) {
    const o = obscure()
    if (o.startsWith('-')) dashed = o
  }
  expect(dashed, 'no obscured value starting with "-" was produced').not.toBe('')
  await daemon.rc('config/create', {
    name: 'gcrypt',
    type: 'crypt',
    parameters: { remote: 'gdrive:vault', password: dashed, password2: dashed },
    opt: { noObscure: true }
  })
  const kit = await setup.recoveryKitText(daemon.rc, daemon.rclonePath, settings)
  expect(kit).toContain('my vault password 1')
}, 240000)
