import { describe, expect, it } from 'vitest'
import { lastOfficial, oldTrials, trialVersion } from '../scripts/trialBuild.mjs'

describe('trial build version', () => {
  it('takes the newest version tag, not test tags or names without a version', () => {
    expect(lastOfficial(['v13.9', 'v13.30', 'v13.8.1', 'test-13.31.2', 'v14.0-rc1', '15.0'])).toBe('v13.30')
    expect(lastOfficial(['test-13.31.2'])).toBeNull()
  })
  it('counts the commits after it', () => {
    expect(trialVersion({ headTags: [], last: 'v13.30', commits: 5 })).toBe('13.30.5')
    expect(trialVersion({ headTags: ['test-13.30.5'], last: 'v13.30', commits: 5 })).toBe('13.30.5')
    expect(trialVersion({ headTags: [], last: 'v13.8.1', commits: 2 })).toBe('13.8.3')
  })
  it('makes none for a released commit', () => {
    expect(trialVersion({ headTags: ['v13.30'], last: 'v13.30', commits: 0 })).toBeNull()
  })
})

describe('old trial builds', () => {
  const trial = (n: number) => ({ tagName: `test-13.30.${n}`, isPrerelease: true })
  it('keeps the newest, by number', () => {
    const list = [2, 10, 9, 1].map(trial)
    expect(oldTrials([...list, { tagName: 'test-13.31.1', isPrerelease: true }], 3)).toEqual(['test-13.30.2', 'test-13.30.1'])
    expect(oldTrials(list)).toEqual([])
  })
  it('never picks an official release', () => {
    const others = [
      { tagName: 'v13.30', isPrerelease: false },
      { tagName: 'v13.29', isPrerelease: true },
      { tagName: 'test-13.30.1', isPrerelease: false },
      { tagName: 'test-notes', isPrerelease: true }
    ]
    expect(oldTrials(others, 0)).toEqual([])
  })
})
