// The 숨김 파일 view of the vault screen: what was hidden on this PC, shown only after Windows Hello. While it is locked
// main sends no names. The rules and texts are in hiddenView.ts; when to lock again is the vault screen's business.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { HiddenState, HiddenUnlock } from '../../../shared/types'
import { LIST_FONT_PX } from '../../../shared/uiPrefs'
import { call } from '../api'
import { Icon } from '../icons'
import { useUiPrefs } from '../uiPrefs'
import { useAction } from '../useAction'
import type { Live } from '../useLive'
import { Button, Empty, ErrorText, Loading, Modal, VirtualList, cx } from '../ui'
import { EntryIcon } from './EntryArt'
import { keyAction } from './browserMenu'
import { folderLabel, listScrollTarget, pickedLine, rowHeightFor, scrollToShow } from './browserView'
import { FAV_MISSING } from './favoritesView'
import {
  HIDDEN_ASKING,
  HIDDEN_EMPTY,
  HIDDEN_LOCKED,
  HIDDEN_NOTE,
  HIDDEN_SETUP,
  HIDDEN_TITLE,
  HIDDEN_UNLOCK,
  UNHIDE,
  UNHIDE_ALL,
  hiddenMenu,
  hiddenRows,
  unhidLine,
  unhideAllText,
  unlockText,
  type HiddenMenuId,
  type HiddenRow
} from './hiddenView'
import { BIN_BACK } from './RecycleBinScreen'
import { NO_SELECTION, clickSelect, contextSelect, keepListed, nextSelection, pickedInOrder, selectAll, type CurrentItem, type Selection } from './selection'
import { typeLabel } from './sortView'
import { useFavoriteInfo } from './useVaultExtras'
import { BarSep, CommandButton } from './VaultBars'

const hiddenRowId = (index: number): string => `hidden-${index}`

type Props = {
  active: boolean
  live: Live<HiddenState>
  /** Shows a hidden folder in the vault's folder view. */
  onOpenFolder: (path: string) => void
  onClose: () => void
}

export default function HiddenScreen({ active, live, onOpenFolder, onClose }: Props) {
  const { state } = live
  const unlocked = state?.unlocked === true
  const [result, setResult] = useState<HiddenUnlock['result'] | null>(null)
  const unlock = useAction(async () => {
    setResult(null)
    const r = await call('hidden:unlock')
    live.set(r.state)
    setResult(r.result)
  })
  const openSetup = useAction(() => call('hidden:openSetup'))

  // Asked once on the way in (the ref outlives a StrictMode re-run); after that only by the button.
  const asked = useRef(false)
  const runUnlock = unlock.run
  useEffect(() => {
    if (state === null || asked.current) return
    asked.current = true
    if (!state.unlocked) void runUnlock()
  }, [state, runUnlock])

  const said = unlock.busy ? HIDDEN_ASKING : unlockText(result)
  return (
    <section className="vault is-bin is-hidden-view" aria-label={HIDDEN_TITLE}>
      {state !== null && unlocked ? (
        <HiddenList active={active} live={live} state={state} onOpenFolder={onOpenFolder} onClose={onClose} />
      ) : (
        <>
          <div className="vbar">
            <Button onClick={onClose}>
              <Icon name="back" />
              {BIN_BACK}
            </Button>
            <BarSep />
            <span className="crumb-root bin-title">{HIDDEN_TITLE}</span>
          </div>
          <div className="vframe">
            {state === null ? (
              live.error === null ? (
                <Loading />
              ) : (
                <div className="state-block">
                  <ErrorText>{live.error}</ErrorText>
                  <Button small onClick={() => void live.reload()}>
                    다시 시도
                  </Button>
                </div>
              )
            ) : (
              <div className="hidden-lock">
                <Icon name="lock" size={32} />
                <h2>{HIDDEN_LOCKED}</h2>
                <p className="muted" role="status">
                  {said}
                </p>
                <ErrorText>{unlock.error ?? openSetup.error}</ErrorText>
                <div className="row">
                  {result === 'not-set-up' && (
                    <Button variant="primary" busy={openSetup.busy} onClick={() => void openSetup.run()}>
                      {HIDDEN_SETUP}
                    </Button>
                  )}
                  <Button variant={result === 'not-set-up' ? 'default' : 'primary'} busy={unlock.busy} onClick={() => void unlock.run()}>
                    {result === 'not-set-up' ? '다시 시도' : HIDDEN_UNLOCK}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}

/** The list itself: mounted only while unlocked, so nothing of it (the selection, the question) outlives the lock. */
function HiddenList({ active, live, state, onOpenFolder, onClose }: Props & { state: HiddenState }) {
  const rows = useMemo(() => hiddenRows(state.items), [state.items])
  const order = useMemo(() => rows.map((r) => r.path), [rows])
  const [sel, setSel] = useState<Selection>(NO_SELECTION)
  /** The line the arrow keys go on from. */
  const [current, setCurrent] = useState<CurrentItem | null>(null)
  const [asking, setAsking] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const menuOpen = useRef(false)
  const listBox = useRef<HTMLDivElement>(null)
  const rowHeight = rowHeightFor(LIST_FONT_PX[useUiPrefs().listFont] as 13 | 14 | 16)
  // As in the favourites: an item the index does not know is marked, and opens nothing.
  const info = useFavoriteInfo(order, '')
  const missing = (r: HiddenRow): boolean => info?.known === true && info.items[r.path] === null
  const picked = useMemo(() => pickedInOrder(sel, rows), [sel, rows])
  useEffect(() => setSel((s) => keepListed(s, order)), [order])
  // The keys work at once.
  useEffect(() => {
    if (active) listBox.current?.focus()
  }, [active])

  const openFile = useAction((path: string) => call('vault:open', { path }))
  const unhide = useAction(async (paths: string[]) => {
    setDone(null)
    openFile.clearError()
    live.set(await call('hidden:remove', { paths }))
    setAsking(false)
    setDone(unhidLine(paths.length))
    // The pressed button is disabled now: the keys go on working on the list.
    listBox.current?.focus({ preventScroll: true })
  })
  const open = (row: HiddenRow): void => {
    if (missing(row)) return
    if (row.isDir) onOpenFolder(row.path)
    else void openFile.run(row.path)
  }
  const command = (id: HiddenMenuId, over: readonly HiddenRow[]): void => {
    if (id === 'open' && over.length === 1) open(over[0])
    else if (id === 'unhide' && over.length > 0) void unhide.run(over.map((r) => r.path))
    else if (id === 'unhideAll' && rows.length > 0) {
      unhide.clearError()
      setAsking(true)
    }
  }

  const openMenu = async (e: MouseEvent, row: HiddenRow | null): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    if (menuOpen.current) return
    // The menu key (Shift+F10) comes to the list, not to a row: it is about what is picked.
    const next = row !== null ? contextSelect(sel, row.path) : e.button === 2 ? NO_SELECTION : sel
    setSel(next)
    if (row !== null) setCurrent({ path: row.path, index: order.indexOf(row.path) })
    const over = pickedInOrder(next, rows)
    menuOpen.current = true
    try {
      const id = await call('vault:menu', { items: hiddenMenu(over.length, rows.length), x: Math.round(e.clientX), y: Math.round(e.clientY) })
      if (id !== null && listBox.current !== null) command(id as HiddenMenuId, over)
    } catch {
      /* no menu: the buttons above the list do the same */
    } finally {
      menuOpen.current = false
    }
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    const scroller = listBox.current?.querySelector<HTMLElement>('.vlist')
    if (scroller && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const { key, shiftKey } = e
      const viewHeight = scroller.clientHeight
      const moved = nextSelection({ key, shiftKey, sel, current, order, columns: 1, pageItems: Math.max(1, Math.floor(viewHeight / rowHeight)) })
      const to =
        moved !== null
          ? scrollToShow(scroller.scrollTop, viewHeight, moved.to * rowHeight, rowHeight)
          : listScrollTarget({ key, shiftKey, scrollTop: scroller.scrollTop, viewHeight, contentHeight: scroller.scrollHeight, rowHeight })
      if (moved !== null) {
        setCurrent(moved.current)
        setSel(moved.sel)
      }
      if (to !== null) {
        e.preventDefault()
        scroller.scrollTop = to
        return
      }
    }
    // The keys of the vault's list; Delete takes the items out of this one, as in the favourites (no file is deleted).
    const action = keyAction(e, picked.length)
    if (action === null) return
    e.preventDefault()
    if (action === 'selectAll') setSel((s) => selectAll(s, order))
    else if (action === 'clear') setSel(NO_SELECTION)
    else if (action === 'open') command('open', picked)
    else if (action === 'delete') command('unhide', picked)
  }

  const renderRow = (r: HiddenRow, index: number) => {
    const on = sel.picked.has(r.path)
    return (
      <div
        className={cx('browser-row is-bin is-hidden-row', missing(r) && 'is-missing', on && 'is-selected')}
        id={hiddenRowId(index)}
        role="option"
        aria-selected={on}
        aria-posinset={index + 1}
        aria-setsize={rows.length}
        onClick={(e) => {
          e.stopPropagation()
          setCurrent({ path: r.path, index })
          setSel((s) => clickSelect(s, order, r.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }))
        }}
        onDoubleClick={() => open(r)}
        onContextMenu={(e) => void openMenu(e, r)}
      >
        <span className="browser-name" title={r.name}>
          <span className="browser-icon">
            <EntryIcon entry={r} />
          </span>
          <span>{r.name}</span>
        </span>
        <span className="bin-folder" title={folderLabel(r.folder)}>
          {folderLabel(r.folder)}
        </span>
        <span className="bin-kind">{missing(r) ? FAV_MISSING : typeLabel(r)}</span>
      </div>
    )
  }

  const at = current === null ? -1 : order.indexOf(current.path)
  return (
    <>
      <div className="vbar">
        <Button onClick={onClose}>
          <Icon name="back" />
          {BIN_BACK}
        </Button>
        <BarSep />
        <span className="crumb-root bin-title">{HIDDEN_TITLE}</span>
        <span className="bin-count muted small">{picked.length > 0 ? pickedLine(picked.length) : `${rows.length.toLocaleString('ko-KR')}개`}</span>
        <CommandButton icon="show" label={UNHIDE} disabled={picked.length === 0 || unhide.busy} onClick={() => command('unhide', picked)} />
        <CommandButton icon="show" label={UNHIDE_ALL} disabled={rows.length === 0 || unhide.busy} onClick={() => command('unhideAll', [])} />
      </div>
      <div className="vframe">
        <div className="browser-row browser-header is-bin is-hidden-row" role="row">
          {['이름', '원래 위치', '종류'].map((label) => (
            <span key={label} className="browser-col" role="columnheader">
              {label}
            </span>
          ))}
        </div>
        <div
          ref={listBox}
          className="browser-body"
          tabIndex={0}
          role="listbox"
          aria-label={HIDDEN_TITLE}
          aria-multiselectable="true"
          aria-activedescendant={at >= 0 ? hiddenRowId(at) : undefined}
          onKeyDown={onKeyDown}
          onClick={() => setSel(NO_SELECTION)}
          onContextMenu={(e) => void openMenu(e, null)}
        >
          {rows.length === 0 ? (
            <Empty>{HIDDEN_EMPTY}</Empty>
          ) : (
            <VirtualList className="browser-list" items={rows} rowHeight={rowHeight} getKey={(r) => r.path} renderRow={renderRow} />
          )}
        </div>
        <div className="vnotes">
          <ErrorText>{openFile.error ?? (asking ? null : unhide.error)}</ErrorText>
          {done !== null && (
            <p className="msg msg-ok" role="status">
              {done}
            </p>
          )}
          {rows.length > 0 && <p className="muted small">{HIDDEN_NOTE}</p>}
        </div>
      </div>
      {active && asking && (
        <Modal
          title={UNHIDE_ALL}
          returnFocus={() => listBox.current}
          onClose={() => {
            if (!unhide.busy) setAsking(false)
          }}
        >
          <p>{unhideAllText(rows.length)}</p>
          <div className="row">
            <Button variant="primary" busy={unhide.busy} onClick={() => void unhide.run(order)}>
              {UNHIDE_ALL}
            </Button>
            <Button data-autofocus disabled={unhide.busy} onClick={() => setAsking(false)}>
              취소
            </Button>
          </div>
          <ErrorText>{unhide.error}</ErrorText>
        </Modal>
      )}
    </>
  )
}
