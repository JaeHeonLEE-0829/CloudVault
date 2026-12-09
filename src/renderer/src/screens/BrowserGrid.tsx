// The large-icon view of the vault list: tiles in rows of a VirtualList. It only lays tiles out; picking, opening,
// menus and hover are the handlers the list rows use, passed in by the screen.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEventHandler, type MouseEventHandler, type ReactNode } from 'react'
import type { DirEntry } from '../../../shared/types'
import { formatBytes, formatDateTime } from '../format'
import { Icon } from '../icons'
import { VirtualList, cx } from '../ui'
import { EntryIcon, FolderMosaic, ThumbArt } from './EntryArt'
import { GRID_PAD_X, GRID_PAD_Y, TILE_GAP, TILE_PAD, gridColumns, gridRows, itemRange, tileBox } from './gridLayout'

export type TileHandlers = {
  onClick: MouseEventHandler<HTMLDivElement>
  onDoubleClick: MouseEventHandler<HTMLDivElement>
  onContextMenu: MouseEventHandler<HTMLDivElement>
  onMouseEnter?: MouseEventHandler<HTMLDivElement>
  onMouseMove?: MouseEventHandler<HTMLDivElement>
  onMouseLeave?: MouseEventHandler<HTMLDivElement>
  /** Dragging the tile to move it, and (a folder) taking what is dragged: the same as a row of the list. */
  draggable?: boolean
  onDragStart?: DragEventHandler<HTMLDivElement>
  onDragEnd?: DragEventHandler<HTMLDivElement>
  onDragEnter?: DragEventHandler<HTMLElement>
  onDragOver?: DragEventHandler<HTMLElement>
  onDragLeave?: DragEventHandler<HTMLElement>
  onDrop?: DragEventHandler<HTMLElement>
}

/**
 * One tile: a square with the thumbnail or the big icon, and the name under it (two lines at most). `title`: the
 * tooltip when it is not the folder view's (a result tile says which folder it is in). `dropping`: dragged items are
 * over this folder and may be dropped into it.
 */
export function GridTile({
  entry,
  thumb,
  picked,
  handlers,
  title,
  dropping,
  dragged,
  mosaic,
  starred,
  missing
}: {
  entry: DirEntry
  thumb: string | null
  picked: boolean
  handlers: TileHandlers
  title?: string
  dropping?: boolean
  /** It is being dragged: it fades where it is until the drag ends. */
  dragged?: boolean
  /** A folder's tile: the thumbnails of the first pictures in it (v13 A5); without any, the folder icon. */
  mosaic?: readonly string[]
  /** It is one of the favourites: a small star in the corner. */
  starred?: boolean
  /** A favourite whose item is no longer in the vault: dimmed. */
  missing?: boolean
}) {
  const ownTitle = entry.isDir ? `${entry.name}\n${formatDateTime(entry.modTime)}` : `${entry.name}\n${formatBytes(entry.size)}\n${formatDateTime(entry.modTime)}`
  return (
    <div
      className={cx('grid-tile', picked && 'is-selected', dropping && 'is-drop', dragged && 'is-dragged', missing && 'is-missing')}
      role="option"
      aria-selected={picked}
      title={title ?? ownTitle}
      {...handlers}
    >
      <span className="grid-tile-art">
        {thumb !== null ? (
          <ThumbArt className="grid-tile-thumb" src={thumb} name={entry.name} />
        ) : entry.isDir && mosaic !== undefined && mosaic.length > 0 ? (
          <FolderMosaic urls={mosaic} />
        ) : (
          <EntryIcon entry={entry} />
        )}
        {starred === true && (
          <span className="fav-mark" aria-hidden="true">
            <Icon name="star" size={14} />
          </span>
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
  /** A new key starts the grid at the top (the folder on display, or the query of the results). */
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
  // The width the rows have: the scroller's client width, which leaves out its scrollbar. The scroller itself is
  // watched (its content box changes when its scrollbar comes or goes, the wrapper's does not); a new `resetKey`
  // makes a new scroller, which is then the one watched.
  useLayoutEffect(() => {
    const el = wrap.current
    if (el === null) return
    const scroller = el.querySelector<HTMLElement>('.vlist') ?? el
    const measure = (): void => setWidth(scroller.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [resetKey])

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
    <div
      ref={wrap}
      className="browser-grid"
      role="presentation"
      style={
        {
          '--tile-icon': `${iconPx}px`,
          '--tile-pad': `${TILE_PAD}px`,
          '--tile-gap': `${TILE_GAP}px`,
          '--grid-pad': `${GRID_PAD_X}px`
        } as CSSProperties
      }
    >
      <VirtualList
        key={resetKey}
        className="browser-list"
        items={rows}
        rowHeight={box.height}
        overscan={2}
        pad={GRID_PAD_Y}
        getKey={(row) => row[0].path}
        renderRow={(row) => (
          // Layout boxes only: the tiles (options) belong to the list box around the grid.
          <div className="grid-row" role="presentation" style={{ gridTemplateColumns: `repeat(${columns}, ${box.width}px)` }}>
            {row.map((entry) => (
              <div key={entry.path} className="grid-cell" role="presentation">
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
