// The 휴지통 view of the vault screen (v13): everything in the vault's trash on Google Drive as one list, like the
// Windows Recycle Bin. Lines are restored to where they were or deleted for good; nothing is uploaded or downloaded
// here. Every message the main process sends is a finished sentence; a Drive id is never shown. The rules are in
// recycleBinView.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { BinLine, BinRunning } from '../../../shared/recycleBin'
import { LIST_FONT_PX } from '../../../shared/uiPrefs'
import { call, subscribe } from '../api'
import { Icon } from '../icons'
import { useDriveLetter } from '../useDriveLetter'
import { useUiPrefs } from '../uiPrefs'
import { errorMessage } from '../useAction'
import { Button, Empty, ErrorText, Loading, Modal, Spinner, VirtualList, cx } from '../ui'
import { EntryIcon } from './EntryArt'
import { listScrollTarget, rowHeightFor, scrollToShow } from './browserView'
import { NO_SELECTION, clickSelect, contextSelect, keepListed, nextSelection, selectAll, type CurrentItem, type Selection } from './selection'
import { BarSep, CommandButton } from './VaultBars'
import {
  BIN_COLUMNS,
  BIN_DEFAULT_SORT,
  BIN_EMPTY,
  BIN_NOTE,
  BIN_NOTHING,
  BIN_PURGE,
  BIN_REFRESH,
  BIN_RESTORE,
  BIN_STOP,
  BIN_TITLE,
  binButtons,
  binCells,
  binDateNote,
  binDeleteDialog,
  binDeleteText,
  binEmptyDialog,
  binKeyAction,
  binLoadingText,
  binMenu,
  binRestoreDialog,
  binRestoreText,
  binRunningText,
  binSorted,
  type BinColumn,
  type BinDialog,
  type BinNotice,
  type BinSort
} from './recycleBinView'

type Listing = { status: 'loading'; scanned: number } | { status: 'error'; message: string } | { status: 'loaded'; lines: BinLine[] }
type Ask = { kind: 'restore' | 'purge' | 'empty'; ids: string[]; dialog: BinDialog }

const binRowId = (id: string): string => `bin-${id}`

export const BIN_BACK = '보관함으로 돌아가기'

export default function RecycleBinScreen({ active, onClose }: { active: boolean; onClose: () => void }) {
  const [listing, setListing] = useState<Listing>({ status: 'loading', scanned: 0 })
  const [sort, setSort] = useState<BinSort>(BIN_DEFAULT_SORT)
  const [sel, setSel] = useState<Selection>(NO_SELECTION)
  /** The line the arrow keys go on from. */
  const [current, setCurrent] = useState<CurrentItem | null>(null)
  const [running, setRunning] = useState<BinRunning | null>(null)
  // Between a command being sent and its answer: the main process tells `running` a moment later.
  const [sending, setSending] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [notice, setNotice] = useState<BinNotice | null>(null)
  const alive = useRef(true)
  const reading = useRef(0)
  /** A command of this very screen is under way: its answer updates the list. */
  const own = useRef(false)
  const menuOpen = useRef(false)
  const listBox = useRef<HTMLDivElement>(null)
  const letter = useDriveLetter(active)
  const rowHeight = rowHeightFor(LIST_FONT_PX[useUiPrefs().listFont] as 13 | 14 | 16)

  const load = useCallback(() => {
    const mine = ++reading.current
    setListing({ status: 'loading', scanned: 0 })
    setSel(NO_SELECTION)
    setCurrent(null)
    call('bin:list').then(
      (l) => {
        if (alive.current && reading.current === mine) setListing({ status: 'loaded', lines: l.lines })
      },
      (e: unknown) => {
        if (alive.current && reading.current === mine) setListing({ status: 'error', message: errorMessage(e) })
      }
    )
  }, [])

  useEffect(() => {
    alive.current = true
    const offProgress = subscribe('bin:progress', (p) => {
      setListing((l) => (l.status === 'loading' ? { status: 'loading', scanned: p.scanned } : l))
    })
    const offRunning = subscribe('bin:running', (e) => {
      setRunning(e.running)
      // A run sent before this screen was opened again has ended: its answer went to the screen that is gone.
      if (e.running === null && !own.current) load()
    })
    call('bin:running').then(
      (r) => {
        if (alive.current) setRunning(r.running)
      },
      () => undefined
    )
    load()
    return () => {
      alive.current = false
      reading.current++
      offProgress()
      offRunning()
      // A reading still under way is of no use to anyone.
      void call('bin:stopList').catch(() => undefined)
    }
  }, [load])

  const lines = listing.status === 'loaded' ? listing.lines : []
  const sorted = useMemo(() => binSorted(lines, sort), [lines, sort])
  const order = useMemo(() => sorted.map((l) => l.id), [sorted])
  const picked = useMemo(() => sorted.filter((l) => sel.picked.has(l.id)), [sorted, sel])
  const state = { lines: lines.length, selected: picked.length, loading: listing.status === 'loading', running: running !== null || sending }
  const can = binButtons(state)

  /** Takes lines that are no longer in the bin out of the list on display (a new reading would lag behind Google). */
  const drop = (ids: readonly string[]): void => {
    const gone = new Set(ids)
    setListing((l) => {
      if (l.status !== 'loaded') return l
      const left = l.lines.filter((x) => !gone.has(x.id))
      setSel((s) => keepListed(s, left.map((x) => x.id)))
      return { status: 'loaded', lines: left }
    })
  }

  const send = async (kind: Ask['kind'], ids: string[]): Promise<void> => {
    setAsk(null)
    setNotice(null)
    setSending(true)
    own.current = true
    // The pressed button is disabled now: the keys go on working on the list.
    listBox.current?.focus({ preventScroll: true })
    try {
      if (kind === 'restore') {
        const r = await call('bin:restore', { ids })
        if (!alive.current) return
        drop(r.restored.map((x) => x.id))
        setNotice(binRestoreText(r))
      } else {
        const r = await call(kind === 'empty' ? 'bin:empty' : 'bin:delete', { ids })
        if (!alive.current) return
        drop([...r.doneIds, ...r.goneIds])
        setNotice(binDeleteText(r))
      }
    } catch (e) {
      if (alive.current) setNotice({ tone: 'error', text: errorMessage(e) })
    } finally {
      own.current = false
      if (alive.current) setSending(false)
    }
  }

  const command = (id: 'restore' | 'purge' | 'empty' | 'refresh', items: readonly BinLine[] = picked): void => {
    const now = binButtons({ ...state, selected: items.length })
    if (id === 'refresh') {
      if (now.refresh) {
        setNotice(null)
        load()
        listBox.current?.focus({ preventScroll: true })
      }
    } else if (id === 'restore' && now.restore) {
      const ids = items.map((l) => l.id)
      const dialog = binRestoreDialog(items)
      if (dialog) setAsk({ kind: 'restore', ids, dialog })
      else void send('restore', ids)
    } else if (id === 'purge' && now.purge) {
      setAsk({ kind: 'purge', ids: items.map((l) => l.id), dialog: binDeleteDialog(items) })
    } else if (id === 'empty' && now.empty) {
      // Exactly the lines on display: the main process deletes the ids it is given, nothing else.
      setAsk({ kind: 'empty', ids: lines.map((l) => l.id), dialog: binEmptyDialog(lines.length) })
    }
  }

  const onRowClick = (ev: MouseEvent, l: BinLine): void => {
    ev.stopPropagation()
    setCurrent({ path: l.id, index: order.indexOf(l.id) })
    setSel((s) => clickSelect(s, order, l.id, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey }))
  }

  const openMenu = async (ev: MouseEvent, l: BinLine | null): Promise<void> => {
    ev.preventDefault()
    ev.stopPropagation()
    if (menuOpen.current) return
    const next = l === null ? sel : contextSelect(sel, l.id)
    setSel(next)
    if (l !== null) setCurrent({ path: l.id, index: order.indexOf(l.id) })
    const over = sorted.filter((x) => next.picked.has(x.id))
    menuOpen.current = true
    try {
      const id = await call('vault:menu', { items: binMenu({ ...state, selected: over.length }), x: Math.round(ev.clientX), y: Math.round(ev.clientY) })
      if (alive.current && (id === 'restore' || id === 'purge' || id === 'empty' || id === 'refresh')) command(id, over)
    } catch {
      /* no menu: the buttons above the list do the same */
    } finally {
      menuOpen.current = false
    }
  }

  /** The arrow, Home / End and page keys move the selection, Space scrolls: the rules of the vault's list. */
  const moveByKey = (ev: KeyboardEvent): boolean => {
    // Keys of a button (the bar, a column's heading) are its own.
    if (ev.target instanceof HTMLButtonElement) return false
    const scroller = listBox.current?.querySelector<HTMLElement>('.vlist')
    if (!scroller) return false
    const { key, shiftKey, ctrlKey, altKey, metaKey } = ev
    if (ctrlKey || altKey || metaKey) return false
    const viewHeight = scroller.clientHeight
    const moved = nextSelection({ key, shiftKey, sel, current, order, columns: 1, pageItems: Math.max(1, Math.floor(viewHeight / rowHeight)) })
    if (moved !== null) {
      setCurrent(moved.current)
      setSel(moved.sel)
      scroller.scrollTop = scrollToShow(scroller.scrollTop, viewHeight, moved.to * rowHeight, rowHeight)
      return true
    }
    const to = listScrollTarget({ key, shiftKey, scrollTop: scroller.scrollTop, viewHeight, contentHeight: scroller.scrollHeight, rowHeight })
    if (to === null) return false
    scroller.scrollTop = to
    return true
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ask !== null || !active) return
    if (moveByKey(ev)) {
      ev.preventDefault()
      return
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a') {
      ev.preventDefault()
      setSel((s) => selectAll(s, order))
      return
    }
    if (ev.key === 'Escape') {
      setSel(NO_SELECTION)
      return
    }
    const action = binKeyAction(ev.key, state)
    if (action) {
      ev.preventDefault()
      command(action)
    }
  }

  const sortBy = (column: BinColumn): void =>
    setSort((s) => (s.column === column ? { column, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { column, dir: column === 'deletedAt' || column === 'size' ? 'desc' : 'asc' }))

  const renderRow = (l: BinLine, index: number) => {
    const cells = binCells(l)
    const on = sel.picked.has(l.id)
    return (
      <div
        className={cx('browser-row is-bin', on && 'is-selected')}
        id={binRowId(l.id)}
        role="option"
        aria-selected={on}
        aria-posinset={index + 1}
        aria-setsize={sorted.length}
        onClick={(ev) => onRowClick(ev, l)}
        onContextMenu={(ev) => void openMenu(ev, l)}
      >
        <span className="browser-name" title={cells.name}>
          <span className="browser-icon">
            <EntryIcon entry={l} />
          </span>
          <span>{cells.name}</span>
        </span>
        <span className="bin-folder" title={cells.folder}>
          {cells.folder}
        </span>
        <span className="browser-date">{cells.deletedAt}</span>
        <span className="browser-size">{cells.size}</span>
        <span className="bin-kind">{cells.kind}</span>
      </div>
    )
  }

  const shownRun = running
  // The keys (the arrows, Delete, F5, Ctrl+A) work at once.
  useEffect(() => {
    if (active) listBox.current?.focus()
  }, [active])

  return (
    <>
      <section className="vault is-bin" aria-label={BIN_TITLE} tabIndex={-1} onKeyDown={onKeyDown}>
        {/* One row: the way back to the folders, what this is, and the four commands. */}
        <div className="vbar bin-bar">
          <Button onClick={onClose}>
            <Icon name="back" />
            {BIN_BACK}
          </Button>
          <BarSep />
          <span className="crumb-root bin-title">{BIN_TITLE}</span>
          <span className="bin-count muted small">{listing.status === 'loaded' ? `${lines.length.toLocaleString('ko-KR')}개` : ''}</span>
          <CommandButton icon="origin" label={BIN_RESTORE} disabled={!can.restore} onClick={() => command('restore')} />
          <CommandButton icon="delete" label={BIN_PURGE} variant="danger" disabled={!can.purge} onClick={() => command('purge')} />
          <CommandButton icon="trash" label={BIN_EMPTY} disabled={!can.empty} onClick={() => command('empty')} />
          <CommandButton icon="refresh" label={BIN_REFRESH} disabled={!can.refresh} busy={listing.status === 'loading'} onClick={() => command('refresh')} />
        </div>

        {(shownRun !== null || sending) && (
          <div className="row">
            <p className="msg">
              <Spinner /> {shownRun !== null ? binRunningText(shownRun) : '보내는 중…'}
            </p>
            {shownRun !== null && (
              <Button small onClick={() => void call('bin:stop').catch(() => undefined)}>
                {BIN_STOP}
              </Button>
            )}
          </div>
        )}
        {notice && !sending && notice.tone !== 'error' && <p className={cx('msg', notice.tone === 'ok' ? 'msg-ok' : 'msg-warn')}>{notice.text}</p>}
        {notice && !sending && notice.tone === 'error' && <ErrorText>{notice.text}</ErrorText>}

        <div className="vframe">
          <div className="browser-row browser-header is-bin" role="row">
            {BIN_COLUMNS.map((c) => {
              const on = sort.column === c.id
              return (
                <span
                  key={c.id}
                  className={cx('browser-col', c.id === 'size' && 'browser-size', c.id === 'deletedAt' && 'browser-date')}
                  role="columnheader"
                  aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  <button type="button" className={cx('col-sort', on && 'is-on')} onClick={() => sortBy(c.id)}>
                    <span>{c.label}</span>
                    <span className="col-sort-mark" aria-hidden="true">
                      {on ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                </span>
              )
            })}
          </div>

          <div
            ref={listBox}
            className="browser-body"
            tabIndex={0}
            role="listbox"
            aria-label={BIN_TITLE}
            aria-multiselectable="true"
            aria-activedescendant={current !== null && order.includes(current.path) ? binRowId(current.path) : undefined}
            onClick={() => setSel(NO_SELECTION)}
            onContextMenu={(ev) => void openMenu(ev, null)}
          >
            {listing.status === 'loading' && <Loading>{binLoadingText(listing.scanned)}</Loading>}
            {listing.status === 'error' && (
              <div className="state-block">
                <ErrorText>{listing.message}</ErrorText>
                <Button small onClick={load}>
                  다시 시도
                </Button>
              </div>
            )}
            {listing.status === 'loaded' && lines.length === 0 && <Empty>{BIN_NOTHING}</Empty>}
            {listing.status === 'loaded' && lines.length > 0 && (
              <VirtualList className="browser-list" items={sorted} rowHeight={rowHeight} getKey={(l) => l.id} renderRow={renderRow} />
            )}
          </div>

          <div className="vnotes">
            <p className="muted small">{BIN_NOTE}</p>
            <p className="muted small">{binDateNote(letter)}</p>
          </div>
        </div>
      </section>

      {active && ask && (
        <Modal title={ask.dialog.title} returnFocus={() => listBox.current} onClose={() => setAsk(null)}>
          <p>{ask.dialog.body}</p>
          {ask.dialog.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <div className="row">
            <Button
              variant={ask.kind === 'restore' ? 'primary' : 'danger'}
              data-autofocus={ask.dialog.focus === 'confirm' ? true : undefined}
              disabled={running !== null || sending}
              onClick={() => void send(ask.kind, ask.ids)}
            >
              {ask.dialog.confirm}
            </Button>
            {/* Where a thing can not be undone the focus starts here: Enter does not delete. Escape closes the question. */}
            <Button data-autofocus={ask.dialog.focus === 'cancel' ? true : undefined} onClick={() => setAsk(null)}>
              {ask.dialog.cancel}
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
