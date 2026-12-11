import { describe, expect, it } from 'vitest'
import {
  ESC_AFTER_COMPOSING_MS,
  INDEX_HELP,
  MAX_HITS,
  NOTHING_FOUND,
  REBUILD_BUTTON,
  SEARCH_DELAY_MS,
  SEARCH_PLACEHOLDER_ALL,
  SEARCH_PLACEHOLDER_HERE,
  drawsTiles,
  filterFolder,
  foundLine,
  folderOnlyLine,
  indexLine,
  leaveSearch,
  resultTarget,
  resultTileTitle,
  SEARCHING,
  answerFor,
  searchEscape,
  shownResults,
  tooManyLine,
  typeInSearch,
  wantPickStep,
  wantsThumbs
} from '../src/renderer/src/screens/searchView'
import { matchRank, nameKey, queryWords } from '../src/shared/searchText'
import { NameIndex } from '../src/main/search/nameIndex'
import { startHistory, visit, type History } from '../src/renderer/src/screens/folderHistory'
import { formatDateTime } from '../src/renderer/src/format'
import type { DirEntry, SearchHit } from '../src/shared/types'

const entry = (name: string, isDir = false, folder = 'A'): DirEntry => ({
  name,
  path: folder === '' ? name : `${folder}/${name}`,
  isDir,
  size: 1,
  modTime: '2026-01-01T00:00:00Z'
})

describe('search texts', () => {
  it('uses the designed constants', () => {
    expect(SEARCH_PLACEHOLDER_ALL).toBe('보관함 모두 검색')
    expect(SEARCH_PLACEHOLDER_HERE).toBe('이 폴더에서 찾기')
    expect(SEARCH_DELAY_MS).toBe(200)
    expect(NOTHING_FOUND).toBe('찾은 것이 없습니다.')
    expect(REBUILD_BUTTON).toBe('색인 새로 고침')
    expect(INDEX_HELP).toBe('찾기에 쓰는 이름 목록입니다. 이름은 이 PC 에 암호 없이 저장됩니다.')
    expect(MAX_HITS).toBe(500)
  })

  it('says how many were found', () => {
    expect(foundLine(1234)).toBe('찾은 것 1,234개')
    expect(foundLine(0)).toBe('찾은 것 0개')
  })

  it('warns only above 500', () => {
    expect(tooManyLine(500)).toBeNull()
    expect(tooManyLine(501)).toBe('501개 중 500개만 보입니다. 더 자세히 쳐 주세요.')
    expect(tooManyLine(12345)).toBe('12,345개 중 500개만 보입니다. 더 자세히 쳐 주세요.')
  })

  it('says it searched the folder only, with the count only while building without an index', () => {
    const base = '지금 폴더에서만 찾았습니다. 보관함 전체는 색인을 다 만든 뒤에 찾을 수 있습니다.'
    expect(folderOnlyLine({ state: 'building', count: 12, has: null })).toBe(`${base} (만드는 중 12개)`)
    expect(folderOnlyLine({ state: 'none' })).toBe(base)
    expect(folderOnlyLine(null)).toBe(base)
    expect(folderOnlyLine({ state: 'failed', reason: 'x', has: null })).toBe(base)
  })

  it('describes the index in four states', () => {
    const t = Date.UTC(2026, 11, 4, 3, 0, 0)
    expect(indexLine({ state: 'ready', count: 260000, builtAt: t })).toBe(`색인 260,000개 · ${formatDateTime(t)}`)
    expect(indexLine({ state: 'building', count: 1500, has: null })).toBe('색인을 만드는 중… (1,500개)')
    // A rebuild that waits has counted nothing yet: no "(0개)".
    expect(indexLine({ state: 'building', count: 0, has: null })).toBe('색인을 만드는 중…')
    expect(indexLine({ state: 'failed', reason: '연결 끊김', has: null })).toBe('색인을 만들지 못했습니다: 연결 끊김')
    expect(indexLine({ state: 'none' })).toBe('색인이 아직 없습니다.')
    expect(indexLine(null)).toBe('')
  })
})

describe('filterFolder', () => {
  const list = [entry('Holiday Photos', true), entry('photo-2024.JPG'), entry('notes.txt'), entry('바다 사진.png')]

  it('keeps entries holding every word, ignoring case, and fills the folder', () => {
    const r = filterFolder(list, 'A', 'PHOTO')
    // v12 (A45): the name that starts with the word comes before the one that only holds it, as in the index.
    expect(r.map((h) => h.name)).toEqual(['photo-2024.JPG', 'Holiday Photos'])
    expect(r.every((h) => h.folder === 'A')).toBe(true)
    expect(filterFolder(list, 'A', 'photo 2024').map((h) => h.name)).toEqual(['photo-2024.JPG'])
    expect(filterFolder(list, 'A', 'photo zzz')).toEqual([])
  })

  it('ignores the Unicode form of Hangul', () => {
    expect(filterFolder(list, 'A', '바다'.normalize('NFD')).map((h) => h.name)).toEqual(['바다 사진.png'])
    expect(filterFolder([entry('바다 사진.png'.normalize('NFD'))], 'A', '사진')).toHaveLength(1)
  })

  it('finds nothing for a blank query', () => {
    expect(filterFolder(list, 'A', '   ')).toEqual([])
  })

  // A45: the same order as the index gives.
  it('puts the exact name first, then names starting with the first word, then the rest; folders first in each', () => {
    const mixed = [
      entry('my report.txt'),
      entry('report 2024.txt'),
      entry('Report', true),
      entry('old report', true),
      entry('report'),
      entry('report archive', true),
      entry('a report.txt')
    ]
    expect(filterFolder(mixed, 'A', 'report').map((h) => h.name)).toEqual([
      'Report',
      'report',
      'report archive',
      'report 2024.txt',
      'old report',
      'a report.txt',
      'my report.txt'
    ])
  })

  it('orders like the index does for the same names', () => {
    const names: [string, boolean][] = [
      ['보고서 10.txt', false],
      ['보고서 2.txt', false],
      ['새 보고서', true],
      ['보고서', true],
      ['월간 보고서.txt', false],
      ['보고서 모음', true]
    ]
    const index = new NameIndex()
    const listing: DirEntry[] = []
    names.forEach(([name, isDir], i) => {
      const e = entry(name, isDir, 'A')
      listing.push(e)
      index.put(e.path, { name, isDir, size: 1, modTime: e.modTime }, i)
    })
    const fromIndex = index.search('보고서', () => false).hits.map((h) => h.name)
    expect(filterFolder(listing, 'A', '보고서').map((h) => h.name)).toEqual(fromIndex)
    expect(fromIndex[0]).toBe('보고서')
  })
})

describe('matchRank', () => {
  const rank = (name: string, query: string): number => matchRank(nameKey(name), queryWords(query))
  it('is 0 for the whole query, 1 for a name starting with its first word, 2 otherwise', () => {
    expect(rank('Beach 바다', 'beach 바다')).toBe(0)
    expect(rank('Beach 바다.txt', 'beach')).toBe(1)
    expect(rank('바다 Beach.txt', 'beach 바다')).toBe(2)
    expect(rank('my beach', 'beach')).toBe(2)
  })
})

describe('the search box and Esc (R3)', () => {
  const esc = { key: 'Escape', code: 'Escape', isComposing: false }
  it('Esc leaves the search', () => {
    expect(searchEscape(esc, true)).toBe('leave')
  })
  it('Esc over a folder is left to the box', () => {
    expect(searchEscape(esc, false)).toBe('ignore')
  })
  // v12.2 G (it was 'swallow' in v12: the app stopped the key, and the text typed so far could go with the syllable).
  it('Esc while a Korean syllable is being composed is not the app’s: it is left to the IME, untouched', () => {
    expect(searchEscape({ ...esc, isComposing: true }, true)).toBe('ignore')
    expect(searchEscape({ ...esc, isComposing: true }, false)).toBe('ignore')
    // The IME may deliver the key as `Process` (keyCode 229); the physical key is still Escape.
    expect(searchEscape({ key: 'Process', code: 'Escape', isComposing: true }, true)).toBe('ignore')
    expect(searchEscape({ key: 'Process', code: 'Escape', isComposing: false }, true)).toBe('ignore')
    // How long ago an earlier syllable ended changes nothing while one is being composed.
    expect(searchEscape({ ...esc, isComposing: true }, true, 20)).toBe('ignore')
  })
  it('the Esc that comes right after the syllable ended (the same press, passed on by the IME) neither leaves the search nor does anything else', () => {
    expect(ESC_AFTER_COMPOSING_MS).toBe(100)
    expect(searchEscape(esc, true, 0)).toBe('swallow')
    expect(searchEscape(esc, true, 35)).toBe('swallow')
    expect(searchEscape(esc, true, 100)).toBe('swallow')
    // Over a folder too (a box holding only blanks): the key is stopped all the same.
    expect(searchEscape(esc, false, 35)).toBe('swallow')
    // A clock that seems to run backwards is no reason to close the search.
    expect(searchEscape(esc, true, -1)).toBe('swallow')
  })
  it('an Esc later than that is a press of its own: it leaves the search as before', () => {
    expect(searchEscape(esc, true, 100.5)).toBe('leave')
    expect(searchEscape(esc, true, 101)).toBe('leave')
    expect(searchEscape(esc, true, 5000)).toBe('leave')
    expect(searchEscape(esc, false, 5000)).toBe('ignore')
    // Nothing was composed in this box yet.
    expect(searchEscape(esc, true, null)).toBe('leave')
    expect(searchEscape(esc, true, Number.NaN)).toBe('leave')
  })
  it('other keys are never touched, composing or not', () => {
    expect(searchEscape({ key: 'a', code: 'KeyA', isComposing: false }, true)).toBe('ignore')
    expect(searchEscape({ key: 'Process', code: 'KeyR', isComposing: true }, true)).toBe('ignore')
    expect(searchEscape({ key: 'Backspace', code: 'Backspace', isComposing: true }, true)).toBe('ignore')
    expect(searchEscape({ key: 'Enter', code: 'Enter', isComposing: false }, true, 10)).toBe('ignore')
  })
})

// v12.2 A: the results follow the view of the settings, as a folder does.
describe('the results as tiles (v12.2 A)', () => {
  it('the large-icon view draws tiles, in a folder and in the results alike; the list view draws rows', () => {
    expect(drawsTiles('icons')).toBe(true)
    expect(drawsTiles('list')).toBe(false)
  })
  it('thumbnails are asked for in a folder (both views) and for result tiles, never for the rows of the results list', () => {
    expect(wantsThumbs({ searching: false, tiles: false })).toBe(true)
    expect(wantsThumbs({ searching: false, tiles: true })).toBe(true)
    expect(wantsThumbs({ searching: true, tiles: true })).toBe(true)
    expect(wantsThumbs({ searching: true, tiles: false })).toBe(false)
  })
  it('the tooltip of a result tile is the name and, on the next line, the folder it is in', () => {
    const file: SearchHit = { ...entry('x.jpg', false, 'A/B'), folder: 'A/B' }
    const dir: SearchHit = { ...entry('Holiday', true, 'A'), folder: 'A' }
    expect(resultTileTitle(file)).toBe('x.jpg\n들어 있는 폴더: A/B')
    expect(resultTileTitle(dir)).toBe('Holiday\n들어 있는 폴더: A')
  })
  it('names the top of the vault', () => {
    const top: SearchHit = { ...entry('top.png', false, ''), folder: '' }
    expect(resultTileTitle(top)).toBe('top.png\n들어 있는 폴더: 보관함 맨 위')
  })
})

describe('answerFor (A38)', () => {
  const result = { ready: true as const, total: 1, hits: [] }
  it('says the searching text', () => {
    expect(SEARCHING).toBe('찾는 중…')
  })
  it('shows only the answer made for the query on display', () => {
    expect(answerFor(null, 'a')).toBeNull()
    expect(answerFor({ query: 'a', result }, 'a')).toBe(result)
    expect(answerFor({ query: 'a', result }, 'ab')).toBeNull()
    expect(answerFor({ query: 'ab', result }, 'a')).toBeNull()
  })
  it('keeps the old answer while the same query is asked again (after a rename or a delete)', () => {
    const old = { query: '보고서', result }
    expect(answerFor(old, '보고서')).toBe(result)
  })
})

describe('wantPickStep (A40)', () => {
  const want = { folder: 'A/B', pick: 'A/B/x.jpg', armed: false }
  const at = (o: Partial<Parameters<typeof wantPickStep>[1]> = {}) => ({ searching: false, status: 'loaded' as const, path: 'A/B', ...o })
  it('does nothing without a wish', () => {
    expect(wantPickStep(null, at())).toEqual({ want: null, pick: null })
  })
  it('waits for the read of the folder to start, then to end, then picks once', () => {
    // The list on display is still the old folder's: not armed yet.
    expect(wantPickStep(want, at())).toEqual({ want, pick: null })
    const armed = wantPickStep(want, at({ status: 'loading' }))
    expect(armed).toEqual({ want: { ...want, armed: true }, pick: null })
    expect(wantPickStep(armed.want, at())).toEqual({ want: null, pick: 'A/B/x.jpg' })
  })
  it('picks at once when the result is in the folder already on display', () => {
    expect(wantPickStep({ ...want, armed: true }, at())).toEqual({ want: null, pick: 'A/B/x.jpg' })
  })
  it('forgets the wish when the folder could not be read', () => {
    expect(wantPickStep({ ...want, armed: true }, at({ status: 'error' }))).toEqual({ want: null, pick: null })
    expect(wantPickStep(want, at({ status: 'error' }))).toEqual({ want: null, pick: null })
  })
  it('forgets the wish when the screen went to another folder or back to a search', () => {
    expect(wantPickStep({ ...want, armed: true }, at({ path: 'A' }))).toEqual({ want: null, pick: null })
    expect(wantPickStep({ ...want, armed: true }, at({ path: 'A', status: 'loading' }))).toEqual({ want: null, pick: null })
    expect(wantPickStep({ ...want, armed: true }, at({ searching: true }))).toEqual({ want: null, pick: null })
  })
})

describe('resultTarget', () => {
  it('goes into a folder hit and shows a file hit in its folder', () => {
    const dir: SearchHit = { ...entry('Holiday', true, 'A'), folder: 'A' }
    const file: SearchHit = { ...entry('x.jpg', false, 'A/B'), folder: 'A/B' }
    expect(resultTarget(dir)).toEqual({ folder: 'A/Holiday', pick: null })
    expect(resultTarget(file)).toEqual({ folder: 'A/B', pick: 'A/B/x.jpg' })
  })
})

describe('typing in the search box', () => {
  const start = startHistory('A')

  it('the first letter visits a search over the current folder', () => {
    const h = typeInSearch(start, 'p')
    expect(h.here).toEqual({ kind: 'search', query: 'p', from: 'A' })
    expect(h.back).toEqual([{ kind: 'folder', path: 'A' }])
  })

  it('later letters replace the search without adding history', () => {
    const h = typeInSearch(typeInSearch(start, 'p'), 'ph')
    expect(h.here).toEqual({ kind: 'search', query: 'ph', from: 'A' })
    expect(h.back).toHaveLength(1)
  })

  it('an empty box returns to the folder it started from', () => {
    const h = typeInSearch(typeInSearch(start, 'p'), '')
    expect(h.here).toEqual({ kind: 'folder', path: 'A' })
    // The folder it came from equals the place it returns to: no dead [뒤로] step is left.
    expect(h.back).toHaveLength(0)
  })

  it('an empty box over a folder changes nothing', () => {
    expect(typeInSearch(start, '')).toBe(start)
  })

  // A39
  it('white space alone is an empty box: no search place, no [뒤로] step', () => {
    expect(typeInSearch(start, ' ')).toBe(start)
    expect(typeInSearch(start, ' \t　')).toBe(start)
    const h = typeInSearch(typeInSearch(start, 'p'), '   ')
    expect(h.here).toEqual({ kind: 'folder', path: 'A' })
    expect(h.back).toHaveLength(0)
  })

  it('white space around a word stays in the box (the words are cut when asking)', () => {
    expect(typeInSearch(start, 'p ').here).toEqual({ kind: 'search', query: 'p ', from: 'A' })
  })

  it('leaveSearch (Esc) returns to the folder and leaves a folder alone', () => {
    const searching: History = typeInSearch(start, 'p')
    expect(leaveSearch(searching).here).toEqual({ kind: 'folder', path: 'A' })
    expect(leaveSearch(start)).toBe(start)
  })

  it('going to a result keeps the search to come back to', () => {
    const searching = typeInSearch(start, 'p')
    const went = visit(searching, { kind: 'folder', path: 'A/B' })
    expect(went.back[went.back.length - 1]).toEqual({ kind: 'search', query: 'p', from: 'A' })
  })
})

describe('shownResults', () => {
  const hit = (name: string): SearchHit => ({ ...entry(name, false, 'X'), folder: 'X' })
  const listing = [entry('photo.jpg'), entry('other.txt')]

  it('shows nothing before the first answer when the index is used', () => {
    expect(shownResults(null, listing, 'A', 'photo')).toBeNull()
  })

  it('shows the index answer as it is', () => {
    const r = shownResults({ ready: true, total: 2, hits: [hit('a'), hit('b')] }, null, 'A', 'x')
    expect(r).toEqual({ hits: [hit('a'), hit('b')], total: 2, folderOnly: false })
  })

  it('falls back to the folder when there is no index', () => {
    const r = shownResults({ ready: false, total: 0, hits: [] }, listing, 'A', 'PHOTO')
    expect(r?.folderOnly).toBe(true)
    expect(r?.total).toBe(1)
    expect(r?.hits.map((h) => h.name)).toEqual(['photo.jpg'])
    expect(r?.hits[0].folder).toBe('A')
  })

  it('waits while the folder itself is not read yet', () => {
    expect(shownResults({ ready: false, total: 0, hits: [] }, null, 'A', 'photo')).toBeNull()
  })

  it('cuts the folder answer at 500 but counts all', () => {
    const many = Array.from({ length: 600 }, (_, i) => entry(`photo${i}.jpg`))
    const r = shownResults({ ready: false, total: 0, hits: [] }, many, 'A', 'photo')
    expect(r?.total).toBe(600)
    expect(r?.hits).toHaveLength(500)
  })
})
