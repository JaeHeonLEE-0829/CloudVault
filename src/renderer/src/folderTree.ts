// The lazy folder tree shared by the MEGA migration screen and the upload picker window: each folder is listed only
// when it is opened, and the opened part is flattened into rows for a VirtualList.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirEntry } from '../../shared/types'
import { errorMessage } from './useAction'

export type NodeState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: DirEntry[] }

export type TreeRow =
  | { kind: 'dir'; key: string; entry: DirEntry; depth: number }
  | { kind: 'loading'; key: string; depth: number }
  | { kind: 'empty'; key: string; depth: number }
  | { kind: 'error'; key: string; depth: number; path: string; message: string }

/** A row of a tree with the vault's top as its first row: the top itself, or one of the rows below it. */
export type PickRow = { kind: 'root'; key: string; depth: number } | TreeRow

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** Flattens the opened part of the tree under `root` into rows. A folder without a listing yet counts as loading. */
export function flattenTree(
  nodes: ReadonlyMap<string, NodeState>,
  expanded: ReadonlySet<string>,
  root: string
): TreeRow[] {
  const out: TreeRow[] = []
  const walk = (path: string, depth: number): void => {
    const node = nodes.get(path)
    if (!node || node.status === 'loading') {
      out.push({ kind: 'loading', key: `loading:${path}`, depth })
    } else if (node.status === 'error') {
      out.push({ kind: 'error', key: `error:${path}`, depth, path, message: node.message })
    } else if (node.entries.length === 0) {
      out.push({ kind: 'empty', key: `empty:${path}`, depth })
    } else {
      for (const entry of node.entries) {
        out.push({ kind: 'dir', key: `dir:${entry.path}`, entry, depth })
        if (expanded.has(entry.path)) walk(entry.path, depth + 1)
      }
    }
  }
  walk(root, 0)
  return out
}

/** The root row (depth 0), then the opened tree one level deeper. */
export function rowsWithRoot(nodes: ReadonlyMap<string, NodeState>, expanded: ReadonlySet<string>): PickRow[] {
  const out: PickRow[] = [{ kind: 'root', key: 'root', depth: 0 }]
  for (const row of flattenTree(nodes, expanded, '')) out.push({ ...row, depth: row.depth + 1 })
  return out
}

/**
 * What a folder's node holds while the folder is read: a listing that is already there stays (reading it again, as
 * after a new folder was made in it, does not blank the rows on display); anything else becomes 'loading'.
 */
export function whileReading(prev: NodeState | undefined): NodeState {
  return prev?.status === 'loaded' ? prev : { status: 'loading' }
}

export type FolderTree = {
  nodes: ReadonlyMap<string, NodeState>
  expanded: ReadonlySet<string>
  /** Reads one folder's sub-folders (skipped while that folder is already being read). */
  load: (path: string) => Promise<void>
  /** Opens or closes a folder; opening reads it unless it is already loaded. */
  toggle: (path: string) => void
  /** Opens a folder (reading it when needed). Resolves to whether its listing is loaded. */
  expandTo: (path: string) => Promise<boolean>
  /** The latest listing of a folder, also right after an await (state may not have rendered yet). */
  peek: (path: string) => NodeState | undefined
}

/** `list` returns the entries of a folder; only directories are kept, in name order. Its identity may change. */
export function useFolderTree(list: (path: string) => Promise<DirEntry[]>): FolderTree {
  const [nodes, setNodes] = useState<ReadonlyMap<string, NodeState>>(() => new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const nodesRef = useRef<ReadonlyMap<string, NodeState>>(nodes)
  const inFlight = useRef(new Set<string>())
  const listRef = useRef(list)
  useEffect(() => {
    listRef.current = list
  })

  const put = useCallback((path: string, state: NodeState) => {
    const next = new Map(nodesRef.current).set(path, state)
    nodesRef.current = next
    setNodes(next)
  }, [])

  const load = useCallback(
    async (path: string) => {
      if (inFlight.current.has(path)) return
      inFlight.current.add(path)
      const before = nodesRef.current.get(path)
      const reading = whileReading(before)
      if (reading !== before) put(path, reading)
      try {
        const entries = (await listRef.current(path)).filter((e) => e.isDir).sort((a, b) => collator.compare(a.name, b.name))
        put(path, { status: 'loaded', entries })
      } catch (e) {
        put(path, { status: 'error', message: errorMessage(e) })
      } finally {
        inFlight.current.delete(path)
      }
    },
    [put]
  )

  const toggle = useCallback(
    (path: string) => {
      const opening = !expanded.has(path)
      setExpanded((prev) => {
        const next = new Set(prev)
        if (opening) next.add(path)
        else next.delete(path)
        return next
      })
      if (opening) {
        const node = nodesRef.current.get(path)
        if (!node || node.status === 'error') void load(path)
      }
    },
    [expanded, load]
  )

  const expandTo = useCallback(
    async (path: string) => {
      setExpanded((prev) => (prev.has(path) ? prev : new Set(prev).add(path)))
      const node = nodesRef.current.get(path)
      if (!node || node.status === 'error') await load(path)
      return nodesRef.current.get(path)?.status === 'loaded'
    },
    [load]
  )

  const peek = useCallback((path: string) => nodesRef.current.get(path), [])

  return { nodes, expanded, load, toggle, expandTo, peek }
}
