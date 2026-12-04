import { describe, expect, it } from 'vitest'
import {
  INDEX_HELP,
  MAX_HITS,
  NOTHING_FOUND,
  REBUILD_BUTTON,
  SEARCH_DELAY_MS,
  SEARCH_PLACEHOLDER,
  filterFolder,
  foundLine,
  folderOnlyLine,
  indexLine,
  leaveSearch,
  resultTarget,
  shownResults,
  tooManyLine,
  typeInSearch
} from '../src/renderer/src/screens/searchView'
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
    expect(SEARCH_PLACEHOLDER).toBe('보관함에서 찾기')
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
    expect(indexLine({ state: 'failed', reason: '연결 끊김', has: null })).toBe('색인을 만들지 못했습니다: 연결 끊김')
    expect(indexLine({ state: 'none' })).toBe('색인이 아직 없습니다.')
    expect(indexLine(null)).toBe('')
  })
})

describe('filterFolder', () => {
  const list = [entry('Holiday Photos', true), entry('photo-2024.JPG'), entry('notes.txt'), entry('바다 사진.png')]

  it('keeps entries holding every word, ignoring case, and fills the folder', () => {
    const r = filterFolder(list, 'A', 'PHOTO')
    expect(r.map((h) => h.name)).toEqual(['Holiday Photos', 'photo-2024.JPG'])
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
