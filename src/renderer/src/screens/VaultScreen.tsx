import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type {
  DirEntry,
  HiddenState,
  MenuChoice,
  MoveChoice,
  MoveClash,
  MoveReport,
  PendingDelete,
  SearchHit,
  SetupStatus,
  ThumbItem,
  TransferState,
  TrashStatus,
  VaultItem,
  XDriveState
} from '../../../shared/types'
import { FAV_LOCAL_NOTE, registeredPaths, type Favorites } from '../../../shared/favorites'
import { call, pathForFile, subscribe } from '../api'
import { motionKind } from '../../../shared/vaultNames'
import { isLiteSourceName, type LiteBatchState } from '../../../shared/liteCopy'
import { formatBytes, formatCount, formatDateTime } from '../format'
import { errorMessage, useAction } from '../useAction'
import { useLive } from '../useLive'
import { ExtractDialog } from './ExtractDialog'
import { FOLDER_GONE_NOTE } from './jobView'
import { MOVE_SEEN_IN_TRANSFERS, jobStopText, runningJob, stoppedChoiceLine, stoppedMoveLine } from './jobView'
import {
  Button,
  Empty,
  ErrorText,
  IconButton,
  Loading,
  OkText,
  ProgressBar,
  Screen,
  SetupRequired,
  Spinner,
  StatusUnavailable,
  VirtualList,
  cx
} from '../ui'
import { Icon } from '../icons'
import { ClashDialog, DeleteDialog, ManyDeleteDialog, NewFolderBox, MoveDialog, RenameDialog } from './BrowserDialogs'
import {
  folderPreviewMark,
  folderWheel,
  itemsLabel,
  listFocusAction,
  listScrollTarget,
  partialMoveLine,
  previewEntries,
  previewBox,
  previewPlace,
  previewShown,
  rowHeightFor,
  scrollToShow,
  folderLabel,
  selectionSummary,
  thumbCss,
  thumbKey
} from './browserView'
import { useThumbnails } from './useThumbnails'
import { HoverPreview, decodedSize } from './hoverPreview'
import { ThumbProgressLine } from './ThumbProgressLine'
import { receivedFolder, useDownloadMarks, useFavoriteInfo, useFavorites, useFolderPreviews, useRecentSearches } from './useVaultExtras'
import { useDriveLetter } from '../useDriveLetter'
import { EntryIcon, ThumbArt } from './EntryArt'
import { FavNameDialog, FavRemoveDialog } from './FavoritesDialogs'
import PropertiesDialog from './PropertiesDialog'
import { makeSubject, type PropsSubject } from './propertiesView'
import {
  FAV_DELETE_FOLDER,
  FAV_EMPTY,
  FAV_FOLDER_EMPTY,
  FAV_MISSING,
  FAV_REMOVE,
  FAV_ROOT_NAME,
  favCountLine,
  favCrumbs,
  favDropHint,
  favFolderId,
  favFolderIds,
  favFolderPath,
  favMoveButton,
  favParent,
  favPaths,
  favPicked,
  favRows,
  favTargets,
  favTileNeeds,
  favTilePictures,
  favTileSources,
  removeQuestion,
  starButton,
  starState,
  targetFolder,
  type FavRow
} from './favoritesView'
import type { VaultView } from '../nav'
import { setUiPrefs, useUiPrefs } from '../uiPrefs'
import { BrowserGrid, GridTile } from './BrowserGrid'
import { GroupedView } from './GroupedView'
import { GRID_PAD_X, GRID_PAD_Y, GROUP_HEAD_GRID_PX, GROUP_HEAD_LIST_EXTRA_PX, TILE_GAP, tileBox } from './gridLayout'
import {
  GROUP_BUTTON,
  groupEntries,
  groupFromMenu,
  layoutMemo,
  groupMenu,
  groupTitle,
  itemBand,
  rectLines,
  shownItems,
  stepLines,
  toggleFold,
  unfoldFor,
  type GroupLayout,
  type Grouping
} from './groupView'
import { recentKey } from '../../../shared/recentSearches'
import { useRectSelect } from './useRectSelect'
import { ICON_SIZE_PX, LIST_FONT_PX, previewBucket, previewCssOf, type ViewMode } from '../../../shared/uiPrefs'
import {
  BarSep,
  CommandButton,
  CrumbTrail,
  Crumbs,
  ListHeader,
  NavButtons,
  Notes,
  PendingDeletes,
  SearchField,
  StatusLine,
  TransferNote,
  ViewSwitch,
  type CrumbPart,
  type DropProps,
  type Pending
} from './VaultBars'
import {
  LITE_PAUSE_BUTTON,
  LITE_RESUME_BUTTON,
  LITE_STOP_BUTTON,
  liteBatchActive,
  liteBatchCurrentLine,
  liteBatchFailureLines,
  liteBatchPercent,
  liteBatchStatusLine
} from './liteCopyView'
import {
  RECEIVED,
  REVEAL,
  favMenuFor,
  favMoveMenu,
  keyAction,
  menuChoice,
  menuFor,
  receivedTitle,
  revealOfMenu,
  revealTitle,
  shellBusyText,
  uploadMenu,
  type MenuAction,
  type MenuContext
} from './browserMenu'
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
  deleteFailedText,
  deleteNotes,
  deletedToastText,
  needsConfirm,
  shouldReload,
  undoTooLateText,
  undoableIds,
  undoneText,
  withoutId,
  withoutPending,
  type DeleteInfo
} from './vaultView'
import UndoToast from './UndoToast'
import { noteClosable } from './noteView'
import RecycleBinScreen from './RecycleBinScreen'
import HiddenScreen from './HiddenScreen'
import { HIDDEN_STATE_LOCKED, hidLine, underHidden } from './hiddenView'
import { BIN_TITLE } from './recycleBinView'
import {
  arrivalStep,
  canHome,
  dropHidden,
  goHome,
  keepLeft,
  keptArrival,
  matchPicks,
  mayTakeFocus,
  placeKey,
  restoreScroll,
  upStep,
  type Arrival,
  type PlaceKeep,
  goBack,
  goForward,
  isGoneError,
  leaveGone,
  navAllowed,
  navKey,
  navMouse,
  placePath,
  replaceHere,
  startHistory,
  upTarget,
  visit,
  visitFavorites,
  type History,
  type NavMove,
  type Place
} from './folderHistory'
import {
  NOTHING_FOUND,
  SEARCHING,
  SEARCH_DELAY_MS,
  answerFor,
  drawsTiles,
  folderOnlyLine,
  foundLine,
  leaveSearch,
  resultTarget,
  resultTileTitle,
  SCOPE_GONE,
  scopeChip,
  searchUnder,
  searchWhole,
  shownResults,
  tooManyLine,
  typeInSearch,
  wantsThumbs,
  type Answer,
  ITEM_GONE,
  NONE_LANDED,
  SOME_GONE,
  locateTarget
} from './searchView'
import {
  DRAG_TYPE,
  MOVED_UNDO_MS,
  UNDOING,
  UNDO_BUTTON,
  dragAllowed,
  draggedPaths,
  draggedSet,
  dropHint,
  dropVerdict,
  edgeScrollStep,
  ghostMark,
  ghostView,
  isAppDrag,
  isFileDrag,
  movedItems,
  movedLine,
  movingLine,
  runUndo,
  searchClosed,
  undoLine,
  undoPlan
} from './dragView'
import { choiceLine, choiceProgressLine } from './moveChoiceView'
import { DragGhost, type DragGhostHandle, type GhostShown } from './DragGhost'
import { DIR_LABEL, SORT_BUTTON, SORT_LABEL, nextSort, searchSortStep, shownOrder, sortEntries, sortFromMenu, sortMenu, typeLabel, type Sort } from './sortView'
import { useSearchStatus } from '../searchStatus'
import { useConnection } from './ConnectionLine'
import { UPLOAD_HINT_SHORT, dropText, uploadHintText } from './connectionView'

type Props = {
  status: SetupStatus | null
  statusError: string | null
  goSetup: () => void
  /** True while this screen is the one on display. Its dialogs exist only then (see Modal). */
  active: boolean
  /** Applies the transfer state an enqueue returns. */
  setTransfers: (s: TransferState) => void
  goTransfers: () => void
  /** The transfer queue and what X: is doing, owned by the window: a finished upload makes the browser read its folder again. */
  transfers: TransferState | null
  xdrive: XDriveState | null
  /**
   * What the side menu asks this screen to show: the folders ('files') or the favourites; `n` counts the asks (0: none
   * yet), so that the same one asked again is done again.
   */
  view: { want: VaultView; n: number; folder?: string; select?: string[]; noneLanded?: true }
  /** Told whenever what the screen shows changes, so that the side menu marks the right entry. */
  onView: (view: VaultView) => void
}

/** v13.11: whether the list on display already is the place's own when a step lands there (its folder is not read again). */
function armedAt(before: Place, after: Place): boolean {
  return after.kind !== 'folder' || placePath(before) === after.path
}

/** v13.11: a step that lands on the folder view as it was left (Esc out of a search): its scroll and item. */
function restoreFolder(before: History, after: History): Arrival | null {
  return after.here.kind === 'folder' ? keptArrival(after.here, armedAt(before.here, after.here)) : null
}

/** Review M1: the search box emptied: the folder comes back as it was left, but the focus stays in the box. */
function restoreFolderQuietly(before: History, after: History): Arrival | null {
  return after.here.kind === 'folder' ? keptArrival(after.here, armedAt(before.here, after.here), 'keep') : null
}

/**
 * v13.8 / v13.11: 앱에서 열기 of a transfer row: the folder (a step like any other), with what the row put there to be
 * selected once it is read again (it may hold what was just put there).
 */
function askedVisit(
  h: History,
  folder: string,
  select: readonly string[],
  keep: PlaceKeep | null,
  noneLanded = false
): { history: History; arrival: Arrival | null } {
  const history = keepLeft(h, visit(h, { kind: 'folder', path: folder }), keep)
  const same = placePath(h.here) === folder
  const arrival: Arrival | null =
    select.length === 0 && !noneLanded
      ? null
      : {
          key: placeKey({ kind: 'folder', path: folder }),
          picks: [...select],
          scroll: null,
          say: select.length === 0 ? 'none' : 'some',
          focus: 'take',
          armed: same,
          ...(same ? { reload: true } : {})
        }
  return { history, arrival }
}

const getHidden = (): Promise<HiddenState> => call('hidden:get')
const getLiteBatch = (): Promise<LiteBatchState> => call('lite:batchGet')

/**
 * v13.24: the lightweight copy batch under the vault list (the settings card's state, through 'lite:batch'): while it
 * runs the progress, the counts with skip reasons, the current videos and [일시정지]/[계속]/[중지]; when it ended the
 * result (with [닫기]), or the reason it could not start.
 */
function LiteBatchNote({
  state,
  closedAt,
  pauseBusy,
  resumeBusy,
  stopBusy,
  onClose,
  onPause,
  onResume,
  onStop
}: {
  state: LiteBatchState
  closedAt: number | null
  pauseBusy: boolean
  resumeBusy: boolean
  stopBusy: boolean
  onClose: () => void
  onPause: () => void
  onResume: () => void
  onStop: () => void
}) {
  if (state.phase === 'idle') return null
  const active = liteBatchActive(state)
  if (!active && state.endedAt !== null && state.endedAt === closedAt) return null
  if (!active) {
    return (
      <div className="lite-batch-note" role="status">
        <div className="row lite-batch-ended">
          {state.phase === 'failed' ? (
            <ErrorText>{liteBatchStatusLine(state)}</ErrorText>
          ) : (
            <OkText>{liteBatchStatusLine(state)}</OkText>
          )}
          <Button small onClick={onClose}>
            닫기
          </Button>
        </div>
      </div>
    )
  }
  const failure = liteBatchFailureLines(state).slice(-1)[0]
  return (
    <div className="lite-batch-note" role="status">
      <div className="lite-batch-progress">
        <ProgressBar
          value={liteBatchPercent(state)}
          indeterminate={state.phase === 'scanning' || state.phase === 'pausing' || state.phase === 'stopping'}
          label="경량 사본 진행률"
        />
        <p className="lite-batch-status">{liteBatchStatusLine(state)}</p>
        {liteBatchCurrentLine(state) !== '' && <p className="muted small">{liteBatchCurrentLine(state)}</p>}
        {failure !== undefined && <p className="muted small">최근 실패: {failure}</p>}
      </div>
      <div className="row">
        {(state.phase === 'scanning' || state.phase === 'running') && (
          <Button small busy={pauseBusy} onClick={onPause}>
            {LITE_PAUSE_BUTTON}
          </Button>
        )}
        {state.phase === 'paused' && (
          <Button small variant="primary" busy={resumeBusy} onClick={onResume}>
            {LITE_RESUME_BUTTON}
          </Button>
        )}
        <Button small busy={stopBusy} disabled={state.phase === 'stopping'} onClick={onStop}>
          {LITE_STOP_BUTTON}
        </Button>
      </div>
    </div>
  )
}

export default function VaultScreen({
  status,
  statusError,
  goSetup,
  active,
  setTransfers,
  goTransfers,
  transfers,
  xdrive,
  view,
  onView
}: Props) {
  const { listFont } = useUiPrefs()
  // The favourites of this PC (v13 A6): the screen shows them as a place of its own, beside the folders.
  const { favorites, error: favError } = useFavorites()
  // Where the browser is, with the places before and after it; the bin starts at the folder and sends it back to
  // a folder of its own.
  const [history, setHistory] = useState<History>(() => startHistory(''))
  const path = placePath(history.here)
  // The view that takes the folders' place: the bin or the hidden files (null: the folders or the favourites).
  const [over, setOver] = useState<'bin' | 'hidden' | null>(null)
  // The hidden files: main sends their paths only while they are unlocked.
  const hiddenLive = useLive('hidden:changed', getHidden)
  const setHiddenState = hiddenLive.set
  const unlocked = hiddenLive.state?.unlocked === true
  const hiddenPaths = useMemo(() => (hiddenLive.state?.items ?? []).map((i) => i.path), [hiddenLive.state])
  // A hidden folder (or one inside it, or a search from there) is on display.
  const inHidden = unlocked && over === null && history.here.kind !== 'favorites' && underHidden(path, hiddenPaths)
  /** Takes the places inside `paths` out of the history. */
  const forgetHidden = useCallback((paths: readonly string[]): void => setHistory((h) => dropHidden(h, (p) => underHidden(p, paths))), [])
  // The paths known while unlocked, until the lock has taken them out of the history; whether the browser showed any.
  const knownHidden = useRef<readonly string[]>([])
  const wasInHidden = useRef(false)
  // Counts the browsers: after a lock a new one takes the place of the one that showed hidden names (its list, preview,
  // dialogs, selection and notes go with it).
  const [browserRun, setBrowserRun] = useState(0)
  // Before the next paint: nothing of a hidden folder is drawn once it is locked.
  useLayoutEffect(() => {
    if (unlocked) {
      knownHidden.current = hiddenPaths
      if (inHidden) wasInHidden.current = true
      return
    }
    if (knownHidden.current.length > 0) forgetHidden(knownHidden.current)
    knownHidden.current = []
    if (wasInHidden.current) setBrowserRun((n) => n + 1)
    wasInHidden.current = false
  }, [unlocked, hiddenPaths, inHidden, forgetHidden])
  // Neither the hidden files nor a hidden folder on display (also when Windows Hello answers after the user has left): locked.
  const hiddenShown = active && (over === 'hidden' || inHidden)
  useEffect(() => {
    if (!unlocked || hiddenShown) return
    setHiddenState(HIDDEN_STATE_LOCKED)
    call('hidden:lock').then(setHiddenState, () => undefined)
  }, [unlocked, hiddenShown, setHiddenState])
  // Another screen took over: coming back shows the folders.
  useEffect(() => {
    if (!active) setOver((o) => (o === 'hidden' ? null : o))
  }, [active])
  // v13.11: how the place on display is left (the list's scroll, the item opened from it): asked of the browser at each
  // step, kept with that place in the history. And what is selected once the place a step goes to is shown.
  const keepOf = useRef<() => PlaceKeep | null>(() => null)
  const arrivalRef = useRef<Arrival | null>(null)
  /**
   * One step through the places: the place left keeps how it was left (keepLeft). `arrive`: what to select at the place
   * the step goes to (null: nothing, a fresh place). Only a step that changes the place does either.
   */
  const go = useCallback((step: (h: History) => History, arrive?: (before: History, after: History) => Arrival | null): void => {
    const keep = keepOf.current()
    setHistory((h) => {
      const next = step(h)
      if (next === h) return h
      const out = keepLeft(h, next, keep)
      if (out.here !== h.here) arrivalRef.current = arrive?.(h, out) ?? null
      return out
    })
  }, [])
  const setPath = useCallback(
    (to: string, arrival?: Omit<Arrival, 'key' | 'armed' | 'focus'>): void =>
      go(
        (h) => visit(h, { kind: 'folder', path: to }),
        arrival === undefined ? undefined : (h, out) => ({ ...arrival, key: placeKey(out.here), focus: 'take', armed: placePath(h.here) === to })
      ),
    [go]
  )
  // v13.10 A: the folder whose chip was taken off before a search began (× or Backspace in the empty box): the search
  // started there goes over the whole vault. Another folder, or the start of a search, brings the chip back.
  const [chipDropped, setChipDropped] = useState<string | null>(null)
  const chipDroppedRef = useRef(chipDropped)
  chipDroppedRef.current = chipDropped
  useEffect(() => setChipDropped(null), [path])
  const nav = useMemo(
    () => ({
      canBack: history.back.length > 0 || inHidden,
      canForward: history.forward.length > 0,
      canUp: history.here.kind === 'favorites' ? favParent(favorites, history.here.folderId) !== undefined : upTarget(history.here) !== null,
      canHome: canHome(history.here),
      here: history.here,
      chipDropped,
      // The favourites: their top (null) or one of their folders.
      favorites: (folderId: string | null): void => go((h) => visitFavorites(h, folderId)),
      // The search box: the text it holds now (an empty one ends the search), and leaving the search (Esc, [새 폴더]).
      // v13.11: back at the folder the search started from, that folder is shown as it was left.
      type: (text: string): void => {
        const dropped = chipDroppedRef.current
        go((h) => typeInSearch(h, text, dropped !== null && dropped === placePath(h.here)), restoreFolderQuietly)
        if (text.trim() !== '') setChipDropped(null)
      },
      leave: (): void => go((h) => leaveSearch(h), restoreFolder),
      // v13.10 A: the chip's ×: during a search the same query over the whole vault; before one, no chip in this folder.
      dropChip: (): void => {
        if (history.here.kind === 'search') setHistory((h) => searchWhole(h))
        else if (history.here.kind === 'folder') setChipDropped(history.here.path)
      },
      // v13.11: Back and Forward show the place as it was left; Up selects the folder just left; Home is a fresh place.
      move: (m: NavMove): void => {
        // Back or Up out of a hidden folder: the hidden files it was opened from.
        if (inHidden && (m === 'back' || m === 'up')) {
          const to = (m === 'back' ? goBack(history) : upStep(history)?.history)?.here
          if (to === undefined || to.kind === 'favorites' || !underHidden(placePath(to), hiddenPaths)) {
            forgetHidden(hiddenPaths)
            setOver('hidden')
            return
          }
        }
        if (m === 'back' || m === 'forward') {
          go((h) => (m === 'back' ? goBack(h) : goForward(h)) ?? h, (h, out) => keptArrival(out.here, armedAt(h.here, out.here)))
          return
        }
        if (m === 'home') {
          go(goHome)
          return
        }
        go(
          (h) => {
            if (h.here.kind === 'favorites') {
              const parent = favParent(favorites, h.here.folderId)
              return parent === undefined ? h : visitFavorites(h, parent)
            }
            return upStep(h)?.history ?? h
          },
          (h, out) => {
            const pick = h.here.kind === 'favorites' ? (h.here.folderId === null ? null : favFolderPath(h.here.folderId)) : upStep(h)?.pick ?? null
            if (pick === null) return null
            return { key: placeKey(out.here), picks: [pick], scroll: null, say: null, focus: 'take', armed: armedAt(h.here, out.here) }
          }
        )
      },
      // The folder `gone` no longer exists: it leaves the history and the place becomes the nearest folder above it.
      gone: (gone: string): void => go((h) => leaveGone(h, gone))
    }),
    [history, favorites, chipDropped, go, inHidden, hiddenPaths, forgetHidden]
  )
  // A folder of the favourites that was deleted while it is on display (or is gone back to): their top takes its place.
  useEffect(() => {
    const here = history.here
    if (here.kind !== 'favorites' || here.folderId === null) return
    const id = here.folderId
    if (favorites.folders.some((x) => x.id === id)) return
    setHistory((h) => (h.here.kind === 'favorites' && h.here.folderId === id ? replaceHere(h, { ...h.here, folderId: null }) : h))
  }, [history.here, favorites])
  // The side menu marks what is on display.
  const shownView: VaultView = over ?? (inHidden ? 'hidden' : history.here.kind === 'favorites' ? 'favorites' : 'files')
  useEffect(() => onView(shownView), [shownView, onView])
  // Whether the bin can be used (null while it is being asked).
  const [trashStatus, setTrashStatus] = useState<TrashStatus | null>(null)
  // The side menu asked for the folders, the favourites, the hidden files or the bin: a view over the folders gives way.
  // v13.8: a folder asked for before the vault status arrived waits here until the screen can show it (one value; a later
  // ask of any kind replaces or drops it, so it never overrides where the user went themself).
  const pendingFolder = useRef<string | null>(null)
  // v13.11: what that row put into the folder, to be selected there.
  const pendingSelect = useRef<string[]>([])
  const pendingNone = useRef(false)
  // The folder the last ask went to, until the user goes elsewhere: if it turns out to be gone the screen says so once.
  const askedFolderRef = useRef<string | null>(null)
  const goneNoteRef = useRef(false)
  useEffect(() => {
    if (view.n === 0) return
    pendingFolder.current = view.want === 'files' && view.folder !== undefined && status?.hasVault !== true ? view.folder : null
    pendingSelect.current = pendingFolder.current !== null ? (view.select ?? []) : []
    pendingNone.current = pendingFolder.current !== null && view.noneLanded === true
    // Asked for anything while inside a hidden folder: the folders behind it start at the top.
    forgetHidden(knownHidden.current)
    if (view.want === 'bin' || view.want === 'hidden') {
      setOver(view.want)
      return
    }
    const keep = inHidden ? null : keepOf.current()
    setHistory((h) => {
      // v13.8: asked for one folder (a transfer row's 앱에서 열기): the folders view, at that folder.
      if (view.want === 'files' && view.folder !== undefined) {
        askedFolderRef.current = view.folder
        if (pendingFolder.current !== null) return h
        const r = askedVisit(h, view.folder, view.select ?? [], keep, view.noneLanded === true)
        arrivalRef.current = r.arrival
        return r.history
      }
      askedFolderRef.current = null
      arrivalRef.current = null
      if (view.want === 'favorites') return h.here.kind === 'favorites' ? h : keepLeft(h, visitFavorites(h, null), keep)
      return h.here.kind === 'favorites' ? keepLeft(h, visit(h, { kind: 'folder', path: h.here.from }), keep) : h
    })
    setOver(null)
    // Only a new ask does this: `view.want` changes with `view.n`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.n])
  const hasVault = status?.hasVault === true
  useEffect(() => {
    if (!hasVault) {
      // No vault (yet, or any more): one set up again opens at its top in the ordinary view, with nothing of this one.
      setHistory(startHistory(''))
      setOver(null)
      setTrashStatus(null)
      return
    }
    // The folder asked for before the vault was known (앱에서 열기 in the first moments).
    if (pendingFolder.current !== null) {
      const want = pendingFolder.current
      const select = pendingSelect.current
      const none = pendingNone.current
      pendingFolder.current = null
      pendingSelect.current = []
      pendingNone.current = false
      askedFolderRef.current = want
      const keep = keepOf.current()
      setHistory((h) => {
        const r = askedVisit(h, want, select, keep, none)
        arrivalRef.current = r.arrival
        return r.history
      })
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
  }, [hasVault])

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
        {/* Hidden, not taken away, while the bin (or the hidden files) is shown: its pending deletes and notices stay. Shown again it
            reads its folder anew: the one the bin sends it to, and the same one too (it becomes active again). */}
        <Browser
          key={browserRun}
          refocus={browserRun > 0}
          inHidden={inHidden}
          onHid={forgetHidden}
          hidden={over !== null}
          path={path}
          setPath={setPath}
          nav={nav}
          trashStatus={trashStatus}
          onOpenTrash={() => setOver('bin')}
          setTransfers={setTransfers}
          goTransfers={goTransfers}
          active={active && over === null}
          megaConnected={status.hasSource}
          winfspInstalled={status.winfspInstalled}
          transfers={transfers}
          xdrive={xdrive}
          favorites={favorites}
          favError={favError}
          askedFolderRef={askedFolderRef}
          goneNoteRef={goneNoteRef}
          keepOf={keepOf}
          arrivalRef={arrivalRef}
        />
        {over === 'bin' && <RecycleBinScreen active={active} onClose={() => setOver(null)} />}
        {over === 'hidden' && (
          <HiddenScreen
            active={active}
            live={hiddenLive}
            onOpenFolder={(folder) => {
              setOver(null)
              // Nothing to pick there: the list takes the keyboard focus.
              setPath(folder, { picks: [], scroll: null, say: null })
            }}
            onClose={() => setOver(null)}
          />
        )}
      </>
    )
  }

  // With a vault the screen is the folder area alone, filling the window: no title (the menu and the path say where
  // this is), no card around it. The list font and the row height it gives are for both lists (the vault's and the
  // bin's).
  if (status?.hasVault === true) {
    const fontPx = LIST_FONT_PX[listFont]
    const rowPx = rowHeightFor(fontPx as 13 | 14 | 16)
    return (
      <div
        className="vault-screen"
        style={{ '--list-font': `${fontPx}px`, '--row-h': `${rowPx}px`, '--row-icon': `${rowPx - 10}px` } as CSSProperties}
      >
        {body}
      </div>
    )
  }
  return (
    <Screen title="보관함" lead="Google Drive에 있는 암호화 보관함을 열어 보고, 파일을 올리거나 내려받습니다.">
      {body}
    </Screen>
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

/** `preparing` while several items are checked for deletion (no single path). */
const MANY_DELETE = '\0many'

// A drag over the window: files out of Explorer (an upload), or rows of the list itself (a move).
const hasFiles = (e: DragEvent): boolean => isFileDrag(Array.from(e.dataTransfer.types))
const ownDrag = (e: DragEvent): boolean => isAppDrag(Array.from(e.dataTransfer.types))

/**
 * What a drop of dragged rows is doing, and what it left on the status line: the move running (`done` of `total`
 * items), the line that says what went where with [되돌리기] (`moved`: by the paths they had, `target`: where they
 * went), the undo running, and the line that says it went back. `noted`: what a move with a choice (keep both /
 * merge, v13.1) did, from a drop or the move dialog; it has no [되돌리기].
 */
type DragMove =
  | { phase: 'busy'; done: number; total: number; moved?: number; sent?: true }
  | { phase: 'done'; text: string; moved: VaultItem[]; target: string }
  | { phase: 'undoing' }
  | { phase: 'undone'; text: string }
  | { phase: 'noted'; text: string }

const settled = (d: DragMove | null): boolean => d !== null && (d.phase === 'done' || d.phase === 'undone' || d.phase === 'noted')

/** Why the folder on display may have to be read again, gathered until the next read. */
type Reasons = { changed: string[]; becameActive: boolean; focusRegained: boolean }
const NO_REASONS: Reasons = { changed: [], becameActive: false, focusRegained: false }
/** No entries: the folder list is not on display (a search, the favourites). */
const NO_ROWS: readonly DirEntry[] = []
/** v13.10 B: no group folded. */
const NO_FOLDS: ReadonlySet<string> = new Set()

/** The latest delete the user asked for (the ids that one call added), and the answer to its undo while that shows. */
type LastDelete = { ids: string[]; names: string[]; result: string | null }

/** How long the result of an undo stays on the toast. */
const UNDO_RESULT_MS = 2000

/** The delete the confirmation dialog asks about; `info` is already known for a file. */
type Confirming = { entry: DirEntry; info?: DeleteInfo }

type BrowserProps = {
  /** v13.8: the folder 앱에서 열기 asked for, and whether the next folder change says it was gone (owned by the vault screen). */
  askedFolderRef: MutableRefObject<string | null>
  goneNoteRef: MutableRefObject<boolean>
  /** v13.11: how the place on display is left (set here, asked by the vault screen at each step); what to select once a place is shown. */
  keepOf: MutableRefObject<() => PlaceKeep | null>
  arrivalRef: MutableRefObject<Arrival | null>
  /** True while the bin or the hidden files take its place. */
  hidden: boolean
  /** A new browser after a lock: it takes the keyboard focus the old one had. */
  refocus: boolean
  /** A hidden folder is on display: what is in it is hidden already. */
  inHidden: boolean
  /** Told the paths just hidden: places inside them leave the history. */
  onHid: (paths: readonly string[]) => void
  /** The folder on display, owned by the vault screen so that the bin can send the browser to a folder. */
  path: string
  /** v13.11: `arrival` — what to select there once it is read. */
  setPath: (path: string, arrival?: Omit<Arrival, 'key' | 'armed' | 'focus'>) => void
  /** Back, forward and up through the places visited, and what is possible now. */
  nav: {
    canBack: boolean
    canForward: boolean
    canUp: boolean
    /** v13.11: [⌂] can be used (not at the vault's top). */
    canHome: boolean
    /** A search place shows results over `path`, the folder it started from. */
    here: Place
    type: (text: string) => void
    leave: () => void
    move: (m: NavMove) => void
    gone: (path: string) => void
    favorites: (folderId: string | null) => void
    /** v13.10 A: the folder whose search chip was taken off before a search (null: none), and the chip's ×. */
    chipDropped: string | null
    dropChip: () => void
  }
  /** Whether the bin can be used; null while it is being asked (nothing is shown then). */
  trashStatus: TrashStatus | null
  onOpenTrash: () => void
  setTransfers: (s: TransferState) => void
  goTransfers: () => void
  active: boolean
  /** MEGA is connected: what is deleted here may come back with the next recheck of new files. */
  megaConnected: boolean
  /** Without WinFsp the drive letter can not be connected (the connection on the command row says so). */
  winfspInstalled: boolean
  transfers: TransferState | null
  xdrive: XDriveState | null
  favorites: Favorites
  /** Why the favourites could not be read, if they could not. */
  favError: string | null
}

/** The way to the place of the favourites on display; each folder of it takes rows dragged inside the favourites. */
function FavCrumbs(p: {
  favorites: Favorites
  folderId: string | null
  onGo: (folderId: string | null) => void
  dropOn: (folderId: string | null) => DropProps
  dropAt: string | null
}) {
  const trail = favCrumbs(p.favorites, p.folderId) ?? [{ id: null, name: FAV_ROOT_NAME }]
  const parts: CrumbPart[] = trail.map((t, i) => ({
    key: t.id ?? '',
    name: t.name,
    label: trail
      .slice(0, i + 1)
      .map((x) => x.name)
      .join(' › '),
    go: () => p.onGo(t.id),
    drop: p.dropOn(t.id),
    dropping: p.dropAt === favFolderPath(t.id ?? '')
  }))
  return <CrumbTrail parts={parts} />
}

function Browser({
  hidden,
  refocus,
  inHidden,
  onHid,
  path,
  setPath,
  nav,
  trashStatus,
  onOpenTrash,
  setTransfers,
  goTransfers,
  active,
  megaConnected,
  winfspInstalled,
  transfers,
  xdrive,
  favorites,
  favError,
  askedFolderRef,
  goneNoteRef,
  keepOf,
  arrivalRef
}: BrowserProps) {
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  // The gone-folder line was just set by the path effect (read once by the closed-search effect after it).
  const goneNoteShown = useRef(false)
  // Counts the reads somebody asked for (another folder, [새로 고침], after a change): the pictures on folder tiles are asked again.
  const [reads, setReads] = useState(0)
  // The favourites view: the name box of a folder of its own, and the question before folders that hold something go.
  const [favNaming, setFavNaming] = useState<{ parentId: string | null; rename?: { id: string; name: string } } | null>(null)
  const [favRemoving, setFavRemoving] = useState<{ title: string; lines: string[]; folderIds: string[]; paths: string[] } | null>(null)
  const [download, setDownload] = useState<DownloadNote | null>(null)
  const [upload, setUpload] = useState<UploadNote | null>(null)
  // v13.11: counts the transfer notes shown (each new one is drawn anew: its time starts again); a new one replaces
  // the other kind's that only told what was done.
  const [noteSeq, setNoteSeq] = useState(0)
  const noteDownload = (d: DownloadNote): void => {
    setDownload(d)
    if (noteClosable(d.phase)) {
      setNoteSeq((n) => n + 1)
      setUpload((u) => (u !== null && noteClosable(u.phase) ? null : u))
    }
  }
  const noteUpload = (u: UploadNote): void => {
    setUpload(u)
    if (noteClosable(u.phase)) {
      setNoteSeq((n) => n + 1)
      setDownload((d) => (d !== null && noteClosable(d.phase) ? null : d))
    }
  }
  const [dragging, setDragging] = useState(false)
  const request = useRef(0)
  // The read whose answer is awaited: `auto` when the screen started it by itself (see load).
  const reading = useRef<{ id: number; auto: boolean } | null>(null)
  const dragDepth = useRef(0)
  // The drive-letter connection: its line sits at the right end of the command row.
  const connection = useConnection({ winfspInstalled, active, driveMounted: xdrive?.mounted })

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
  const [manyDelete, setManyDelete] = useState<{ items: DirEntry[]; trash: boolean; hiddenInside: number } | null>(null)
  const [picking, setPicking] = useState(false)
  // v13.5 P: the properties window, with the thumbnail the list held for its item.
  // v13.7: the picked archives of the window `압축 풀기`.
  const [extracting, setExtracting] = useState<VaultItem[] | null>(null)
  const [propsOpen, setPropsOpen] = useState<{ subject: PropsSubject; thumb: string | null } | null>(null)
  // v13.5 R3: what has been handed to Windows and has not answered yet ('reveal:<path>', 'folder:<path>', 'open:<path>'): the
  // status line says so and a second click on the same item does nothing meanwhile.
  const [shellBusy, setShellBusy] = useState<readonly string[]>([])
  const shellKeys = useRef<Set<string>>(new Set())
  // Why a file did not open, and what a partial move left behind; both go with the next open, move or folder change.
  const [openError, setOpenError] = useState<string | null>(null)
  const [moveNote, setMoveNote] = useState<string | null>(null)
  // What a direct lightweight copy (or its removal) or 숨기기 is doing or has done: news, not an error.
  const [liteNote, setLiteNote] = useState<string | null>(null)
  // v13.24: the lightweight copy batch (the same 'lite:batch' state the settings card shows), so a batch started from
  // the right-click menu says how far it is here and can be paused or stopped without leaving the vault.
  const lite = useLive('lite:batch', getLiteBatch)
  const litePause = useAction(async () => lite.set(await call('lite:batchPause')))
  const liteResume = useAction(async () => lite.set(await call('lite:batchResume')))
  const liteStop = useAction(async () => lite.set(await call('lite:batchStop')))
  // The ended result the user closed (its endedAt), so it does not stay under the list.
  const [liteClosedAt, setLiteClosedAt] = useState<number | null>(null)
  // Rows dragged inside the list: what is dragged now (kept here; the drag itself carries only its type), the folder
  // they are over when they may be dropped there, and what the last drop is doing or left to say.
  const appDrag = useRef<DirEntry[] | null>(null)
  // What the drag hands the browser as its picture: nothing (the ghost is drawn in the page, v12.4).
  const dragBlank = useRef<HTMLElement | null>(null)
  // The ghost beside the mouse and the rows that fade while they are dragged.
  const [ghost, setGhost] = useState<(GhostShown & { paths: ReadonlySet<string> }) | null>(null)
  const ghostRef = useRef<DragGhostHandle>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const [dragMove, setDragMove] = useState<DragMove | null>(null)
  // v13.1: a drop whose items meet names the target has, while the question about them is open.
  const [dropClash, setDropClash] = useState<{ items: DirEntry[]; target: string; clashes: MoveClash[] } | null>(null)
  const moveRunning = useRef(false)
  const menuOpen = useRef(false)
  // v13.21: the latest right-click that may show [경량 사본 지우기]: an older answer of 'vault:liteCopies' is dropped.
  const menuCheckSeq = useRef(0)
  // v13.11: the row a menu was opened over (its [보관함 위치로 이동] acts on that one even with several picked).
  const menuOver = useRef<DirEntry | null>(null)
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
  useEffect(() => {
    if (refocus && active && document.activeElement === document.body) listBox.current?.focus({ preventScroll: true })
    // Only as it takes the old one's place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // For the timers and listeners below, which outlive a render.
  const shown = useRef({ path, active })
  useEffect(() => {
    shown.current = { path, active }
  })
  const navRef = useRef(nav)
  useEffect(() => {
    navRef.current = nav
  })
  const lastLoadedAt = useRef(0)
  const reasons = useRef<Reasons>(NO_REASONS)
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * `quiet`: the list on display stays until the answer replaces it (a read the screen starts by itself, or the one
   * after a new folder, rename or move). `auto`: nobody is waiting for this read (see `consider`).
   */
  const load = useCallback(async (target: string, quiet = false, auto = false) => {
    // Only the answer to the most recent request may update the list.
    const mine = ++request.current
    reading.current = { id: mine, auto }
    // A read covers every reason gathered before it.
    lastLoadedAt.current = Date.now()
    reasons.current = NO_REASONS
    if (!auto) setReads((n) => n + 1)
    if (!quiet) setListing({ status: 'loading' })
    try {
      const list = await call('fs:list', { remote: 'vault', path: target }).finally(() => {
        if (reading.current?.id === mine) reading.current = null
      })
      if (mine !== request.current) return
      // As read: the order is given where the rows are made (`entries`), so a new choice needs no new read.
      setListing({ status: 'loaded', entries: list })
    } catch (e) {
      if (mine !== request.current) return
      // A folder that is gone (not the top): go to the nearest one above it instead of showing an error.
      if (target !== '' && isGoneError(errorMessage(e)) && shown.current.path === target) {
        // 앱에서 열기 asked for it: say once that the parent is shown instead (the path effect below shows it).
        if (askedFolderRef.current === target) goneNoteRef.current = true
        // v13.10 (sandbox pass 2, T5): a search kept inside that folder (gone back to with [뒤로]) says so too, once.
        if (navRef.current.here.kind === 'search') goneNoteRef.current = true
        navRef.current.gone(target)
        return
      }
      const error: Listing = { status: 'error', message: errorMessage(e) }
      // A read the screen started by itself never empties the list on display (spec 5.4): it stays as it is. Only
      // when there is no list (a read it superseded was still loading) does the error show.
      setListing((l) => (quiet && l.status === 'loaded' ? l : error))
    }
  }, [])

  useEffect(() => {
    void load(path)
  }, [path, load])

  // Hidden or shown on another PC: read again under the list on display (a screen not shown reads when it is shown again).
  useEffect(
    () =>
      subscribe('hidden:elsewhere', () => {
        setAgain((n) => n + 1)
        if (shown.current.active) void load(shown.current.path, true)
      }),
    [load]
  )

  // A new folder starts with nothing picked and nothing half-done.
  useEffect(() => {
    setSelection(NO_SELECTION)
    current.current = null
    setCreating(false)
    setRenaming(null)
    setMoving(null)
    setOpenError(null)
    setLiteNote(null)
    setMoveNote(goneNoteRef.current ? FOLDER_GONE_NOTE : null)
    // v13.10 (sandbox pass 3, T5): the same commit may also close a search (a gone search folder left for the one
    // above): the effect of a closed search below must not take this line away again.
    goneNoteShown.current = goneNoteRef.current
    goneNoteRef.current = false
    if (askedFolderRef.current !== null && askedFolderRef.current !== path) askedFolderRef.current = null
    // What a drop left on the status line goes too (a move still running keeps its line).
    setDragMove((d) => (settled(d) ? null : d))
    setDropAt(null)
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
    if (shouldReload({ path: folder, ...gathered, lastLoadedAt: lastLoadedAt.current, now })) void load(folder, true, true)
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
      // A read the screen started by itself before these deletes ended may still list them: its answer is dropped
      // (it would bring the deleted rows back until the next read), and the folder is asked for again below. A read
      // somebody is waiting for (the user's, or the one after a new folder, rename or move) is left alone.
      const stale = reading.current?.auto === true
      if (stale) {
        request.current++
        reading.current = null
      }
      // The pending list no longer hides them: take them out of the list on display until the new read replaces it.
      setListing((l) => (l.status === 'loaded' ? { ...l, entries: withoutPending(l.entries, done.map((o) => ({ path: o.path, isDir: false }))) } : l))
      // The deleted paths themselves: the folder on display changed if it holds one or lies inside it. A dropped read
      // is owed in any case.
      want({ changed: stale ? [...done.map((o) => o.path), shown.current.path] : done.map((o) => o.path) })
      // A search asks again: what was deleted is no longer in the index.
      setAgain((n) => n + 1)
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

  const ui = useUiPrefs()
  // v13.10 C: the recent searches, as main keeps them.
  const recent = useRecentSearches()
  // The order of the list: one choice, kept in the settings, the same in every folder.
  const sort = useMemo<Sort>(() => ({ key: ui.sortKey, dir: ui.sortDir }), [ui.sortKey, ui.sortDir])
  const entries = useMemo(
    () => (listing.status === 'loaded' ? sortEntries(withoutPending(listing.entries, pending.list), sort) : []),
    [listing, pending.list, sort]
  )

  // The search: the place is a search while its results replace the list. The answer is asked for 0.2 s after the text
  // stopped changing (`again` asks once more: a rename, move or delete, or the index changing); a late answer is dropped.
  const searching = nav.here.kind === 'search'
  const query = nav.here.kind === 'search' ? nav.here.query : ''
  // v13.10 A: the folder the search is kept inside ('' : the whole vault), fixed when the search began.
  const under = searchUnder(nav.here)
  // The favourites (v13 A6): their folders and registered items take the list's place, as the results of a search do.
  const fav = nav.here.kind === 'favorites'
  const favFolder = nav.here.kind === 'favorites' ? nav.here.folderId : null
  // The folder itself is on display (neither results nor the favourites).
  const folderView = !searching && !fav
  // Another place of the favourites starts with nothing picked.
  useEffect(() => {
    setSelection(NO_SELECTION)
    current.current = null
    setOpenError(null)
    setMoveNote(null)
    setDropAt(null)
  }, [fav, favFolder])
  const index = useSearchStatus().state
  const indexStamp = index === null ? '' : `${index.state}:${index.state === 'ready' ? index.builtAt : ''}`
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const searchRequest = useRef(0)
  useEffect(() => {
    const mine = ++searchRequest.current
    setSearchError(null)
    // An answer is kept with its query: it shows only while that query is on display (the same query asked again
    // keeps it until the new answer comes). An empty query or leaving the search forgets it.
    if (!searching || query.trim() === '') {
      setAnswer(null)
      return
    }
    const timer = setTimeout(() => {
      call('search:query', under === '' ? { query } : { query, under }).then(
        (r) => {
          if (mine === searchRequest.current) setAnswer({ query, under, result: r })
        },
        (e: unknown) => {
          if (mine === searchRequest.current) setSearchError(errorMessage(e))
        }
      )
    }, SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [searching, query, under, again, indexStamp])
  const found = useMemo(
    () => (searching ? shownResults(answerFor(answer, query, under), listing.status === 'loaded' ? entries : null, path, query) : null),
    [searching, answer, listing.status, entries, path, query, under]
  )
  // The answer to the query on display has not come yet (and has not failed): the list and the count say so. (An
  // answer without an index over a folder that could not be read never becomes a list: nothing is being found then.)
  const finding =
    searching && found === null && searchError === null && !(listing.status === 'error' && answerFor(answer, query, under) !== null)
  // Whether the order was changed during this search: until then the results stay in the order found.
  const [sortTouched, setSortTouched] = useState(false)
  useEffect(() => {
    setSortTouched((t) => searchSortStep(t, { searching, changed: false }))
  }, [searching])
  // What a delete that is waiting hides, hidden from the results too.
  const hits = useMemo(
    () => shownOrder(withoutPending(found?.hits ?? [], pending.list), sort, sortTouched),
    [found, pending.list, sort, sortTouched]
  )
  // Whether the list on display is in the chosen order (the column header marks it only then).
  const sortInUse = !searching || sortTouched
  // A failed save of the order shows its error instead of being lost.
  const saveSort = useAction(async (s: Sort) => setUiPrefs({ sortKey: s.key, sortDir: s.dir }))
  const changeSort = (next: Sort): void => {
    setSortTouched((t) => searchSortStep(t, { searching, changed: true }))
    if (next.key !== sort.key || next.dir !== sort.dir) void saveSort.run(next)
  }
  const foundTotal = found === null ? 0 : found.total - (found.hits.length - hits.length)
  // What the index knows of the registered items on display (size, date, whether they are still there): asked again
  // when the index or the vault changes.
  const registered = useMemo(() => registeredPaths(favorites), [favorites])
  const [vaultStamp, setVaultStamp] = useState(0)
  useEffect(() => subscribe('vault:changed', () => setVaultStamp((n) => n + 1)), [])
  // v13.5 F1: the tiles of favourites folders show pictures taken from what they hold. Which folders are in view is told
  // from the folder lines alone (they come first, in name order, and do not depend on the index's answer), so that the
  // pictures they need can be asked of the index together with the place's own items (at most 4 per folder in view).
  const tilesOn = fav && drawsTiles(ui.view) && ui.thumbnails && ui.folderPreviews
  const [range, setRange] = useState<[number, number]>([0, 0])
  const tileFolders = useMemo(
    () => (tilesOn ? favFolderIds(sortEntries(favRows(favorites, favFolder, null).filter((r) => r.fav === 'folder'), sort).slice(range[0], range[1])) : []),
    [tilesOn, favorites, favFolder, sort, range]
  )
  const tileNeeds = useMemo(() => favTileNeeds(favorites, tileFolders), [favorites, tileFolders])
  const favAsked = useMemo(
    () => (fav ? [...new Set([...favPaths(favorites, favFolder), ...tileNeeds.paths])] : null),
    [fav, favorites, favFolder, tileNeeds]
  )
  const favInfo = useFavoriteInfo(favAsked, `${indexStamp}:${index?.state === 'ready' ? index.count : ''}:${again}:${vaultStamp}`)
  const favList = useMemo(() => (fav ? sortEntries(favRows(favorites, favFolder, favInfo), sort) : []), [fav, favorites, favFolder, favInfo, sort])
  // The rows the place holds: the folder's entries, the results, or the favourites (in the list's order).
  const allRows: DirEntry[] = fav ? favList : searching ? hits : entries
  // v13.10 B: the grouping (분류) of the folder view and the results (not the favourites). The date groups are worked out
  // against the time the rows were last made. Folded groups are this place's own: another folder, place or key unfolds all.
  const grouping = useMemo<Grouping>(() => ({ key: ui.groupKey, dir: ui.groupDir }), [ui.groupKey, ui.groupDir])
  const groups = useMemo(() => (fav ? null : groupEntries(allRows, grouping, new Date())), [fav, allRows, grouping])
  const foldKey = `${searching ? 'search' : 'folder'}\n${path}\n${under}\n${grouping.key}`
  const [foldState, setFoldState] = useState<{ key: string; folded: ReadonlySet<string> }>({ key: '', folded: NO_FOLDS })
  const folded = foldState.key === foldKey ? foldState.folded : NO_FOLDS
  const onFold = useCallback(
    (id: string) => setFoldState((f) => ({ key: foldKey, folded: toggleFold(f.key === foldKey ? f.folded : NO_FOLDS, id) })),
    [foldKey]
  )
  // The rows the list shows, in the order shown: grouped, the folded groups' rows left out (they are not selected, not
  // reached by the keyboard or the rectangle, and Ctrl+A leaves them out).
  const listed: DirEntry[] = useMemo(() => (groups === null ? allRows : shownItems(groups, folded)), [groups, allRows, folded])
  // v13.10 A: the scope's folder is not in the vault any more — only when its own listing says so (a folder the index
  // does not know yet is not 'gone': its search says 찾은 것이 없습니다). Usually the gone read leaves the search at once
  // for the folder above, with FOLDER_GONE_NOTE (see load).
  const scopeGone = searching && under !== '' && listing.status === 'error' && isGoneError(listing.message)
  const foundNote = found === null ? null : scopeGone ? SCOPE_GONE : found.folderOnly ? folderOnlyLine(index) : tooManyLine(found.total)

  const order = useMemo(() => listed.map((e) => e.path), [listed])

  // Thumbnails of the rows in view, and the large one shown while the mouse rests on a row (`range`: see above).
  // The results follow the view like a folder (v12.2): tiles in the large-icon view, the results list otherwise.
  const iconView = drawsTiles(ui.view)
  // Result tiles have thumbnails; the rows of the results list never do.
  const thumbsOn = ui.thumbnails && (fav || wantsThumbs({ searching, tiles: iconView }))
  const mounted = xdrive?.mounted === true
  const inView = useMemo(() => listed.slice(range[0], range[1]), [listed, range])
  // The first pictures of the folders in view, for their tiles (v13 A5): large-icon view only, and only while X: is connected.
  // The registered folders inside favourites folders in view are asked for as if they were in view (their pictures fill the tile).
  const previewVisible = useMemo(
    () =>
      tileNeeds.folders.length === 0
        ? inView
        : [...inView, ...tileNeeds.folders.map((p): DirEntry => ({ name: p.slice(p.lastIndexOf('/') + 1), path: p, isDir: true, size: 0, modTime: '' }))],
    [inView, tileNeeds]
  )
  const folderPreviews = useFolderPreviews({
    visible: previewVisible,
    enabled: iconView && ui.thumbnails && ui.folderPreviews && !hidden && active && mounted,
    resetKey: `${path}\n${reads}\n${indexStamp}`
  })
  // The tiles' pictures: of vault folders as main answered, of favourites folders as favTilePictures puts them together.
  const previews = useMemo(() => {
    if (tileFolders.length === 0) return folderPreviews
    const next = new Map(folderPreviews)
    for (const id of tileFolders) next.set(favFolderPath(id), favTilePictures(favTileSources(favorites, id), favInfo, folderPreviews))
    return next
  }, [folderPreviews, tileFolders, favorites, favInfo])
  const visibleRows = useMemo(() => {
    if (!thumbsOn) return []
    // A favourite the index knows nothing of has no size or date to ask a thumbnail by.
    const rows = fav ? inView.filter((e) => (e as FavRow).known) : inView
    // The pictures of folder tiles are asked after the files in view.
    return iconView ? [...rows, ...previewEntries(inView, previews)] : rows
  }, [thumbsOn, fav, inView, iconView, previews])
  // The drive as the user knows it, and where the items on display were downloaded to (v13 A2, A3).
  const letter = useDriveLetter(active)
  const markPaths = useMemo(
    () =>
      folderView
        ? null
        : listed
            .filter((e) => favFolderId(e.path) === null)
            .map((e) => e.path)
            .slice(0, 1000),
    [folderView, listed]
  )
  const marksOff = hidden || !active
  const marks = useDownloadMarks(
    marksOff ? null : markPaths === null ? { dir: path } : { paths: markPaths },
    marksOff ? '' : markPaths === null ? `dir\n${path}` : `paths\n${markPaths.join('\n')}`
  )
  // One row of the list (the folder's and the results'), from the list font of the settings.
  const rowHeight = rowHeightFor(LIST_FONT_PX[ui.listFont] as 13 | 14 | 16)
  // A failed save of the view shows its error instead of being lost.
  const saveView = useAction(async (view: ViewMode) => setUiPrefs({ view }))
  const previewCss = previewCssOf(ui)
  const tile = iconView ? ICON_SIZE_PX[ui.iconSize] : undefined
  // The tag of the requests is the folder on display, and in a search the folder it started from: one tag for the whole
  // search, though its results lie in many folders (the main process drops what waits when the tag changes, and
  // makes a thumbnail for any vault path whatever the tag).
  const { small, large, stored, dropLarge, progress, pausedUntil } = useThumbnails({
    folder: path,
    visible: visibleRows,
    // v13.2: pictures are read straight from rclone and need no drive; the kinds that do (videos, …) are asked for only while it is connected.
    enabled: !hidden && active && thumbsOn,
    mounted,
    // T3: the rest of the folder on display is made in the background (not in a search or the favourites).
    // Review S2: the rows in the order shown (grouped, folded groups left out), the same order `range` counts in.
    all: folderView ? listed : NO_ROWS,
    range,
    ...(tile === undefined ? {} : { tile })
  })
  // `size`: the css size the picture is shown at (the chosen one, scaled down to fit the window); `width` × `height`: its
  // box inside that, in its own shape (the sharp picture that takes the place of the stored one keeps the box: no jump).
  // `folder`: set for a folder's preview, which has up to four pictures to step through with the wheel.
  const [preview, setPreview] = useState<{
    url: string
    left: number
    top: number
    size: number
    width: number
    height: number
    folder?: { index: number; count: number }
  } | null>(null)
  const previewNow = useRef(preview)
  previewNow.current = preview
  // The wheel over a folder's preview: one step each 120 ms.
  const folderPic = useRef<{ at: number } | null>(null)
  // `entry` is the item under the mouse even before it has a thumbnail; `armed` is true once its preview was started;
  // `folder`: the item is a folder (its pictures step with the wheel).
  const hover = useRef<{ path: string | null; entry: DirEntry | null; armed: boolean; folder: boolean; x: number; y: number }>({
    path: null,
    entry: null,
    armed: false,
    folder: false,
    x: 0,
    y: 0
  })
  // v13.3 P1: the hover's timing (hoverPreview.ts): the sharp picture asked for after a short rest, the stored one shown
  // at once after the rest time and replaced in place by the sharp one when it comes. The calls read the latest
  // functions and size through refs: the controller lives as long as the screen.
  const previewCssNow = useRef(previewCss)
  previewCssNow.current = previewCss
  const previewCalls = useRef({ large, stored, dropLarge })
  previewCalls.current = { large, stored, dropLarge }
  const hoverer = useMemo(
    () =>
      new HoverPreview({
        stored: (item) => previewCalls.current.stored(item, previewBucket(previewCssNow.current)),
        sharp: (item, group) => previewCalls.current.large(item, previewBucket(previewCssNow.current), group),
        drop: () => previewCalls.current.dropLarge(),
        ready: decodedSize,
        show: (s) => {
          if (!alive.current) return
          setPreview((p) => {
            // The sharp one in the place of the stored one: same box, same place.
            // (Its long side kept, its other side from its own shape: a slightly other shape is not stretched.)
            if (s.replace && p !== null) return { ...p, url: s.url, ...previewBox(s.width, s.height, Math.max(p.width, p.height)) }
            const view = { width: window.innerWidth, height: window.innerHeight }
            const size = p?.size ?? previewShown(previewCssNow.current, view)
            const at = p !== null ? { left: p.left, top: p.top } : previewPlace({ x: hover.current.x, y: hover.current.y }, view, size + 8)
            return {
              url: s.url,
              ...at,
              size,
              ...previewBox(s.width, s.height, size),
              ...(hover.current.folder ? { folder: { index: s.index, count: s.count } } : {})
            }
          })
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  const hidePreview = useCallback(() => {
    hoverer.leave()
    const h = hover.current
    h.path = null
    h.entry = null
    h.armed = false
    h.folder = false
    folderPic.current = null
    setPreview((p) => (p === null ? p : null))
  }, [hoverer])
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
    hover.current.armed = true
    hoverer.enter([entry], { x: hover.current.x, y: hover.current.y })
  }
  // A folder's tile (large-icon view): its pictures (up to four) are asked for together; the first shows after the same
  // rest time, the wheel steps through the others at once.
  const startFolderHover = (entry: DirEntry, x: number, y: number): void => {
    hidePreview()
    const h = hover.current
    h.path = entry.path
    h.entry = entry
    h.x = x
    h.y = y
    const items = previews.get(entry.path)
    if (previewCss === 0 || !iconView || !ui.folderPreviews || items === undefined || items.length === 0) return
    h.armed = true
    h.folder = true
    folderPic.current = { at: 0 }
    hoverer.enter(items, { x: h.x, y: h.y })
  }
  const folderPreviewOn = preview?.folder !== undefined
  // v13.16: while the preview of one moving file (a webm or gif) shows, the file itself plays over the still picture.
  const [motion, setMotion] = useState<{ url: string; kind: 'video' | 'image' } | null>(null)
  const shownEntry = preview !== null && !folderPreviewOn ? hover.current.entry : null
  const playing = shownEntry !== null && !shownEntry.isDir && motionKind(shownEntry.name, shownEntry.size) !== null ? shownEntry : null
  const playingRef = useRef(playing)
  playingRef.current = playing
  const playingPath = playing?.path ?? null
  useEffect(() => {
    const e = playingRef.current
    if (playingPath === null || e === null) return
    let live = true
    void call('vault:motionUrl', { item: { path: e.path, size: e.size, modTime: e.modTime } }).then(
      (m) => {
        if (live) setMotion(m)
      },
      () => undefined
    )
    return () => {
      live = false
      setMotion(null)
      void call('vault:dropMotion').catch(() => undefined)
    }
  }, [playingPath])
  // While a folder's preview shows, the wheel over the window steps through its pictures instead of scrolling the list.
  // A native listener: React's wheel handlers are passive and could not stop the scrolling.
  useEffect(() => {
    if (!folderPreviewOn) return
    const onWheel = (e: WheelEvent): void => {
      const pic = folderPic.current
      const shown = previewNow.current?.folder
      const t = e.target
      if (pic === null || shown === undefined || !(t instanceof Node) || section.current?.contains(t) !== true) return
      const step = folderWheel(shown.index, shown.count, e.deltaY)
      if (step === 'pass') return
      e.preventDefault()
      if (step === 'stay') return
      // A fast wheel or a trackpad sends many events for one turn: one step each 120 ms.
      const now = Date.now()
      if (now - pic.at < 120) return
      pic.at = now
      const dir = step === 'next' ? 1 : -1
      // Never closes: with no other picture to show the one shown stays.
      void hoverer.step(dir)
    }
    window.addEventListener('wheel', onWheel, { passive: false, capture: true })
    return () => window.removeEventListener('wheel', onWheel, { capture: true })
  }, [folderPreviewOn, hoverer, hidePreview])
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
  }, [path, hidden, active, range, ui.view, previewCss, hidePreview])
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
  // When the control that had the focus is taken away by what the user did (a closed new-folder box, a used
  // [되돌리기], a row that left the list) or is disabled while it has the focus (a busy [삭제] / [내려받기], or a button
  // of the command row once nothing is picked any more after a move or a delete), the focus would fall to the page:
  // give it to the list, so F2 / Delete / Enter / Ctrl+A keep working. Never over a control the user moved to, never
  // while a dialog is open.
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
  const picked = useMemo(() => pickedInOrder(selection, listed), [selection, listed])

  // A file goes straight to 'pending' unless deleted things would not go to the trash; a folder is always confirmed.
  const startDelete = async (entry: DirEntry): Promise<void> => {
    if (preparing !== null) return
    dismissMoved()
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

  // Back, forward and up: the keys and the mouse's side buttons, while this screen is shown (not the bin).
  useEffect(() => {
    const allowed = (byKey: boolean, target: EventTarget | null): boolean =>
      navAllowed({
        active: shown.current.active,
        dialogOpen: document.querySelector('dialog[open]') !== null,
        textTarget: isTextTarget(target instanceof Element ? target : null),
        byKey
      })
    const onKey = (e: globalThis.KeyboardEvent): void => {
      // A held key must not repeat the move.
      if (e.repeat) return
      const move = navKey(e)
      if (move === null || !allowed(true, e.target)) return
      e.preventDefault()
      navRef.current.move(move)
    }
    const onMouseDown = (e: globalThis.MouseEvent): void => {
      // Chromium would otherwise navigate the page itself.
      if (navMouse(e.button) !== null) e.preventDefault()
    }
    const onMouseUp = (e: globalThis.MouseEvent): void => {
      const move = navMouse(e.button)
      if (move === null) return
      e.preventDefault()
      if (allowed(false, e.target)) navRef.current.move(move)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  const downloading = download?.phase === 'busy'
  const uploading = upload?.phase === 'busy'

  const startDownload = async (items: DirEntry[]): Promise<void> => {
    if (downloading || items.length === 0) return
    dismissMoved()
    // The row's busy mark is for one item only.
    const base = { name: itemsLabel(items.map((i) => i.name)), path: items.length === 1 ? items[0].path : '' }
    setDownload({ ...base, phase: 'busy' })
    try {
      // Main asks for the folder to download into; null when the user closes that dialog.
      const next = await call('transfer:enqueueDownload', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })) })
      if (!alive.current) return
      if (next) setTransfers(next)
      noteDownload({ ...base, phase: next ? 'queued' : 'cancelled' })
    } catch (e) {
      if (alive.current) setDownload({ ...base, phase: 'error', detail: errorMessage(e) })
    }
  }

  // The files whose opening has not answered yet: a second double click or Enter on one of them opens nothing more.
  /** Runs one call that hands something to Windows with its key marked busy; false when the same one is still running. */
  const handedToWindows = async (key: string, run: () => Promise<unknown>): Promise<boolean> => {
    if (shellKeys.current.has(key)) return false
    shellKeys.current.add(key)
    setShellBusy([...shellKeys.current])
    try {
      await run()
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    } finally {
      shellKeys.current.delete(key)
      if (alive.current) setShellBusy([...shellKeys.current])
    }
    return true
  }
  const openEntry = async (entry: DirEntry): Promise<void> => {
    if (!entry.isDir && shellKeys.current.has(`open:${entry.path}`)) return
    setOpenError(null)
    setMoveNote(null)
    // A folder of the favourites is entered inside them; a registered item that is gone opens nothing.
    const favId = favFolderId(entry.path)
    if (favId !== null) {
      nav.favorites(favId)
      return
    }
    if (fav && (entry as FavRow).missing) return
    // v13.11: [뒤로] to this place selects what was opened from it.
    opened(entry.path)
    if (entry.isDir) {
      setPath(entry.path)
      return
    }
    await handedToWindows(`open:${entry.path}`, () => call('vault:open', { path: entry.path }))
  }

  const startManyDelete = async (items: DirEntry[]): Promise<void> => {
    if (preparing !== null) return
    idsBeforeDelete.current = new Set(knownPending.current.map((p) => p.id))
    setDeleteErrors([])
    setPreparing(MANY_DELETE)
    try {
      const folders = items.filter((i) => i.isDir).map((i) => i.path)
      const [r, hiddenInside] = await Promise.all([
        call('vault:deleteCheck', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })) }),
        folders.length > 0 ? call('hidden:inside', { paths: folders }) : 0
      ])
      if (!alive.current) return
      setTrash(r.trash)
      setManyDelete({ items, trash: r.trash, hiddenInside })
    } catch (e) {
      if (alive.current) addDeleteError(errorMessage(e))
    } finally {
      if (alive.current) setPreparing(null)
    }
  }

  /** 숨기기: main keeps the choice and leaves the items out from then on; here they go from the list at once. */
  const hide = async (items: readonly VaultItem[]): Promise<void> => {
    setOpenError(null)
    setMoveNote(null)
    setLiteNote(null)
    try {
      const { count } = await call('hidden:add', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })) })
      if (!alive.current) return
      onHid(items.map((i) => i.path))
      setListing((l) => (l.status === 'loaded' ? { ...l, entries: withoutPending(l.entries, items) } : l))
      setAnswer((a) => (a === null ? a : { ...a, result: { ...a.result, hits: withoutPending(a.result.hits, items) } }))
      setSelection(NO_SELECTION)
      setLiteNote(hidLine(count))
      setAgain((n) => n + 1)
      void load(shown.current.path, true)
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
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
      noteUpload({ phase: 'queued', count: r.count, dest })
    } catch (e) {
      if (alive.current) setUpload({ phase: 'error', count: 0, dest, detail: errorMessage(e) })
    } finally {
      if (alive.current) setPicking(false)
    }
  }

  // Show in Explorer through the drive (v13 A2), and the folder on this PC an item was downloaded to (A3).
  const reveal = async (target: string, open: boolean): Promise<void> => {
    setOpenError(null)
    await handedToWindows(`${open ? 'folder' : 'reveal'}:${target}`, () => call('vault:reveal', open ? { path: target, open: true } : { path: target }))
  }
  const openReceived = async (target: string): Promise<void> => {
    setOpenError(null)
    try {
      await call('downloads:open', { path: target })
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    }
  }

  // A change of the favourites (this PC only): why it could not be made shows under the list.
  const favChange = async (change: () => Promise<unknown>): Promise<void> => {
    setMoveNote(null)
    try {
      await change()
    } catch (e) {
      if (alive.current) setMoveNote(errorMessage(e))
    }
  }
  /** Takes lines of the favourites view out of the favourites; folders that hold something are asked about first. */
  const removeFromFavorites = (rows: readonly FavRow[]): void => {
    const sel = favPicked(rows)
    if (sel.folderIds.length === 0) {
      if (sel.paths.length > 0) void favChange(() => call('favorites:remove', { paths: sel.paths }))
      return
    }
    const question = removeQuestion(favorites, sel.folderIds)
    if (question !== null) {
      setFavRemoving({ ...question, folderIds: sel.folderIds, paths: sel.paths })
      return
    }
    void favChange(async () => {
      if (sel.paths.length > 0) await call('favorites:remove', { paths: sel.paths })
      await call('favorites:removeFolders', { ids: sel.folderIds })
    })
  }
  /** What a menu line or key does in the favourites view; false when it is done as in a folder (open, show, download place). */
  const favAct = (action: MenuAction, arg: string | null, rows: FavRow[]): boolean => {
    const sel = favPicked(rows)
    switch (action) {
      case 'newFolder':
        setFavNaming({ parentId: favFolder })
        return true
      case 'rename':
        if (rows.length === 1 && sel.folderIds.length === 1) setFavNaming({ parentId: favFolder, rename: { id: sel.folderIds[0], name: rows[0].name } })
        return true
      case 'delete':
      case 'favRemove':
        removeFromFavorites(rows)
        return true
      case 'favMove':
        void favChange(() => call('favorites:move', { paths: sel.paths, folderIds: sel.folderIds, to: targetFolder(arg ?? 'top') }))
        return true
      case 'origin':
        // The folder the item is really in, with the item picked there ([뒤로] returns to the favourites).
        if (rows.length === 1 && rows[0].fav === 'item' && !rows[0].missing) {
          opened(rows[0].path)
          setPath(rows[0].folder, { picks: [rows[0].path], scroll: null, say: 'one' })
        }
        return true
      case 'download':
        if (sel.folderIds.length === 0 && sel.missing === 0) void startDownload(rows)
        return true
      case 'move':
      case 'favAdd':
      case 'uploadFiles':
      case 'uploadFolders':
      case 'revealFolder':
        // Not offered here: nothing happens.
        return true
      default:
        return false
    }
  }

  /** The properties window for the picked lines (none: the folder on display, or the favourites' place on display). */
  const openProperties = (items: DirEntry[]): void => {
    hidePreview()
    const subject = makeSubject({
      rows: items,
      fav,
      searching,
      path,
      favFolder,
      favorites,
      registered,
      receivedOf: (p) => receivedFolder(marks, p)
    })
    const one = items.length === 1 ? items[0] : null
    const thumb = one === null || one.isDir ? null : (small.get(thumbKey(one, thumbCss(tile))) ?? small.get(thumbKey(one, thumbCss(undefined))) ?? null)
    setPropsOpen({ subject, thumb })
  }

  const act = (id: string, items: DirEntry[]): void => {
    const one = items[0]
    // Something else is started: the line a drop left (with its [되돌리기]) goes.
    dismissMoved()
    const { action, arg } = menuChoice(id)
    if (fav && favAct(action, arg, items as FavRow[])) return
    switch (action) {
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
        // From the results the folder box opens in the folder view the search started from.
        if (searching) nav.leave()
        setCreating(true)
        break
      case 'uploadFiles':
        void pickUpload('files')
        break
      case 'uploadFolders':
        void pickUpload('folders')
        break
      case 'reveal':
        if (items.length === 1) void reveal(one.path, false)
        break
      case 'revealFolder':
        void reveal(path, true)
        break
      case 'received':
        if (items.length === 1) void openReceived(one.path)
        break
      case 'liteCopy': {
        const q = arg === '720p' ? '720p' : '480p'
        // v13.24: one video keeps the direct copy (its own note); picked folders, or several picked rows, go through
        // the same shared LiteBatchRunner as Settings — only the picked videos, scanning the picked folders.
        if (items.length === 1 && isLiteSourceName(one.name, one.isDir)) {
          setOpenError(null)
          setLiteNote(`${q} 경량 사본을 만드는 중… (영상에 따라 몇 분 걸릴 수 있습니다)`)
          void call('vault:liteCopy', { path: one.path, quality: q }).then(
            (r) => {
              if (alive.current)
                setLiteNote(`${q} 경량 사본을 만들었습니다 (${Math.max(1, Math.round((r.bytes / 1048576) * 10) / 10)} MB)`)
            },
            (e) => {
              if (alive.current) {
                setLiteNote(null)
                setOpenError(errorMessage(e))
              }
            }
          )
          break
        }
        const paths = items.filter((i) => isLiteSourceName(i.name, i.isDir)).map((i) => i.path)
        const folders = items.filter((i) => i.isDir).map((i) => i.path)
        if (paths.length === 0 && folders.length === 0) break
        setOpenError(null)
        setMoveNote(null)
        setLiteNote(null)
        void call('lite:batchStart', {
          quality: q,
          ...(paths.length > 0 ? { paths } : {}),
          ...(folders.length > 0 ? { folders } : {})
        }).then(
          (st) => {
            if (alive.current) {
              setLiteClosedAt(null)
              lite.set(st)
            }
          },
          (e) => {
            if (alive.current) {
              setMoveNote(null)
              setOpenError(errorMessage(e))
            }
          }
        )
        break
      }
      case 'liteDelete': {
        // v13.21: removes only the lightweight copies linked to the picked videos (originals stay); main forgets
        // each folder in the X: cache and moves the copies to the Drive trash.
        const paths = items.filter((i) => isLiteSourceName(i.name, i.isDir)).map((i) => i.path)
        if (paths.length > 0) {
          setOpenError(null)
          setLiteNote('경량 사본을 지우는 중…')
          void call('vault:liteDelete', { paths }).then(
            (r) => {
              if (!alive.current) return
              if (r.deleted > 0) {
                setLiteNote(`경량 사본 ${r.deleted}개를 지웠습니다`)
                if (r.failed > 0) setOpenError(`경량 사본 ${r.failed}개는 지우지 못했습니다`)
              } else if (r.failed > 0) {
                setLiteNote(null)
                setOpenError('경량 사본을 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
              } else {
                setLiteNote('지울 경량 사본이 없습니다')
              }
            },
            (e) => {
              if (alive.current) {
                setLiteNote(null)
                setOpenError(errorMessage(e))
              }
            }
          )
        }
        break
      }
      case 'hide':
        if (items.length > 0) void hide(items)
        break
      case 'properties':
        openProperties(items)
        break
      case 'locate': {
        // v13.11: the item right-clicked (with several picked, still that one), selected in the folder that holds it.
        const hit = (menuOver.current !== null && items.some((i) => i.path === menuOver.current?.path) ? menuOver.current : one) as SearchHit | undefined
        if (searching && hit !== undefined) locateResult(hit)
        break
      }
      case 'extract':
        if (items.length > 0) {
          setMoveNote(null)
          setExtracting(items.map((i) => ({ path: i.path, isDir: i.isDir })))
        }
        break
      case 'favAdd':
        if (items.length > 0) {
          void favChange(() =>
            call('favorites:add', { items: items.map((i) => ({ path: i.path, isDir: i.isDir })), folderId: targetFolder(arg ?? 'top') })
          )
        }
        break
      case 'favRemove':
        if (items.length > 0) void favChange(() => call('favorites:remove', { paths: items.map((i) => i.path) }))
        break
    }
  }

  /** What the menus need to know beside the picked rows. `liteCopies`: copies linked to the picked videos (v13.21). */
  const menuContext = (over: readonly DirEntry[], liteCopies = 0): MenuContext => ({
    mounted,
    received: over.length === 1 && receivedFolder(marks, over[0].path) !== null,
    starred: starState(
      over.map((i) => i.path),
      registered
    ),
    targets: favTargets(favorites, fav ? favPicked(over as FavRow[]).folderIds : []),
    results: searching,
    hide: !inHidden,
    ...(liteCopies > 0 ? { liteCopies } : {}),
    ...(liteBatchActive(lite.state) ? { liteRunning: true } : {})
  })
  /** The menu over the picked rows, or over empty space (null): the folder's and the results', or the favourites' own. */
  const rowMenu = (over: DirEntry[] | null, liteCopies = 0): MenuChoice[] => {
    if (!fav) return menuFor(over, menuContext(over ?? [], liteCopies))
    if (over === null) return favMenuFor(null, menuContext([]))
    const rows = over as FavRow[]
    const sel = favPicked(rows)
    return favMenuFor(
      { folders: sel.folderIds.length, items: rows.filter((r) => r.fav === 'item' && !r.missing), missing: sel.missing },
      menuContext(over)
    )
  }

  /**
   * v13.21: how many lightweight copies hang off the picked videos (main counts them through 'vault:liteCopies' from
   * the folders' listings). 0 when nothing is picked that could have one, or when the answer is late or fails (the
   * menu then simply has no [경량 사본 지우기]).
   */
  const liteCopiesOf = async (rows: readonly DirEntry[]): Promise<number> => {
    if (fav) return 0
    const paths = rows.filter((r) => isLiteSourceName(r.name, r.isDir)).map((r) => r.path)
    if (paths.length === 0) return 0
    try {
      const answer = await Promise.race([
        call('vault:liteCopies', { paths }),
        new Promise<{ count: number }>((resolve) => setTimeout(() => resolve({ count: 0 }), 1500))
      ])
      return answer.count
    } catch {
      return 0
    }
  }

  const showMenu = async (items: MenuChoice[], x: number, y: number, over: DirEntry[]): Promise<void> => {
    if (menuOpen.current) return
    menuOpen.current = true
    hidePreview()
    try {
      // v13.5 W3: a menu for one item outside the folder view that offers [탐색기에서 보기] warms that item's folder.
      const revealOf = revealOfMenu(items, over, folderView)
      const id = await call('vault:menu', revealOf === undefined ? { items, x, y } : { items, x, y, revealOf })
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
    menuOver.current = entry
    setCurrent(entry.path)
    setSelection(sel)
    const over = pickedInOrder(sel, listed)
    const x = Math.round(e.clientX)
    const y = Math.round(e.clientY)
    const seq = ++menuCheckSeq.current
    // Videos only: ask main whether their folders really have lightweight copies, so [경량 사본 지우기] is shown
    // only when there is something to remove. Anything else (or the favourites view) opens the menu at once.
    if (fav || !over.some((r) => isLiteSourceName(r.name, r.isDir))) {
      void showMenu(rowMenu(over), x, y, over)
      return
    }
    void (async () => {
      const copies = await liteCopiesOf(over)
      if (!alive.current || seq !== menuCheckSeq.current) return
      await showMenu(rowMenu(over, copies), x, y, over)
    })()
  }

  const onBodyContext = (e: MouseEvent): void => {
    e.preventDefault()
    // The menu key (Shift+F10) with rows picked: the focus is on the list, so the event comes here, not to the row.
    if (e.button !== 2 && picked.length > 0) {
      onRowContext(e, picked.find((p) => p.path === current.current?.path) ?? picked[0])
      return
    }
    menuCheckSeq.current++
    menuOver.current = null
    if (folderView && listing.status !== 'loaded') return
    setSelection(NO_SELECTION)
    void showMenu(rowMenu(null), Math.round(e.clientX), Math.round(e.clientY), [])
  }

  const onBodyClick = (e: MouseEvent): void => {
    if (!(e.target as Element).closest('.browser-row, .grid-tile, button')) setSelection(NO_SELECTION)
  }

  // The tiles to a row of the grid (1 in the list); the item last clicked or moved to with an arrow, which the arrow
  // keys go on from (with the place it stood, for when it is gone).
  const columnsRef = useRef(1)
  // v13.10 review S3: the grouped layout, made once per change and shared with GroupedView.
  const layoutOf = useMemo(() => layoutMemo<DirEntry>(), [])
  const onColumns = useCallback((n: number) => {
    columnsRef.current = n
  }, [])
  // v13.8 C: a rectangle dragged from empty space selects what it touches (the layout numbers, not the drawn rows, tell what).
  const rectEl = useRef<HTMLDivElement>(null)
  // v13.10 B: where the lines of the grouped list stand now (the same numbers GroupedView draws with); null: not grouped.
  const groupedNow = (): GroupLayout<DirEntry> | null =>
    groups === null
      ? null
      : layoutOf(groups, folded, {
          columns: iconView ? columnsRef.current : 1,
          headPx: iconView ? GROUP_HEAD_GRID_PX : rowHeight + GROUP_HEAD_LIST_EXTRA_PX,
          linePx: iconView ? tileBox(ICON_SIZE_PX[ui.iconSize]).height : rowHeight
        })
  const rect = useRectSelect(listBox, rectEl, () => ({
    layout: (width) => {
      if (listed.length === 0) return null
      const gl = groupedNow()
      if (gl !== null) {
        const pad = iconView ? GRID_PAD_Y : 0
        return {
          kind: 'lines',
          grid: iconView,
          lines: rectLines(gl, pad),
          tileWidth: tileBox(ICON_SIZE_PX[ui.iconSize]).width,
          padX: GRID_PAD_X,
          inset: TILE_GAP / 2,
          count: gl.count,
          height: gl.height + 2 * pad
        }
      }
      if (!iconView) return { kind: 'list', rowHeight, count: listed.length, width }
      const box = tileBox(ICON_SIZE_PX[ui.iconSize])
      return {
        kind: 'grid',
        columns: columnsRef.current,
        tileWidth: box.width,
        tileHeight: box.height,
        padX: GRID_PAD_X,
        padY: GRID_PAD_Y,
        inset: TILE_GAP / 2,
        count: listed.length
      }
    },
    order,
    selection,
    setSelection,
    onBegin: hidePreview
  }))
  const current = useRef<CurrentItem | null>(null)
  const setCurrent = (path: string): void => {
    current.current = { path, index: order.indexOf(path) }
  }
  // v13.11: the item last opened from the place on display (a folder entered, a file opened, a result gone to), with
  // that place's key: Back to this place selects it again. How the place is left is told to the vault screen.
  const lastOpened = useRef<{ key: string; path: string } | null>(null)
  const opened = (p: string): void => {
    lastOpened.current = { key: placeKey(nav.here), path: p }
  }
  keepOf.current = () => {
    const scroller = listBox.current?.querySelector<HTMLElement>('.vlist')
    const last = lastOpened.current
    const item = last !== null && last.key === placeKey(navRef.current.here) ? last.path : picked.length === 1 ? picked[0].path : null
    return { scrollTop: scroller ? scroller.scrollTop : null, item }
  }

  // v13.10 C: a query is kept among the recent searches when Enter is pressed in the box, or a result of it is picked
  // or opened (not at every key). Only the operation is sent: main owns the list and applies the rules (review S1), so
  // nothing this window holds (an old copy, the empty list before the first answer) can overwrite it.
  const recentFailed = (e: unknown): void => {
    if (alive.current) setOpenError(errorMessage(e))
  }
  const recordSearch = (q: string): void => {
    if (!ui.searchHistory || q.trim() === '') return
    // The same query already on top: nothing to send.
    if (recent.length > 0 && recentKey(recent[0]) === recentKey(q)) return
    call('recent:add', { query: q }).catch(recentFailed)
  }
  // A result opened (double click, Enter): its folder is shown, then (a file) the item is selected and scrolled into view
  // once that folder is read (v13.11: with the keyboard focus, as after a click).
  const goToResult = (hit: SearchHit): void => {
    if (searching) recordSearch(query)
    const t = resultTarget(hit)
    setOpenError(null)
    setMoveNote(null)
    opened(hit.path)
    setPath(t.folder, t.pick === null ? undefined : { picks: [t.pick], scroll: null, say: null })
  }
  /** v13.11 보관함 위치로 이동: the folder holding the result, the result selected there (a folder too); gone: said once. */
  const locateResult = (hit: SearchHit): void => {
    recordSearch(query)
    const t = locateTarget(hit)
    setOpenError(null)
    setMoveNote(null)
    opened(hit.path)
    // A folder that is gone by now says so as 앱에서 열기 does (the folder above is shown).
    askedFolderRef.current = t.folder
    setPath(t.folder, { picks: [t.pick], scroll: null, say: 'one' })
  }
  // One row of what scrolls (a line of the list, or a row of tiles) and how many items it holds.
  const lineHeight = iconView ? tileBox(ICON_SIZE_PX[ui.iconSize]).height : rowHeight
  /** Where the item at `index` stands in what scrolls (in the grid: its row, with the list's padding at both ends). */
  const bandOf = (index: number): { top: number; height: number } => {
    // v13.10 B: grouped, the item's line (with its group's header when it is the group's first line).
    const gl = groupedNow()
    const band = gl === null ? null : itemBand(gl, index)
    if (band !== null) return { top: band.top, height: band.height + (iconView ? 2 * GRID_PAD_Y : 0) }
    const columns = iconView ? columnsRef.current : 1
    return { top: Math.floor(index / columns) * lineHeight, height: iconView ? lineHeight + 2 * GRID_PAD_Y : lineHeight }
  }
  /** Scrolls so that the item at `index` is in view. */
  const showItem = (scroller: HTMLElement, index: number): void => {
    const band = bandOf(index)
    scroller.scrollTop = scrollToShow(scroller.scrollTop, scroller.clientHeight, band.top, band.height)
  }

  const moveSelection = (e: KeyboardEvent, scroller: HTMLElement): boolean => {
    if (e.ctrlKey || e.altKey || e.metaKey) return false
    const columns = iconView ? columnsRef.current : 1
    // v13.10 B: grouped, Up / Down / Page keys go by lines, the headers and the folded groups skipped.
    const gl = groupedNow()
    const moved = nextSelection({
      key: e.key,
      shiftKey: e.shiftKey,
      sel: selection,
      current: current.current,
      order,
      columns,
      pageItems: Math.max(1, Math.floor(scroller.clientHeight / lineHeight)) * columns,
      ...(gl === null ? {} : { vstep: (index: number, lines: number) => stepLines(gl, index, lines) })
    })
    if (moved === null) return false
    e.preventDefault()
    current.current = moved.current
    setSelection(moved.sel)
    showItem(scroller, moved.to)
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
        contentHeight: scroller.scrollHeight,
        ...(iconView ? {} : { rowHeight })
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
    else if (action === 'clear') {
      // Esc with nothing picked in the results leaves the search; with something picked it clears the selection.
      if (searching && picked.length === 0) nav.leave()
      else setSelection(NO_SELECTION)
    }
    else if (action === 'open' && searching && picked.length === 1) goToResult(picked[0] as SearchHit)
    else act(action, picked)
  }

  // v13.5 F2: [옮기기] in the favourites view: the same '다른 즐겨찾기 폴더로' choice as the right-click menu, under the button.
  const openFavMoveMenu = (button: HTMLElement): void => {
    const box = button.getBoundingClientRect()
    void showMenu(favMoveMenu(favMove.targets), Math.round(box.left), Math.round(box.bottom), picked)
  }

  const openUploadMenu = (button: HTMLElement): void => {
    const box = button.getBoundingClientRect()
    void showMenu(uploadMenu(), Math.round(box.left), Math.round(box.bottom), [])
  }

  // [정렬]: the four keys and the two directions, under the button.
  const openSortMenu = async (button: HTMLElement): Promise<void> => {
    if (menuOpen.current) return
    menuOpen.current = true
    hidePreview()
    const box = button.getBoundingClientRect()
    try {
      const id = await call('vault:menu', { items: sortMenu(sort), x: Math.round(box.left), y: Math.round(box.bottom) })
      const next = id === null ? null : sortFromMenu(sort, id)
      if (next !== null && alive.current) changeSort(next)
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    } finally {
      menuOpen.current = false
    }
  }

  // v13.10 B: [분류]: the four keys and (없음), and the two directions, under the button.
  const openGroupMenu = async (button: HTMLElement): Promise<void> => {
    if (menuOpen.current) return
    menuOpen.current = true
    hidePreview()
    const box = button.getBoundingClientRect()
    try {
      const id = await call('vault:menu', { items: groupMenu(grouping), x: Math.round(box.left), y: Math.round(box.bottom) })
      const next = id === null ? null : groupFromMenu(grouping, id)
      if (next !== null && alive.current && (next.key !== grouping.key || next.dir !== grouping.dir)) {
        await setUiPrefs({ groupKey: next.key, groupDir: next.dir })
      }
    } catch (e) {
      if (alive.current) setOpenError(errorMessage(e))
    } finally {
      menuOpen.current = false
    }
  }

  const onDragEnter = (e: DragEvent): void => {
    // The favourites take no files: nothing lights up there.
    if (!hasFiles(e) || fav) return
    e.preventDefault()
    dragDepth.current++
    setDragging(true)
  }
  const onDragOver = (e: DragEvent): void => {
    // Rows of the list dragged over anything that is not a folder they may go into: nothing takes them here (the
    // folders that do answer before this and stop the event).
    if (ownDrag(e)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'none'
      return
    }
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = uploading || fav ? 'none' : 'copy'
  }
  const onDragLeave = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = async (e: DragEvent): Promise<void> => {
    e.preventDefault()
    // Rows of the list dropped on empty space: nothing happens (never an upload).
    if (ownDrag(e)) {
      endDrag()
      return
    }
    dragDepth.current = 0
    setDragging(false)
    if (uploading || fav) return
    dismissMoved()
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
      noteUpload({ phase: 'queued', count: localPaths.length, dest })
    } catch (err) {
      setUpload({ phase: 'error', count: localPaths.length, dest, detail: errorMessage(err) })
    }
  }

  // --- Dragging rows of the list onto a folder moves them (v12.3). The drop goes through 'vault:move', the call of
  // [옮기기], with nothing asked first; what the checks here refuse only never lights up.
  const moveBusy = dragMove !== null && !settled(dragMove)
  const canDrag = dragAllowed({ moving: moveBusy, dialogOpen: moving !== null || renaming !== null || confirming !== null || manyDelete !== null || dropClash !== null })
  /** The line a finished drop left on the status line goes when the user starts something else. */
  const dismissMoved = (): void => setDragMove((d) => (settled(d) ? null : d))
  /** The drag is over (dropped, cancelled with Esc, or its row left the list): nothing is dragged, nothing lit. */
  const endDrag = useCallback((): void => {
    appDrag.current = null
    dragBlank.current?.remove()
    dragBlank.current = null
    setGhost(null)
    setDropAt(null)
  }, [])
  useEffect(() => endDrag, [endDrag])
  // How many of a dropped set have gone (two or more items; the same event the move dialog counts by).
  useEffect(() => subscribe('vault:moveProgress', (m) => setDragMove((d) => (d?.phase === 'busy' ? { ...d, done: m.done, moved: m.moved } : d))), [])
  // The line with [되돌리기], and the line after an undo, stay ten seconds.
  useEffect(() => {
    if (!settled(dragMove)) return
    const t = setTimeout(() => setDragMove((d) => (d === dragMove ? null : d)), MOVED_UNDO_MS)
    return () => clearTimeout(t)
  }, [dragMove])

  // A search that is closed takes the line a drop left ('…옮겼습니다 [되돌리기]') and what an undo could not do with it:
  // the folder behind it is the same path, so the effect of a new folder does not run.
  const wasSearching = useRef(searching)
  useEffect(() => {
    if (searchClosed(wasSearching.current, searching)) {
      setDragMove((d) => (settled(d) ? null : d))
      // Not the line that says a gone folder's parent is shown: it was set for this very change (see the path effect).
      if (!goneNoteShown.current) setMoveNote(null)
    }
    goneNoteShown.current = false
    wasSearching.current = searching
  }, [searching])

  // v13.11: once the place a step went to is shown (its list read), what the step asked for: the items selected as by a
  // click (the first scrolled into view, the list given the keyboard focus), the remembered scroll offset, and a line
  // when items are not there. After the effects above, which clear the selection and the notes of a new place.
  const placeStatus: 'loading' | 'loaded' | 'error' = fav
    ? 'loaded'
    : searching
      ? searchError !== null || scopeGone
        ? 'error'
        : found === null
          ? 'loading'
          : 'loaded'
      : listing.status
  useEffect(() => {
    const a = arrivalRef.current
    if (a === null || hidden) return
    const key = placeKey(nav.here)
    if (a.reload === true) {
      // The folder on display is the one asked for: read again first (it may hold what was just put there).
      const { reload: _r, ...rest } = a
      arrivalRef.current = a.key === key ? { ...rest, armed: false } : null
      if (a.key === key && folderView) void load(path)
      return
    }
    const step = arrivalStep(a, { key, status: placeStatus })
    arrivalRef.current = step.arrival
    if (!step.apply) return
    const m = matchPicks(a.picks, allRows.map((e) => e.path))
    // A folded group that holds one of them is unfolded first; the rest is done once it is drawn.
    const unfold = groups === null ? null : unfoldFor(groups, folded, m.found)
    if (unfold !== null) {
      setFoldState({ key: foldKey, folded: unfold })
      arrivalRef.current = { ...a, armed: true }
      return
    }
    const first = m.found[0]
    if (first !== undefined) {
      current.current = { path: first, index: order.indexOf(first) }
      setSelection({ picked: new Set(m.found), anchor: first })
    }
    if (a.say === 'none') setMoveNote(NONE_LANDED)
    else if (a.say !== null && m.missing > 0) setMoveNote(a.say === 'one' ? ITEM_GONE : SOME_GONE)
    const place = () => {
      const scroller = listBox.current?.querySelector<HTMLElement>('.vlist')
      if (!scroller) return
      const at = first === undefined ? -1 : order.indexOf(first)
      scroller.scrollTop = restoreScroll({
        saved: a.scroll,
        item: at < 0 ? null : bandOf(at),
        viewHeight: scroller.clientHeight,
        contentHeight: scroller.scrollHeight
      })
    }
    place()
    // The tiles' columns are measured once the list is drawn: once more on the next frame, at the same place only.
    requestAnimationFrame(() => {
      if (alive.current && placeKey(navRef.current.here) === key) place()
    })
    // Review M1: the focus only when the step asked for it and nothing else holds it (a text box, a dialog, a menu).
    const el = document.activeElement
    const focused = el instanceof HTMLInputElement && el.classList.contains('search-box') ? 'search' : isTextTarget(el) ? 'text' : 'other'
    if (mayTakeFocus(a.focus, { focused, dialogOpen: document.querySelector('dialog[open]') !== null, menuOpen: menuOpen.current })) {
      listBox.current?.focus({ preventScroll: true })
    }
  })

  const onItemDragStart = (e: DragEvent<HTMLElement>, entry: DirEntry, thumb: string | null): void => {
    const set = canDrag ? draggedSet(selection, listed, entry.path) : null
    if (set === null || set.items.length === 0) {
      e.preventDefault()
      return
    }
    hidePreview()
    dismissMoved()
    setCurrent(entry.path)
    if (set.sel !== selection) setSelection(set.sel)
    appDrag.current = set.items
    // The type alone says that the drag is the list's own; the paths never leave the screen.
    e.dataTransfer.setData(DRAG_TYPE, String(set.items.length))
    e.dataTransfer.effectAllowed = 'move'
    // The browser's own picture of the drag is an empty element; what is seen beside the mouse is the ghost of the page.
    dragBlank.current?.remove()
    const blank = document.createElement('div')
    blank.className = 'drag-blank'
    document.body.appendChild(blank)
    dragBlank.current = blank
    e.dataTransfer.setDragImage(blank, 0, 0)
    ghostRef.current?.at(e.clientX, e.clientY)
    const view = ghostView(set.items)
    const first = set.items[0]
    // The first item's thumbnail when the list shows one for it (the dragged row's is at hand).
    const picture = first.isDir ? null : first.path === entry.path ? thumb : searching ? null : (small.get(thumbKey(first, thumbCss(tile))) ?? null)
    // Drawn after this event: a change to the dragged row while the drag is starting can make the browser give it up.
    setTimeout(() => {
      if (appDrag.current === set.items && view !== null) setGhost({ view, thumb: picture, paths: draggedPaths(set.items) })
    }, 0)
    // A row scrolled out of the list while it is dragged gets no `dragend`: the first move of the mouse with no button
    // held (so, after the drag) tidies up as well.
    const tidy = (ev: globalThis.MouseEvent): void => {
      if (ev.buttons !== 0) return
      window.removeEventListener('mousemove', tidy)
      endDrag()
    }
    window.addEventListener('mousemove', tidy)
  }

  /** `choice` (v13.1): the answer to the question about names the target has; without it the question is asked first. */
  const dropMove = async (items: readonly DirEntry[], target: string, choice?: MoveChoice): Promise<void> => {
    if (moveRunning.current) return
    moveRunning.current = true
    setOpenError(null)
    setMoveNote(null)
    setDragMove({ phase: 'busy', done: 0, total: items.length })
    let r: MoveReport
    try {
      const picked = items.map((i) => ({ path: i.path, isDir: i.isDir }))
      if (choice === undefined) {
        // Asked first; the move itself checks every rule again (a clash without a choice is refused there).
        const clashes = await call('vault:moveClashes', { items: picked, target })
        if (clashes.length > 0) {
          if (alive.current) {
            setDragMove(null)
            setDropClash({ items: [...items], target, clashes })
          }
          return
        }
      }
      // From here the move is a job (it shows in the transfer tab and can be stopped).
      setDragMove((d) => (d?.phase === 'busy' ? { ...d, sent: true } : d))
      r = await call('vault:move', { items: picked, target, choice })
    } catch (e) {
      // Refused (a rule of [옮기기]) or failed before anything moved: the reason, as the move dialog would show it.
      if (alive.current) {
        setDragMove(null)
        setMoveNote(errorMessage(e))
      }
      return
    } finally {
      moveRunning.current = false
    }
    if (!alive.current) return
    setAgain((n) => n + 1)
    const said = choiceLine(r, target)
    if (said !== null) {
      // A move that used a choice has no [되돌리기]: the line says what was done (and where it stopped).
      if (r.failed || r.stopped) setMoveNote(r.stopped ? stoppedChoiceLine(said) : said)
      setDragMove(r.failed || r.stopped ? null : { phase: 'noted', text: said })
    } else {
      // [되돌리기] is for what did move; what did not is told as after a move from the dialog.
      const moved = movedItems(items, r).map((i) => ({ path: i.path, isDir: i.isDir }))
      if (r.stopped) setMoveNote(stoppedMoveLine(r))
      else if (r.failed) setMoveNote(partialMoveLine({ moved: r.moved, total: r.total, failed: r.failed }))
      setDragMove(moved.length > 0 ? { phase: 'done', text: movedLine(moved.length, target), moved, target } : null)
    }
    setSelection(NO_SELECTION)
    void load(shown.current.path, true)
  }

  // v13.6: [멈추기] of a drop that is moving: the job is looked up when it is pressed (the screen keeps no list of jobs).
  const [stopAsked, setStopAsked] = useState(false)
  useEffect(() => {
    if (dragMove === null || dragMove.phase !== 'busy') setStopAsked(false)
  }, [dragMove])
  const stopDragMove = async (): Promise<void> => {
    setStopAsked(true)
    try {
      const job = runningJob(await call('vault:jobs'))
      if (job) await call('vault:jobStop', { id: job.id })
      else setStopAsked(false)
    } catch (e) {
      setStopAsked(false)
      setMoveNote(errorMessage(e))
    }
  }

  // [되돌리기]: once, and through the same call, so the rules of a move hold on the way back too.
  const undoDragMove = async (): Promise<void> => {
    const d = dragMove
    if (d === null || d.phase !== 'done' || moveRunning.current) return
    moveRunning.current = true
    setMoveNote(null)
    setDragMove({ phase: 'undoing' })
    const outcome = await runUndo(undoPlan(d.moved, d.target), (c) => call('vault:move', c))
    moveRunning.current = false
    if (!alive.current) return
    setAgain((n) => n + 1)
    if (outcome.failed.length > 0 || outcome.undone < outcome.total) {
      setDragMove(null)
      setMoveNote(undoLine(outcome))
    } else {
      setDragMove({ phase: 'undone', text: undoLine(outcome) })
    }
    void load(shown.current.path, true)
  }

  /** What makes the folder `target` a place to drop dragged rows: lit while they are over it and may go in. */
  const dropOn = (target: string): DropProps => {
    const allowed = (): boolean => appDrag.current !== null && !moveBusy && dropVerdict(appDrag.current, { path: target, isDir: true }) === 'ok'
    const over = (e: DragEvent<HTMLElement>): void => {
      // Files out of Explorer are not this folder's business: they go on to the list, as before.
      if (!ownDrag(e)) return
      e.preventDefault()
      e.stopPropagation()
      const ok = allowed()
      e.dataTransfer.dropEffect = ok ? 'move' : 'none'
      setDropAt((cur) => (ok ? target : cur === target ? null : cur))
    }
    return {
      onDragEnter: over,
      onDragOver: over,
      onDragLeave: (e) => {
        if (!ownDrag(e)) return
        const to = e.relatedTarget
        if (to instanceof Node && e.currentTarget.contains(to)) return
        setDropAt((cur) => (cur === target ? null : cur))
      },
      onDrop: (e) => {
        if (!ownDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        const items = allowed() ? appDrag.current : null
        // Taken: the ghost shrinks into this folder. Not taken: it just goes.
        if (items !== null) ghostRef.current?.flyTo(e.currentTarget.getBoundingClientRect())
        endDrag()
        if (items !== null) void dropMove(items, target)
      }
    }
  }

  /**
   * In the favourites view: what makes a folder of the favourites (null: their top) a place to drop dragged lines.
   * The drop moves the registrations and folders there; nothing in the vault moves.
   */
  const favDropOn = (targetId: string | null): DropProps => {
    const key = favFolderPath(targetId ?? '')
    const allowed = (): boolean => fav && appDrag.current !== null && targetId !== favFolder && !appDrag.current.some((i) => i.path === key)
    const over = (e: DragEvent<HTMLElement>): void => {
      if (!ownDrag(e)) return
      e.preventDefault()
      e.stopPropagation()
      const ok = allowed()
      e.dataTransfer.dropEffect = ok ? 'move' : 'none'
      setDropAt((cur) => (ok ? key : cur === key ? null : cur))
    }
    return {
      onDragEnter: over,
      onDragOver: over,
      onDragLeave: (e) => {
        if (!ownDrag(e)) return
        const to = e.relatedTarget
        if (to instanceof Node && e.currentTarget.contains(to)) return
        setDropAt((cur) => (cur === key ? null : cur))
      },
      onDrop: (e) => {
        if (!ownDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        const rows = allowed() ? (appDrag.current as FavRow[]) : null
        if (rows !== null) ghostRef.current?.flyTo(e.currentTarget.getBoundingClientRect())
        endDrag()
        if (rows === null) return
        const sel = favPicked(rows)
        void favChange(() => call('favorites:move', { paths: sel.paths, folderIds: sel.folderIds, to: targetId }))
      }
    }
  }

  // While rows are dragged near the top or the bottom of the list, it scrolls by itself.
  const onListDragOver = (e: DragEvent<HTMLElement>): void => {
    if (!ownDrag(e)) return
    const scroller = e.currentTarget.querySelector<HTMLElement>('.vlist')
    if (scroller === null) return
    const box = scroller.getBoundingClientRect()
    const step = edgeScrollStep(e.clientY, box.top, box.bottom)
    if (step !== 0) scroller.scrollTop += step
  }

  // What a row and a tile do alike: pick, open, menu, the hover preview, and being dragged (a folder also takes what is dragged).
  const entryHandlers = (entry: DirEntry, thumb: string | null) => ({
    draggable: canDrag,
    onDragStart: (e: DragEvent<HTMLElement>) => onItemDragStart(e, entry, thumb),
    onDragEnd: endDrag,
    // A vault folder takes what is dragged (a move); in the favourites view only their own folders do.
    ...(fav ? (favFolderId(entry.path) !== null ? favDropOn(favFolderId(entry.path)) : {}) : entry.isDir ? dropOn(entry.path) : {}),
    onClick: (e: MouseEvent) => {
      if (searching) recordSearch(query)
      setCurrent(entry.path)
      setSelection((s) => clickSelect(s, order, entry.path, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }))
    },
    onDoubleClick: () => (searching ? goToResult(entry as SearchHit) : void openEntry(entry)),
    onContextMenu: (e: MouseEvent) => onRowContext(e, entry),
    // A file is remembered under the mouse even before its thumbnail; a folder previews its first pictures (icon view only).
    onMouseEnter: (e: MouseEvent) =>
      rect.active.current ? undefined : entry.isDir ? startFolderHover(entry, e.clientX, e.clientY) : startHover(entry, e.clientX, e.clientY, thumb !== null),
    onMouseMove: (e: MouseEvent) => {
      // While a rectangle is dragged no preview opens (v13.8 C).
      if (rect.active.current) return
      hover.current.x = e.clientX
      hover.current.y = e.clientY
      // v13.3 review M1: the rest begins again with every movement (nothing is read while the pointer moves).
      hoverer.moved(e.clientX, e.clientY)
    },
    onMouseLeave: hidePreview
  })

  const renderTile = (entry: DirEntry) => {
    const row = fav ? (entry as FavRow) : null
    const thumb = entry.isDir ? null : (small.get(thumbKey(entry, thumbCss(tile))) ?? null)
    // A folder's tile: the thumbnails made so far of the first pictures in it.
    const pics = entry.isDir ? previews.get(entry.path) : undefined
    const mosaic = pics?.map((p) => small.get(thumbKey(p, thumbCss(tile))) ?? null).filter((url): url is string => url !== null)
    // A result tile shows the name only; the folder it is in is in its tooltip. A registered favourite says the same.
    const title = searching
      ? resultTileTitle(entry as SearchHit)
      : row !== null && row.fav === 'item'
        ? row.missing
          ? `${row.name}\n${FAV_MISSING}`
          : resultTileTitle(row)
        : undefined
    return (
      <GridTile
        entry={entry}
        thumb={thumb}
        picked={selection.picked.has(entry.path)}
        dropping={dropAt === entry.path}
        dragged={ghost !== null && ghost.paths.has(entry.path)}
        handlers={entryHandlers(entry, thumb)}
        mosaic={mosaic}
        starred={!fav && registered.has(entry.path)}
        missing={row?.missing === true}
        {...(title === undefined ? {} : { title })}
      />
    )
  }

  const renderRow = (entry: DirEntry) => {
    const busyHere = downloading && download?.path === entry.path
    const preparingHere = preparing === entry.path
    const isPicked = selection.picked.has(entry.path)
    // A result row shows the folder holding the item, and never a thumbnail; a line of the favourites shows both.
    const hit = searching || fav ? (entry as SearchHit) : null
    const row = fav ? (entry as FavRow) : null
    const thumb = entry.isDir || searching ? null : (small.get(thumbKey(entry, thumbCss(undefined))) ?? null)
    // A vault item that is there: it can be shown in Explorer and downloaded (not a folder of the favourites, not a missing one).
    const usable = row === null || (row.fav === 'item' && !row.missing)
    const got = usable ? receivedFolder(marks, entry.path) : null
    const { draggable, onDragStart, onDragEnd, ...rowHandlers } = entryHandlers(entry, thumb)
    const dragHandle = { draggable, onDragStart, onDragEnd }
    return (
      <div
        className={cx(
          'browser-row',
          hit !== null && 'is-results',
          row?.missing === true && 'is-missing',
          isPicked && 'is-selected',
          (busyHere || preparingHere) && 'is-busy',
          dropAt === entry.path && 'is-drop',
          ghost !== null && ghost.paths.has(entry.path) && 'is-dragged'
        )}
        role="option"
        aria-selected={isPicked}
        {...rowHandlers}
      >
        {/* v13.8 C: as in Explorer's details view only the icon and the name are the handle for dragging the item; a press
            on the rest of the row starts a selection rectangle (or, without a drag, picks the row as a click does). */}
        <span
          className={cx('browser-name', entry.isDir && 'is-dir')}
          title={entry.name}
          draggable={dragHandle.draggable}
          onDragStart={dragHandle.onDragStart}
          onDragEnd={dragHandle.onDragEnd}
        >
          <span className="browser-icon">
            {thumb !== null ? <ThumbArt className="browser-thumb" src={thumb} name={entry.name} /> : <EntryIcon entry={entry} />}
          </span>
          <span>{entry.name}</span>
          {!fav && registered.has(entry.path) && (
            <span className="fav-mark" title="즐겨찾기에 있습니다" aria-label="즐겨찾기">
              <Icon name="star" size={12} />
            </span>
          )}
        </span>
        {hit !== null &&
          (row !== null && row.fav === 'folder' ? (
            <span className="browser-folder" />
          ) : (
            <span className="browser-folder" title={folderLabel(hit.folder)}>
              {folderLabel(hit.folder)}
            </span>
          ))}
        <span className="browser-type">{row === null ? typeLabel(entry) : row.missing ? FAV_MISSING : row.fav === 'folder' ? '즐겨찾기 폴더' : typeLabel(entry)}</span>
        <span className="browser-size">{entry.isDir || row?.known === false ? '' : formatBytes(entry.size)}</span>
        <span className="browser-date">{formatDateTime(entry.modTime)}</span>
        {/* Quiet icon buttons, drawn only while the mouse is on the row or the row is picked (styles.css): where it was
            downloaded to (only when that is known), show in Explorer, download, and delete (in the favourites: take out). */}
        <span className="browser-action" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          {got !== null && <IconButton quiet small icon="received" label={RECEIVED} title={receivedTitle(got)} onClick={() => void openReceived(entry.path)} />}
          {usable && (
            <IconButton
              quiet
              small
              icon="reveal"
              label={REVEAL}
              title={letter === null ? REVEAL : revealTitle(letter, mounted)}
              busy={shellBusy.includes(`reveal:${entry.path}`)}
              disabled={!mounted}
              onClick={() => void reveal(entry.path, false)}
            />
          )}
          {usable && (
            <IconButton
              quiet
              small
              icon="download"
              label="내려받기"
              busy={busyHere}
              disabled={downloading && !busyHere}
              onClick={() => void startDownload([entry])}
            />
          )}
          {row !== null ? (
            <IconButton
              quiet
              small
              icon="starOff"
              label={row.fav === 'folder' ? FAV_DELETE_FOLDER : FAV_REMOVE}
              onClick={() => removeFromFavorites([row])}
            />
          ) : (
            <IconButton
              quiet
              small
              danger
              icon="delete"
              label="삭제"
              busy={preparingHere}
              disabled={preparing !== null && !preparingHere}
              onClick={() => void startDelete(entry)}
            />
          )}
        </span>
      </div>
    )
  }

  // The line under the list: what is picked, else what the list holds.
  let statusText = ''
  if (picked.length > 0) statusText = selectionSummary(picked)
  else if (finding) statusText = SEARCHING
  else if (searching) statusText = found !== null ? (scopeGone ? SCOPE_GONE : foundLine(foundTotal, found.folderOnly ? undefined : under)) : ''
  else if (fav) statusText = favCountLine(listed.length)
  else if (listing.status === 'loaded') statusText = `${formatCount(entries.length)}개 항목`
  // A drop of dragged rows takes the line while it runs and for ten seconds after: what went where, with [되돌리기].
  if (dragMove !== null) {
    // A move with a choice counts every file and folder that went (v13.1); else the picked items.
    if (dragMove.phase === 'busy') {
      statusText = dragMove.moved !== undefined ? choiceProgressLine(dragMove.moved) : movingLine(dragMove.done, dragMove.total)
      // v13.6: the move shows in the transfer tab too.
      if (dragMove.sent) statusText += ` · ${MOVE_SEEN_IN_TRANSFERS}`
    }
    else if (dragMove.phase === 'undoing') statusText = UNDOING
    else statusText = dragMove.text
  }
  const pickedBusy = downloading && (download?.path === '' || (picked.length === 1 && download?.path === picked[0].path))
  // In the favourites view the commands act on what is picked there: only vault items that are still there download.
  const favSel = fav ? favPicked(picked as FavRow[]) : null
  // v13.5 F2: where the picked favourites may go, and whether [옮기기] can be used.
  const favMove = favMoveButton(favorites, { picked: picked.length, pickedFolderIds: favSel?.folderIds ?? [], place: favFolder })
  const canDownload = picked.length > 0 && (favSel === null || (favSel.folderIds.length === 0 && favSel.missing === 0))
  // The star of the command row: adds the picked items to the favourites (their top), or takes them out when all are in.
  const star = fav
    ? { remove: true, label: FAV_REMOVE, title: `${FAV_REMOVE} (${FAV_LOCAL_NOTE})` }
    : starButton(
        picked.map((i) => i.path),
        registered
      )
  const pressStar = (): void => {
    if (fav) removeFromFavorites(picked as FavRow[])
    else act(star.remove ? 'favRemove' : 'favAdd:top', picked)
  }

  // The dialog sits outside the drop zone: a file dropped on it must not be uploaded.
  return (
    <>
      <section
        ref={section}
        className="vault"
        hidden={hidden}
        data-dropzone
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={(e) => void onDrop(e)}
      >
        {/* The path row: back / forward / up, where the list is, the search box. */}
        <div className="vbar">
          <NavButtons canBack={nav.canBack} canForward={nav.canForward} canUp={nav.canUp} canHome={nav.canHome} onMove={nav.move} />
          {searching ? (
            <div className="found-line">
              <strong className="found-title">찾기 결과</strong>
              {foundNote !== null && (
                <span className="found-note" title={foundNote}>
                  {foundNote}
                </span>
              )}
              {searchError !== null && <ErrorText>{searchError}</ErrorText>}
            </div>
          ) : fav ? (
            <FavCrumbs favorites={favorites} folderId={favFolder} onGo={nav.favorites} dropOn={favDropOn} dropAt={dropAt} />
          ) : (
            <Crumbs path={path} onGo={setPath} dropOn={dropOn} dropAt={dropAt} />
          )}
          <SearchField
            query={query}
            searching={searching}
            onType={nav.type}
            onLeave={nav.leave}
            chip={scopeChip(nav.here, nav.chipDropped)}
            onDropChip={nav.dropChip}
            recent={ui.searchHistory ? recent : null}
            onRun={(q) => {
              recordSearch(q)
              nav.type(q)
            }}
            onRemoveRecent={(q) => void call('recent:remove', { query: q }).catch(recentFailed)}
            onClearRecent={() => void call('recent:clear').catch(recentFailed)}
            onEnter={recordSearch}
          />
        </div>

        {/* The command row. Every button keeps its place: picking rows only lights up the four that act on them. */}
        <div className="vbar">
          <div className="vgroup">
            <Button variant="primary" busy={picking} disabled={uploading || fav} aria-haspopup="menu" onClick={(e) => openUploadMenu(e.currentTarget)}>
              {!picking && <Icon name="upload" />}
              올리기 ▾
            </Button>
            <CommandButton icon="newFolder" label="새 폴더" className="cmd-new" disabled={creating && !fav} onClick={() => act('newFolder', [])} />
          </div>
          <BarSep />
          <div className="vgroup vgroup-picked">
            <CommandButton
              icon="download"
              label="내려받기"
              busy={pickedBusy}
              disabled={!canDownload || downloading}
              onClick={() => void startDownload(picked)}
            />
            <CommandButton
              icon="move"
              label="옮기기"
              disabled={fav ? !favMove.enabled : picked.length === 0}
              {...(fav ? { title: favMove.title, 'aria-haspopup': 'menu' as const } : {})}
              onClick={(e) => (fav ? openFavMoveMenu(e.currentTarget) : act('move', picked))}
            />
            <CommandButton
              icon="rename"
              label="이름 바꾸기"
              disabled={picked.length !== 1 || (favSel !== null && favSel.folderIds.length !== 1)}
              onClick={() => act('rename', picked)}
            />
            <CommandButton
              icon="delete"
              label="삭제"
              variant="danger"
              busy={picked.length > 1 && preparing === MANY_DELETE}
              disabled={picked.length === 0 || preparing !== null || fav}
              onClick={() => act('delete', picked)}
            />
            <IconButton className="cmd-star" icon={star.remove ? 'starOff' : 'star'} label={star.label} title={star.title} disabled={picked.length === 0} onClick={pressStar} />
          </div>
          <span className="vfill" />
          <div className="vgroup">
            <CommandButton
              icon="sort"
              label={SORT_BUTTON}
              className="cmd-sort"
              title={`${SORT_BUTTON}: ${SORT_LABEL[sort.key]} · ${DIR_LABEL[sort.dir]}`}
              aria-haspopup="menu"
              onClick={(e) => void openSortMenu(e.currentTarget)}
            />
            <CommandButton
              icon="group"
              label={GROUP_BUTTON}
              className={cx('cmd-group', grouping.key !== 'none' && !fav && 'is-on')}
              title={groupTitle(grouping)}
              aria-haspopup="menu"
              onClick={(e) => void openGroupMenu(e.currentTarget)}
            />
            <BarSep />
            <ViewSwitch view={ui.view} onChange={(view) => void saveView.run(view)} />
            <BarSep />
            <IconButton
              icon="refresh"
              label="새로 고침"
              busy={listing.status === 'loading'}
              onClick={() => {
                setVaultStamp((n) => n + 1)
                // The search (and one that failed) is asked again too, not only the folder behind it.
                setAgain((n) => n + 1)
                void load(path)
              }}
            />
            {trashStatus !== null && (
              <CommandButton
                icon="trash"
                label={BIN_TITLE}
                className="cmd-trash"
                disabled={!trashStatus.available}
                title={trashStatus.available ? BIN_TITLE : trashStatus.reason}
                onClick={onOpenTrash}
              />
            )}
          </div>
        </div>
        {connection.problem}

        {/* The list in its frame: the column header, the rows (all the height that is left), the notes, the status line. */}
        <div className={cx('vframe', dragging && 'is-dragging')}>
          {!iconView && (
            <ListHeader
              kind={searching || fav ? 'results' : 'folder'}
              sort={sort}
              inUse={sortInUse}
              onSort={(key) => changeSort(nextSort(sort, key, sortInUse))}
            />
          )}

          {creating && !fav && (
            <NewFolderBox
              parent={path}
              onClose={() => setCreating(false)}
              onMade={(made) => {
                const folder = path
                // The user went to another folder meanwhile: this one's list must not take the place of that one's.
                if (shown.current.path !== folder) return
                setCreating(false)
                void load(folder, true).then(() => {
                  if (alive.current && shown.current.path === folder) {
                    current.current = { path: made, index: 0 }
                    setSelection(pickOnly(made))
                  }
                })
              }}
            />
          )}

          <div
            ref={listBox}
            className="browser-body"
            tabIndex={0}
            role="listbox"
            aria-label="보관함 목록"
            aria-multiselectable="true"
            onKeyDown={onListKey}
            onMouseDown={rect.onMouseDown}
            onClick={onBodyClick}
            onContextMenu={onBodyContext}
            onScrollCapture={hidePreview}
            onDragOverCapture={onListDragOver}
          >
            <div ref={rectEl} className="rect-select" hidden aria-hidden="true" />
            {/* A new query shows nothing of the old one: until its answer comes, this line (the status line says the same). */}
            {finding && <Loading>{SEARCHING}</Loading>}
            {searching && found !== null && hits.length === 0 && <Empty>{scopeGone ? SCOPE_GONE : NOTHING_FOUND}</Empty>}
            {searching && hits.length > 0 && groups !== null && (
              <GroupedView
                groups={groups}
                folded={folded}
                layoutOf={layoutOf}
                onFold={onFold}
                iconPx={iconView ? ICON_SIZE_PX[ui.iconSize] : null}
                rowHeight={rowHeight}
                resetKey={`search:${query}`}
                onRange={onRange}
                onColumns={onColumns}
                renderItem={iconView ? renderTile : renderRow}
              />
            )}
            {searching && hits.length > 0 && groups === null && iconView && (
              <BrowserGrid
                entries={hits}
                iconPx={ICON_SIZE_PX[ui.iconSize]}
                resetKey={`search:${query}`}
                onRange={onRange}
                onColumns={onColumns}
                renderTile={renderTile}
              />
            )}
            {searching && hits.length > 0 && groups === null && !iconView && (
              <VirtualList
                key={`search:${query}`}
                className="browser-list"
                items={hits}
                rowHeight={rowHeight}
                getKey={(entry) => entry.path}
                renderRow={renderRow}
                onRangeChange={onRange}
              />
            )}
            {fav && favError !== null && <ErrorText>{favError}</ErrorText>}
            {fav && favError === null && listed.length === 0 && <Empty>{favFolder === null ? FAV_EMPTY : FAV_FOLDER_EMPTY}</Empty>}
            {fav && listed.length > 0 && iconView && (
              <BrowserGrid
                entries={listed}
                iconPx={ICON_SIZE_PX[ui.iconSize]}
                resetKey={`fav:${favFolder ?? ''}`}
                onRange={onRange}
                onColumns={onColumns}
                renderTile={renderTile}
              />
            )}
            {fav && listed.length > 0 && !iconView && (
              <VirtualList
                key={`fav:${favFolder ?? ''}`}
                className="browser-list"
                items={listed}
                rowHeight={rowHeight}
                getKey={(entry) => entry.path}
                renderRow={renderRow}
                onRangeChange={onRange}
              />
            )}
            {folderView && listing.status === 'loading' && <Loading>폴더 내용을 불러오는 중…</Loading>}
            {folderView && listing.status === 'error' && (
              <div className="state-block">
                <ErrorText>폴더 내용을 불러오지 못했습니다: {listing.message}</ErrorText>
                <Button small onClick={() => void load(path)}>
                  다시 시도
                </Button>
              </div>
            )}
            {folderView && listing.status === 'loaded' && entries.length === 0 && (
              <Empty>이 폴더는 비어 있습니다. 파일이나 폴더를 여기로 끌어다 놓으면 올라갑니다.</Empty>
            )}
            {folderView && listing.status === 'loaded' && entries.length > 0 && groups !== null && (
              <GroupedView
                groups={groups}
                folded={folded}
                layoutOf={layoutOf}
                onFold={onFold}
                iconPx={iconView ? ICON_SIZE_PX[ui.iconSize] : null}
                rowHeight={rowHeight}
                resetKey={path}
                onRange={onRange}
                onColumns={onColumns}
                renderItem={iconView ? renderTile : renderRow}
              />
            )}
            {folderView && listing.status === 'loaded' && entries.length > 0 && groups === null && iconView && (
              <BrowserGrid
                entries={entries}
                iconPx={ICON_SIZE_PX[ui.iconSize]}
                resetKey={path}
                onRange={onRange}
                onColumns={onColumns}
                renderTile={renderTile}
              />
            )}
            {folderView && listing.status === 'loaded' && entries.length > 0 && groups === null && !iconView && (
              <VirtualList
                key={path}
                className="browser-list"
                items={entries}
                rowHeight={rowHeight}
                getKey={(entry) => entry.path}
                renderRow={renderRow}
                onRangeChange={onRange}
              />
            )}
          </div>

          {/* The undo popup floats over the last rows, above the notes and the status line; it moves nothing. */}
          <div className="vtoast-anchor">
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
          </div>

          {/* What the last actions left to say; it takes room only while there is something. */}
          <Notes>
            <ErrorText>{saveView.error}</ErrorText>
            <ErrorText>{saveSort.error}</ErrorText>
            {/* Why the bin cannot be opened: a disabled button has no focus, so its title alone is hard to find. */}
            {trashStatus !== null && !trashStatus.available && <p className="muted small">{trashStatus.reason}</p>}
            {pending.list.length > 0 && (
              <PendingDeletes pending={pending} undoing={undoing} notes={deleteNotes(trash !== false, megaConnected)} onUndo={(p) => void undo(p)} />
            )}
            {deleteErrors.map((text, i) => (
              <ErrorText key={i}>{text}</ErrorText>
            ))}
            {openError !== null && <ErrorText>{openError}</ErrorText>}
            {shellBusy.length > 0 && (
              <p className="msg" role="status">
                <Spinner /> {shellBusyText(shellBusy)}
              </p>
            )}
            {moveNote !== null && <ErrorText>{moveNote}</ErrorText>}
            {liteNote !== null && (
              <p className="msg" role="status">
                {liteNote}
              </p>
            )}

            {/* v13.24: the lightweight copy batch (started here or in Settings): progress, pause/stop and the result. */}
            {lite.state !== null && (
              <LiteBatchNote
                state={lite.state}
                closedAt={liteClosedAt}
                pauseBusy={litePause.busy}
                resumeBusy={liteResume.busy}
                stopBusy={liteStop.busy}
                onClose={() => setLiteClosedAt(lite.state?.endedAt ?? null)}
                onPause={() => void litePause.run()}
                onResume={() => void liteResume.run()}
                onStop={() => void liteStop.run()}
              />
            )}
            <ErrorText>{lite.error || litePause.error || liteResume.error || liteStop.error}</ErrorText>

            {upload?.phase === 'busy' && (
              <p className="msg">
                <Spinner /> {formatCount(upload.count)}개 항목의 올리기를 준비하는 중…
              </p>
            )}
            {upload?.phase === 'queued' && (
              <TransferNote key={noteSeq} ok autoHide={ui} onShow={goTransfers} onClose={() => setUpload((u) => (u?.phase === 'queued' ? null : u))}>
                ‘{folderLabel(upload.dest)}’에 올릴 {formatCount(upload.count)}개 항목을 전송 목록에 넣었습니다.
              </TransferNote>
            )}
            {upload?.phase === 'error' && <ErrorText>올리지 못했습니다: {upload.detail}</ErrorText>}

            {download?.phase === 'busy' && (
              <p className="msg">
                <Spinner /> ‘{download.name}’ — 폴더를 고르는 창이 뜨면 저장할 폴더를 골라 주세요.
              </p>
            )}
            {download?.phase === 'queued' && (
              <TransferNote key={noteSeq} ok autoHide={ui} onShow={goTransfers} onClose={() => setDownload((d) => (d?.phase === 'queued' ? null : d))}>
                ‘{download.name}’ 내려받기를 전송 목록에 넣었습니다.
              </TransferNote>
            )}
            {download?.phase === 'cancelled' && (
              <TransferNote key={noteSeq} autoHide={ui} onClose={() => setDownload((d) => (d?.phase === 'cancelled' ? null : d))}>
                폴더를 고르지 않아 내려받기를 시작하지 않았습니다.
              </TransferNote>
            )}
            {download?.phase === 'error' && (
              <ErrorText>
                ‘{download.name}’을(를) 내려받지 못했습니다: {download.detail}
              </ErrorText>
            )}
          </Notes>

          <StatusLine
            text={statusText}
            busy={moveBusy}
            live={dragMove !== null}
            action={
              dragMove?.phase === 'done' ? (
                <Button small onClick={() => void undoDragMove()}>
                  {UNDO_BUTTON}
                </Button>
              ) : dragMove?.phase === 'busy' && dragMove.sent ? (
                <Button small disabled={stopAsked} onClick={() => void stopDragMove()}>
                  {jobStopText(stopAsked ? 'stopping' : 'running')}
                </Button>
              ) : undefined
            }
            hint={fav ? FAV_LOCAL_NOTE : UPLOAD_HINT_SHORT}
            hintTitle={fav ? FAV_LOCAL_NOTE : uploadHintText(folderLabel(path))}
            extra={<ThumbProgressLine progress={progress} pausedUntil={pausedUntil} />}
            end={connection.line}
          />

          {/* While files are dragged over the window: the whole list area lights up and says where they would go. */}
          {dragging && (
            <div className="drop-overlay">
              <Icon name="upload" size={24} />
              <span>{uploading ? '앞서 놓은 파일의 올리기를 준비하는 중입니다. 잠시 뒤에 다시 놓아 주세요.' : dropText(folderLabel(path))}</span>
            </div>
          )}
        </div>

        {/* What is dragged, beside the mouse: where it would go, or that it can not be dropped here. */}
        <DragGhost ref={ghostRef} drag={ghost} hint={fav ? favDropHint(favorites, dropAt) : dropHint(dropAt)} mark={ghostMark(dropAt)} />

        {preview !== null && (
          <div className="browser-preview" style={{ left: preview.left, top: preview.top }}>
            <img
              src={preview.url}
              alt=""
              draggable={false}
              style={{ width: preview.width, height: preview.height, maxWidth: 'none', maxHeight: 'none' }}
            />
            {motion !== null &&
              (motion.kind === 'video' ? (
                <video className="browser-preview-motion" src={motion.url} autoPlay loop muted playsInline />
              ) : (
                <img className="browser-preview-motion" src={motion.url} alt="" draggable={false} />
              ))}
            {preview.folder !== undefined && folderPreviewMark(preview.folder.index, preview.folder.count) !== null && (
              <span className="browser-preview-mark">{folderPreviewMark(preview.folder.index, preview.folder.count)}</span>
            )}
          </div>
        )}

      </section>

      {active && renaming && (
        <RenameDialog
          key={renaming.path}
          entry={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={(made) => {
            setRenaming(null)
            setAgain((n) => n + 1)
            const folder = path
            // As above: another folder may be on display by now.
            if (shown.current.path !== folder) return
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
          onMoved={(r, target) => {
            setMoving(null)
            dismissMoved()
            setAgain((n) => n + 1)
            void load(shown.current.path, true).then(() => {
              if (!alive.current) return
              setSelection(NO_SELECTION)
              // v13.1: after a move with a choice the status line says what was done (a stop: the note under the list).
              const said = choiceLine(r, target)
              if (said !== null) {
                if (r.stopped) setMoveNote(stoppedChoiceLine(said))
                else if (r.failed) setMoveNote(said)
                else setDragMove({ phase: 'noted', text: said })
              } else if (r.stopped) setMoveNote(stoppedMoveLine(r))
              else if (r.failed) setMoveNote(partialMoveLine({ moved: r.moved, total: r.total, failed: r.failed }))
            })
          }}
        />
      )}
      {active && extracting && <ExtractDialog items={extracting} onStarted={() => setExtracting(null)} onClose={() => setExtracting(null)} />}
      {active && dropClash && (
        <ClashDialog
          clashes={dropClash.clashes}
          target={dropClash.target}
          onClose={() => setDropClash(null)}
          onChoose={(choice) => {
            const d = dropClash
            setDropClash(null)
            void dropMove(d.items, d.target, choice)
          }}
        />
      )}
      {/* Both delete questions give the focus to the list when they close (cancelled or answered), whatever opened
          them: Delete / F2 / Ctrl+A go on working there. */}
      {active && manyDelete && (
        <ManyDeleteDialog
          items={manyDelete.items}
          trash={manyDelete.trash}
          hiddenInside={manyDelete.hiddenInside}
          megaConnected={megaConnected}
          onScheduled={scheduled}
          onClose={() => setManyDelete(null)}
          returnFocus={() => listBox.current}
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
          returnFocus={() => listBox.current}
        />
      )}
      {active && propsOpen && (
        <PropertiesDialog
          subject={propsOpen.subject}
          favorites={favorites}
          letter={letter}
          mounted={mounted}
          thumb={propsOpen.thumb}
          onClose={() => setPropsOpen(null)}
          returnFocus={() => listBox.current}
        />
      )}
      {active && favNaming && (
        <FavNameDialog
          key={favNaming.rename?.id ?? 'new'}
          parentId={favNaming.parentId}
          rename={favNaming.rename}
          returnFocus={() => listBox.current}
          onClose={() => setFavNaming(null)}
          onDone={(id) => {
            setFavNaming(null)
            // The folder made or renamed is the one picked.
            current.current = { path: favFolderPath(id), index: 0 }
            setSelection(pickOnly(favFolderPath(id)))
          }}
        />
      )}
      {active && favRemoving && (
        <FavRemoveDialog
          title={favRemoving.title}
          lines={favRemoving.lines}
          folderIds={favRemoving.folderIds}
          paths={favRemoving.paths}
          returnFocus={() => listBox.current}
          onClose={() => setFavRemoving(null)}
          onDone={() => setFavRemoving(null)}
        />
      )}
      {connection.dialog}
    </>
  )
}
