// The bars around the vault screen's list: the path row (back / forward / up, the path, the search box), the pieces of
// the command row, the column header, the notes and the status line under the list. They only draw; the screen keeps
// the state and passes what each press does.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import type { PendingDelete } from '../../../shared/types'
import type { SortKey, ViewMode } from '../../../shared/uiPrefs'
import { SORT_LABEL, ariaSort, sortMark, type Sort } from './sortView'
import { Icon, type IconName } from '../icons'
import { Button, IconButton, Spinner, cx, useNow } from '../ui'
import { HOME_TITLE, NAV_TITLES, type NavMove } from './folderHistory'
import { NOTE_CLOSE, dueIn, noteClock, pauseClock, resumeClock, type NoteClock } from './noteView'
import { RECENT_CLEAR, RECENT_TITLE, SCOPE_CLEAR, SEARCH_PLACEHOLDER_ALL, SEARCH_PLACEHOLDER_HERE, folderName, recentKeyStep, searchEscape } from './searchView'
import { undoLine } from './vaultView'

const NAV_ICONS: Record<NavMove, IconName> = { back: 'back', forward: 'forward', up: 'up', home: 'home' }

/** [←][→][↑][⌂]: dimmed when there is nowhere to go. v13.11: [⌂] (the vault's top) right of [↑]. */
export function NavButtons(p: { canBack: boolean; canForward: boolean; canUp: boolean; canHome: boolean; onMove: (m: NavMove) => void }) {
  const can: Record<NavMove, boolean> = { back: p.canBack, forward: p.canForward, up: p.canUp, home: p.canHome }
  return (
    <span className="nav-buttons">
      {(['back', 'forward', 'up', 'home'] as const).map((move) => (
        <IconButton
          key={move}
          quiet
          className={move === 'home' ? 'nav-home' : undefined}
          icon={NAV_ICONS[move]}
          label={NAV_TITLES[move]}
          {...(move === 'home' ? { title: HOME_TITLE } : {})}
          disabled={!can[move]}
          onClick={() => p.onMove(move)}
        />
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

/**
 * The search box at the right end of the path row. v13.10 A: `chip` (a vault folder) stands at its start while the
 * search is kept inside that folder; its × (or Backspace in the empty box) goes back to the whole vault. v13.10 C: while
 * the box has the focus and is empty, the recent searches open under it (`recent`: null when they are not kept).
 */
export function SearchField(p: {
  query: string
  searching: boolean
  onType: (text: string) => void
  onLeave: () => void
  chip: string | null
  onDropChip: () => void
  recent: readonly string[] | null
  /** A recent search pressed (or Enter on it): it is run in the scope shown. */
  onRun: (text: string) => void
  onRemoveRecent: (text: string) => void
  onClearRecent: () => void
  /** Enter in the box with a query: the query is kept as a recent search. */
  onEnter: (text: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  // The composition of the IME as the box itself saw it: under way, and when the last one ended (event time).
  // `enter`: Enter was pressed to end a syllable; the query is kept once the composition ends (review note).
  const ime = useRef<{ composing: boolean; endedAt: number | null; enter: boolean }>({ composing: false, endedAt: null, enter: false })
  const [focused, setFocused] = useState(false)
  // Esc shut the panel: it stays shut until the box gets the focus again or is typed in.
  const [shut, setShut] = useState(false)
  // The highlighted recent search (-1: none, the box itself).
  const [hi, setHi] = useState(-1)
  const listId = useId()
  const recent = p.recent ?? []
  const open = focused && !shut && p.query === '' && recent.length > 0
  const at = open && hi >= 0 && hi < recent.length ? hi : -1
  const placeholder = p.chip !== null ? SEARCH_PLACEHOLDER_HERE : SEARCH_PLACEHOLDER_ALL
  const type = (text: string): void => {
    setShut(false)
    setHi(-1)
    p.onType(text)
  }
  return (
    <div className="search-wrap">
      <label className={cx('search-field', p.chip !== null && 'has-chip')}>
        <Icon name="search" />
        {p.chip !== null && (
          <span className="search-chip" title={`보관함/${p.chip}`}>
            <Icon name="folder" size={14} />
            <span className="search-chip-name">{folderName(p.chip)}</span>
            <button
              type="button"
              className="search-chip-x"
              aria-label={SCOPE_CLEAR}
              title={SCOPE_CLEAR}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault()
                p.onDropChip()
                input.current?.focus()
              }}
            >
              <Icon name="close" size={10} />
            </button>
          </span>
        )}
        {/* Not type="search": that box empties itself on Esc (whatever the IME is doing), and what Esc does here is
            the app's rule alone. The role keeps what it is to a screen reader; the ✕ below stands in for its own. */}
        <input
          ref={input}
          role="searchbox"
          className="search-box"
          placeholder={placeholder}
          aria-label={p.chip !== null ? `${placeholder}: ${folderName(p.chip)}` : placeholder}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
          value={p.query}
          onChange={(e) => type(e.target.value)}
          onFocus={() => {
            setFocused(true)
            setShut(false)
            setHi(-1)
          }}
          onCompositionStart={() => {
            ime.current.composing = true
            ime.current.enter = false
          }}
          onCompositionEnd={(e) => {
            const enter = ime.current.enter
            ime.current = { composing: false, endedAt: e.nativeEvent.timeStamp, enter: false }
            // The Enter that ended the syllable: the finished text is kept as a recent search (no second Enter needed).
            const text = e.currentTarget.value
            if (enter && text.trim() !== '') p.onEnter(text)
          }}
          onBlur={() => {
            ime.current.composing = false
            ime.current.enter = false
            setFocused(false)
          }}
          onKeyDown={(e) => {
            const { composing, endedAt } = ime.current
            const busy = e.nativeEvent.isComposing || composing || e.key === 'Process'
            if (busy && (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter')) ime.current.enter = true
            // The panel's keys: ↓ / ↑ move, Enter runs, Delete removes, Esc shuts it.
            if (open && !busy) {
              const step = recentKeyStep(e.key, at, recent.length)
              if (step !== null) {
                e.preventDefault()
                e.stopPropagation()
                if (step.action === 'run' && at >= 0) p.onRun(recent[at])
                else if (step.action === 'remove' && at >= 0) p.onRemoveRecent(recent[at])
                else if (step.action === 'close') setShut(true)
                setHi(step.hi)
                return
              }
            }
            if (!busy && e.key === 'Enter' && p.query.trim() !== '') {
              p.onEnter(p.query)
              return
            }
            // Backspace in the empty box takes the chip off (as MEGA): a fresh press only, so a held Backspace that empties
            // the query does not take the chip with it.
            if (!busy && !e.repeat && e.key === 'Backspace' && p.query === '' && p.chip !== null) {
              e.preventDefault()
              p.onDropChip()
              return
            }
            // Esc leaves the search. While the IME composes a syllable the key is the IME's and is not touched; the Esc
            // some IMEs pass on right after ending the syllable is the same press, and must not close the search.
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
              type('')
              input.current?.focus()
            }}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </label>
      {open && (
        // The mouse never takes the focus from the box: the panel stays open while it is used.
        <div className="search-recent" onMouseDown={(e) => e.preventDefault()}>
          <div className="search-recent-head">
            <span className="search-recent-title">{RECENT_TITLE}</span>
            <button type="button" className="search-recent-clear" tabIndex={-1} onClick={p.onClearRecent}>
              {RECENT_CLEAR}
            </button>
          </div>
          <ul id={listId} className="search-recent-list" role="listbox" aria-label={RECENT_TITLE}>
            {recent.map((q, i) => (
              <li
                key={q}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                className={cx('search-recent-row', i === at && 'is-on')}
                title={q}
                onMouseEnter={() => setHi(i)}
                onClick={() => p.onRun(q)}
              >
                <Icon name="history" size={14} />
                <span className="search-recent-text">{q}</span>
                <button
                  type="button"
                  className="search-recent-x"
                  tabIndex={-1}
                  aria-label={`‘${q}’ 지우기`}
                  title="이 검색 지우기"
                  onClick={(e) => {
                    e.stopPropagation()
                    p.onRemoveRecent(q)
                  }}
                >
                  <Icon name="close" size={10} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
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
 * The line under the list: what the list holds or what is picked, and at its right end the drive's connection (v13.16:
 * the hint is no longer written out; its full text is the tooltip of the line).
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
  extra,
  end
}: {
  text: string
  busy?: boolean
  hint?: string
  hintTitle?: string
  live?: boolean
  action?: ReactNode
  /** Something small after the text (the thumbnail progress). */
  extra?: ReactNode
  /** At the right end of the line (the drive's connection). */
  end?: ReactNode
}) {
  return (
    <div className="vstatus" title={hintTitle ?? hint}>
      <span className="vstatus-text" role={live ? 'status' : undefined} title={live ? text : undefined}>
        {busy && <Spinner />}
        {text}
      </span>
      {action}
      {extra}
      <span className="vfill" />
      {end}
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

/**
 * v13.11: a note that says something went into the transfer list, with [전송 보기] and an × that removes it. It closes by
 * itself after the time of the settings (`clock`: null, it stays); the time stops while the mouse is over it or the focus is in it. A new
 * note is a new element (its own key): its time starts again.
 */
export function TransferNote({
  children,
  ok,
  autoHide,
  onShow,
  onClose
}: {
  children: ReactNode
  /** The ok colour (it was put in the list); without it the plain one (it was not started). */
  ok?: boolean
  autoHide: { noteAutoHide: boolean; noteSeconds: number }
  /** [전송 보기]; absent: no such button. */
  onShow?: () => void
  onClose: () => void
}) {
  // The clock starts when the note is first drawn; the settings as they were then hold for this note.
  const [clock, setClock] = useState<NoteClock | null>(() => noteClock(autoHide, Date.now()))
  const close = useRef(onClose)
  close.current = onClose
  // The time stops while the mouse is over the note or the keyboard focus is in it (review N5), and goes on when neither is.
  const held = useRef({ hover: false, focus: false })
  const hold = (what: 'hover' | 'focus', on: boolean): void => {
    held.current[what] = on
    const paused = held.current.hover || held.current.focus
    setClock((c) => (c === null ? c : paused ? pauseClock(c, Date.now()) : resumeClock(c, Date.now())))
  }
  useEffect(() => {
    if (clock === null) return
    const wait = dueIn(clock, Date.now())
    if (wait === null) return
    const t = setTimeout(() => close.current(), wait)
    return () => clearTimeout(t)
  }, [clock])
  return (
    <div
      className="row vnote"
      onMouseEnter={() => hold('hover', true)}
      onMouseLeave={() => hold('hover', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) hold('focus', false)
      }}
    >
      <p className={cx('msg', ok === true && 'msg-ok')}>{children}</p>
      {onShow !== undefined && (
        <Button small variant="link" onClick={onShow}>
          전송 보기
        </Button>
      )}
      <IconButton quiet small className="vnote-x" icon="close" label={NOTE_CLOSE} onClick={onClose} />
    </div>
  )
}
