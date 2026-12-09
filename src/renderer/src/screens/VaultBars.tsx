// The bars around the vault screen's list: the path row (back / forward / up, the path, the search box), the pieces of
// the command row, the column header, the notes and the status line under the list. They only draw; the screen keeps
// the state and passes what each press does.
import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import type { PendingDelete } from '../../../shared/types'
import type { SortKey, ViewMode } from '../../../shared/uiPrefs'
import { SORT_LABEL, ariaSort, sortMark, type Sort } from './sortView'
import { Icon, type IconName } from '../icons'
import { Button, IconButton, Spinner, cx, useNow } from '../ui'
import { NAV_TITLES, type NavMove } from './folderHistory'
import { SEARCH_PLACEHOLDER, searchEscape } from './searchView'
import { undoLine } from './vaultView'

const NAV_ICONS: Record<NavMove, IconName> = { back: 'back', forward: 'forward', up: 'up' }

/** [←][→][↑]: dimmed when there is nowhere to go. */
export function NavButtons(p: { canBack: boolean; canForward: boolean; canUp: boolean; onMove: (m: NavMove) => void }) {
  const can: Record<NavMove, boolean> = { back: p.canBack, forward: p.canForward, up: p.canUp }
  return (
    <span className="nav-buttons">
      {(['back', 'forward', 'up'] as const).map((move) => (
        <IconButton key={move} quiet icon={NAV_ICONS[move]} label={NAV_TITLES[move]} disabled={!can[move]} onClick={() => p.onMove(move)} />
      ))}
    </span>
  )
}

const ROOT_NAME = '보관함'

/** What makes an element a place to drop the items dragged inside the list (the screen decides what each event does). */
export type DropProps = Pick<HTMLAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>

/**
 * One folder of a path: `label` is the whole way to it (the tooltip of the `…` that hides it), `mark` goes after its
 * name. `drop`: dragged items can be dropped on it; `dropping` while they are over it and may be.
 */
export type CrumbPart = { key: string; name: string; label: string; go: () => void; mark?: ReactNode; drop?: DropProps; dropping?: boolean }

/**
 * A path as buttons, one per folder (the last one, the folder on display, is not a button to press). It takes the
 * width the row leaves; when the path is longer, folders are folded away from the front into one `…` button (which
 * goes to the last folder it hides), and the folder on display, alone, is cut with an ellipsis. `lead` stands before
 * the first folder and is never folded.
 */
export function CrumbTrail({ parts, lead }: { parts: readonly CrumbPart[]; lead?: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(0)
  // How many parts are folded, found for one path at one width: another path or width starts again from none.
  const key = `${width}\n${parts.map((p) => p.key).join('\n')}`
  const [fit, setFit] = useState({ key, hidden: 0 })
  const most = Math.max(0, parts.length - 1)
  const hidden = fit.key === key ? Math.min(fit.hidden, most) : 0

  useLayoutEffect(() => {
    const el = box.current
    if (el === null) return
    const measure = (): void => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Before the paint: one more part is folded for as long as the row overflows.
  useLayoutEffect(() => {
    const el = box.current
    if (el !== null && hidden < most && el.scrollWidth > el.clientWidth) setFit({ key, hidden: hidden + 1 })
  })

  const folded = hidden > 0 ? parts[hidden - 1] : null
  return (
    <nav ref={box} className={cx('crumbs', hidden === most && 'is-min')} aria-label="현재 위치">
      {lead}
      {folded !== null && (
        <span className="crumb-part">
          {lead !== undefined && (
            <span className="crumb-sep" aria-hidden="true">
              ›
            </span>
          )}
          <button
            type="button"
            className={cx('crumb crumb-more', folded.dropping && 'is-drop')}
            title={folded.label}
            aria-label={folded.label}
            onClick={folded.go}
            {...folded.drop}
          >
            …
          </button>
        </span>
      )}
      {parts.slice(hidden).map((part, i) => {
        const last = hidden + i === most
        return (
          <span key={part.key} className={cx('crumb-part', last && 'is-last')}>
            {(i > 0 || folded !== null || lead !== undefined) && (
              <span className="crumb-sep" aria-hidden="true">
                ›
              </span>
            )}
            <button type="button" className={cx('crumb', part.dropping && 'is-drop')} title={part.name} disabled={last} onClick={part.go} {...part.drop}>
              {part.name}
            </button>
            {part.mark}
          </span>
        )
      })}
    </nav>
  )
}

/**
 * The path of the folder on display, from the top of the vault. `dropOn`: every folder of it takes the items dragged
 * inside the list (the screen says which may be dropped where); `dropAt` is the folder they are over now.
 */
export function Crumbs({
  path,
  onGo,
  dropOn,
  dropAt
}: {
  path: string
  onGo: (path: string) => void
  dropOn?: (path: string) => DropProps
  dropAt?: string | null
}) {
  const names = path === '' ? [] : path.split('/').filter(Boolean)
  const drop = (target: string): Pick<CrumbPart, 'drop' | 'dropping'> => (dropOn === undefined ? {} : { drop: dropOn(target), dropping: dropAt === target })
  const parts: CrumbPart[] = [
    { key: '', name: ROOT_NAME, label: ROOT_NAME, go: () => onGo(''), ...drop('') },
    ...names.map((name, i) => {
      const target = names.slice(0, i + 1).join('/')
      return { key: target, name, label: `${ROOT_NAME}/${target}`, go: () => onGo(target), ...drop(target) }
    })
  ]
  return <CrumbTrail parts={parts} />
}

/** The search box at the right end of the path row. */
export function SearchField(p: { query: string; searching: boolean; onType: (text: string) => void; onLeave: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  // The composition of the IME as the box itself saw it: under way, and when the last one ended (event time).
  const ime = useRef<{ composing: boolean; endedAt: number | null }>({ composing: false, endedAt: null })
  return (
    <label className="search-field">
      <Icon name="search" />
      {/* Not type="search": that box empties itself on Esc (whatever the IME is doing), and what Esc does here is
          the app's rule alone. The role keeps what it is to a screen reader; the ✕ below stands in for its own. */}
      <input
        ref={input}
        role="searchbox"
        className="search-box"
        placeholder={SEARCH_PLACEHOLDER}
        aria-label={SEARCH_PLACEHOLDER}
        value={p.query}
        onChange={(e) => p.onType(e.target.value)}
        onCompositionStart={() => {
          ime.current.composing = true
        }}
        onCompositionEnd={(e) => {
          ime.current = { composing: false, endedAt: e.nativeEvent.timeStamp }
        }}
        onBlur={() => {
          ime.current.composing = false
        }}
        onKeyDown={(e) => {
          // Esc leaves the search. While the IME composes a syllable the key is the IME's and is not touched; the Esc
          // some IMEs pass on right after ending the syllable is the same press, and must not close the search.
          const { composing, endedAt } = ime.current
          const what = searchEscape(
            { key: e.key, code: e.code, isComposing: e.nativeEvent.isComposing || composing },
            p.searching,
            endedAt === null ? null : e.nativeEvent.timeStamp - endedAt
          )
          if (what === 'ignore') return
          e.preventDefault()
          if (what === 'leave') p.onLeave()
        }}
      />
      {p.query !== '' && (
        // For the mouse only, like the ✕ a search box has by itself: no stop for Tab, no name of its own.
        <button
          type="button"
          className="search-clear"
          tabIndex={-1}
          aria-hidden="true"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            p.onType('')
            input.current?.focus()
          }}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </label>
  )
}

/**
 * A button of the command row: an icon and its text. The text is the accessible name and the tooltip too, because a
 * narrow window shows some of these buttons as the icon alone.
 */
export function CommandButton({
  icon,
  label,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & {
  icon: IconName
  label: string
  variant?: 'default' | 'primary' | 'danger'
  busy?: boolean
}) {
  return (
    <Button title={label} aria-label={label} {...rest}>
      {!rest.busy && <Icon name={icon} />}
      <span className="btn-label">{children ?? label}</span>
    </Button>
  )
}

const VIEWS: readonly { value: ViewMode; label: string; icon: IconName }[] = [
  { value: 'list', label: '목록', icon: 'list' },
  { value: 'icons', label: '큰 아이콘', icon: 'grid' }
]

/** [목록|큰 아이콘] as one joined control; the chosen one is shown pressed. */
export function ViewSwitch({ view, onChange }: { view: ViewMode; onChange: (view: ViewMode) => void }) {
  return (
    <div className="seg" role="group" aria-label="보기 방식">
      {VIEWS.map((v) => (
        <button
          key={v.value}
          type="button"
          className={cx('seg-btn', v.value === view && 'is-on')}
          title={v.label}
          aria-label={v.label}
          aria-pressed={v.value === view}
          onClick={() => {
            if (v.value !== view) onChange(v.value)
          }}
        >
          <Icon name={v.icon} />
        </button>
      ))}
    </div>
  )
}

/** The thin line between two groups of a bar. */
export function BarSep() {
  return <span className="vsep" aria-hidden="true" />
}

/**
 * The column header of the list: the folder's, the results' (one more column: the folder holding the item) or the trash
 * view's. With `sort` (the folder's and the results') the names of the four columns the list can be ordered by are
 * buttons: a press orders by that column, another press turns it round; the column in use carries ▲ / ▼ and says so
 * (`aria-sort`). Without it the header is a caption only.
 */
export function ListHeader({
  kind,
  sort,
  inUse = true,
  onSort
}: {
  kind: 'folder' | 'results'
  sort?: Sort
  /** False while the list is not in that order (results still as found): no column is marked. */
  inUse?: boolean
  onSort?: (key: SortKey) => void
}) {
  const cls = cx('browser-row browser-header', kind === 'results' && 'is-results')
  if (sort === undefined) {
    return (
      <div className={cls} aria-hidden="true">
        <span>이름</span>
        {kind === 'results' && <span>들어 있는 폴더</span>}
        <span className="browser-size">크기</span>
        <span className="browser-date">수정한 날짜</span>
        <span className="browser-action" />
      </div>
    )
  }
  const column = (key: SortKey, className?: string) => (
    <span className={cx('browser-col', className)} role="columnheader" aria-sort={inUse ? ariaSort(sort, key) : 'none'}>
      <button type="button" className={cx('col-sort', inUse && sort.key === key && 'is-on')} onClick={() => onSort?.(key)}>
        <span>{SORT_LABEL[key]}</span>
        <span className="col-sort-mark" aria-hidden="true">
          {inUse ? sortMark(sort, key) : ''}
        </span>
      </button>
    </span>
  )
  return (
    <div className={cls} role="row">
      {column('name')}
      {kind === 'results' && <span role="columnheader">들어 있는 폴더</span>}
      {column('type', 'browser-type')}
      {column('size', 'browser-size')}
      {column('modTime', 'browser-date')}
      <span className="browser-action" aria-hidden="true" />
    </div>
  )
}

/**
 * The line under the list: what the list holds or what is picked, then one line of hint (its full text is the tooltip).
 * `live`: the text is the outcome of something the user just did (a drag that moved items) and is announced; `action`
 * is the button that goes with it ([되돌리기]).
 */
export function StatusLine({
  text,
  busy,
  hint,
  hintTitle,
  live,
  action,
  extra
}: {
  text: string
  busy?: boolean
  hint?: string
  hintTitle?: string
  live?: boolean
  action?: ReactNode
  /** Something small after the text, before the hint (the thumbnail progress). */
  extra?: ReactNode
}) {
  return (
    <div className="vstatus">
      <span className="vstatus-text" role={live ? 'status' : undefined} title={live ? text : undefined}>
        {busy && <Spinner />}
        {text}
      </span>
      {action}
      {extra}
      {hint !== undefined && (
        <span className="vstatus-hint" title={hintTitle ?? hint}>
          {hint}
        </span>
      )}
    </div>
  )
}

/** The pending deletes as last received from the main process, and when (epoch ms) they were received. */
export type Pending = { list: PendingDelete[]; at: number }

/** One line per pending delete, counting down, with [되돌리기] until it is sent; then where deleted things go. */
export function PendingDeletes({
  pending,
  undoing,
  notes,
  onUndo
}: {
  pending: Pending
  undoing: ReadonlySet<string>
  notes: string[]
  onUndo: (p: PendingDelete) => void
}) {
  // The clock only ticks. Each line is drawn from the list as last received (the main process may move `commitAt`),
  // and never from a time before that list arrived.
  const tick = useNow(true, 1000)
  const now = Math.max(tick, pending.at)
  return (
    <div className="pending-deletes">
      <ul className="pending-list">
        {pending.list.map((p) => (
          <li key={p.id} className="pending-row">
            {p.sending && <Spinner />}
            <span>{undoLine(p, now)}</span>
            {!p.sending && (
              <Button small busy={undoing.has(p.id)} onClick={() => onUndo(p)}>
                되돌리기
              </Button>
            )}
          </li>
        ))}
      </ul>
      {notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
    </div>
  )
}

/** A block of the notes under the list; it draws nothing (and takes no room) without content. */
export function Notes({ children }: { children: ReactNode }) {
  return <div className="vnotes">{children}</div>
}
