// v13.10 B: the vault list grouped (분류): a header line per group, then its items — one per line in the list, rows of
// tiles in the large-icon view (a group starts a new row of tiles). The model and every number come from groupView.ts;
// the screen works the same numbers out for the selection, the keyboard and the scrolling, so they never drift.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { DirEntry } from '../../../shared/types'
import { formatCount } from '../format'
import { ChevronIcon, VirtualList, cx } from '../ui'
import { GRID_PAD_X, GRID_PAD_Y, GROUP_HEAD_GRID_PX, GROUP_HEAD_LIST_EXTRA_PX, TILE_GAP, TILE_PAD, gridColumns, tileBox } from './gridLayout'
import { headTitle, itemsInLines, type Group, type GroupLayout, type HeadLine, type Line } from './groupView'

export type LayoutOf = (groups: readonly Group<DirEntry>[], folded: ReadonlySet<string>, p: { columns: number; headPx: number; linePx: number }) => GroupLayout<DirEntry>

function GroupHead({ head, tiles, onFold }: { head: HeadLine; tiles: boolean; onFold: (id: string) => void }) {
  return (
    <div className={cx('group-head', tiles && 'is-tiles')} role="presentation">
      <button
        type="button"
        className="group-head-btn"
        // The list keeps the keyboard (the arrows skip the headers); a header is pressed with the mouse.
        tabIndex={-1}
        aria-expanded={!head.folded}
        title={headTitle(head)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onFold(head.id)}
      >
        <ChevronIcon open={!head.folded} />
        <span className="group-label">{head.label}</span>
        <span className="group-count">({formatCount(head.count)})</span>
        <span className="group-rule" aria-hidden="true" />
      </button>
    </div>
  )
}

export function GroupedView({
  groups,
  folded,
  layoutOf,
  onFold,
  iconPx,
  rowHeight,
  resetKey,
  onRange,
  onColumns,
  renderItem
}: {
  groups: readonly Group<DirEntry>[]
  folded: ReadonlySet<string>
  /** The layout of the lines, shared with the screen (groupView.layoutMemo). */
  layoutOf: LayoutOf
  onFold: (id: string) => void
  /** The large-icon view: the css size of the icon square; null for the list. */
  iconPx: number | null
  rowHeight: number
  /** A new key starts at the top (the folder on display, or the query of the results). */
  resetKey: string
  /** The shown items in view, [first, last), whenever they change. */
  onRange: (first: number, last: number) => void
  /** The tiles to a row (the large-icon view), whenever it changes. */
  onColumns: (columns: number) => void
  /** A row of the list, or a tile. */
  renderItem: (entry: DirEntry) => ReactNode
}) {
  const tiles = iconPx !== null
  const box = useMemo(() => tileBox(iconPx ?? 0), [iconPx])
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  // As BrowserGrid: the scroller's client width (without its scrollbar); a new `resetKey` makes a new scroller.
  useLayoutEffect(() => {
    const el = wrap.current
    if (el === null || !tiles) return
    const scroller = el.querySelector<HTMLElement>('.vlist') ?? el
    const measure = (): void => setWidth(scroller.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [resetKey, tiles])
  const columns = tiles ? gridColumns(width, box.width) : 1
  useEffect(() => {
    if (tiles) onColumns(columns)
  }, [tiles, columns, onColumns])

  // The screen's own layout function (review S3): the same numbers give the very same layout to the screen's selection,
  // keys and scrolling, made once per change.
  const layout = layoutOf(groups, folded, { columns, headPx: tiles ? GROUP_HEAD_GRID_PX : rowHeight + GROUP_HEAD_LIST_EXTRA_PX, linePx: tiles ? box.height : rowHeight })
  // The lines in view become the items in view; folding or a new column count changes that without a scroll.
  const [lineRange, setLineRange] = useState<[number, number]>([0, 0])
  useEffect(() => {
    const [first, last] = itemsInLines(layout, lineRange[0], lineRange[1])
    onRange(first, last)
  }, [layout, lineRange, onRange])

  const renderLine = (line: Line<DirEntry>): ReactNode => {
    if (line.kind === 'head') return <GroupHead head={line} tiles={tiles} onFold={onFold} />
    if (!tiles) return renderItem(line.items[0])
    return (
      // Layout boxes only: the tiles (options) belong to the list box around the grid.
      <div className="grid-row" role="presentation" style={{ gridTemplateColumns: `repeat(${columns}, ${box.width}px)` }}>
        {line.items.map((entry) => (
          <div key={entry.path} className="grid-cell" role="presentation">
            {renderItem(entry)}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      ref={wrap}
      className={cx('browser-grid', 'is-grouped', !tiles && 'is-list')}
      role="presentation"
      style={
        tiles
          ? ({
              '--tile-icon': `${iconPx}px`,
              '--tile-pad': `${TILE_PAD}px`,
              '--tile-gap': `${TILE_GAP}px`,
              '--grid-pad': `${GRID_PAD_X}px`
            } as CSSProperties)
          : undefined
      }
    >
      <VirtualList
        key={resetKey}
        className="browser-list"
        items={layout.lines}
        rowHeight={rowHeight}
        heights={layout.heights}
        overscan={tiles ? 2 : 10}
        pad={tiles ? GRID_PAD_Y : 0}
        getKey={(line) => (line.kind === 'head' ? `\u0000head:${line.id}` : line.items[0].path)}
        renderRow={renderLine}
        onRangeChange={(first, last) => setLineRange((r) => (r[0] === first && r[1] === last ? r : [first, last]))}
      />
    </div>
  )
}
