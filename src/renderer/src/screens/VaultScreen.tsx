import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type {
  BackupState,
  DirEntry,
  MountState,
  PendingDelete,
  SetupStatus,
  SubscriptionState,
  TransferState,
  TrashStatus,
  Usage,
  XDriveState
} from '../../../shared/types'
import { call, pathForFile, subscribe } from '../api'
import { formatBytes, formatCount, formatDateTime, percent } from '../format'
import { SubscriptionCard } from '../subscription'
import { errorMessage, useAction } from '../useAction'
import type { Live } from '../useLive'
import {
  Badge,
  Button,
  Choice,
  Empty,
  ErrorText,
  FileIcon,
  FolderIcon,
  Loading,
  Modal,
  Notice,
  ProgressBar,
  Screen,
  SetupRequired,
  Spinner,
  StatusUnavailable,
  VirtualList,
  cx,
  useNow
} from '../ui'
import { ManyDeleteDialog, NewFolderBox, MoveDialog, RenameDialog } from './BrowserDialogs'
import { HOVER_MS, itemsLabel, listFocusAction, listScrollTarget, partialMoveLine, pickedLine, previewPlace, scrollToShow, thumbCss, thumbKey } from './browserView'
import { useThumbnails } from './useThumbnails'
import { setUiPrefs, useUiPrefs } from '../uiPrefs'
import { BrowserGrid, GridTile } from './BrowserGrid'
import { tileBox } from './gridLayout'
import { ICON_SIZE_PX, LIST_FONT_PX, PREVIEW_PX } from '../../../shared/uiPrefs'
import { menuFor, keyAction, uploadMenu, type MenuAction } from './browserMenu'
import {
  NO_SELECTION,
  clickSelect,
  contextSelect,
  keepListed,
  nextSelection,
  pickOnly,
  pickedInOrder,
  selectAll,
  type CurrentItem,
  type Selection
} from './selection'
import {
  MIN_RELOAD_GAP_MS,
  addedPending,
  changedFolders,
  isTextTarget,
  deleteDialog,
  deleteFailedText,
  deleteNotes,
  deletedToastText,
  needsConfirm,
  shouldReload,
  undoLine,
  undoTooLateText,
  undoableIds,
  undoneText,
  withoutId,
  withoutPending,
  type DeleteInfo
} from './vaultView'
import UndoToast from './UndoToast'
import TrashBrowser, { useTrashRestores } from './TrashBrowser'
import { TRASH_BUTTON } from './trashView'

type Props = {
  status: SetupStatus | null
  statusError: string | null
  goSetup: () => void
  /** True while this screen is the one on display. Its dialogs exist only then (see Modal). */
  active: boolean
  subscription: Live<SubscriptionState>
  backup: Live<BackupState>
  /** Applies the transfer state an enqueue returns. */
  setTransfers: (s: TransferState) => void
  goTransfers: () => void
  /** The transfer queue and what X: is doing, owned by the window: a finished upload makes the browser read its folder again. */
  transfers: TransferState | null
  xdrive: XDriveState | null
}

export default function VaultScreen({
  status,
  statusError,
  goSetup,
  active,
  subscription,
  backup,
  setTransfers,
  goTransfers,
  transfers,
  xdrive
}: Props) {
  const { listFont } = useUiPrefs()
  // The folder the browser shows; the trash view starts there and sends it back to a folder of its own.
  const [path, setPath] = useState('')
  const [trashOpen, setTrashOpen] = useState(false)
  // Whether the trash view can be used (null while it is being asked).
  const [trashStatus, setTrashStatus] = useState<TrashStatus | null>(null)
  // The answers of the restores asked for in the trash view: kept here, an answer awaited when the view closes outlives
  // the closing and shows at the next opening.
  const restores = useTrashRestores()
  const resetRestores = restores.reset
  const hasVault = status?.hasVault === true
  useEffect(() => {
    if (!hasVault) {
      // No vault (yet, or any more): one set up again opens at its top in the ordinary view, with nothing of this one.
      setPath('')
      setTrashOpen(false)
      setTrashStatus(null)
      resetRestores()
      return
    }
    let open = true
    call('trash:status').then(
      (s) => {
        if (open) setTrashStatus(s)
      },
      (e: unknown) => {
        if (open) setTrashStatus({ available: false, reason: errorMessage(e) })
      }
    )
    return () => {
      open = false
    }
  }, [hasVault, resetRestores])

  let body
  if (!status) {
    body = <StatusUnavailable error={statusError} onGoSetup={goSetup} />
  } else if (!status.hasVault) {
    body = (
      <SetupRequired title="아직 암호화 보관함이 없습니다" onGoSetup={goSetup}>
        <p>연결 설정에서 Google 로그인과 ‘암호화 보관함 만들기’를 마치면 이 화면에서 보관함을 쓸 수 있습니다.</p>
      </SetupRequired>
    )
  } else {
    body = (
      <>
        <Notice tone="info" title="이 파일들은 이 앱으로만 볼 수 있습니다">
          <p>
            보관함의 파일은 암호화되어 있어서 Google Drive 웹사이트나 휴대폰 앱에서는 이름도 내용도 알아볼 수 없습니다.
            파일을 보거나 꺼내려면 이 앱을 사용하세요.
          </p>
        </Notice>
        <div className="cols">
          <MountCard winfspInstalled={status.winfspInstalled} active={active} />
          <UsageCard />
        </div>
        <SubscriptionCard sub={subscription} backup={backup} />
        {/* Hidden, not taken away, while the trash view is shown: its pending deletes and notices stay. Shown again it
            reads its folder anew: the one the trash view sends it to, and the same one too (it becomes active again). */}
        <Browser
          hidden={trashOpen}
          path={path}
          setPath={setPath}
          trashStatus={trashStatus}
          onOpenTrash={() => setTrashOpen(true)}
          setTransfers={setTransfers}
          goTransfers={goTransfers}
          active={active && !trashOpen}
          megaConnected={status.hasSource}
          transfers={transfers}
          xdrive={xdrive}
        />
        {trashOpen && (
          <TrashBrowser
            startPath={path}
            active={active}
            restores={restores}
            onClose={(livePath) => {
              // [보관함으로 돌아가기] and [그 폴더 보기] alike: what the view showed goes with it, unless an answer is awaited.
              restores.closed()
              setPath(livePath)
              setTrashOpen(false)
            }}
          />
        )}
      </>
    )
  }

  return (
    <Screen title="보관함" lead="Google Drive에 있는 암호화 보관함을 열어 보고, 파일을 올리거나 내려받습니다.">
      {/* The list font for both lists (the vault's and the trash's); the wrapper takes no box of its own. */}
      <div style={{ display: 'contents', '--list-font': `${LIST_FONT_PX[listFont]}px` } as CSSProperties}>{body}</div>
    </Screen>
  )
}

// ---------------------------------------------------------------------------
// Drive-letter connection
// ---------------------------------------------------------------------------

function MountCard({ winfspInstalled, active }: { winfspInstalled: boolean; active: boolean }) {
  const [mount, setMount] = useState<MountState | null>(null)
  // What disconnecting now would delay or lose; the question stays open until it is answered.
  const [warning, setWarning] = useState<string | null>(null)

  const load = useAction(async () => setMount(await call('vault:mountState')))
  const loadRun = load.run
  // Re-check whenever the screen comes back into view: the drive can be
  // connected at start-up or disconnected from outside this window.
  useEffect(() => {
    if (active) void loadRun()
  }, [active, loadRun])

  const toggle = useAction(async () => {
    if (!mount) return
    if (!mount.mounted) {
      setMount(await call('vault:mount'))
      return
    }
    // The main process counts afresh what is still waiting to be uploaded or being copied in.
    const check = await call('vault:unmountCheck')
    if (check.warning) setWarning(check.warning)
    else setMount(await call('vault:unmount'))
  })
  const unmountAnyway = useAction(async () => {
    setMount(await call('vault:unmount'))
    setWarning(null)
  })
  const setAuto = useAction(async (enabled: boolean) => setMount(await call('vault:setAutoMount', { enabled })))
  const open = useAction(() => call('vault:openMount'))

  return (
    <section className="card">
      <div className="card-head">
        <h2>내 PC에 드라이브로 연결</h2>
        {mount && <Badge tone={mount.mounted ? 'ok' : 'neutral'}>{mount.mounted ? '연결됨' : '연결 안 됨'}</Badge>}
      </div>

      {!mount && !load.error && <Loading>연결 상태를 확인하는 중…</Loading>}
      {!mount && load.error && (
        <>
          <ErrorText>연결 상태를 확인하지 못했습니다: {load.error}</ErrorText>
          <Button small busy={load.busy} onClick={() => void load.run()}>
            다시 시도
          </Button>
        </>
      )}

      {mount && (
        <>
          <p className="muted">
            {mount.mounted
              ? `보관함이 ${mount.mountPoint} 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다.`
              : `연결하면 보관함이 파일 탐색기에 ${mount.mountPoint} 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.`}
          </p>

          {!winfspInstalled && !mount.mounted && (
            <p className="msg msg-warn">
              이 기능에는 WinFsp라는 프로그램이 필요한데, 이 PC에 설치되어 있지 않습니다. 설치한 뒤 앱을 다시 켜 주세요.
              아래의 올리기·내려받기는 WinFsp 없이도 쓸 수 있습니다.
            </p>
          )}

          <div className="row">
            <Button
              variant={mount.mounted ? 'default' : 'primary'}
              busy={toggle.busy}
              disabled={!mount.mounted && !winfspInstalled}
              onClick={() => void toggle.run()}
            >
              {toggle.busy
                ? mount.mounted
                  ? '연결을 해제하는 중…'
                  : '연결하는 중…'
                : mount.mounted
                  ? '연결 해제'
                  : '드라이브로 연결'}
            </Button>
            {mount.mounted && (
              <Button busy={open.busy} onClick={() => void open.run()}>
                탐색기에서 열기
              </Button>
            )}
          </div>
          <ErrorText>{toggle.error}</ErrorText>
          <ErrorText>{open.error}</ErrorText>

          <label className="check">
            <input
              type="checkbox"
              checked={mount.autoMount}
              disabled={setAuto.busy}
              onChange={(e) => void setAuto.run(e.target.checked)}
            />
            <span>앱을 켤 때 자동으로 연결</span>
            {setAuto.busy && <Spinner />}
          </label>
          <ErrorText>{setAuto.error}</ErrorText>
        </>
      )}

      {active && warning && (
        <Modal
          title="연결 해제"
          onClose={() => {
            if (!unmountAnyway.busy) setWarning(null)
          }}
        >
          {warning.split('\n').map((line) => (
            <p key={line}>{line}</p>
          ))}
          <div className="row">
            <Button variant="danger" busy={unmountAnyway.busy} onClick={() => void unmountAnyway.run()}>
              그래도 해제
            </Button>
            <Button data-autofocus disabled={unmountAnyway.busy} onClick={() => setWarning(null)}>
              취소
            </Button>
          </div>
          <ErrorText>{unmountAnyway.error}</ErrorText>
        </Modal>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Storage usage
// ---------------------------------------------------------------------------

function UsageCard() {
  const [usage, setUsage] = useState<Usage | null>(null)
  const load = useAction(async () => setUsage(await call('vault:usage')))
  const loadRun = load.run
  useEffect(() => {
    void loadRun()
  }, [loadRun])

  const { total, used, free } = usage ?? {}
  // Any two of the three numbers are enough to draw the bar.
  const knownTotal = total ?? (used != null && free != null ? used + free : undefined)
  const knownUsed = used ?? (total != null && free != null ? total - free : undefined)
  const knownFree = free ?? (knownTotal != null && knownUsed != null ? knownTotal - knownUsed : undefined)
  const pct = percent(knownUsed, knownTotal)
  const nothingKnown = knownTotal == null && knownUsed == null && knownFree == null

  return (
    <section className="card">
      <div className="card-head">
        <h2>Google Drive 저장 공간</h2>
        <Button small busy={load.busy && usage !== null} onClick={() => void load.run()}>
          새로 고침
        </Button>
      </div>

      {!usage && !load.error && <Loading>저장 공간을 확인하는 중…</Loading>}
      <ErrorText>{load.error && `저장 공간을 확인하지 못했습니다: ${load.error}`}</ErrorText>

      {usage &&
        (nothingKnown ? (
          <Empty>Google Drive가 저장 공간 정보를 알려 주지 않았습니다.</Empty>
        ) : (
          <>
            {knownTotal != null && knownUsed != null && (
              <ProgressBar value={pct} tone={pct >= 95 ? 'danger' : pct >= 85 ? 'warn' : 'info'} label="저장 공간 사용량" />
            )}
            <dl className="stat-grid">
              <div>
                <dt>사용 중</dt>
                <dd>{knownUsed != null ? formatBytes(knownUsed) : '알 수 없음'}</dd>
              </div>
              <div>
                <dt>남은 공간</dt>
                <dd>{knownFree != null ? formatBytes(knownFree) : '알 수 없음'}</dd>
              </div>
              <div>
                <dt>전체</dt>
                <dd>{knownTotal != null ? formatBytes(knownTotal) : '알 수 없음'}</dd>
              </div>
            </dl>
            <p className="muted small">보관함만이 아니라 이 Google 계정 전체(Gmail, 사진 포함)의 사용량입니다.</p>
          </>
        ))}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Vault browser with download and drag-and-drop upload
// ---------------------------------------------------------------------------

type Listing =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: DirEntry[] }

// 'queued': the transfer queue has taken it; the transfers screen shows how it goes.
type DownloadNote = { name: string; path: string; phase: 'busy' | 'queued' | 'cancelled' | 'error'; detail?: string }
type UploadNote = { phase: 'busy' | 'queued' | 'error'; count: number; dest: string; detail?: string }

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
const ROW_HEIGHT = 38
/** `preparing` while several items are checked for deletion (no single path). */
const MANY_DELETE = '\0many'

const folderLabel = (path: string): string => (path === '' ? '보관함 맨 위' : path)

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')

/** Why the folder on display may have to be read again, gathered until the next read. */
type Reasons = { changed: string[]; becameActive: boolean; focusRegained: boolean }
const NO_REASONS: Reasons = { changed: [], becameActive: false, focusRegained: false }

/** The pending deletes as last received from the main process, and when (epoch ms) they were received. */
type Pending = { list: PendingDelete[]; at: number }

/** The latest delete the user asked for (the ids that one call added), and the answer to its undo while that shows. */
type LastDelete = { ids: string[]; names: string[]; result: string | null }

/** How long the result of an undo stays on the toast. */
const UNDO_RESULT_MS = 2000

/** The delete the confirmation dialog asks about; `info` is already known for a file. */
type Confirming = { entry: DirEntry; info?: DeleteInfo }

type BrowserProps = {
  /** True while the trash view takes its place. */
  hidden: boolean
  /** The folder on display, owned by the vault screen so that the trash view can send the browser to a folder. */
  path: string
  setPath: (path: string) => void
  /** Whether the trash view can be used; null while it is being asked (nothing is shown then). */
  trashStatus: TrashStatus | null
  onOpenTrash: () => void
  setTransfers: (s: TransferState) => void
  goTransfers: () => void
  active: boolean
  /** MEGA is connected: what is deleted here may come back with the next recheck of new files. */
  megaConnected: boolean
  transfers: TransferState | null
  xdrive: XDriveState | null
}

function Browser({
  hidden,
  path,
  setPath,
  trashStatus,
  onOpenTrash,
  setTransfers,
  goTransfers,
  active,
  megaConnected,
  transfers,
  xdrive
}: BrowserProps) {
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [download, setDownload] = useState<DownloadNote | null>(null)
  const [upload, setUpload] = useState<UploadNote | null>(null)
  const [dragging, setDragging] = useState(false)
  const request = useRef(0)
  const dragDepth = useRef(0)

  const [pending, setPending] = useState<Pending>({ list: [], at: 0 })
  // The file whose delete is being looked at (`vault:deleteInfo`) before it is scheduled.
  const [preparing, setPreparing] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [undoing, setUndoing] = useState<ReadonlySet<string>>(() => new Set())
  // Why a delete or an undo did not happen; cleared when the user next deletes or undoes something.
  const [deleteErrors, setDeleteErrors] = useState<string[]>([])
  // Whether deleted things go to the Drive trash, as the last `vault:deleteInfo` said (null: not asked yet).
  const [trash, setTrash] = useState<boolean | null>(null)
  const pendingVersion = useRef(0)
  const knownPending = useRef<PendingDelete[]>([])
  // The pending ids when the user last started a delete (a click, or the menu / key), before any call was made.
  const idsBeforeDelete = useRef<ReadonlySet<string>>(new Set())
  const [lastDelete, setLastDelete] = useState<LastDelete | null>(null)
  const [undoingLast, setUndoingLast] = useState(false)

  // The picked rows, and what the toolbar, menu and keys opened.
  const [selection, setSelection] = useState<Selection>(NO_SELECTION)
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<DirEntry | null>(null)
  const [moving, setMoving] = useState<DirEntry[] | null>(null)
  const [manyDelete, setManyDelete] = useState<{ items: DirEntry[]; trash: boolean } | null>(null)
  const [picking, setPicking] = useState(false)
  // Why a file did not open, and what a partial move left behind; both go with the next open, move or folder change.
  const [openError, setOpenError] = useState<string | null>(null)
  const [moveNote, setMoveNote] = useState<string | null>(null)
  const menuOpen = useRef(false)
  const section = useRef<HTMLElement>(null)
  const listBox = useRef<HTMLDivElement>(null)
  // The control of this screen that last had the keyboard focus (never one inside a dialog).
  const lastFocus = useRef<Element | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // For the timers and listeners below, which outlive a render.
  const shown = useRef({ path, active })
  useEffect(() => {
    shown.current = { path, active }
  })
  const lastLoadedAt = useRef(0)
  const reasons = useRef<Reasons>(NO_REASONS)
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** `quiet`: a read the screen starts by itself; the list on display stays until the answer replaces it. */
  const load = useCallback(async (target: string, quiet = false) => {
    // Only the answer to the most recent request may update the list.
    const mine = ++request.current
    // A read covers every reason gathered before it.
    lastLoadedAt.current = Date.now()
    reasons.current = NO_REASONS
    if (!quiet) setListing({ status: 'loading' })
    try {
      const list = await call('fs:list', { remote: 'vault', path: target })
      if (mine !== request.current) return
      const entries = [...list].sort((a, b) =>
        a.isDir === b.isDir ? collator.compare(a.name, b.name) : a.isDir ? -1 : 1
      )
      setListing({ status: 'loaded', entries })
    } catch (e) {
      if (mine !== request.current) return
      const error: Listing = { status: 'error', message: errorMessage(e) }
      // A read the screen started by itself never empties the list on display (spec 5.4): it stays as it is. Only
      // when there is no list (a read it superseded was still loading) does the error show.
      setListing((l) => (quiet && l.status === 'loaded' ? l : error))
    }
  }, [])

  useEffect(() => {
    void load(path)
  }, [path, load])

  // A new folder starts with nothing picked and nothing half-done.
  useEffect(() => {
    setSelection(NO_SELECTION)
    current.current = null
    setCreating(false)
    setRenaming(null)
    setMoving(null)
    setOpenError(null)
    setMoveNote(null)
  }, [path])

  // Reads the folder on display again when the gathered reasons call for it, never sooner than MIN_RELOAD_GAP_MS
  // after the last read: a reason that comes too soon waits for that time instead of being dropped.
  const consider = useCallback((): void => {
    if (recheck.current !== null) return
    // A hidden screen reads its folder when it is shown again (becameActive).
    if (!shown.current.active) return
    const now = Date.now()
    const wait = lastLoadedAt.current + MIN_RELOAD_GAP_MS - now
    if (wait > 0) {
      recheck.current = setTimeout(() => {
        recheck.current = null
        consider()
      }, wait)
      return
    }
    const gathered = reasons.current
    reasons.current = NO_REASONS
    const folder = shown.current.path
    if (shouldReload({ path: folder, ...gathered, lastLoadedAt: lastLoadedAt.current, now })) void load(folder, true)
  }, [load])

  const want = useCallback(
    (r: Partial<Reasons>): void => {
      const was = reasons.current
      reasons.current = {
        changed: r.changed ? [...was.changed, ...r.changed] : was.changed,
        becameActive: was.becameActive || r.becameActive === true,
        focusRegained: was.focusRegained || r.focusRegained === true
      }
      consider()
    },
    [consider]
  )

  useEffect(
    () => () => {
      if (recheck.current !== null) clearTimeout(recheck.current)
      recheck.current = null
    },
    []
  )

  // The screen comes back into view.
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) want({ becameActive: true })
    wasActive.current = active
  }, [active, want])

  // The window comes back to the front.
  useEffect(() => {
    const onFocus = (): void => want({ focusRegained: true })
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [want])

  // An upload batch finished, or a file put into X: was uploaded.
  const seen = useRef({ transfers, xdrive })
  useEffect(() => {
    const next = { transfers, xdrive }
    const changed = changedFolders(seen.current, next)
    seen.current = next
    if (changed.length > 0) want({ changed })
  }, [transfers, xdrive, want])

  const applyPending = useCallback((list: PendingDelete[]): void => {
    pendingVersion.current++
    knownPending.current = list
    setPending({ list, at: Date.now() })
  }, [])
  // A delete this screen scheduled: what the call added to the list is the latest action (the toast and Ctrl+Z).
  const scheduled = useCallback(
    (list: PendingDelete[]): void => {
      // Against the ids from when the user started the delete, not from when the answer came: the 50 ms update with
      // the new ids may have arrived first.
      const added = addedPending(idsBeforeDelete.current, list)
      applyPending(list)
      if (added.length > 0) setLastDelete({ ids: added.map((p) => p.id), names: added.map((p) => p.name), result: null })
    },
    [applyPending]
  )
  const addDeleteError = useCallback((text: string): void => setDeleteErrors((errors) => [...errors, text]), [])

  useEffect(() => {
    const unsubscribe = subscribe('vault:deletes', ({ pending: list, outcomes }) => {
      applyPending(list)
      if (!outcomes || outcomes.length === 0) return
      const done = outcomes.filter((o) => o.ok)
      for (const o of outcomes) if (!o.ok) addDeleteError(deleteFailedText(o))
      if (done.length === 0) return
      // The pending list no longer hides them: take them out of the list on display until the new read replaces it.
      setListing((l) => (l.status === 'loaded' ? { ...l, entries: withoutPending(l.entries, done.map((o) => ({ path: o.path, isDir: false }))) } : l))
      // The deleted paths themselves: the folder on display changed if it holds one or lies inside it.
      want({ changed: done.map((o) => o.path) })
    })
    // What is already pending; anything received while asking is newer than this answer.
    const asked = pendingVersion.current
    call('vault:pendingDeletes').then(
      (list) => {
        if (pendingVersion.current === asked) applyPending(list)
      },
      (e: unknown) => addDeleteError(errorMessage(e))
    )
    return unsubscribe
  }, [applyPending, addDeleteError, want])

  const entries = useMemo(
    () => (listing.status === 'loaded' ? withoutPending(listing.entries, pending.list) : []),
    [listing, pending.list]
  )

  const order = useMemo(() => entries.map((e) => e.path), [entries])

  // Thumbnails of the rows in view, and the large one shown while the mouse rests on a row.
  const [range, setRange] = useState<[number, number]>([0, 0])
  const visibleRows = useMemo(() => entries.slice(range[0], range[1]), [entries, range])
  const ui = useUiPrefs()
  // A failed save of the view shows its error instead of being lost.
  const saveView = useAction(async (view: 'list' | 'icons') => setUiPrefs({ view }))
  const previewCss = PREVIEW_PX[ui.preview]
  const iconView = ui.view === 'icons'
  const tile = iconView ? ICON_SIZE_PX[ui.iconSize] : undefined
  const { small, large } = useThumbnails({
    folder: path,
    visible: visibleRows,
    enabled: !hidden && active && xdrive?.mounted === true,
    ...(tile === undefined ? {} : { tile })
  })
  const [preview, setPreview] = useState<{ url: string; left: number; top: number } | null>(null)
  // `entry` is the item under the mouse even before it has a thumbnail; `armed` is true once its hover time was started.
  const hover = useRef<{
    path: string | null
    entry: DirEntry | null
    armed: boolean
    timer: ReturnType<typeof setTimeout> | null
    x: number
    y: number
  }>({
    path: null,
    entry: null,
    armed: false,
    timer: null,
    x: 0,
    y: 0
  })
  const hidePreview = useCallback(() => {
    const h = hover.current
    if (h.timer !== null) clearTimeout(h.timer)
    h.timer = null
    h.path = null
    h.entry = null
    h.armed = false
    setPreview((p) => (p === null ? p : null))
  }, [])
  const onRange = useCallback(
    (first: number, last: number) => setRange((r) => (r[0] === first && r[1] === last ? r : [first, last])),
    []
  )
  const startHover = (entry: DirEntry, x: number, y: number, hasThumb: boolean): void => {
    hidePreview()
    const h = hover.current
    h.path = entry.path
    h.entry = entry
    h.x = x
    h.y = y
    if (previewCss === 0 || !hasThumb) return // preview off, or no thumbnail yet: no timer, no large request
    armPreview(entry)
  }
  const armPreview = (entry: DirEntry): void => {
    const h = hover.current
    h.armed = true
    h.timer = setTimeout(() => {
      h.timer = null
      void large(entry, previewCss).then((url) => {
        if (url === null || !alive.current || hover.current.path !== entry.path) return
        const at = previewPlace({ x: hover.current.x, y: hover.current.y }, { width: window.innerWidth, height: window.innerHeight }, previewCss + 8)
        setPreview({ url, ...at })
      })
    }, HOVER_MS)
  }
  // A thumbnail that arrives for the item the mouse already rests on starts its hover time then.
  useEffect(() => {
    const h = hover.current
    const e = h.entry
    if (e === null || h.armed || previewCss === 0 || e.isDir) return
    if ((small.get(thumbKey(e, thumbCss(tile))) ?? null) === null) return
    armPreview(e)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [small])
  // Never left showing: another folder, the screen going away, a key, or leaving the page.
  useEffect(() => {
    hidePreview()
  }, [path, hidden, active, range, ui.view, hidePreview])
  useEffect(() => {
    window.addEventListener('keydown', hidePreview)
    window.addEventListener('blur', hidePreview)
    return () => {
      window.removeEventListener('keydown', hidePreview)
      window.removeEventListener('blur', hidePreview)
      hidePreview()
    }
  }, [hidePreview])
  useEffect(() => {
    const onFocusIn = (e: FocusEvent): void => {
      const t = e.target
      if (!(t instanceof Element) || t.closest('dialog')) return
      lastFocus.current = section.current?.contains(t) === true ? t : null
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])
  // When the control that had the focus is taken away by what the user did (the selection buttons after a move or
  // a delete, a closed new-folder box, a used [되돌리기], a row that left the list) or is disabled while it has the
  // focus (a busy [삭제] / [내려받기]), the focus would fall to the page: give it to the list, so F2 / Delete / Enter /
  // Ctrl+A keep working. Never over a control the user moved to, never while a dialog is open.
  useEffect(() => {
    const el = lastFocus.current
    if (el === null || hidden || !active) return
    const focused = document.activeElement
    const action = listFocusAction({
      controlGone: !el.isConnected,
      controlDisabled: el.matches(':disabled'),
      controlFocused: el === focused,
      focusOnNothing: focused === null || focused === document.body,
      dialogOpen: () => document.querySelector('dialog[open]') !== null,
      onDisplay: true
    })
    if (action === 'keep') return
    lastFocus.current = null
    if (action === 'focus') listBox.current?.focus({ preventScroll: true })
  })
  // Only rows still listed stay picked (a reread, a pending delete).
  useEffect(() => {
    setSelection((s) => keepListed(s, order))
    // The current item's place follows the list while it is listed; once it is gone the last place stays.
    const at = current.current === null ? -1 : order.indexOf(current.current.path)
    if (current.current !== null && at >= 0) current.current = { path: current.current.path, index: at }
  }, [order, selection])
  const picked = useMemo(() => pickedInOrder(selection, entries), [selection, entries])

  // A file goes straight to 'pending' unless deleted things would not go to the trash; a folder is always confirmed.
  const startDelete = async (entry: DirEntry): Promise<void> => {
    if (preparing !== null) return
    idsBeforeDelete.current = new Set(knownPending.current.map((p) => p.id))
    setDeleteErrors([])
    if (entry.isDir) {
      setConfirming({ entry })
      return
    }
    setPreparing(entry.path)
    try {
      const info = await call('vault:deleteInfo', { path: entry.path, isDir: false })
      setTrash(info.trash)
      if (needsConfirm(false, info)) setConfirming({ entry, info })
      else scheduled(await call('vault:delete', { path: entry.path, isDir: false, name: entry.name }))
    } catch (e) {
      addDeleteError(deleteFailedText({ name: entry.name, error: errorMessage(e) }))
    } finally {
      setPreparing(null)
    }
  }

  const undo = async (p: PendingDelete): Promise<void> => {
    setDeleteErrors([])
    setUndoing((s) => new Set(s).add(p.id))
    try {
      const r = await call('vault:undoDelete', { id: p.id })
      applyPending(r.pending)
      // Already being sent: it must not look as if it had been taken back.
      if (!r.undone) addDeleteError(undoTooLateText(p.name))
      // Taken back from its own line: the latest delete no longer covers it.
      else if (alive.current) setLastDelete((l) => withoutId(l, p.id))
    } catch (e) {
      addDeleteError(errorMessage(e))
    } finally {
      setUndoing((s) => {
        const next = new Set(s)
        next.delete(p.id)
        return next
      })
    }
  }

  // What of the latest delete can still be taken back: waiting, not being sent.
  const undoable = undoableIds(pending.list, lastDelete)
  const undoableSet = new Set(undoable)

  // Takes back the whole latest delete (the toast button and Ctrl+Z).
  const undoLast = async (): Promise<void> => {
    const last = lastDelete
    const ids = undoableIds(knownPending.current, last)
    if (last === null || ids.length === 0 || undoingLast) return
    setDeleteErrors([])
    setUndoingLast(true)
    try {
      const r = await call('vault:undoDeletes', { ids })
      applyPending(r.pending)
      if (alive.current) setLastDelete((l) => (l === last ? { ...last, result: undoneText(last.ids.length, r.undone.length) } : l))
    } catch (e) {
      addDeleteError(errorMessage(e))
    } finally {
      if (alive.current) setUndoingLast(false)
    }
  }
  const undoLastRef = useRef(undoLast)
  undoLastRef.current = undoLast
  const toastShown = useRef(false)
  toastShown.current = active && !hidden && undoable.length > 0

  // The result of an undo stays 2 s, then the toast closes.
  const answered = lastDelete?.result != null
  useEffect(() => {
    if (!answered) return
    const t = setTimeout(() => setLastDelete(null), UNDO_RESULT_MS)
    return () => clearTimeout(t)
  }, [answered, lastDelete])

  // Ctrl+Z while the vault screen is shown: no dialog open, and not in a text box.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.key.toLowerCase() !== 'z') return
      if (!toastShown.current || document.querySelector('dialog[open]') !== null || isTextTarget(e.target instanceof Element ? e.target : null)) return
      e.preventDefault()
      void undoLastRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const crumbs = path === '' ? [] : path.split('/').filter(Boolean)
  const downloading = download?.phase === 'busy'
  const uploading = upload?.phase === 'busy'

  const startDownload = async (items: DirEntry[]): Promise<void> => {
    if (downloading || items.length === 0) return
    // The row's busy mark is for one item only.
    const base = { name: itemsLabel(items.map((i) => i.name)), path: items.length === 1 ? items[0].path : '' }
    setDownload({ ...base, phase: 'busy' })
    try {
      // Main asks for the folder to download into; null when the user closes that dialog.
      const next = await call('transfer:enqueueDownload', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })) })
      if (!alive.current) return
      if (next) setTransfers(next)
      setDownload({ ...base, phase: next ? 'queued' : 'cancelled' })
    } catch (e) {
      if (alive.current) setDownload({ ...base, phase: 'error', detail: errorMessage(e) })
    }
  }

  const openEntry = async (entry: DirEntry): Promise<void> => {
    setOpenError(null)
    setMoveNote(null)
    if (entry.isDir) {
      setPath(entry.path)
      return
    }
    try {
      await call('vault:open', { path: entry.path })
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    }
  }

  const startManyDelete = async (items: DirEntry[]): Promise<void> => {
    if (preparing !== null) return
    idsBeforeDelete.current = new Set(knownPending.current.map((p) => p.id))
    setDeleteErrors([])
    setPreparing(MANY_DELETE)
    try {
      const r = await call('vault:deleteCheck', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })) })
      if (!alive.current) return
      setTrash(r.trash)
      setManyDelete({ items, trash: r.trash })
    } catch (e) {
      if (alive.current) addDeleteError(errorMessage(e))
    } finally {
      if (alive.current) setPreparing(null)
    }
  }

  const pickUpload = async (kind: 'files' | 'folders'): Promise<void> => {
    if (uploading || picking) return
    const dest = path
    setPicking(true)
    try {
      const r = await call('vault:pickUpload', { kind, vaultFolder: dest })
      if (!alive.current) return
      if (r === null) {
        // The picker was closed: the note of an earlier upload goes (one that is still running stays).
        setUpload((u) => (u?.phase === 'busy' ? u : null))
        return
      }
      setTransfers(r.state)
      setUpload({ phase: 'queued', count: r.count, dest })
    } catch (e) {
      if (alive.current) setUpload({ phase: 'error', count: 0, dest, detail: errorMessage(e) })
    } finally {
      if (alive.current) setPicking(false)
    }
  }

  const act = (id: string, items: DirEntry[]): void => {
    const one = items[0]
    switch (id as MenuAction) {
      case 'open':
        if (items.length === 1) void openEntry(one)
        break
      case 'download':
        void startDownload(items)
        break
      case 'rename':
        if (items.length === 1) {
          setMoveNote(null)
          setRenaming(one)
        }
        break
      case 'move':
        if (items.length > 0) {
          setMoveNote(null)
          setMoving(items)
        }
        break
      case 'delete':
        if (items.length === 1) void startDelete(one)
        else if (items.length > 1) void startManyDelete(items)
        break
      case 'newFolder':
        setCreating(true)
        break
      case 'uploadFiles':
        void pickUpload('files')
        break
      case 'uploadFolders':
        void pickUpload('folders')
        break
    }
  }

  const showMenu = async (items: ReturnType<typeof menuFor>, x: number, y: number, over: DirEntry[]): Promise<void> => {
    if (menuOpen.current) return
    menuOpen.current = true
    hidePreview()
    try {
      const id = await call('vault:menu', { items, x, y })
      if (id !== null && alive.current) act(id, over)
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    } finally {
      menuOpen.current = false
    }
  }

  const onRowContext = (e: MouseEvent, entry: DirEntry): void => {
    e.preventDefault()
    e.stopPropagation()
    const sel = contextSelect(selection, entry.path)
    setCurrent(entry.path)
    setSelection(sel)
    const over = pickedInOrder(sel, entries)
    void showMenu(menuFor(over), Math.round(e.clientX), Math.round(e.clientY), over)
  }

  const onBodyContext = (e: MouseEvent): void => {
    e.preventDefault()
    if (listing.status !== 'loaded') return
    setSelection(NO_SELECTION)
    void showMenu(menuFor(null), Math.round(e.clientX), Math.round(e.clientY), [])
  }

  const onBodyClick = (e: MouseEvent): void => {
    if (!(e.target as Element).closest('.browser-row, .grid-tile, button')) setSelection(NO_SELECTION)
  }

  // The tiles to a row of the grid (1 in the list); the item last clicked or moved to with an arrow, which the arrow
  // keys go on from (with the place it stood, for when it is gone).
  const columnsRef = useRef(1)
  const onColumns = useCallback((n: number) => {
    columnsRef.current = n
  }, [])
  const current = useRef<CurrentItem | null>(null)
  const setCurrent = (path: string): void => {
    current.current = { path, index: order.indexOf(path) }
  }

  const moveSelection = (e: KeyboardEvent, scroller: HTMLElement): boolean => {
    if (e.ctrlKey || e.altKey || e.metaKey) return false
    const columns = iconView ? columnsRef.current : 1
    const rowHeight = iconView ? tileBox(ICON_SIZE_PX[ui.iconSize]).height : ROW_HEIGHT
    const moved = nextSelection({
      key: e.key,
      shiftKey: e.shiftKey,
      sel: selection,
      current: current.current,
      order,
      columns,
      pageItems: Math.max(1, Math.floor(scroller.clientHeight / rowHeight)) * columns
    })
    if (moved === null) return false
    e.preventDefault()
    const to = moved.to
    current.current = moved.current
    setSelection(moved.sel)
    scroller.scrollTop = scrollToShow(scroller.scrollTop, scroller.clientHeight, Math.floor(to / columns) * rowHeight, rowHeight)
    return true
  }

  const onListKey = (e: KeyboardEvent): void => {
    // Keys of a button inside the list (a row's [삭제]) are its own.
    if (e.target !== e.currentTarget) return
    // The scroller is the list inside this box, which is what has the focus after a click.
    const scroller = e.currentTarget.querySelector<HTMLElement>('.vlist')
    if (scroller !== null) {
      if (moveSelection(e, scroller)) return
      const to = listScrollTarget({
        key: e.key,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        scrollTop: scroller.scrollTop,
        viewHeight: scroller.clientHeight,
        contentHeight: scroller.scrollHeight
      })
      if (to !== null) {
        e.preventDefault()
        scroller.scrollTop = to
        return
      }
    }
    const action = keyAction(e, picked.length)
    if (action === null) return
    e.preventDefault()
    if (action === 'selectAll') setSelection((s) => selectAll(s, order))
    else if (action === 'clear') setSelection(NO_SELECTION)
    else act(action, picked)
  }

  const openUploadMenu = (button: HTMLElement): void => {
    const box = button.getBoundingClientRect()
    void showMenu(uploadMenu(), Math.round(box.left), Math.round(box.bottom), [])
  }

  const onDragEnter = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth.current++
    setDragging(true)
  }
  const onDragOver = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = uploading ? 'none' : 'copy'
  }
  const onDragLeave = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = async (e: DragEvent): Promise<void> => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (uploading) return
    const dest = path
    const localPaths: string[] = []
    for (const file of Array.from(e.dataTransfer.files)) {
      try {
        const p = pathForFile(file)
        if (p) localPaths.push(p)
      } catch {
        /* not a file on this PC (for example an image dragged out of a web page) */
      }
    }
    if (localPaths.length === 0) {
      setUpload({
        phase: 'error',
        count: 0,
        dest,
        detail: '올릴 수 있는 파일을 찾지 못했습니다. 파일 탐색기에서 파일이나 폴더를 끌어다 놓아 주세요.'
      })
      return
    }
    setUpload({ phase: 'busy', count: localPaths.length, dest })
    try {
      setTransfers(await call('transfer:enqueueUpload', { localPaths, vaultFolder: dest }))
      setUpload({ phase: 'queued', count: localPaths.length, dest })
    } catch (err) {
      setUpload({ phase: 'error', count: localPaths.length, dest, detail: errorMessage(err) })
    }
  }

  // What a row and a tile do alike: pick, open, menu and the hover preview.
  const entryHandlers = (entry: DirEntry, thumb: string | null) => ({
    onClick: (e: MouseEvent) => {
      setCurrent(entry.path)
      setSelection((s) => clickSelect(s, order, entry.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }))
    },
    onDoubleClick: () => void openEntry(entry),
    onContextMenu: (e: MouseEvent) => onRowContext(e, entry),
    // Folders never have a thumbnail, so they take no part; a file is remembered under the mouse even before its thumbnail.
    onMouseEnter: entry.isDir ? undefined : (e: MouseEvent) => startHover(entry, e.clientX, e.clientY, thumb !== null),
    onMouseMove: entry.isDir
      ? undefined
      : (e: MouseEvent) => {
          hover.current.x = e.clientX
          hover.current.y = e.clientY
        },
    onMouseLeave: entry.isDir ? undefined : hidePreview
  })

  const renderTile = (entry: DirEntry) => {
    const thumb = entry.isDir ? null : (small.get(thumbKey(entry, thumbCss(tile))) ?? null)
    return <GridTile entry={entry} thumb={thumb} picked={selection.picked.has(entry.path)} handlers={entryHandlers(entry, thumb)} />
  }

  const renderRow = (entry: DirEntry) => {
    const busyHere = downloading && download?.path === entry.path
    const preparingHere = preparing === entry.path
    const isPicked = selection.picked.has(entry.path)
    const thumb = entry.isDir ? null : (small.get(thumbKey(entry, thumbCss(undefined))) ?? null)
    return (
      <div
        className={cx('browser-row', isPicked && 'is-selected')}
        role="option"
        aria-selected={isPicked}
        {...entryHandlers(entry, thumb)}
      >
        <span className={cx('browser-name', entry.isDir && 'is-dir')} title={entry.name}>
          <span className="browser-icon">
            {thumb !== null ? (
              <img className="browser-thumb" src={thumb} alt="" draggable={false} />
            ) : entry.isDir ? (
              <FolderIcon />
            ) : (
              <FileIcon />
            )}
          </span>
          <span>{entry.name}</span>
        </span>
        <span className="browser-size">{entry.isDir ? '' : formatBytes(entry.size)}</span>
        <span className="browser-date">{formatDateTime(entry.modTime)}</span>
        <span
          className="browser-action"
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Button small busy={busyHere} disabled={downloading && !busyHere} onClick={() => void startDownload([entry])}>
            내려받기
          </Button>
          <Button
            small
            variant="danger"
            busy={preparingHere}
            disabled={preparing !== null && !preparingHere}
            onClick={() => void startDelete(entry)}
          >
            삭제
          </Button>
        </span>
      </div>
    )
  }

  // The dialog sits outside the drop zone: a file dropped on it must not be uploaded.
  return (
    <>
      <section
        ref={section}
        className={cx('card browser', dragging && 'is-dragging')}
        hidden={hidden}
        data-dropzone
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={(e) => void onDrop(e)}
      >
        <div className="card-head">
          <h2>보관함 둘러보기</h2>
          <div className="row browser-tools">
            <Button
              small
              busy={picking}
              disabled={uploading}
              aria-haspopup="menu"
              onClick={(e) => openUploadMenu(e.currentTarget)}
            >
              올리기 ▾
            </Button>
            <Button small disabled={creating} onClick={() => setCreating(true)}>
              새 폴더
            </Button>
            <Button small busy={listing.status === 'loading'} onClick={() => void load(path)}>
              새로 고침
            </Button>
            {trashStatus?.available === true && (
              <Button small onClick={onOpenTrash}>
                {TRASH_BUTTON}
              </Button>
            )}
            {trashStatus?.available === false && <span className="muted small">{trashStatus.reason}</span>}
            <Choice
              label="보기 방식"
              value={ui.view}
              choices={[
                { value: 'list', label: '목록' },
                { value: 'icons', label: '큰 아이콘' }
              ]}
              onChange={(view) => void saveView.run(view)}
            />
          </div>
        </div>
        <ErrorText>{saveView.error}</ErrorText>

        <nav className="crumbs" aria-label="현재 위치">
          <button type="button" className="crumb" disabled={path === ''} onClick={() => setPath('')}>
            보관함
          </button>
          {crumbs.map((name, i) => {
            const target = crumbs.slice(0, i + 1).join('/')
            const last = i === crumbs.length - 1
            return (
              <span key={target} className="crumb-part">
                <span className="crumb-sep" aria-hidden="true">
                  ›
                </span>
                <button type="button" className="crumb" disabled={last} onClick={() => setPath(target)}>
                  {name}
                </button>
              </span>
            )
          })}
        </nav>

        {creating && (
          <NewFolderBox
            parent={path}
            onClose={() => setCreating(false)}
            onMade={(made) => {
              setCreating(false)
              const folder = path
              void load(folder, true).then(() => {
                if (alive.current && shown.current.path === folder) {
                  current.current = { path: made, index: 0 }
                  setSelection(pickOnly(made))
                }
              })
            }}
          />
        )}

        <div className="browser-status">
          <div className="browser-status-picked">
            {picked.length > 0 && (
              <>
                <span className="muted">{pickedLine(picked.length)}</span>
                <Button small busy={downloading && (download?.path === '' || (picked.length === 1 && download?.path === picked[0].path))} disabled={downloading} onClick={() => void startDownload(picked)}>
                  내려받기
                </Button>
                <Button small onClick={() => act('move', picked)}>
                  옮기기
                </Button>
                <Button
                  small
                  variant="danger"
                  busy={picked.length > 1 && preparing === MANY_DELETE}
                  disabled={preparing !== null}
                  onClick={() => act('delete', picked)}
                >
                  삭제
                </Button>
              </>
            )}
          </div>
          {listing.status === 'loaded' && <span className="muted">{formatCount(entries.length)}개 항목</span>}
        </div>

        {!iconView && (
          <div className="browser-row browser-header" aria-hidden="true">
            <span>이름</span>
            <span className="browser-size">크기</span>
            <span className="browser-date">수정한 날짜</span>
            <span className="browser-action" />
          </div>
        )}

        <div
          ref={listBox}
          className="browser-body"
          tabIndex={0}
          role="listbox"
          aria-label="보관함 목록"
          aria-multiselectable="true"
          onKeyDown={onListKey}
          onClick={onBodyClick}
          onContextMenu={onBodyContext}
          onScrollCapture={hidePreview}
        >
          {listing.status === 'loading' && <Loading>폴더 내용을 불러오는 중…</Loading>}
          {listing.status === 'error' && (
            <div className="state-block">
              <ErrorText>폴더 내용을 불러오지 못했습니다: {listing.message}</ErrorText>
              <Button small onClick={() => void load(path)}>
                다시 시도
              </Button>
            </div>
          )}
          {listing.status === 'loaded' && entries.length === 0 && (
            <Empty>이 폴더는 비어 있습니다. 파일이나 폴더를 여기로 끌어다 놓으면 올라갑니다.</Empty>
          )}
          {listing.status === 'loaded' && entries.length > 0 && iconView && (
            <BrowserGrid
              entries={entries}
              iconPx={ICON_SIZE_PX[ui.iconSize]}
              resetKey={path}
              onRange={onRange}
              onColumns={onColumns}
              renderTile={renderTile}
            />
          )}
          {listing.status === 'loaded' && entries.length > 0 && !iconView && (
            <VirtualList
              key={path}
              className="browser-list"
              items={entries}
              rowHeight={ROW_HEIGHT}
              getKey={(entry) => entry.path}
              renderRow={renderRow}
              onRangeChange={onRange}
            />
          )}
          {dragging && (
            <div className="drop-overlay">
              {uploading ? '앞서 놓은 파일의 올리기를 준비하는 중입니다. 잠시 뒤에 다시 놓아 주세요.' : `여기에 놓으면 ‘${folderLabel(path)}’에 올립니다`}
            </div>
          )}
        </div>

        {preview !== null && (
          <div className="browser-preview" style={{ left: preview.left, top: preview.top }}>
            <img src={preview.url} alt="" draggable={false} style={{ maxWidth: previewCss, maxHeight: previewCss }} />
          </div>
        )}

        {active && lastDelete !== null && (lastDelete.result !== null || undoable.length > 0) && (
          <UndoToast
            text={deletedToastText(lastDelete.names)}
            commitAt={Math.max(0, ...pending.list.filter((p) => undoableSet.has(p.id)).map((p) => p.commitAt))}
            receivedAt={pending.at}
            result={lastDelete.result}
            busy={undoingLast}
            onUndo={() => void undoLast()}
          />
        )}

        {pending.list.length > 0 && (
          <PendingDeletes
            pending={pending}
            undoing={undoing}
            notes={deleteNotes(trash !== false, megaConnected)}
            onUndo={(p) => void undo(p)}
          />
        )}
        {deleteErrors.map((text, i) => (
          <ErrorText key={i}>{text}</ErrorText>
        ))}
        {openError !== null && <ErrorText>{openError}</ErrorText>}
        {moveNote !== null && <ErrorText>{moveNote}</ErrorText>}

        <div className="browser-foot">
          <p className="drop-hint">
            파일이나 폴더를 이 상자 안으로 끌어다 놓으면 지금 보고 있는 폴더(<strong>{folderLabel(path)}</strong>)에 암호화되어
            올라갑니다.
          </p>

          {upload?.phase === 'busy' && (
            <p className="msg">
              <Spinner /> {formatCount(upload.count)}개 항목의 올리기를 준비하는 중…
            </p>
          )}
          {upload?.phase === 'queued' && (
            <div className="row">
              <p className="msg msg-ok">
                ‘{folderLabel(upload.dest)}’에 올릴 {formatCount(upload.count)}개 항목을 전송 목록에 넣었습니다.
              </p>
              <Button small variant="link" onClick={goTransfers}>
                전송 보기
              </Button>
            </div>
          )}
          {upload?.phase === 'error' && <ErrorText>올리지 못했습니다: {upload.detail}</ErrorText>}

          {download?.phase === 'busy' && (
            <p className="msg">
              <Spinner /> ‘{download.name}’ — 폴더를 고르는 창이 뜨면 저장할 폴더를 골라 주세요.
            </p>
          )}
          {download?.phase === 'queued' && (
            <div className="row">
              <p className="msg msg-ok">‘{download.name}’ 내려받기를 전송 목록에 넣었습니다.</p>
              <Button small variant="link" onClick={goTransfers}>
                전송 보기
              </Button>
            </div>
          )}
          {download?.phase === 'cancelled' && <p className="msg">폴더를 고르지 않아 내려받기를 시작하지 않았습니다.</p>}
          {download?.phase === 'error' && (
            <ErrorText>
              ‘{download.name}’을(를) 내려받지 못했습니다: {download.detail}
            </ErrorText>
          )}
        </div>
      </section>

      {active && renaming && (
        <RenameDialog
          key={renaming.path}
          entry={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={(made) => {
            setRenaming(null)
            const folder = path
            void load(folder, true).then(() => {
              if (alive.current && shown.current.path === folder) {
                current.current = { path: made, index: 0 }
                setSelection(pickOnly(made))
              }
            })
          }}
        />
      )}
      {active && moving && (
        <MoveDialog
          items={moving}
          onClose={() => setMoving(null)}
          onMoved={(r) => {
            setMoving(null)
            void load(path, true).then(() => {
              if (!alive.current) return
              setSelection(NO_SELECTION)
              if (r.failed) setMoveNote(partialMoveLine({ moved: r.moved, total: r.total, failed: r.failed }))
            })
          }}
        />
      )}
      {active && manyDelete && (
        <ManyDeleteDialog
          items={manyDelete.items}
          trash={manyDelete.trash}
          megaConnected={megaConnected}
          onScheduled={scheduled}
          onClose={() => setManyDelete(null)}
        />
      )}
      {active && confirming && (
        <DeleteDialog
          key={confirming.entry.path}
          entry={confirming.entry}
          known={confirming.info}
          megaConnected={megaConnected}
          onInfo={(info) => setTrash(info.trash)}
          onScheduled={scheduled}
          onClose={() => setConfirming(null)}
        />
      )}
    </>
  )
}

/** One line per pending delete, counting down, with [되돌리기] until it is sent; then where deleted things go. */
function PendingDeletes({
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

/**
 * Asks before a folder is deleted, and before a file is when deleted things would not go to the trash. Where deleted
 * things go is asked first and on its own: [지우기] waits only for that answer (when it can not be read, nothing is
 * promised and nothing is deleted). A folder is counted beside it, and a slow count never holds up the delete.
 */
function DeleteDialog({
  entry,
  known,
  megaConnected,
  onInfo,
  onScheduled,
  onClose
}: {
  entry: DirEntry
  /** Already read (a file); when absent the dialog asks. */
  known?: DeleteInfo
  megaConnected: boolean
  onInfo: (info: DeleteInfo) => void
  onScheduled: (pending: PendingDelete[]) => void
  onClose: () => void
}) {
  // null until where deleted things go is known; the first answer that says it stays (it never flips).
  const [info, setInfo] = useState<DeleteInfo | null>(known ?? null)
  // The count may still come.
  const [counting, setCounting] = useState(!known)
  const ask = useAction(async () => {
    const answer = await call('vault:deleteInfo', { path: entry.path, isDir: entry.isDir, count: false })
    // A count that came first already carries the same answer.
    setInfo((i) => i ?? { trash: answer.trash })
    onInfo(answer)
  })
  const askRun = ask.run
  useEffect(() => {
    if (!known) void askRun()
  }, [known, askRun])

  // Beside the trash question: when it comes without a count (rclone did not give it in time) or fails, the line
  // says the folder was not counted.
  useEffect(() => {
    if (known) return
    let open = true
    call('vault:deleteInfo', { path: entry.path, isDir: entry.isDir }).then(
      (answer) => {
        if (!open) return
        setInfo((i) => ({ files: answer.files, bytes: answer.bytes, trash: i?.trash ?? answer.trash }))
        setCounting(false)
      },
      () => {
        if (open) setCounting(false)
      }
    )
    return () => {
      open = false
    }
  }, [known, entry.path, entry.isDir])

  const remove = useAction(async () => {
    onScheduled(await call('vault:delete', { path: entry.path, isDir: entry.isDir, name: entry.name }))
    onClose()
  })

  const { title, lines } = deleteDialog(entry, info, megaConnected, counting)
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!remove.busy) onClose()
      }}
    >
      {ask.error ? <ErrorText>{ask.error}</ErrorText> : lines.map((line) => <p key={line}>{line}</p>)}
      <div className="row">
        {/* A failed trash question blocks the delete, even if the count's answer says where things go. */}
        <Button variant="danger" busy={remove.busy} disabled={!info || !!ask.error} onClick={() => void remove.run()}>
          지우기
        </Button>
        <Button data-autofocus disabled={remove.busy} onClick={onClose}>
          취소
        </Button>
      </div>
      <ErrorText>{remove.error}</ErrorText>
    </Modal>
  )
}
