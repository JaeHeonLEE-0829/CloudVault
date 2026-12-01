import { describe, expect, it } from 'vitest'
import {
  assertWritable,
  buildCheck,
  buildCopy,
  buildCopyFile,
  computeProtected,
  ProtectedRemoteError,
  remoteOf
} from '../src/main/rclone/commands'

describe('remoteOf', () => {
  it('parses remote names and ignores local paths', () => {
    expect(remoteOf('mega:')).toBe('mega')
    expect(remoteOf('mega:a/b')).toBe('mega')
    expect(remoteOf('mega,user=x:a')).toBe('mega')
    expect(remoteOf('C:\\data')).toBeNull()
    expect(remoteOf('D:/data')).toBeNull()
    expect(remoteOf('/tmp/x')).toBeNull()
    expect(remoteOf(':mega,user=x:a')).toBe(':mega')
  })
})

describe('MEGA protection invariant', () => {
  const prot = ['mega']
  const targets = ['mega:', 'mega:a/b', 'MEGA:x', 'mega,user=a:', ':mega,user=a:x', ':local:C:/x']

  it.each(targets)('refuses %s as a copy destination', (dst) => {
    expect(() => buildCopy({ srcFs: 'gcrypt:a', dstFs: dst, protectedRemotes: prot })).toThrow(ProtectedRemoteError)
    expect(() =>
      buildCopyFile({ srcFs: 'gcrypt:', srcRemote: 'a', dstFs: dst, dstRemote: 'a', protectedRemotes: prot })
    ).toThrow(ProtectedRemoteError)
  })

  it('allows the vault and local folders as destinations', () => {
    expect(() => assertWritable('gcrypt:a', prot)).not.toThrow()
    expect(() => assertWritable('D:\\restore', prot)).not.toThrow()
  })

  it('only ever emits sync/copy for bulk transfers', () => {
    const cmd = buildCopy({ srcFs: 'mega:a', dstFs: 'gcrypt:a', protectedRemotes: prot })
    expect(cmd.path).toBe('sync/copy')
    expect(cmd.params).toMatchObject({ srcFs: 'mega:a', dstFs: 'gcrypt:a', _async: true })
  })

  it('can list both sides in one go (Google Drive answers that in a few hundred requests instead of one per folder)', () => {
    const cmd = buildCopy({ srcFs: 'mega:a', dstFs: 'gcrypt:a', protectedRemotes: prot, fastList: true })
    expect((cmd.params._config as any).UseListR).toBe(true)
    expect((buildCopy({ srcFs: 'mega:a', dstFs: 'gcrypt:a', protectedRemotes: prot }).params._config as any).UseListR).toBeUndefined()
  })

  it('limits depth for a root-files-only item', () => {
    const cmd = buildCopy({ srcFs: 'mega:', dstFs: 'gcrypt:', protectedRemotes: prot, rootFilesOnly: true })
    expect((cmd.params._config as any).MaxDepth).toBe(1)
  })

  it('check is one-way and size-only unless downloading', () => {
    const quick = buildCheck({ srcFs: 'mega:', dstFs: 'gcrypt:', download: false })
    expect(quick.path).toBe('operations/check')
    expect(quick.params).toMatchObject({ oneWay: true, download: false, _config: { SizeOnly: true } })
    expect(buildCheck({ srcFs: 'mega:', dstFs: 'gcrypt:', download: true }).params._config).not.toHaveProperty('SizeOnly')
  })

  it('check lists each side in one go: folder by folder, the whole vault took 20 minutes (2026-11-30)', () => {
    for (const download of [false, true]) {
      expect(buildCheck({ srcFs: 'mega:', dstFs: 'gcrypt:', download }).params._config).toMatchObject({ UseListR: true })
    }
  })
})

describe('computeProtected', () => {
  it('protects mega remotes, named extras and anything wrapping them', () => {
    const dump = {
      mega: { type: 'mega' },
      old: { type: 'mega' },
      megaalias: { type: 'alias', remote: 'mega:photos' },
      megacrypt: { type: 'crypt', remote: 'megaalias:x' },
      megadav: { type: 'webdav', url: 'http://127.0.0.1:4443' },
      uni: { type: 'union', upstreams: 'gdrive:a old:b' },
      gdrive: { type: 'drive' },
      gcrypt: { type: 'crypt', remote: 'gdrive:vault' }
    }
    const p = computeProtected(dump, ['megadav'])
    expect(p.sort()).toEqual(['mega', 'megaalias', 'megacrypt', 'megadav', 'old', 'uni'].sort())
    expect(p).not.toContain('gdrive')
    expect(p).not.toContain('gcrypt')
  })
})
