// The folder restore's own _config and createEmptySrcDirs, sent to a real rclone with two local folders in
// place of the Drive ends: does the option we rely on really leave a file that exists as it is?
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { waitJob } from '../src/main/rclone/client'
import { buildTrashRestoreDir } from '../src/main/rclone/commands'
import { openVault, put, type VaultFixture } from './transfer-fixture'

let fx: VaultFixture
let work: string

beforeAll(async () => {
  fx = await openVault('cloudvault-trashcmd-')
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudvault-trashdirs-'))
}, 60000)

afterAll(async () => {
  await fx?.close()
  if (work) fs.rmSync(work, { recursive: true, force: true })
})

describe('trash folder restore options', () => {
  it('a folder restore copies what is missing and leaves a file that exists as it is', async () => {
    const srcDir = path.join(work, 'src')
    const dstDir = path.join(work, 'dst')
    put(path.join(srcDir, 'a.txt'), 'from trash')
    put(path.join(srcDir, 'sub', 'b.txt'), 'b')
    fs.mkdirSync(path.join(srcDir, 'empty'), { recursive: true })
    put(path.join(dstDir, 'a.txt'), 'kept as it is')

    const cmd = buildTrashRestoreDir({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault', dirId: '1AbC_def-123', encPath: 'x', protectedRemotes: [] })
    const { jobid } = await fx.daemon.rc<{ jobid: number }>(cmd.path, { ...cmd.params, srcFs: srcDir, dstFs: dstDir })
    expect((await waitJob(fx.daemon.rc, jobid, { pollMs: 100 })).success).toBe(true)
    expect(fs.readFileSync(path.join(dstDir, 'a.txt'), 'utf8')).toBe('kept as it is')
    expect(fs.readFileSync(path.join(dstDir, 'sub', 'b.txt'), 'utf8')).toBe('b')
    expect(fs.statSync(path.join(dstDir, 'empty')).isDirectory()).toBe(true)
  })
})
