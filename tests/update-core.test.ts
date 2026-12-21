// v13.20: auto-update pure parts — versions, GitHub release parsing, headers, failures, token check, helper script.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  TOKEN_TEXT,
  UPDATE_API_LATEST,
  UPDATE_TEXT,
  checkUpdateToken,
  compareVersions,
  describeHttpFailure,
  digestMatches,
  githubHeaders,
  isNewer,
  normalizeVersion,
  parseLatest,
  parseVersion,
  pickAsset,
  safeAssetName
} from '../src/shared/update'
import { updaterDirOf } from '../src/main/update/updater'
import { encodePs, installScript, psQuote, writePending } from '../src/main/update/install'
import { semverOf } from '../scripts/releasePlan.mjs'

describe('versions', () => {
  it('reads v13.19 / 13.8.1 / V14 and fills three places', () => {
    expect(parseVersion('v13.19')).toEqual([13, 19, 0])
    expect(parseVersion('13.8.1')).toEqual([13, 8, 1])
    expect(parseVersion('V14')).toEqual([14, 0, 0])
    expect(parseVersion('v13.19.2-beta.1')).toEqual([13, 19, 2])
    expect(parseVersion(' 0.1.0 ')).toEqual([0, 1, 0])
    expect(normalizeVersion('v13.19')).toBe('13.19.0')
    expect(normalizeVersion('v13.8.1')).toBe('13.8.1')
  })

  it('refuses what is not a version', () => {
    for (const bad of ['', 'abc', 'v1.2.3.4', '1..2', 'v', null, undefined, 13, 'v13.x']) {
      expect(parseVersion(bad)).toBeNull()
      expect(normalizeVersion(bad)).toBeNull()
    }
  })

  it('compares by number, not by string', () => {
    expect(compareVersions('v13.19', '13.19.0')).toBe(0)
    expect(compareVersions('v13.20', '13.19.0')).toBe(1)
    expect(compareVersions('v13.9.1', '13.10.0')).toBe(-1)
    expect(compareVersions('v0.1.0', '13.19.0')).toBe(-1)
    expect(compareVersions('nope', '13.19.0')).toBeNull()
    expect(isNewer('v13.20', '13.19.0')).toBe(true)
    expect(isNewer('v13.19', '13.19.0')).toBe(false)
    expect(isNewer('v13.18', '13.19.0')).toBe(false)
    expect(isNewer('garbage', '13.19.0')).toBe(false)
  })

  it('release.mjs stamps the package version from the folder name (v13.19 → 13.19.0)', () => {
    expect(semverOf('v13.19')).toBe('13.19.0')
    expect(semverOf('13.19')).toBe('13.19.0')
    expect(semverOf('v13.8.1')).toBe('13.8.1')
    expect(semverOf('v14')).toBe('14.0.0')
    expect(semverOf('v013.019')).toBe('13.19.0')
    for (const bad of ['probe', 'v13.19-rc1', 'v1.2.3.4', '', '.', 'v13.x']) expect(semverOf(bad)).toBeNull()
  })
})

const asset = (o: Partial<Record<string, unknown>> = {}): Record<string, unknown> => ({
  id: 7,
  name: 'CloudVault-Setup-v13.19.exe',
  url: 'https://api.github.com/repos/JaeHeonLEE-0829/CloudVault/releases/assets/7',
  browser_download_url: 'https://github.com/JaeHeonLEE-0829/CloudVault/releases/download/v13.19/CloudVault-Setup-v13.19.exe',
  size: 165017830,
  digest: `sha256:${'a'.repeat(64)}`,
  ...o
})

describe('GitHub release', () => {
  it('picks the installer .exe and ignores metadata files', () => {
    const picked = pickAsset([
      { id: 1, name: 'latest.yml', url: 'https://api.github.com/x', browser_download_url: 'https://github.com/x', size: 10 },
      { id: 2, name: 'CloudVault-Setup-v13.19.exe.blockmap', url: 'https://api.github.com/x', browser_download_url: 'https://github.com/x', size: 10 },
      asset({ id: 3, name: 'notes.txt' }),
      asset()
    ])
    expect(picked).toMatchObject({ id: 7, name: 'CloudVault-Setup-v13.19.exe', size: 165017830, digest: `sha256:${'a'.repeat(64)}` })
  })

  it('prefers a Setup name and then the largest; a digest of another shape is dropped', () => {
    const picked = pickAsset([
      asset({ id: 1, name: 'portable.zip', size: 999999999 }),
      asset({ id: 2, name: 'CloudVault-helper.exe', size: 300 }),
      asset({ id: 3, name: 'CloudVault Setup 13.19.0.exe', size: 200, digest: 'md5:abc' }),
      asset({ id: 4, name: 'CloudVault Setup 13.19.0.exe', size: 100, digest: undefined })
    ])
    expect(picked).toMatchObject({ id: 3, size: 200, digest: null })
    expect(pickAsset([asset({ id: 5, name: 'other.exe' }), asset({ id: 6, name: 'uninstall.exe', size: 9 })])?.id).toBe(5)
    expect(pickAsset([])).toBeNull()
    expect(pickAsset(null)).toBeNull()
    expect(pickAsset([{ id: 1, name: 'x.exe', size: 1 }])).toBeNull() // no url at all
  })

  it('parses releases/latest; a release without an .exe keeps asset null', () => {
    const raw = {
      tag_name: 'v13.19',
      name: 'CloudVault v13.19 (경량 사본)',
      body: 'notes',
      published_at: '2026-12-21T01:02:03Z',
      html_url: 'https://github.com/JaeHeonLEE-0829/CloudVault/releases/tag/v13.19',
      assets: [asset()]
    }
    expect(parseLatest(raw)).toMatchObject({
      tag: 'v13.19',
      version: '13.19.0',
      title: 'CloudVault v13.19 (경량 사본)',
      notes: 'notes',
      publishedAt: '2026-12-21T01:02:03Z',
      pageUrl: 'https://github.com/JaeHeonLEE-0829/CloudVault/releases/tag/v13.19',
      asset: { id: 7 }
    })
    expect(parseLatest({ ...raw, assets: [{ id: 1, name: 'notes.txt', size: 3 }] })).toMatchObject({ tag: 'v13.19', asset: null })
    expect(parseLatest({ ...raw, tag_name: 'not-a-version' })).toBeNull()
    expect(parseLatest({ message: 'Not Found' })).toBeNull()
    expect(parseLatest(null)).toBeNull()
  })

  it('sends the token only when there is one; download asks for octet-stream', () => {
    expect(githubHeaders(null, false).Authorization).toBeUndefined()
    expect(githubHeaders(null, false).Accept).toBe('application/vnd.github+json')
    expect(githubHeaders('ghp_x', false)).toMatchObject({ Authorization: 'Bearer ghp_x', 'User-Agent': 'CloudVault-Updater' })
    expect(githubHeaders('ghp_x', true)).toMatchObject({ Authorization: 'Bearer ghp_x', Accept: 'application/octet-stream' })
    expect(UPDATE_API_LATEST).toBe('https://api.github.com/repos/JaeHeonLEE-0829/CloudVault/releases/latest')
  })

  it('shapes asset names for the disk', () => {
    expect(safeAssetName('CloudVault-Setup-v13.19.exe')).toBe('CloudVault-Setup-v13.19.exe')
    expect(safeAssetName('..\\..\\evil\\x y.exe')).toBe('x y.exe')
    expect(safeAssetName('a/b/c.exe')).toBe('c.exe')
    expect(safeAssetName('latest.yml')).toBe('CloudVault-Setup.exe')
    expect(safeAssetName('..')).toBe('CloudVault-Setup.exe')
    expect(safeAssetName(undefined)).toBe('CloudVault-Setup.exe')
    expect(safeAssetName(`${'a'.repeat(200)}.exe`)).toBe('CloudVault-Setup.exe')
  })

  it('matches GitHub digests case-insensitively', () => {
    const sha = createHash('sha256').update('abc').digest('hex')
    expect(digestMatches(`sha256:${sha}`, sha)).toBe(true)
    expect(digestMatches(`SHA256:${sha.toUpperCase()}`, sha)).toBe(true)
    expect(digestMatches(`sha256:${'0'.repeat(64)}`, sha)).toBe(false)
  })
})

describe('failures, token text', () => {
  it('says a token is needed for 404 without one, and points at permissions with one', () => {
    const anon = describeHttpFailure(404, false)
    expect(anon.phase).toBe('auth')
    expect(anon.message).toContain('비공개')
    expect(anon.message).toContain('토큰')
    const withToken = describeHttpFailure(404, true)
    expect(withToken.phase).toBe('auth')
    expect(withToken.message).toContain('Contents: Read')
    expect(describeHttpFailure(401, true)).toMatchObject({ phase: 'auth' })
    expect(describeHttpFailure(401, true).message).toContain('토큰')
    expect(describeHttpFailure(403, true).phase).toBe('error')
    expect(describeHttpFailure(500, false)).toMatchObject({ phase: 'error' })
    expect(describeHttpFailure(500, false).message).toContain('HTTP 500')
  })

  it('checks tokens: trimmed, plain letters/digits/underscore, at most 500', () => {
    expect(checkUpdateToken('  ghp_abc123  ')).toBe('ghp_abc123')
    expect(checkUpdateToken('github_pat_11AAA_bb')).toBe('github_pat_11AAA_bb')
    for (const bad of ['', '   ', 'ghp-abc', 'token with space', 'ghp/abc', null, 42]) {
      expect(() => checkUpdateToken(bad)).toThrow()
    }
    expect(() => checkUpdateToken('a'.repeat(501))).toThrow(TOKEN_TEXT.long)
    expect(() => checkUpdateToken('')).toThrow(TOKEN_TEXT.empty)
    expect(() => checkUpdateToken('a b')).toThrow(TOKEN_TEXT.bad)
    expect(UPDATE_TEXT.noAsset('v13.19')).toContain('v13.19')
    expect(UPDATE_TEXT.hashMismatch).toContain('해시')
  })
})

describe('install helper', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('quotes PowerShell strings by doubling apostrophes', () => {
    expect(psQuote(`C:\\Users\\o'brien\\setup.exe`)).toBe(`'C:\\Users\\o''brien\\setup.exe'`)
  })

  it('writes a script that waits for the app, installs silently and clears pending on success', () => {
    const plan = {
      pid: 4321,
      installer: `C:\\Users\\o'neil\\AppData\\Local\\cloudvault-updater\\downloads\\CloudVault-Setup-v13.19.exe`,
      pendingFile: 'C:\\Users\\o\\AppData\\Local\\cloudvault-updater\\pending',
      exePath: 'C:\\Users\\o\\AppData\\Local\\Programs\\CloudVault\\CloudVault.exe',
      relaunch: false,
      waitMs: 60000
    }
    const s = installScript(plan)
    expect(s).toContain('Get-Process -Id 4321')
    expect(s).toContain('WaitForExit(60000)')
    expect(s).toContain(`-FilePath 'C:\\Users\\o''neil\\AppData\\Local\\cloudvault-updater\\downloads\\CloudVault-Setup-v13.19.exe'`)
    expect(s).toContain(`-ArgumentList '/S'`)
    expect(s).toContain('-PassThru -Wait')
    expect(s).toContain(`if ($cv -and $cv.ExitCode -eq 0) {`)
    expect(s).toContain(`Remove-Item -LiteralPath 'C:\\Users\\o\\AppData\\Local\\cloudvault-updater\\pending' -Force`)
    expect(s).not.toContain('Start-Process -FilePath \'C:\\Users\\o\\AppData\\Local\\Programs')

    const relaunch = installScript({ ...plan, relaunch: true })
    expect(relaunch).toContain(`Start-Process -FilePath 'C:\\Users\\o\\AppData\\Local\\Programs\\CloudVault\\CloudVault.exe'`)
  })

  it('encodes the script for -EncodedCommand (UTF-16LE base64)', () => {
    const s = `Write-Output '한글'`
    expect(Buffer.from(encodePs(s), 'base64').toString('utf16le')).toBe(s)
  })

  it('writes the pending marker as JSON', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cv-upd-'))
    const file = path.join(dir, 'cloudvault-updater', 'pending')
    writePending(file, { version: 'v13.19', installer: 'CloudVault-Setup-v13.19.exe', at: 123 })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 'v13.19', installer: 'CloudVault-Setup-v13.19.exe', at: 123 })
  })

  it('updater folder: %LOCALAPPDATA%\\cloudvault-updater (the place the start check already watches), else under the profile', () => {
    expect(updaterDirOf('C:\\Users\\o\\AppData\\Local', 'C:\\Users\\o\\AppData\\Roaming\\cloudvault')).toBe(
      path.join('C:\\Users\\o\\AppData\\Local', 'cloudvault-updater')
    )
    expect(updaterDirOf(undefined, 'C:\\profile')).toBe(path.join('C:\\profile', 'updater'))
  })
})
