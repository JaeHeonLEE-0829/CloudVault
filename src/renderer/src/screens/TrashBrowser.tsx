// The trash view of the vault screen's browser card: what is in the Google Drive trash, folder by folder, with the
// names decrypted, restoring a chosen file or folder to its place, and (v12.4) deleting chosen lines for good after a
// question. Nothing is uploaded or downloaded here. Every message the main process sends is already a finished
// sentence; a Drive id is never shown.
import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import type {
  Api,
  DeletedItem,
  PurgeRunning,
  RestoreRequest,
  TrashCrumb,
  TrashEntry,
  TrashRecent,
  TrashRunning
} from '../../../shared/types'
import { LIST_FONT_PX } from '../../../shared/uiPrefs'
import { call, subscribe } from '../api'
import { formatBytes } from '../format'
import { Icon } from '../icons'
import { useUiPrefs } from '../uiPrefs'
import { errorMessage, useAction } from '../useAction'
import { useDriveLetter } from '../useDriveLetter'
import { Badge, Button, Empty, ErrorText, FolderIcon, IconButton, Loading, Modal, Spinner, VirtualList } from '../ui'
import { EntryIcon } from './EntryArt'
import { rowHeightFor } from './browserView'
import { cx } from '../ui'
import { NO_SELECTION, clickSelect, contextSelect, keepListed, type Selection } from './selection'
import { BarSep, CrumbTrail, ListHeader, type CrumbPart } from './VaultBars'
import {
  PURGE_BUTTON,
  canPurge,
  purgeDialog,
  purgeOrder,
  purgePicked,
  purgeRequest,
  purgeResult,
  purgingText,
  trashMenu,
  RECENT_TITLE,
  RESTORED_MARK,
  RESTORE_BUTTON,
  TRASH_BACK,
  TRASH_BADGE,
  TRASH_EMPTY,
  TRASH_LOADING,
  TRASH_NOTES,
  TRASH_NO_DROP,
  TRASH_TITLE,
  canRestore,
  crumbPath,
  entryDate,
  existsDialog,
  failedText,
  liveReturnPath,
  markerText,
  parentOf,
  recentLine,
  recentNote,
  recentShown,
  resultText,
  runningText,
  trashLoadError
} from './trashView'

type Props = {
  /** The vault folder the ordinary view was showing: where this view starts. */
  startPath: string
  /** True while the vault screen is on display: its dialog exists only then, and nothing is read while it is not. */
  active: boolean
  /** Back to the ordinary view, which opens this vault folder. */
  onClose: (livePath: string) => void
  /** Where the answers of the restores asked for here go; it outlives one opening of the view (useTrashRestores). */
  restores: TrashRestores
}

type Listing =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: TrashEntry[] }

/** How the last restore asked for ended; it stays until the next one is asked for, or the view that showed it is closed. */
type Outcome =
  | { kind: 'restored'; text: string; path: string }
  | { kind: 'partial'; text: string }
  | { kind: 'failed'; text: string }

/** A file restore that found a file of the same name in its place: the same request goes again only with `rename`. */
type Asking = { req: RestoreRequest; suggested: string }

type Opened = Api['trash:open'][1]

export type TrashRestores = {
  outcome: Outcome | null
  asking: Asking | null
  /** Ids restored for this vault: their lines say so instead of offering a restore again. */
  restored: ReadonlySet<string>
  /** The id of the restore whose answer has not come yet. */
  pendingId: string | null
  restore: (req: RestoreRequest) => Promise<void>
  /** Closes the question about a file of the same name; nothing is restored. */
  dismiss: () => void
  /**
   * The trash view was closed (either way): the result line, the question and the restored marks go with it — unless an
   * answer is awaited (`pendingId`), in which case nothing goes: that answer shows at the next opening, and goes when
   * that opening is closed.
   */
  closed: () => void
  /** The vault went away: everything is dropped, and so is an answer that comes after this. */
  reset: () => void
}

/**
 * What receives the answers of the restores asked for in the trash view. The vault screen holds it, so that an answer
 * that comes after the view was closed (a folder restore can take minutes) is there when the view opens again: the
 * result or failure line, or the question about a file of the same name. It is dropped when the view that showed it is
 * closed, so that a result from days ago does not show at every opening (spec 4.3).
 */
export function useTrashRestores(): TrashRestores {
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [restored, setRestored] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingId, setPendingId] = useState<string | null>(null)
  // The same as `pendingId`, at once: a second press before the next render sends nothing.
  const sending = useRef(false)
  // Which vault the answers belong to; `reset` moves it on.
  const generation = useRef(0)

  const restore = useCallback(async (req: RestoreRequest): Promise<void> => {
    if (sending.current) return
    sending.current = true
    const mine = generation.current
    setOutcome(null)
    setAsking(null)
    setPendingId(req.id)
    try {
      const r = await call('trash:restore', req)
      if (mine !== generation.current) return
      if (r.result === 'exists') {
        setAsking({ req, suggested: r.suggested })
      } else if (r.result === 'restored') {
        setRestored((s) => new Set(s).add(req.id))
        setOutcome({ kind: 'restored', text: resultText(r, req), path: r.path })
      } else {
        // The marker stays and comes back with `trash:recent`: its line offers [이어서 되살리기].
        setOutcome({ kind: 'partial', text: resultText(r, req) })
      }
    } catch (e) {
      if (mine === generation.current) setOutcome({ kind: 'failed', text: failedText(req.name, errorMessage(e)) })
    } finally {
      // After a reset the state is no longer this request's.
      if (mine === generation.current) {
        sending.current = false
        setPendingId(null)
      }
    }
  }, [])

  const dismiss = useCallback((): void => setAsking(null), [])

  const closed = useCallback((): void => {
    // `sending` is `pendingId !== null` as of now (the state may not have been rendered yet).
    if (sending.current) return
    setOutcome(null)
    setAsking(null)
    setRestored(new Set())
  }, [])

  const reset = useCallback((): void => {
    generation.current++
    sending.current = false
    setOutcome(null)
    setAsking(null)
    setRestored(new Set())
    setPendingId(null)
  }, [])

  return { outcome, asking, restored, pendingId, restore, dismiss, closed, reset }
}

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')

/**
 * A line of what the app deleted lately can be restored only when its Drive id was read before the delete. Tested by
 * value: a record without one may still carry the key.
 */
const hasId = (d: DeletedItem): d is DeletedItem & { id: string } => typeof d.id === 'string' && d.id !== ''

const recentKey = (d: DeletedItem): string => `${d.at}\n${d.path}`

export default function TrashBrowser({ startPath, active, onClose, restores }: Props) {
  // The answers of the restores live in the vault screen: an answer that came while the view was closed shows now.
  const { outcome, asking, restored, pendingId, restore } = restores
  // The same rows as the ordinary browser's.
  const rowHeight = rowHeightFor(LIST_FONT_PX[useUiPrefs().listFont] as 13 | 14 | 16)

  // Where the view is (the first crumb is the vault itself) and what that folder holds.
  const [crumbs, setCrumbs] = useState<TrashCrumb[]>([])
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const request = useRef(0)

  // What the app deleted lately and the folder restore that was cut short, as last received.
  const [recent, setRecent] = useState<TrashRecent | null>(null)
  const [recentError, setRecentError] = useState<string | null>(null)
  const [allRecent, setAllRecent] = useState(false)
  const recentVersion = useRef(0)
  // For the note about what Explorer deleted: it names the drive.
  const letter = useDriveLetter(active)

  // The restore the main process runs now (from this view or an earlier opening of it).
  const [running, setRunning] = useState<TrashRunning | null>(null)
  const runningVersion = useRef(0)

  // The line of what the app deleted whose folder is being opened, and why it could not be.
  const [opening, setOpening] = useState<string | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  // Files were dragged onto the view: nothing is uploaded from here.
  const [noDrop, setNoDrop] = useState(false)

  const applyRecent = useCallback((r: TrashRecent): void => {
    recentVersion.current++
    setRecent(r)
    setRecentError(null)
  }, [])

  const applyRunning = useCallback((r: TrashRunning | null): void => {
    runningVersion.current++
    setRunning(r)
  }, [])

  // Deleting for good (v12.4): the lines picked in the list (by Drive id; a live folder is never picked), the question
  // about them, the delete the main process runs now, and how the last one asked for here ended.
  const [sel, setSel] = useState<Selection>(NO_SELECTION)
  const [purgeAsk, setPurgeAsk] = useState<TrashEntry[] | null>(null)
  const [purging, setPurging] = useState<PurgeRunning | null>(null)
  const [purgeSending, setPurgeSending] = useState(false)
  const [purgeOutcome, setPurgeOutcome] = useState<ReturnType<typeof purgeResult> | null>(null)
  const purgingVersion = useRef(0)
  // The same as `purgeSending`, at once: a second press before the next render sends nothing.
  const purgeBusy = useRef(false)
  const menuOpen = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const applyPurging = useCallback((r: PurgeRunning | null): void => {
    purgingVersion.current++
    setPurging(r)
  }, [])

  useEffect(() => {
    const offRecent = subscribe('trash:recent', applyRecent)
    const offRunning = subscribe('trash:running', ({ running: r }) => applyRunning(r))
    const offPurging = subscribe('trash:purging', ({ running: r }) => applyPurging(r))
    return () => {
      offRecent()
      offRunning()
      offPurging()
    }
  }, [applyRecent, applyRunning, applyPurging])

  /** The first read: the folder the ordinary view showed, or once more the top of the vault when that one is gone. */
  const openStart = useCallback(async (): Promise<void> => {
    // Only the answer to the most recent request may update the list.
    const mine = ++request.current
    setListing({ status: 'loading' })
    try {
      let opened: Opened
      try {
        opened = await call('trash:open', { path: startPath })
      } catch (e) {
        if (startPath === '' || mine !== request.current) throw e
        opened = await call('trash:open', { path: '' })
      }
      if (mine !== request.current) return
      setCrumbs(opened.crumbs)
      setListing({ status: 'loaded', entries: opened.entries })
    } catch (e) {
      if (mine === request.current) setListing({ status: 'error', message: errorMessage(e) })
    }
  }, [startPath])

  /** Reads the folder the crumbs lead to. The crumbs show at once (what comes after them is dropped), the list when it comes. */
  const listAt = useCallback(async (target: TrashCrumb[]): Promise<void> => {
    const here = target[target.length - 1]
    if (!here) return
    const mine = ++request.current
    setCrumbs(target)
    setListing({ status: 'loading' })
    try {
      const entries = await call('trash:list', { dirId: here.id })
      if (mine === request.current) setListing({ status: 'loaded', entries })
    } catch (e) {
      if (mine === request.current) setListing({ status: 'error', message: errorMessage(e) })
    }
  }, [])

  // The first reads wait until the view is on display; after that the view reads only when it is asked to.
  const started = useRef(false)
  useEffect(() => {
    if (!active || started.current) return
    started.current = true
    void openStart()
    // Anything received while asking is newer than these answers.
    const askedRecent = recentVersion.current
    call('trash:recent').then(
      (r) => {
        if (recentVersion.current === askedRecent) applyRecent(r)
      },
      (e: unknown) => {
        if (recentVersion.current === askedRecent) setRecentError(errorMessage(e))
      }
    )
    const askedRunning = runningVersion.current
    call('trash:running').then(
      ({ running: r }) => {
        if (runningVersion.current === askedRunning) applyRunning(r)
      },
      () => {
        /* not known: the main process refuses a second restore with its own sentence */
      }
    )
    const askedPurging = purgingVersion.current
    call('trash:purging').then(
      ({ running: r }) => {
        if (purgingVersion.current === askedPurging) applyPurging(r)
      },
      () => {
        /* not known: the main process refuses a second delete with its own sentence */
      }
    )
  }, [active, openStart, applyRecent, applyRunning, applyPurging])

  const reload = (): void => {
    // Before the first read succeeded there are no crumbs to read again.
    void (crumbs.length > 0 ? listAt(crumbs) : openStart())
  }

  // The folder on display as of now, for the read after a delete for good (the view may have moved on meanwhile).
  const crumbsNow = useRef(crumbs)
  crumbsNow.current = crumbs

  // Only lines that are on display stay picked (another folder, a list read again).
  useEffect(() => {
    if (listing.status === 'loaded') setSel((s) => keepListed(s, purgeOrder(listing.entries)))
    else if (listing.status === 'error') setSel(NO_SELECTION)
  }, [listing])

  /** Sends the delete the question was answered with; afterwards the list is read again and the line says how it ended. */
  const purge = async (items: TrashEntry[]): Promise<void> => {
    const req = purgeRequest(crumbs, items)
    if (req === null || purgeBusy.current) return
    purgeBusy.current = true
    setPurgeAsk(null)
    setPurgeOutcome(null)
    setPurgeSending(true)
    try {
      const r = await call('trash:purge', req)
      if (alive.current) setPurgeOutcome(purgeResult(r))
    } catch (e) {
      const n = req.items.length
      if (alive.current) setPurgeOutcome(purgeResult({ requested: n, done: 0, failed: n, doneIds: [], reason: errorMessage(e) }))
    } finally {
      purgeBusy.current = false
      if (alive.current) {
        setPurgeSending(false)
        setSel(NO_SELECTION)
        if (crumbsNow.current.length > 0) void listAt(crumbsNow.current)
      }
    }
  }

  /** [있던 폴더 열기]: the view moves only once that folder could be read; otherwise it stays where it was and says why. */
  const openFolder = async (key: string, path: string): Promise<void> => {
    if (opening !== null) return
    setOpening(key)
    setOpenError(null)
    const mine = ++request.current
    try {
      const opened = await call('trash:open', { path })
      if (mine !== request.current) return
      setCrumbs(opened.crumbs)
      setListing({ status: 'loaded', entries: opened.entries })
    } catch (e) {
      if (mine === request.current) setOpenError(errorMessage(e))
    } finally {
      setOpening(null)
    }
  }

  const dropMarker = useAction(async () => applyRecent(await call('trash:dropMarker')))

  // While one runs or its answer is awaited (also from an earlier opening), nothing else is restored — nor while lines
  // are deleted for good, and nothing is deleted for good while something is restored.
  const locked = running !== null || pendingId !== null || purging !== null || purgeSending
  const entries = listing.status === 'loaded' ? listing.entries : []
  const picked = purgePicked(entries, sel.picked)

  const onRowClick = (ev: MouseEvent, e: TrashEntry): void => {
    // A button of the row (the folder name, [되살리기]) does its own thing.
    if (!canPurge(e) || (ev.target instanceof Element && ev.target.closest('button'))) return
    setSel(clickSelect(sel, purgeOrder(entries), e.id, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey }))
  }

  const onRowContext = async (ev: MouseEvent, e: TrashEntry): Promise<void> => {
    ev.preventDefault()
    if (!canPurge(e) || menuOpen.current) return
    const next = contextSelect(sel, e.id)
    setSel(next)
    const over = purgePicked(entries, next.picked)
    menuOpen.current = true
    try {
      const id = await call('vault:menu', { items: trashMenu(over.length, locked), x: Math.round(ev.clientX), y: Math.round(ev.clientY) })
      if (id === 'purge' && alive.current) setPurgeAsk(over)
    } catch {
      /* no menu: the button above the list does the same */
    } finally {
      menuOpen.current = false
    }
  }
  const question = purgeAsk ? purgeDialog(purgeAsk) : null
  const marker = recent?.restoring ?? null
  const { shown, more } = recentShown(recent?.items ?? [], allRecent)
  const here = crumbs[crumbs.length - 1]
  const dialog = asking ? existsDialog(asking.req.name, asking.suggested) : null

  // A line of the list: it goes back to the folder on display, whose id lets the main process check where it came from.
  const rowRequest = (e: TrashEntry): RestoreRequest => ({
    id: e.id,
    isDir: e.isDir,
    name: e.name,
    dir: crumbPath(crumbs),
    parentId: here.id,
    size: e.size
  })

  const renderRow = (e: TrashEntry) => (
    <div
      className={cx('browser-row is-trash', sel.picked.has(e.id) && 'is-selected')}
      aria-selected={canPurge(e) ? sel.picked.has(e.id) : undefined}
      onClick={(ev) => onRowClick(ev, e)}
      onContextMenu={(ev) => void onRowContext(ev, e)}
    >
      <span className="trash-name">
        {e.isDir ? (
          <button
            type="button"
            className="browser-name is-dir"
            title={e.name}
            onClick={() => void listAt([...crumbs, { id: e.id, name: e.name, live: e.live }])}
          >
            <span className="browser-icon">
              <FolderIcon />
            </span>
            <span>{e.name}</span>
          </button>
        ) : (
          <span className="browser-name" title={e.name}>
            <span className="browser-icon">
              <EntryIcon entry={e} />
            </span>
            <span>{e.name}</span>
          </span>
        )}
        {e.isDir && !e.live && <Badge tone="warn">{TRASH_BADGE}</Badge>}
      </span>
      <span className="browser-size">{e.isDir ? '' : formatBytes(e.size)}</span>
      <span className="browser-date">{entryDate(e)}</span>
      <span className="browser-action">
        {canRestore(e) &&
          (restored.has(e.id) ? (
            <span className="msg msg-ok">{RESTORED_MARK}</span>
          ) : (
            <Button small busy={pendingId === e.id} disabled={locked} onClick={() => void restore(rowRequest(e))}>
              {RESTORE_BUTTON}
            </Button>
          ))}
      </span>
    </div>
  )

  // No drop zone: the window refuses a drop here, so the note shows as soon as files are dragged over the view. A press
  // of any button in it is the next operation, which takes that note away (and the ones about a folder not opened and
  // a marker not dropped).
  // The way to the folder on display; each folder that is itself in the trash carries the badge.
  const trail: CrumbPart[] = crumbs.map((c, i) => ({
    key: c.id,
    name: c.name,
    label: crumbs
      .slice(0, i + 1)
      .map((x) => x.name)
      .join('/'),
    go: () => void listAt(crumbs.slice(0, i + 1)),
    mark: c.live ? undefined : <Badge tone="warn">{TRASH_BADGE}</Badge>
  }))

  return (
    <>
      <section
        className="vault is-trash"
        aria-label={TRASH_TITLE}
        onDragEnter={(e) => {
          if (hasFiles(e)) setNoDrop(true)
        }}
        onClickCapture={(e) => {
          if (e.target instanceof Element && e.target.closest('button')) {
            setNoDrop(false)
            setOpenError(null)
            dropMarker.clearError()
          }
        }}
      >
        {/* One row: the way back to the ordinary view, where the view is, and reading it again. */}
        <div className="vbar">
          {/* Before anything was read, back to where the ordinary view was. */}
          <Button onClick={() => onClose(crumbs.length > 0 ? liveReturnPath(crumbs) : startPath)}>
            <Icon name="back" />
            {TRASH_BACK}
          </Button>
          <BarSep />
          <CrumbTrail parts={trail} lead={<span className="crumb-root">{TRASH_BADGE}</span>} />
          {/* On only while lines of the trash are picked; it asks first. Never the Delete key. */}
          <Button variant="danger" disabled={picked.length === 0 || locked} onClick={() => setPurgeAsk(picked)}>
            {PURGE_BUTTON}
          </Button>
          <IconButton icon="refresh" label="새로 고침" busy={listing.status === 'loading'} onClick={reload} />
        </div>

        {/* Between the row and the list: what is running, how the last restore ended, what the app deleted lately. */}
        {running && (
          <p className="msg">
            <Spinner /> {runningText(running)}
          </p>
        )}
        {marker && !running && (
          <div className="row">
            <p className="msg msg-warn">{markerText(marker)}</p>
            <Button
              small
              busy={pendingId === marker.id}
              disabled={locked || dropMarker.busy}
              onClick={() => void restore({ id: marker.id, isDir: true, name: marker.name, dir: parentOf(marker.path) })}
            >
              이어서 되살리기
            </Button>
            <Button small busy={dropMarker.busy} disabled={locked} onClick={() => void dropMarker.run()}>
              그만두기
            </Button>
          </div>
        )}
        <ErrorText>{dropMarker.error}</ErrorText>
        {outcome?.kind === 'restored' && (
          <div className="row">
            <p className="msg msg-ok">{outcome.text}</p>
            <Button small variant="link" onClick={() => onClose(parentOf(outcome.path))}>
              그 폴더 보기
            </Button>
          </div>
        )}
        {outcome?.kind === 'partial' && <p className="msg msg-warn">{outcome.text}</p>}
        {outcome?.kind === 'failed' && <ErrorText>{outcome.text}</ErrorText>}
        {(purging ?? (purgeSending ? { done: 0, total: 1 } : null)) && (
          <p className="msg">
            <Spinner /> {purgingText(purging ?? { done: 0, total: 1 })}
          </p>
        )}
        {purgeOutcome && !purgeSending && purgeOutcome.tone !== 'error' && (
          <p className={cx('msg', purgeOutcome.tone === 'ok' ? 'msg-ok' : 'msg-warn')}>{purgeOutcome.text}</p>
        )}
        {purgeOutcome && !purgeSending && purgeOutcome.tone === 'error' && <ErrorText>{purgeOutcome.text}</ErrorText>}

        <div className="trash-recent">
          {shown.length > 0 && (
            <>
              <h3>{RECENT_TITLE}</h3>
              <ul className="trash-recent-list">
                {shown.map((d) => {
                  const key = recentKey(d)
                  const line = recentLine(d)
                  return (
                    <li key={key} className="trash-recent-row">
                      <span className="trash-recent-line" title={line}>
                        {line}
                      </span>
                      {/* The destination is the recorded path; the main process vouches for the id by its own record. */}
                      {hasId(d) && (
                        <Button
                          small
                          busy={pendingId === d.id}
                          disabled={locked}
                          onClick={() =>
                            void restore({ id: d.id, isDir: d.isDir, name: d.name, dir: parentOf(d.path), size: d.size })
                          }
                        >
                          {RESTORE_BUTTON}
                        </Button>
                      )}
                      <Button
                        small
                        busy={opening === key}
                        disabled={opening !== null || listing.status === 'loading'}
                        onClick={() => void openFolder(key, parentOf(d.path))}
                      >
                        있던 폴더 열기
                      </Button>
                    </li>
                  )
                })}
              </ul>
              {more > 0 && (
                <Button small variant="link" onClick={() => setAllRecent(true)}>
                  더 보기
                </Button>
              )}
            </>
          )}
          {letter !== null && <p className="muted small">{recentNote(letter)}</p>}
          <ErrorText>{recentError}</ErrorText>
          <ErrorText>{openError}</ErrorText>
        </div>

        {/* The same frame as the ordinary list: the column header, the rows, then what the view has to say. */}
        <div className="vframe">
          <ListHeader kind="trash" />

          <div className="browser-body">
            {listing.status === 'loading' && <Loading>{TRASH_LOADING}</Loading>}
            {listing.status === 'error' && (
              <div className="state-block">
                <ErrorText>{trashLoadError(listing.message)}</ErrorText>
                <Button small onClick={reload}>
                  다시 시도
                </Button>
              </div>
            )}
            {listing.status === 'loaded' && listing.entries.length === 0 && <Empty>{TRASH_EMPTY}</Empty>}
            {listing.status === 'loaded' && listing.entries.length > 0 && (
              <VirtualList
                key={here?.id}
                className="browser-list"
                items={listing.entries}
                rowHeight={rowHeight}
                getKey={(e) => e.id}
                renderRow={renderRow}
              />
            )}
          </div>

          <div className="vnotes">
            {noDrop && <p className="msg msg-warn">{TRASH_NO_DROP}</p>}
            {TRASH_NOTES.map((note) => (
              <p key={note} className="muted small">
                {note}
              </p>
            ))}
          </div>
        </div>
      </section>

      {active && asking && dialog && (
        <Modal title={dialog.title} onClose={restores.dismiss}>
          <p>{dialog.body}</p>
          <div className="row">
            {/* A restore that is sent closes the question. */}
            <Button variant="primary" disabled={locked} onClick={() => void restore({ ...asking.req, rename: true })}>
              다른 이름으로 되살리기
            </Button>
            <Button data-autofocus onClick={restores.dismiss}>
              취소
            </Button>
          </div>
        </Modal>
      )}

      {active && purgeAsk && question && (
        <Modal title={question.title} onClose={() => setPurgeAsk(null)}>
          <p>{question.body}</p>
          {question.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <div className="row">
            <Button variant="danger" disabled={locked} onClick={() => void purge(purgeAsk)}>
              {PURGE_BUTTON}
            </Button>
            {/* The focus starts here: Enter does not delete. Escape closes the question. */}
            <Button data-autofocus onClick={() => setPurgeAsk(null)}>
              취소
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
