// v13.9 B: which entries of cloudvault-dist scripts/release.mjs keeps and removes (its pure part).
import { describe, expect, it } from 'vitest'
import { busyFolders, insideDist, isBuildLog, planPrune, validName } from '../scripts/releasePlan.mjs'

const DIST = 'C:\\Users\\pllop\\dev\\cloudvault-dist'
const dirs = (...names: string[]): { name: string; dir: boolean }[] => names.map((name) => ({ name, dir: true }))
const removed = (p: ReturnType<typeof planPrune>): string[] => p.remove.map((r) => r.name).sort()

describe('release plan', () => {
  it('folder names', () => {
    expect(validName('v13.9')).toBe(true)
    expect(validName('v13.9-rc_1')).toBe(true)
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', '..\\x', 'C:', 'v 1', undefined as unknown as string]) expect(validName(bad)).toBe(false)
    expect(isBuildLog('build-v13.8.log')).toBe(true)
    expect(isBuildLog('build.log')).toBe(false)
    expect(isBuildLog('pre-install-hashes.txt')).toBe(false)
  })

  it('inside the dist folder only, never the folder itself', () => {
    expect(insideDist(DIST, `${DIST}\\v13.8`)).toBe(true)
    expect(insideDist(DIST, 'c:/users/pllop/dev/cloudvault-dist/v1')).toBe(true)
    expect(insideDist(DIST, DIST)).toBe(false)
    expect(insideDist(DIST, `${DIST}\\`)).toBe(false)
    expect(insideDist(DIST, `${DIST}-old\\v1`)).toBe(false)
    expect(insideDist(DIST, `${DIST}\\..\\cloudvault-info`)).toBe(false)
    expect(insideDist(DIST, 'C:\\Users\\pllop\\dev')).toBe(false)
  })

  it('keeps the build just made and the installed one; removes the rest', () => {
    const p = planPrune({
      entries: dirs('v13.7', 'v13.8', 'v13.8.1', 'v13.9'),
      built: 'v13.9',
      installedHash: 'aaa',
      asarHash: { 'v13.7': 'zzz', 'v13.8': 'yyy', 'v13.8.1': 'aaa', 'v13.9': 'bbb' }
    })
    expect(removed(p)).toEqual(['v13.7', 'v13.8'])
    expect(p.kept.map((k) => k.name).sort()).toEqual(['v13.8.1', 'v13.9'])
  })

  it('--keep keeps one more; an unreadable installed hash keeps nothing for it', () => {
    const p = planPrune({ entries: dirs('a', 'b', 'c'), built: 'c', keep: ['a'], installedHash: null, asarHash: { a: null, b: null, c: null } })
    expect(removed(p)).toEqual(['b'])
    // A folder without an app.asar never matches an unknown installed one.
    const q = planPrune({ entries: dirs('a', 'b'), built: 'b', installedHash: null, asarHash: { a: null } })
    expect(removed(q)).toEqual(['a'])
  })

  it('a folder a running process started from stays', () => {
    const p = planPrune({ entries: dirs('old', 'new'), built: 'new', busy: new Set(['old']) })
    expect(removed(p)).toEqual([])
  })

  it('removes build logs except the one of this build; other files stay', () => {
    const p = planPrune({
      entries: [
        { name: 'build-v13.7.log', dir: false },
        { name: 'build-v13.9.log', dir: false },
        { name: 'notes.txt', dir: false },
        { name: 'v13.9', dir: true }
      ],
      built: 'v13.9'
    })
    expect(removed(p)).toEqual(['build-v13.7.log'])
  })

  it('never removes an entry whose name is not a plain folder name', () => {
    const p = planPrune({ entries: dirs('weird name', '..'), built: 'v1' })
    expect(p.remove).toEqual([])
  })

  it('busy folders: by executable path or command line, case and slashes aside', () => {
    const names = ['v13.8', 'v13.8.1', 'v13.7']
    const busy = busyFolders(DIST, names, [
      { exe: 'C:\\Users\\pllop\\dev\\cloudvault-dist\\v13.8\\win-unpacked\\CloudVault.exe', cmd: '' },
      { exe: 'C:\\Windows\\node.exe', cmd: '"C:/Users/pllop/dev/cloudvault-dist/V13.7/win-unpacked/CloudVault.exe" --user-data-dir=x' },
      { exe: 'C:\\x\\y.exe', cmd: 'y.exe C:\\Users\\pllop\\dev\\cloudvault-dist\\v13.8.10\\a' }
    ])
    expect([...busy].sort()).toEqual(['v13.7', 'v13.8'])
  })
})

describe('review S5: when nothing may be removed', () => {
  it('an installed app.asar that is there but unreadable blocks the prune; a missing one does not', async () => {
    const { pruneBlocked } = await import('../scripts/releasePlan.mjs')
    expect(pruneBlocked({ installed: 'unreadable', processesRead: true })).toContain('nothing removed')
    expect(pruneBlocked({ installed: 'missing', processesRead: true })).toBeNull()
    expect(pruneBlocked({ installed: 'read', processesRead: true })).toBeNull()
    expect(pruneBlocked({ installed: 'read', processesRead: false })).toContain('nothing removed')
  })
})
