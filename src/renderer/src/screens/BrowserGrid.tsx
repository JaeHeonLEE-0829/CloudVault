// The large-icon view of the vault list: tiles in rows of a VirtualList. It only lays tiles out; picking, opening,
// menus and hover are the handlers the list rows use, passed in by the screen.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEventHandler, type ReactNode } from 'react'
import type { DirEntry } from '../../../shared/types'
import { formatBytes, formatDateTime } from '../format'
import { FileIcon, FolderIcon, VirtualList, cx } from '../ui'
import { GRID_PAD_X, gridColumns, gridRows, itemRange, tileBox } from './gridLayout'

export type TileHandlers = {
  onClick: MouseEventHandler<HTMLDivElement>
  onDoubleClick: MouseEventHandler<HTMLDivElement>
  onContextMenu: MouseEventHandler<HTMLDivElement>
  onMouseEnter?: MouseEventHandler<HTMLDivElement>
  onMouseMove?: MouseEventHandler<HTMLDivElement>
  onMouseLeave?: MouseEventHandler<HTMLDivElement>
}

/** One tile: a square with the thumbnail or the big icon, and the name under it (two lines at most). */
export function GridTile({
  entry,
  thumb,
  picked,
  handlers
}: {
  entry: DirEntry
  thumb: string | null
  picked: boolean
  handlers: TileHandlers
}) {
  const title = entry.isDir ? `${entry.name}\n${formatDateTime(entry.modTime)}` : `${entry.name}\n${formatBytes(entry.size)}\n${formatDateTime(entry.modTime)}`
  return (
    <div className={cx('grid-tile', picked && 'is-selected')} role="option" aria-selected={picked} title={title} {...handlers}>
      <span className="grid-tile-art">
        {thumb !== null ? (
          <img className="grid-tile-thumb" src={thumb} alt="" draggable={false} />
        ) : entry.isDir ? (
          <FolderIcon />
        ) : (
          <FileIcon />
        )}
      </span>
      <span className={cx('grid-tile-name', entry.isDir && 'is-dir')}>{entry.name}</span>
    </div>
  )
}

export function BrowserGrid({
  entries,
  iconPx,
  resetKey,
  onRange,
  onColumns,
  renderTile
}: {
  entries: readonly DirEntry[]
  /** The css size of the icon square. */
  iconPx: number
  /** A new key starts the grid at the top (the folder on display). */
  resetKey: string
  /** The entries in view, [first, last), whenever they change. */
  onRange: (first: number, last: number) => void
  /** The tiles to a row, whenever it changes (the arrow keys move by it). */
  onColumns: (columns: number) => void
  renderTile: (entry: DirEntry) => ReactNode
}) {
  const box = useMemo(() => tileBox(iconPx), [iconPx])
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  // The width the rows have: the scroller's client width, which leaves out its scrollbar.
  useLayoutEffect(() => {
    const el = wrap.current
    if (el === null) return
    const measure = (): void => setWidth((el.querySelector<HTMLElement>('.vlist') ?? el).clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const columns = gridColumns(width, box.width)
  const rows = useMemo(() => gridRows(entries, columns), [entries, columns])
  useEffect(() => onColumns(columns), [columns, onColumns])

  // The rows in view become the entries in view; a new column count changes that without a scroll.
  const [rowRange, setRowRange] = useState<[number, number]>([0, 0])
  useEffect(() => {
    const [first, last] = itemRange(rowRange, columns, entries.length)
    onRange(first, last)
  }, [rowRange, columns, entries.length, onRange])

  return (
    <div ref={wrap} className="browser-grid" style={{ '--tile-w': `${box.width}px`, '--tile-icon': `${iconPx}px`, '--grid-pad': `${GRID_PAD_X}px` } as CSSProperties}>
      <VirtualList
        key={resetKey}
        className="browser-list"
        items={rows}
        rowHeight={box.height}
        overscan={2}
        getKey={(row) => row[0].path}
        renderRow={(row) => (
          <div className="grid-row" style={{ gridTemplateColumns: `repeat(${columns}, ${box.width}px)` }}>
            {row.map((entry) => (
              <div key={entry.path} className="grid-cell">
                {renderTile(entry)}
              </div>
            ))}
          </div>
        )}
        onRangeChange={(first, last) => setRowRange((r) => (r[0] === first && r[1] === last ? r : [first, last]))}
      />
    </div>
  )
}
