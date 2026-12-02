import { describe, expect, it } from 'vitest'
import {
  assertWritable,
  buildCheck,
  buildCopy,
  buildCopyFile,
  buildMkdir,
  buildVaultDeleteFile,
  buildVaultPurge,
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

  it('buildCopy passes filesFromRaw and group through, and still refuses a protected destination', () => {
    const cmd = buildCopy({
      srcFs: 'C:\\pc',
      dstFs: 'gcrypt:a',
      protectedRemotes: prot,
      filesFromRaw: 'C:\\tmp\\list.txt',
      group: 'transfer-1'
    })
    expect(cmd.path).toBe('sync/copy')
    expect(cmd.params._filter).toEqual({ FilesFromRaw: ['C:\\tmp\\list.txt'] })
    expect(cmd.params._group).toBe('transfer-1')
    // Without them nothing changes.
    const plain = buildCopy({ srcFs: 'C:\\pc', dstFs: 'gcrypt:a', protectedRemotes: prot })
    expect(plain.params).not.toHaveProperty('_filter')
    expect(plain.params).not.toHaveProperty('_group')
    expect(() =>
      buildCopy({ srcFs: 'C:\\pc', dstFs: 'mega:a', protectedRemotes: prot, filesFromRaw: 'C:\\tmp\\list.txt', group: 'g' })
    ).toThrow(ProtectedRemoteError)
  })

  it('buildCopyFile passes group through', () => {
    const cmd = buildCopyFile({
      srcFs: 'C:\\pc',
      srcRemote: 'Mixed/new.txt',
      dstFs: 'gcrypt:a',
      dstRemote: 'mixed/new.txt',
      protectedRemotes: prot,
      group: 'transfer-1'
    })
    expect(cmd.params._group).toBe('transfer-1')
    const plain = buildCopyFile({ srcFs: 'C:\\pc', srcRemote: 'a', dstFs: 'gcrypt:a', dstRemote: 'a', protectedRemotes: prot })
    expect(plain.params).not.toHaveProperty('_group')
  })

  it('buildCopy and buildCopyFile pass ignoreExisting through', () => {
    const copy = buildCopy({ srcFs: 'C:\\pc', dstFs: 'gcrypt:a', protectedRemotes: prot, ignoreExisting: true })
    expect((copy.params._config as any).IgnoreExisting).toBe(true)
    const file = buildCopyFile({
      srcFs: 'C:\\pc',
      srcRemote: 'a',
      dstFs: 'gcrypt:a',
      dstRemote: 'a',
      protectedRemotes: prot,
      ignoreExisting: true
    })
    expect(file.params._config).toEqual({ IgnoreExisting: true })
    // Without it nothing changes.
    expect(buildCopy({ srcFs: 'C:\\pc', dstFs: 'gcrypt:a', protectedRemotes: prot }).params._config).not.toHaveProperty(
      'IgnoreExisting'
    )
    expect(
      buildCopyFile({ srcFs: 'C:\\pc', srcRemote: 'a', dstFs: 'gcrypt:a', dstRemote: 'a', protectedRemotes: prot }).params
    ).not.toHaveProperty('_config')
  })

  it('buildMkdir refuses a protected remote', () => {
    expect(buildMkdir({ fs: 'gcrypt:a', remote: 'b/c', protectedRemotes: prot })).toEqual({
      path: 'operations/mkdir',
      params: { fs: 'gcrypt:a', remote: 'b/c' }
    })
    expect(buildMkdir({ fs: 'D:\\restore', remote: 'x', protectedRemotes: prot }).params).toEqual({ fs: 'D:\\restore', remote: 'x' })
    for (const fs of targets) {
      expect(() => buildMkdir({ fs, remote: 'x', protectedRemotes: prot })).toThrow(ProtectedRemoteError)
    }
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

describe('vault delete builders', () => {
  const prot = ['mega']
  it('build a delete of one file and a purge of one folder inside the vault remote', () => {
    expect(buildVaultDeleteFile({ vaultRemote: 'gcrypt', path: '애니/메모: 1.txt', protectedRemotes: prot })).toEqual({ path: 'operations/deletefile', params: { fs: 'gcrypt:', remote: '애니/메모: 1.txt' } })
    expect(buildVaultPurge({ vaultRemote: 'gcrypt', path: '애니/옛 폴더', protectedRemotes: prot })).toEqual({ path: 'operations/purge', params: { fs: 'gcrypt:', remote: '애니/옛 폴더', _async: true } })
  })
  it.each(['', 'mega', 'MEGA', ':local', 'gcrypt:other', 'a/b', 'a\\b', 'a,b=c'])('refuse %j as the remote to delete in', (remote) => {
    expect(() => buildVaultDeleteFile({ vaultRemote: remote, path: 'a.txt', protectedRemotes: prot })).toThrow(ProtectedRemoteError)
    expect(() => buildVaultPurge({ vaultRemote: remote, path: 'a', protectedRemotes: prot })).toThrow(ProtectedRemoteError)
  })
  it.each(['', '/', 'a/', '/a', 'a//b', '../a', 'a/../b', 'a\\b', '.'])('refuse the path %j (the vault root can never be deleted)', (p) => {
    expect(() => buildVaultDeleteFile({ vaultRemote: 'gcrypt', path: p, protectedRemotes: prot })).toThrow(ProtectedRemoteError)
    expect(() => buildVaultPurge({ vaultRemote: 'gcrypt', path: p, protectedRemotes: prot })).toThrow(ProtectedRemoteError)
  })
  it('refuse a vault remote that is itself protected (a vault wrapped around the source)', () => {
    expect(() => buildVaultPurge({ vaultRemote: 'gcrypt', path: 'a', protectedRemotes: ['mega', 'gcrypt'] })).toThrow(ProtectedRemoteError)
  })
  it('refuse a one-letter remote name: rclone reads "C:" as the local drive C:', () => {
    expect(() => buildVaultDeleteFile({ vaultRemote: 'C', path: 'Windows/a.txt', protectedRemotes: prot })).toThrow(ProtectedRemoteError)
    expect(() => buildVaultPurge({ vaultRemote: 'C', path: 'Windows', protectedRemotes: prot })).toThrow(ProtectedRemoteError)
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
