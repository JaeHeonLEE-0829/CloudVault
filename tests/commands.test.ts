import { describe, expect, it } from 'vitest'
import {
  assertWritable,
  buildCheck,
  buildCopy,
  buildCopyFile,
  buildEncode,
  buildMkdir,
  buildTrashRestoreDir,
  buildTrashRestoreFile,
  buildVaultDeleteFile,
  buildVaultMoveDir,
  buildVaultRmdir,
  buildVaultMoveFile,
  buildVaultPurge,
  computeProtected,
  freshVaultFs,
  freshVaultTopFs,
  ProtectedRemoteError,
  remoteOf,
  trashViewFs,
  vaultTopFs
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

  it('v13 B3: multiThread sets the streams and the size they start at, for a list copy and for a file; without it rclone’s own', () => {
    const multiThread = { streams: 4, cutoffBytes: 64 * 1024 * 1024 }
    const copy = buildCopy({ srcFs: 'gcrypt:a', dstFs: 'C:\\pc', protectedRemotes: prot, multiThread })
    expect(copy.params._config).toMatchObject({ MultiThreadStreams: 4, MultiThreadCutoff: 67108864 })
    const file = buildCopyFile({ srcFs: 'gcrypt:', srcRemote: 'a', dstFs: 'C:\\pc', dstRemote: 'a', protectedRemotes: prot, multiThread })
    expect(file.params._config).toEqual({ MultiThreadStreams: 4, MultiThreadCutoff: 67108864 })
    expect(buildCopy({ srcFs: 'gcrypt:a', dstFs: 'C:\\pc', protectedRemotes: prot }).params._config).not.toHaveProperty('MultiThreadStreams')
    expect(buildCopyFile({ srcFs: 'gcrypt:', srcRemote: 'a', dstFs: 'C:\\pc', dstRemote: 'a', protectedRemotes: prot }).params).not.toHaveProperty('_config')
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

describe('trash restore commands', () => {
  const src = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
  const ID = '1AbC_def-123'

  it('names one Drive folder by its id, as the trash sees it or as the vault has it', () => {
    expect(trashViewFs({ ...src, dirId: ID, trashed: true })).toBe('gcrypt,remote="gdrive,trashed_only,root_folder_id=1AbC_def-123:":')
    expect(trashViewFs({ ...src, dirId: ID, trashed: false })).toBe('gcrypt,remote="gdrive,root_folder_id=1AbC_def-123:":')
  })
  it('asks the vault remote for encrypted paths', () => {
    expect(buildEncode({ vaultRemote: 'gcrypt', paths: ['사진/a.txt', 'b'] })).toEqual({ path: 'backend/command', params: { command: 'encode', fs: 'gcrypt:', arg: ['사진/a.txt', 'b'] } })
  })
  it('restores one file by its id into the vault folder of the Drive remote, by a destination string rclone has not seen before', () => {
    expect(buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa/bbb', nonce: 'cv-1', protectedRemotes: ['mega'] })).toEqual({
      path: 'backend/command',
      params: { command: 'copyid', fs: 'gdrive:', arg: [ID, 'gdrive,server_side_across_configs,description=cv-1:vault/aaa/bbb'], _async: true }
    })
  })
  it('restores one folder by its id, leaving files that exist alone, by a destination string rclone has not seen before', () => {
    const cmd = buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: ['mega'], group: 'g1' })
    expect(cmd).toEqual({
      path: 'sync/copy',
      params: {
        srcFs: 'gdrive,trashed_only,server_side_across_configs,root_folder_id=1AbC_def-123:',
        dstFs: 'gdrive,server_side_across_configs,description=cv-1:vault/aaa',
        createEmptySrcDirs: true, _async: true, _group: 'g1',
        _config: { IgnoreExisting: true, Transfers: 4, Checkers: 8, LowLevelRetries: 20 }
      }
    })
    expect('_group' in buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] }).params).toBe(false)
  })
  it('names a vault folder by a string rclone has not seen before; the top of the vault keeps its plain string', () => {
    expect(freshVaultFs({ ...src, path: '사진/여행', nonce: 'cv-1' })).toBe('gcrypt,remote="gdrive,description=cv-1:vault":사진/여행')
    expect(freshVaultFs({ ...src, path: '', nonce: 'cv-1' })).toBe('gcrypt:')
    // Another nonce is another string; the longest the rule takes is taken.
    const longest = 'a'.repeat(40)
    expect(freshVaultFs({ ...src, path: 'a', nonce: longest })).toBe(`gcrypt,remote="gdrive,description=${longest}:vault":a`)
    // A ':' or a '"' in a vault path is part of a name: rclone reads the path after the remote's closing quote verbatim.
    expect(freshVaultFs({ ...src, vaultRemote: 'my crypt', driveRemote: 'g.d+1@x', path: 'a:b/"c"', nonce: 'x' })).toBe('my crypt,remote="g.d+1@x,description=x:vault":a:b/"c"')
  })
  it('takes a nonce only of letters, digits and "-", 1 to 40 of them, in every builder that names one', () => {
    const fresh = (o: object) => () => freshVaultFs({ ...src, path: '사진', nonce: 'cv-1', ...o })
    const file = (o: object) => () => buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [], ...o })
    const dir = (o: object) => () => buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [], ...o })
    for (const bad of ['a,b', 'a"b', 'a:b', 'a/b', 'a\\b', 'a b', '', 'a'.repeat(41), "a'b", 'a=b', 'a_b', undefined, 7]) {
      expect(fresh({ nonce: bad })).toThrow(ProtectedRemoteError)
      expect(fresh({ nonce: bad, path: '' })).toThrow(ProtectedRemoteError)
      expect(file({ nonce: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ nonce: bad })).toThrow(ProtectedRemoteError)
    }
  })
  it('names only a folder inside the vault, of a well-formed vault config, as a fresh string', () => {
    const fresh = (o: object) => () => freshVaultFs({ ...src, path: '사진', nonce: 'cv-1', ...o })
    for (const bad of ['..', 'a/../b', '/a', 'a/', 'a\\b', 'a//b', '.']) expect(fresh({ path: bad })).toThrow(ProtectedRemoteError)
    for (const bad of ['', 'C', 'g,x', 'g"x', 'g:x', 'g/x', 'g\\x', ' gdrive', '-g']) {
      expect(fresh({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(fresh({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
    }
    expect(fresh({ driveRemote: 'gcrypt' })).toThrow(ProtectedRemoteError) // the two remotes must differ
    for (const bad of ['', '..', 'a/../b', '/a', 'a\\b']) expect(fresh({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
    // The vault folder sits inside the quoted value: a '"' there would end it.
    expect(fresh({ vaultFolder: 'va"ult' })).toThrow(ProtectedRemoteError)
    expect(fresh({ vaultFolder: 'va"ult', path: '' })).toThrow(ProtectedRemoteError)
  })
  it("names the top of the vault by a string rclone has not seen before (a picker window's own)", () => {
    expect(freshVaultTopFs({ ...src, nonce: 'cv-1' })).toBe('gcrypt,remote="gdrive,description=cv-1:vault":')
    // freshVaultFs names a folder by the same string, the folder after it.
    expect(freshVaultFs({ ...src, path: '사진/여행', nonce: 'cv-1' })).toBe(freshVaultTopFs({ ...src, nonce: 'cv-1' }) + '사진/여행')
    expect(freshVaultTopFs({ ...src, vaultRemote: 'my crypt', driveRemote: 'g.d+1@x', vaultFolder: 'a/b', nonce: 'x' })).toBe(
      'my crypt,remote="g.d+1@x,description=x:a/b":'
    )
    const top = (o: object) => () => freshVaultTopFs({ ...src, nonce: 'cv-1', ...o })
    for (const bad of ['a,b', 'a"b', 'a:b', 'a/b', 'a\\b', 'a b', '', 'a'.repeat(41), "a'b", 'a=b', 'a_b', undefined, 7]) {
      expect(top({ nonce: bad })).toThrow(ProtectedRemoteError)
    }
    for (const bad of ['', 'C', 'g,x', 'g"x', 'g:x', 'g/x', 'g\\x', ' gdrive', '-g']) {
      expect(top({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(top({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
    }
    expect(top({ driveRemote: 'gcrypt' })).toThrow(ProtectedRemoteError) // the two remotes must differ
    for (const bad of ['', '..', 'a/../b', '/a', 'a\\b']) expect(top({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
    // The vault folder sits inside the quoted value: a '"' there would end it.
    expect(top({ vaultFolder: 'va"ult' })).toThrow(ProtectedRemoteError)
  })
  it('refuses anything that could reach outside the vault folder or break the fs string', () => {
    const file = (o: object) => () => buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: ['mega'], ...o })
    const dir = (o: object) => () => buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: ['mega'], ...o })
    const view = (o: object) => () => trashViewFs({ ...src, dirId: ID, trashed: true, ...o })
    for (const bad of ['', 'a,b', 'a"b', 'a:b', 'a/b', 'short', '1AbC_def-123:', '../1AbC_def-123']) {
      expect(file({ fileId: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ dirId: bad })).toThrow(ProtectedRemoteError)
      expect(view({ dirId: bad })).toThrow(ProtectedRemoteError)
    }
    for (const bad of ['', '..', 'a/../b', '/a', 'a/', 'a\\b', 'a//b']) {
      expect(file({ encPath: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ encPath: bad })).toThrow(ProtectedRemoteError)
      expect(file({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
    }
    for (const bad of ['', 'C', 'g,x', 'g"x', 'g:x', 'g/x', 'g\\x']) {
      expect(file({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(view({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(view({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
      expect(() => buildEncode({ vaultRemote: bad, paths: ['a'] })).toThrow(ProtectedRemoteError)
    }
    expect(file({ driveRemote: 'gcrypt' })).toThrow(ProtectedRemoteError) // the two remotes must differ
    expect(file({ driveRemote: 'mega' })).toThrow(ProtectedRemoteError) // protected
    expect(dir({ driveRemote: 'MEGA' })).toThrow(ProtectedRemoteError)
    expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: [] })).toThrow(ProtectedRemoteError)
    expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: ['a', ''] })).toThrow(ProtectedRemoteError)
    expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: ['a/../b'] })).toThrow(ProtectedRemoteError)
  })
  it('refuses a backslash in a remote name by the character check itself, not only by the round-trip', () => {
    // The two checks have different messages: this one must come from the character class.
    expect(() => trashViewFs({ ...src, dirId: ID, trashed: true, driveRemote: 'g\\x' })).toThrow(/not a drive remote name/)
    expect(() => trashViewFs({ ...src, dirId: ID, trashed: true, vaultRemote: 'g\\x' })).toThrow(/not a vault remote name/)
    expect(() => buildEncode({ vaultRemote: 'g\\x', paths: ['a'] })).toThrow(/not a vault remote name/)
  })
  it('refuses paths that is not an array', () => {
    expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: 'a' as never })).toThrow(ProtectedRemoteError)
  })
  it('takes only remote names rclone itself would take', () => {
    const file = (o: object) => () => buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: ['mega'], ...o })
    const dir = (o: object) => () => buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: ['mega'], ...o })
    const view = (o: object) => () => trashViewFs({ ...src, dirId: ID, trashed: true, ...o })
    for (const bad of ["g'x", 'g{abc}', 'g=x', ' gdrive', 'gdrive ', '-g']) {
      expect(view({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(view({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
      expect(file({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ driveRemote: bad })).toThrow(ProtectedRemoteError)
      expect(file({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
      expect(dir({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
      expect(() => buildEncode({ vaultRemote: bad, paths: ['a'] })).toThrow(ProtectedRemoteError)
    }
    expect(buildEncode({ vaultRemote: 'my crypt', paths: ['a'] }).params.fs).toBe('my crypt:')
    expect(trashViewFs({ ...src, vaultRemote: 'my crypt', driveRemote: 'g.d+1@x', dirId: ID, trashed: true })).toBe('my crypt,remote="g.d+1@x,trashed_only,root_folder_id=1AbC_def-123:":')
    expect(buildTrashRestoreFile({ ...src, driveRemote: '드라이브', fileId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] }).params.fs).toBe('드라이브:')
    expect(buildTrashRestoreDir({ ...src, driveRemote: 'g.d+1@x', dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] }).params.dstFs).toBe('g.d+1@x,server_side_across_configs,description=cv-1:vault/aaa')
  })
  it('applies the shared guard in every function', () => {
    const same = { ...src, driveRemote: 'gcrypt' }
    expect(() => buildTrashRestoreDir({ ...same, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] })).toThrow(ProtectedRemoteError)
    expect(() => trashViewFs({ ...same, dirId: ID, trashed: false })).toThrow(ProtectedRemoteError)
    expect(() => freshVaultFs({ ...same, path: 'a', nonce: 'cv-1' })).toThrow(ProtectedRemoteError)
    expect(() => freshVaultTopFs({ ...same, nonce: 'cv-1' })).toThrow(ProtectedRemoteError)
    for (const bad of ['C', 'g,x']) {
      expect(() => buildTrashRestoreFile({ ...src, vaultRemote: bad, fileId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] })).toThrow(ProtectedRemoteError)
      expect(() => buildTrashRestoreDir({ ...src, vaultRemote: bad, dirId: ID, encPath: 'aaa', nonce: 'cv-1', protectedRemotes: [] })).toThrow(ProtectedRemoteError)
    }
  })
})

describe('vault moves', () => {
  const fresh = { driveRemote: 'gdrive', vaultFolder: 'vault', nonce: 'cv-1' }
  const freshTop = 'gcrypt,remote="gdrive,description=cv-1:vault":'
  const base = { vaultRemote: 'gcrypt', fresh: null, protectedRemotes: ['mega'] }

  it("vaultTopFs: null -> plain remote, fresh -> fresh top; refuses 'C', 'g:x' and a bad nonce", () => {
    expect(vaultTopFs('gcrypt', null)).toBe('gcrypt:')
    expect(vaultTopFs('gcrypt', fresh)).toBe(freshTop)
    expect(() => vaultTopFs('C', null)).toThrow(ProtectedRemoteError)
    expect(() => vaultTopFs('g:x', null)).toThrow(ProtectedRemoteError)
    expect(() => vaultTopFs('gcrypt', { ...fresh, nonce: 'bad nonce"' })).toThrow(ProtectedRemoteError)
  })

  it('vaultTopFs: refuses a fresh top whose Drive remote or vault folder is no plain name (B18)', () => {
    for (const driveRemote of ['', 'C', 'g:x', 'g,x', 'g"x', 'g/x', 'g\\x', 'gdrive ', 'gcrypt']) {
      expect(() => vaultTopFs('gcrypt', { ...fresh, driveRemote }), JSON.stringify(driveRemote)).toThrow(ProtectedRemoteError)
    }
    for (const vaultFolder of ['', '..', '../x', 'a/../b', 'a\\b', 'va"ult']) {
      expect(() => vaultTopFs('gcrypt', { ...fresh, vaultFolder }), JSON.stringify(vaultFolder)).toThrow(ProtectedRemoteError)
    }
    // A folder below the top of the Drive is a vault folder like any other.
    expect(vaultTopFs('gcrypt', { ...fresh, vaultFolder: 'backup/vault' })).toBe('gcrypt,remote="gdrive,description=cv-1:backup/vault":')
  })

  it('buildVaultMoveFile: one top for both sides, plain and fresh; never onto a name that is there (IgnoreExisting) and in a group of its own (v13.6 M1)', () => {
    expect(buildVaultMoveFile({ ...base, from: 'a/x.txt', to: 'b/x.txt', group: 'g0' })).toEqual({
      path: 'operations/movefile',
      params: { srcFs: 'gcrypt:', srcRemote: 'a/x.txt', dstFs: 'gcrypt:', dstRemote: 'b/x.txt', _config: { IgnoreExisting: true }, _group: 'g0' }
    })
    expect(buildVaultMoveFile({ ...base, fresh, from: 'a', to: 'b', group: 'g1' })).toEqual({
      path: 'operations/movefile',
      params: { srcFs: freshTop, srcRemote: 'a', dstFs: freshTop, dstRemote: 'b', _config: { IgnoreExisting: true }, _group: 'g1' }
    })
    // Without a group of its own the call's stats could not tell a move from a skip.
    expect(() => buildVaultMoveFile({ ...base, from: 'a', to: 'b', group: '' })).toThrow(ProtectedRemoteError)
    expect(() => buildVaultMoveFile({ ...base, from: 'a', to: 'b' } as never)).toThrow(ProtectedRemoteError)
  })

  it('buildVaultRmdir (v13.1): a plain operations/rmdir of one folder under the one top, never the top, never a protected remote', () => {
    expect(buildVaultRmdir({ ...base, path: '사진/사진' })).toEqual({ path: 'operations/rmdir', params: { fs: 'gcrypt:', remote: '사진/사진' } })
    expect(buildVaultRmdir({ ...base, fresh, path: 'a' })).toEqual({ path: 'operations/rmdir', params: { fs: freshTop, remote: 'a' } })
    for (const bad of [{ path: '' }, { path: '../a' }, { path: 'a\\b' }, { protectedRemotes: ['gcrypt'] }, { vaultRemote: 'C' }]) {
      expect(() => buildVaultRmdir({ ...base, path: 'a', ...bad })).toThrow(ProtectedRemoteError)
    }
  })

  it('buildVaultMoveDir: sync/move between two paths under one top, as a job, never a filter', () => {
    expect(buildVaultMoveDir({ ...base, from: 'a', to: 'b/c' })).toEqual({
      path: 'sync/move',
      params: { srcFs: 'gcrypt:a', dstFs: 'gcrypt:b/c', createEmptySrcDirs: true, deleteEmptySrcDirs: false, _async: true }
    })
    expect(buildVaultMoveDir({ ...base, fresh, from: 'a', to: 'b', group: 'g1' })).toEqual({
      path: 'sync/move',
      params: { srcFs: freshTop + 'a', dstFs: freshTop + 'b', createEmptySrcDirs: true, deleteEmptySrcDirs: false, _async: true, _group: 'g1' }
    })
  })

  it("refuses the root, '..', '\\', from === to, a move into itself ('a' -> 'a/b') or onto its own parent path ('a/b' -> 'a'), a protected vault remote", () => {
    for (const build of [buildVaultMoveFile, buildVaultMoveDir]) {
      const bad = (o: object) => () => build({ ...base, from: 'a', to: 'b', group: 'g', ...o })
      expect(bad({ from: '' })).toThrow(ProtectedRemoteError)
      expect(bad({ to: '' })).toThrow(ProtectedRemoteError)
      expect(bad({ to: '../b' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a/./b' })).toThrow(ProtectedRemoteError)
      expect(bad({ to: 'b\\c' })).toThrow(ProtectedRemoteError)
      expect(bad({ to: 'a' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a', to: 'a/b' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a/b', to: 'a' })).toThrow(ProtectedRemoteError)
      // The same two rules further down (B17): onto a folder above it, into a folder below it.
      expect(bad({ from: 'a/b/c', to: 'a/b' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a/b/c', to: 'a' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a', to: 'a/b/c' })).toThrow(ProtectedRemoteError)
      expect(bad({ from: 'a/b', to: 'a/b/c/d' })).toThrow(ProtectedRemoteError)
      // Beside it, at any depth, is a move like any other.
      expect(bad({ from: 'a/b/c', to: 'a/b/d' })).not.toThrow()
      expect(bad({ from: 'a/b/c', to: 'a/c' })).not.toThrow()
      expect(bad({ from: 'a/b/c', to: 'c' })).not.toThrow()
      expect(bad({ vaultRemote: 'mega', protectedRemotes: ['gcrypt', 'mega'] })).toThrow(ProtectedRemoteError)
      expect(bad({ protectedRemotes: ['gcrypt'] })).toThrow(ProtectedRemoteError)
      expect(bad({ vaultRemote: 'C' })).toThrow(ProtectedRemoteError)
      expect(bad({ fresh, protectedRemotes: ['gcrypt'] })).toThrow(ProtectedRemoteError)
      // A path that merely starts with the same letters is not inside it.
      expect(bad({ from: 'a', to: 'ab' })).not.toThrow()
    }
  })

  it('allows a case-only rename (abc -> ABC)', () => {
    expect(buildVaultMoveFile({ ...base, from: 'abc', to: 'ABC', group: 'g' }).params).toMatchObject({ srcRemote: 'abc', dstRemote: 'ABC' })
    expect(buildVaultMoveDir({ ...base, from: 'x/abc', to: 'x/ABC' }).params).toMatchObject({ srcFs: 'gcrypt:x/abc', dstFs: 'gcrypt:x/ABC' })
  })
})
