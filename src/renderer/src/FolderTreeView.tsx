import { useEffect, useRef, type KeyboardEvent } from 'react'
import { rowsWithRoot, type FolderTree, type PickRow } from './folderTree'
import { NO_SUBFOLDERS, ROOT_LABEL } from './screens/pickerView'
import { Button, ChevronIcon, FolderIcon, VirtualList } from './ui'

const pathOf = (row: PickRow): string | null => (row.kind === 'root' ? '' : row.kind === 'dir' ? row.entry.path : null)

/**
 * The vault's folder tree with its top as the first row: rows, ↑↓←→, the chosen row kept in view and focused. Shared by
 * the upload picker window and the move dialog; the parent keeps the choice.
 */
export function FolderTreeView(p: {
  tree: FolderTree
  selected: string
  onPick: (path: string) => void
  label: string
  className?: string
  rowHeight?: number
  /** Nothing in the tree can be pressed or reached with the keyboard (while what it chose is being used). */
  disabled?: boolean
}) {
  const { tree, selected, onPick } = p
  const rowHeight = p.rowHeight ?? 30
  const treeRef = useRef<HTMLDivElement>(null)
  const rows = rowsWithRoot(tree.nodes, tree.expanded)
  const selectedIndex = rows.findIndex((r) => pathOf(r) === selected)

  // Keep the chosen row in view (rows outside it are not drawn) and give it the focus. Runs when the choice changes
  // (and once when the rows first appear), not when rows above it open or close and shift its index.
  useEffect(() => {
    const box = treeRef.current?.querySelector<HTMLElement>('.vlist')
    if (!box || selectedIndex < 0) return
    const top = selectedIndex * rowHeight
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + rowHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + rowHeight - box.clientHeight
    const frame = requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedIndex is read on purpose only when the choice changes
  }, [selected])

  const onTreeKey = (e: KeyboardEvent): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) {
      e.preventDefault()
      for (let i = selectedIndex + step; i >= 0 && i < rows.length; i += step) {
        const path = pathOf(rows[i])
        if (path !== null) {
          onPick(path)
          break
        }
      }
    } else if (e.key === 'ArrowRight' && selected !== '' && !tree.expanded.has(selected)) {
      e.preventDefault()
      tree.toggle(selected)
    } else if (e.key === 'ArrowLeft' && selected !== '' && tree.expanded.has(selected)) {
      e.preventDefault()
      tree.toggle(selected)
    }
  }

  const renderRow = (row: PickRow) => {
    const indent = { paddingLeft: 8 + row.depth * 20 }
    const noteIndent = { paddingLeft: indent.paddingLeft + 26 }
    if (row.kind === 'loading') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          불러오는 중…
        </div>
      )
    }
    if (row.kind === 'empty') {
      return (
        <div className="tree-row tree-note" style={noteIndent}>
          {NO_SUBFOLDERS}
        </div>
      )
    }
    if (row.kind === 'error') {
      return (
        <div className="tree-row tree-note is-error" style={noteIndent}>
          <span className="tree-error-text" title={row.message}>
            불러오지 못했습니다: {row.message}
          </span>
          <Button small variant="link" onClick={() => void tree.load(row.path)}>
            다시 시도
          </Button>
        </div>
      )
    }
    const path = row.kind === 'root' ? '' : row.entry.path
    const name = row.kind === 'root' ? ROOT_LABEL : row.entry.name
    const open = row.kind === 'root' || tree.expanded.has(path)
    const active = path === selected
    return (
      <div
        className={active ? 'tree-row is-active' : 'tree-row'}
        style={indent}
        role="treeitem"
        aria-selected={active}
        aria-expanded={open}
        tabIndex={active ? 0 : -1}
        onClick={() => onPick(path)}
      >
        {row.kind === 'root' ? (
          <span className="tree-toggle" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="tree-toggle"
            tabIndex={-1}
            aria-label={open ? `${name} 접기` : `${name} 펼치기`}
            onClick={(e) => {
              e.stopPropagation()
              // The chosen folder would go out of sight (and the keys with it): the one that hides it is chosen instead.
              if (open && selected.startsWith(`${path}/`)) onPick(path)
              tree.toggle(path)
            }}
          >
            <ChevronIcon open={open} />
          </button>
        )}
        <span className="tree-label" title={path === '' ? undefined : path}>
          <FolderIcon />
          <span className="tree-name">{name}</span>
        </span>
      </div>
    )
  }

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label={p.label}
      aria-disabled={p.disabled || undefined}
      inert={p.disabled}
      className={['tree-view', p.className, p.disabled && 'is-disabled'].filter(Boolean).join(' ')}
      onKeyDown={onTreeKey}
    >
      <VirtualList
        className="panel-scroll tree"
        items={rows}
        rowHeight={rowHeight}
        getKey={(row) => row.key}
        renderRow={renderRow}
      />
    </div>
  )
}
