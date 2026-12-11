// v13.10 C: the recent searches: add (to the top, no repeats, trimmed), remove, the count, and how the preferences keep them.
import { describe, expect, it } from 'vitest'
import {
  RECENT_DEFAULT,
  RECENT_MAX,
  RECENT_MIN,
  RECENT_TEXT_MAX,
  addRecent,
  cleanRecent,
  recentKey,
  removeRecent,
  sameRecent,
  trimRecent
} from '../src/shared/recentSearches'
import { DEFAULT_UI_PREFS, mergeUiPrefs, uiPrefsOf } from '../src/shared/uiPrefs'
import { settingsLines } from '../src/main/safety/diagnostics'

describe('the recent list', () => {
  it('has the designed limits', () => {
    expect([RECENT_MIN, RECENT_DEFAULT, RECENT_MAX]).toEqual([1, 4, 10])
  })

  it('adds on top, newest first, and keeps at most the count', () => {
    let l: string[] = []
    for (const q of ['a', 'b', 'c', 'd', 'e']) l = addRecent(l, q, 4)
    expect(l).toEqual(['e', 'd', 'c', 'b'])
  })

  it('moves the same query (trimmed, case and NFC ignored) to the top instead of repeating it', () => {
    const l = addRecent(['사진', 'Beach', 'x'], '  beach ', 4)
    expect(l).toEqual(['beach', '사진', 'x'])
    expect(addRecent(['사진', 'y'], '사진'.normalize('NFD'), 4)).toHaveLength(2)
    expect(recentKey(' ABC ')).toBe(recentKey('abc'))
  })

  it('does not keep an empty query', () => {
    expect(addRecent(['a'], '   ', 4)).toEqual(['a'])
  })

  it('cuts a very long query', () => {
    expect(addRecent([], 'x'.repeat(500), 4)[0]).toHaveLength(RECENT_TEXT_MAX)
  })

  it('removes one, compared as the same query', () => {
    expect(removeRecent(['a', 'Beach', 'c'], 'BEACH')).toEqual(['a', 'c'])
    expect(removeRecent(['a'], 'zzz')).toEqual(['a'])
  })

  it('trims to a count held to 1…10', () => {
    const l = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']
    expect(trimRecent(l, 2)).toEqual(['1', '2'])
    expect(trimRecent(l, 0)).toEqual(['1'])
    expect(trimRecent([...l, '11'], 99)).toHaveLength(10)
    expect(trimRecent(l, Number.NaN)).toHaveLength(RECENT_DEFAULT)
  })

  it('cleans a stored list: strings only, no empty ones, no repeats, at most 10', () => {
    expect(cleanRecent(['a', 3, '', ' A ', null, 'b'])).toEqual(['a', 'b'])
    expect(cleanRecent('a')).toEqual([])
    expect(cleanRecent(Array.from({ length: 20 }, (_, i) => `q${i}`))).toHaveLength(10)
  })

  it('tells two lists apart', () => {
    expect(sameRecent(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameRecent(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameRecent(['a'], ['a', 'b'])).toBe(false)
  })
})

describe('the preferences (v13.10 C)', () => {
  it('start on, 4, empty', () => {
    expect(DEFAULT_UI_PREFS.searchHistory).toBe(true)
    expect(DEFAULT_UI_PREFS.recentMax).toBe(4)
    expect(DEFAULT_UI_PREFS.recentSearches).toEqual([])
  })

  it('take a count 1…10 only', () => {
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { recentMax: 10 }).recentMax).toBe(10)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { recentMax: 1 }).recentMax).toBe(1)
    for (const bad of [0, 11, 2.5, '5', null]) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { recentMax: bad }).recentMax).toBe(4)
  })

  it('trim the list at once when the count goes down', () => {
    const cur = { ...DEFAULT_UI_PREFS, recentMax: 6, recentSearches: ['a', 'b', 'c', 'd', 'e', 'f'] }
    expect(mergeUiPrefs(cur, { recentMax: 2 }).recentSearches).toEqual(['a', 'b'])
  })

  it('empty the list when recording is turned off, and keep nothing while it is off', () => {
    const cur = { ...DEFAULT_UI_PREFS, recentSearches: ['a', 'b'] }
    const off = mergeUiPrefs(cur, { searchHistory: false })
    expect(off.recentSearches).toEqual([])
    expect(mergeUiPrefs(off, { recentSearches: ['x'] }).recentSearches).toEqual([])
    expect(mergeUiPrefs(off, { searchHistory: true }).recentSearches).toEqual([])
  })

  it('clean a list from a patch or the stored file, and hold it to the count', () => {
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { recentSearches: ['a', 'A', 'b', 'c', 'd', 'e'] }).recentSearches).toEqual(['a', 'b', 'c', 'd'])
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { recentSearches: 'a' }).recentSearches).toEqual([])
    expect(uiPrefsOf({ recentMax: 2, recentSearches: ['x', 'y', 'z'] }).recentSearches).toEqual(['x', 'y'])
  })

  it('show in the diagnostics as a count only', () => {
    const lines = settingsLines({ ui: { ...DEFAULT_UI_PREFS, recentSearches: ['비밀 폴더 이름', 'b'] } })
    const line = lines.find((l) => l.startsWith('ui.recentSearches'))
    expect(line).toBe('ui.recentSearches: (2개)')
    expect(lines.join('\n')).not.toContain('비밀')
  })
})

describe('the grouping preferences (v13.10 B)', () => {
  it('take the five keys and the two directions, nothing else', () => {
    expect(DEFAULT_UI_PREFS.groupKey).toBe('none')
    expect(DEFAULT_UI_PREFS.groupDir).toBe('asc')
    for (const k of ['name', 'modTime', 'type', 'size', 'none'] as const) expect(mergeUiPrefs(DEFAULT_UI_PREFS, { groupKey: k }).groupKey).toBe(k)
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { groupKey: 'color' }).groupKey).toBe('none')
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { groupDir: 'desc' }).groupDir).toBe('desc')
    expect(mergeUiPrefs(DEFAULT_UI_PREFS, { groupDir: 'up' }).groupDir).toBe('asc')
  })
})
