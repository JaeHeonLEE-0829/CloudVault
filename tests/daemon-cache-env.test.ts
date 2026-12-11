// v13.9 A: the playback cache reaches rclone through the daemon's environment, read anew at every launch. A real
// `rclone rcd` on a scratch config (no remotes, nothing mounted) and a temp cache folder: config/paths and options/get
// show the values, and a restart takes changed ones.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { RcloneDaemon } from '../src/main/rclone/daemon'
import { cacheEnv, cacheRootOf } from '../src/main/vault/playbackCache'
import type { CacheMaxAge } from '../src/shared/types'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-cacheenv-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('the daemon’s cache environment', () => {
  it('reaches rclone, and a restart takes the new values', async () => {
    const conf = path.join(tmp, 'rclone.conf')
    fs.writeFileSync(conf, '')
    let now: { root: string | null; maxGB: number; maxAge: CacheMaxAge } = { root: cacheRootOf(path.join(tmp, 'a')), maxGB: 10, maxAge: '1h' }
    const daemon = new RcloneDaemon({ configPath: conf, env: () => cacheEnv(now) })
    try {
      await daemon.start()
      const paths = await daemon.rc<{ cache: string }>('config/paths')
      expect(path.resolve(paths.cache)).toBe(path.resolve(now.root!))
      const o = await daemon.rc<{ vfs: { CacheMaxSize: number; CacheMaxAge: number } }>('options/get')
      expect(o.vfs.CacheMaxSize).toBe(10 * 1024 ** 3)
      expect(o.vfs.CacheMaxAge).toBe(3600 * 1e9)

      now = { root: cacheRootOf(path.join(tmp, 'b')), maxGB: 0, maxAge: '7d' }
      await daemon.restart()
      const paths2 = await daemon.rc<{ cache: string }>('config/paths')
      expect(path.resolve(paths2.cache)).toBe(path.resolve(now.root!))
      const o2 = await daemon.rc<{ vfs: { CacheMaxSize: number; CacheMaxAge: number } }>('options/get')
      // 'off' is rclone's "no limit" (-1).
      expect(o2.vfs.CacheMaxSize).toBe(-1)
      expect(o2.vfs.CacheMaxAge).toBe(168 * 3600 * 1e9)
    } finally {
      await daemon.stop()
    }
  }, 60_000)
})
