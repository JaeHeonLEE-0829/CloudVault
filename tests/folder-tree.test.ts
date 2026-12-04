import { describe, expect, it } from 'vitest'
import type { DirEntry } from '../src/shared/types'
import { flattenTree, rowsWithRoot, whileReading, type NodeState } from '../src/renderer/src/folderTree'

const dir = (path: string): DirEntry => ({
  name: path.split('/').pop() ?? path,
  path,
  isDir: true,
  size: -1,
  modTime: ''
})

const loaded = (...paths: string[]): NodeState => ({ status: 'loaded', entries: paths.map(dir) })

describe('flattenTree', () => {
  it('flattens the open part with depths', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a', 'b')],
      ['a', loaded('a/x', 'a/y')]
    ])
    const rows = flattenTree(nodes, new Set(['a']), '')
    expect(rows.map((r) => [r.kind, r.key, r.depth])).toEqual([
      ['dir', 'dir:a', 0],
      ['dir', 'dir:a/x', 1],
      ['dir', 'dir:a/y', 1],
      ['dir', 'dir:b', 0]
    ])
  })

  it('closed folders show no children', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a')],
      ['a', loaded('a/x')]
    ])
    expect(flattenTree(nodes, new Set(), '').map((r) => r.key)).toEqual(['dir:a'])
  })

  it('a loading node shows one loading row', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a')],
      ['a', { status: 'loading' }]
    ])
    const rows = flattenTree(nodes, new Set(['a']), '')
    expect(rows.map((r) => [r.kind, r.depth])).toEqual([
      ['dir', 0],
      ['loading', 1]
    ])
  })

  it('an unread opened node counts as loading', () => {
    expect(flattenTree(new Map(), new Set(), '').map((r) => r.kind)).toEqual(['loading'])
  })

  it('an empty loaded node shows one empty row', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a')],
      ['a', loaded()]
    ])
    const rows = flattenTree(nodes, new Set(['a']), '')
    expect(rows.map((r) => [r.kind, r.depth])).toEqual([
      ['dir', 0],
      ['empty', 1]
    ])
  })

  it('an error node shows one error row with its path', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a')],
      ['a', { status: 'error', message: '실패' }]
    ])
    const rows = flattenTree(nodes, new Set(['a']), '')
    expect(rows[1]).toEqual({ kind: 'error', key: 'error:a', depth: 1, path: 'a', message: '실패' })
  })
})

// v12 (C60): reading a folder again keeps the listing on display; only a folder without one shows '불러오는 중…'.
describe('whileReading', () => {
  it('keeps a loaded listing as it is (the very same object)', () => {
    const had = loaded('a', 'b')
    expect(whileReading(had)).toBe(had)
  })

  it('reads as loading when there was nothing, an error or a read under way', () => {
    expect(whileReading(undefined)).toEqual({ status: 'loading' })
    expect(whileReading({ status: 'error', message: '실패' })).toEqual({ status: 'loading' })
    expect(whileReading({ status: 'loading' })).toEqual({ status: 'loading' })
  })

  it('so the rows under a folder that is read again stay the rows they were', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a')],
      ['a', loaded('a/x', 'a/y')]
    ])
    const again = new Map(nodes).set('a', whileReading(nodes.get('a')))
    expect(flattenTree(again, new Set(['a']), '').map((r) => r.key)).toEqual(['dir:a', 'dir:a/x', 'dir:a/y'])
  })
})

describe('rowsWithRoot', () => {
  it('puts the root first and the opened tree one level deeper', () => {
    const nodes = new Map<string, NodeState>([
      ['', loaded('a', 'b')],
      ['a', loaded('a/x')]
    ])
    const rows = rowsWithRoot(nodes, new Set(['a']))
    expect(rows.map((r) => [r.kind, r.key, r.depth])).toEqual([
      ['root', 'root', 0],
      ['dir', 'dir:a', 1],
      ['dir', 'dir:a/x', 2],
      ['dir', 'dir:b', 1]
    ])
  })
})
